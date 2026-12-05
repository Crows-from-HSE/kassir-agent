import { QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createGuestSessionStore } from "@/entities/guest";
import { ApiProvider, createApi, createQueryClient } from "@/shared/api";
import { createJsonStore } from "@/shared/lib";
import styles from "@/shared/ui/styles/index.css?inline";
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
const Z_CHAT = "200";

/**
 * Монтирование виджета: Shadow DOM изолирует стили от сайта продавца.
 * Токены объявлены как `:root, :host`, поэтому работают внутри shadow root.
 */
export function mountWidget(options: MountWidgetOptions): WidgetInstance {
  const container = options.container ?? document.body;

  const host = document.createElement("div");
  host.id = HOST_ID;
  host.style.position = "fixed";
  host.style.bottom = "0";
  host.style[options.position === "left" ? "left" : "right"] = "0";
  host.style.zIndex = Z_CHAT;

  const shadow = host.attachShadow({ mode: "open" });

  const style = document.createElement("style");
  style.textContent = styles;

  const root = document.createElement("div");
  root.className = "font-sans text-ink antialiased";

  shadow.append(style, root);
  container.append(host);

  // У виджета своя сессия гостя на домене продавца — с префиксом продавца.
  const storage = createJsonStore(localStorage, `kassir.${options.merchantId}.`);
  const session = createGuestSessionStore(storage);
  const anonymous = createApi({ baseUrl: options.apiBaseUrl });
  const api = createApi({
    baseUrl: options.apiBaseUrl,
    tokenStore: { get: () => session.read()?.accessToken ?? null },
    onUnauthorized: async () => {
      const auth = await anonymous.request((client) => apiPostGuest(client));
      session.write({ accessToken: auth.access_token, expiresAt: auth.expires_at });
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

  return {
    host,
    unmount() {
      reactRoot.unmount();
      host.remove();
    },
  };
}

function apiPostGuest(client: ReturnType<typeof createApi>["raw"]) {
  return client.POST("/auth/guest");
}
