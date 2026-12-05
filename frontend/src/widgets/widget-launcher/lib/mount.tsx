import { QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createGuestSessionStore } from "@/entities/guest";
import { ApiProvider, createApi, createQueryClient } from "@/shared/api";
import { createJsonStore } from "@/shared/lib";
import styles from "@/shared/ui/styles/index.css?inline";
import { isolateFromPartnerStyles, syncHostTheme } from "./host-env";
import { WidgetShell } from "../ui/widget-shell";

export type WidgetPosition = "left" | "right";

export interface MountWidgetOptions {
  merchantId: string;
  /** База API: `data-api` или origin скрипта. Виджет не читает env. */
  apiBaseUrl: string;
  position?: WidgetPosition;
  /** Для тестов: смонтировать в конкретный контейнер вместо body. */
  container?: HTMLElement;
  /** Встраиваемый компонент чата передаётся из слоя app/pages, не нарушая FSD. */
  renderChat?: (open: boolean) => ReactNode;
}

export interface WidgetInstance {
  host: HTMLElement;
  unmount: () => void;
}

const HOST_ID = "kassir-widget-host";
/** Фолбэк, если токен `--k-z-chat` недоступен (например, в среде без CSS). */
const FALLBACK_Z_INDEX = "200";

/** Деструкторы живых экземпляров: нужны, чтобы `unmount` не терял React-root. */
const destroyers = new WeakMap<HTMLElement, () => void>();

/** Уже смонтированный виджет на этой странице/в этом контейнере (§5.4). */
function findMountedHost(container: HTMLElement): HTMLElement | null {
  return container.querySelector<HTMLElement>(`#${HOST_ID}`) ?? document.getElementById(HOST_ID);
}

function destroyWidget(host: HTMLElement): void {
  destroyers.get(host)?.();
  destroyers.delete(host);
  host.remove();
}

/**
 * Слой берём из токена `--k-z-chat`: `:host` объявляет его в shadow-стилях,
 * поэтому computed style самого host его видит. Правка токена меняет и виджет,
 * а не дублируется строкой (§5.3).
 */
function resolveHostZIndex(host: HTMLElement): string {
  const token = getComputedStyle(host).getPropertyValue("--k-z-chat").trim();
  return token || FALLBACK_Z_INDEX;
}

/**
 * Монтирование виджета: Shadow DOM изолирует стили от сайта продавца.
 * Токены объявлены как `:root, :host`, поэтому работают внутри shadow root.
 */
export function mountWidget(options: MountWidgetOptions): WidgetInstance {
  const container = options.container ?? document.body;

  // Сниппет могли вставить дважды (CMS + GTM) или SPA переинжектил скрипт:
  // вторая кнопка-лаунчер, второй queryClient и две сессии недопустимы.
  const existing = findMountedHost(container);
  if (existing) {
    console.warn(`[kassir] виджет уже примонтирован (#${HOST_ID}) — второй экземпляр не создан`);
    return { host: existing, unmount: () => destroyWidget(existing) };
  }

  const host = document.createElement("div");
  host.id = HOST_ID;
  host.style.position = "fixed";
  host.style.bottom = "0";
  host.style[options.position === "left" ? "left" : "right"] = "0";

  const shadow = host.attachShadow({ mode: "open" });

  const style = document.createElement("style");
  style.textContent = styles;

  const root = document.createElement("div");
  root.className = "font-sans text-ink antialiased";

  shadow.append(style, root);
  container.append(host);

  // Хост не должен наследовать зум, кегль и направление текста продавца.
  isolateFromPartnerStyles(host, root);
  host.style.zIndex = resolveHostZIndex(host);
  // Синхронизация темы сайта ↔ виджета (тёмная тема в Shadow DOM).
  const stopThemeSync = syncHostTheme(host);

  // У виджета своя сессия гостя на домене продавца — с префиксом продавца.
  // Хранилище не передаём объектом: его геттер может бросить SecurityError
  // в iframe/CSP-песочнице, поэтому доступ идёт через безопасный хелпер.
  const storage = createJsonStore(undefined, `kassir.${options.merchantId}.`);
  const session = createGuestSessionStore(storage);
  const anonymous = createApi({ baseUrl: options.apiBaseUrl });
  const api = createApi({
    baseUrl: options.apiBaseUrl,
    tokenStore: { get: () => session.read()?.accessToken ?? null },
    onUnauthorized: async () => {
      const auth = await anonymous.request((client) => apiPostGuest(client));
      session.write({
        accessToken: auth.access_token,
        expiresAt: auth.expires_at,
      });
      return auth.access_token;
    },
  });
  const queryClient = createQueryClient();

  const reactRoot: Root = createRoot(root);
  reactRoot.render(
    <ApiProvider client={api}>
      <QueryClientProvider client={queryClient}>
        <WidgetShell
          merchantId={options.merchantId}
          apiBaseUrl={options.apiBaseUrl}
          position={options.position ?? "right"}
          themeTarget={host}
          renderChat={options.renderChat}
        />
      </QueryClientProvider>
    </ApiProvider>,
  );

  destroyers.set(host, () => {
    stopThemeSync();
    reactRoot.unmount();
  });

  return {
    host,
    unmount() {
      destroyWidget(host);
    },
  };
}

function apiPostGuest(client: ReturnType<typeof createApi>["raw"]) {
  return client.POST("/auth/guest");
}
