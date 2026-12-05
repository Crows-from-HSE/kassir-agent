import { MessageCircle, X } from "lucide-react";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import { applyBrandTheme, useMerchantQuery } from "@/entities/merchant";
import { cn } from "@/shared/lib";
import { Button, ErrorBoundary } from "@/shared/ui";
import type { WidgetPosition } from "../lib/mount";

export interface WidgetShellProps {
  readonly merchantId: string;
  readonly apiBaseUrl: string;
  readonly position: WidgetPosition;
  readonly themeTarget?: HTMLElement | null;
  readonly initialOpen?: boolean;
  readonly renderChat?: (open: boolean) => ReactNode;
}

/**
 * Потенциально фокусируемые элементы для focus-trap (§5.7).
 * `tabindex="-1"` исключён: на него фокус ставится программно, а не по Tab.
 */
const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(", ");

function focusableIn(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)].filter(
    (element) => !element.hidden && element.tabIndex >= 0,
  );
}

/** Активный элемент внутри своего дерева (в Shadow DOM это не `document`). */
function activeElementOf(container: HTMLElement): Element | null {
  const root = container.getRootNode() as Document | ShadowRoot;
  return root.activeElement;
}

/**
 * Оболочка виджета: кнопка в углу, панель чата в Shadow DOM, тема продавца.
 * На узких экранах открывается во весь экран.
 *
 * Панель — модальный диалог (§5.7): `role="dialog"` + `aria-modal`, фокус
 * уходит в панель, Tab не проваливается на страницу продавца под оверлеем,
 * а при закрытии (Escape, крестик) возвращается на кнопку-лаунчер.
 */
export function WidgetShell({
  merchantId,
  apiBaseUrl,
  position,
  themeTarget,
  initialOpen = false,
  renderChat,
}: WidgetShellProps) {
  const [open, setOpen] = useState(initialOpen);
  const panelRef = useRef<HTMLDialogElement>(null);
  const launcherRef = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(open);
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const panelId = `${baseId}-panel`;

  const merchantQuery = useMerchantQuery(merchantId);
  const merchant = merchantQuery.data;

  useEffect(() => {
    if (!themeTarget) return;
    applyBrandTheme(themeTarget, merchant?.widget.primary_color ?? null);
  }, [themeTarget, merchant?.widget.primary_color]);

  useEffect(() => {
    if (open) {
      // Фокус в диалог: фон под оверлеем недоступен для Tab и скринридера.
      panelRef.current?.focus({ preventScroll: true });
    } else if (wasOpen.current) {
      // Возврат фокуса на лаунчер — иначе клавиатурный пользователь «теряется».
      launcherRef.current?.focus({ preventScroll: true });
    }
    wasOpen.current = open;
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);

  /**
   * Простой focus-trap (§5.7): Tab на последнем элементе панели уводит на первый
   * и наоборот, а фокус вне панели возвращается внутрь. Без этого клавиатурный
   * пользователь уходит на страницу продавца под оверлеем.
   */
  const onTrapKeyDown = (event: ReactKeyboardEvent<HTMLDialogElement>): void => {
    if (event.key !== "Tab") return;

    const panel = panelRef.current;
    if (!panel) return;

    const items = focusableIn(panel);
    const first = items[0];
    const last = items.at(-1);
    const active = activeElementOf(panel);

    if (!first || !last) {
      // В панели нечего фокусировать — держим фокус на самом диалоге.
      event.preventDefault();
      panel.focus({ preventScroll: true });
      return;
    }

    if (!active || !panel.contains(active)) {
      event.preventDefault();
      first.focus();
      return;
    }

    if (event.shiftKey && active === first) {
      event.preventDefault();
      last.focus();
      return;
    }

    if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  };

  return (
    <div className={cn("flex flex-col", position === "left" ? "items-start" : "items-end")}>
      {open ? (
        <dialog
          open
          ref={panelRef}
          id={panelId}
          aria-modal="true"
          aria-labelledby={titleId}
          tabIndex={-1}
          onKeyDown={onTrapKeyDown}
          className={cn(
            // `dvh`, а не `vh`/`rem`: на 1366×625 и в мобильном Safari
            // панель не должна расти за вьюпорт и прятать свою шапку (§1.1–§1.2).
            // `m-0/w-full/border-0/px-0` — сброс UA-стилей `<dialog>`.
            "fixed inset-0 z-overlay m-0 flex h-[100dvh] max-h-[100dvh] w-full flex-col border-0 bg-canvas px-0",
            // Safe-area: на iPhone композер и крестик не должны уезжать
            // под «домашнюю полоску»/вырез (`viewport-fit=cover`, §1.2).
            "pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]",
            "sm:static sm:mx-4 sm:mb-3 sm:h-[min(34rem,calc(100dvh-2rem))] sm:max-h-[calc(100dvh-2rem)] sm:w-96 sm:rounded-card sm:pt-0 sm:pb-0 sm:shadow-overlay",
          )}
        >
          <div className="flex items-center justify-between gap-2 border-b border-line bg-surface px-4 py-2.5 sm:hidden">
            <div className="min-w-0">
              <p id={titleId} className="truncate text-sm font-semibold text-ink">
                {merchant?.widget.title ?? "Консьерж"}
              </p>
              <p className="truncate text-xs text-muted">{merchant?.name ?? merchantId}</p>
            </div>
            <Button
              variant="ghost"
              size="sm"
              className="min-h-11 min-w-11 p-0"
              aria-label="Закрыть чат"
              onClick={() => setOpen(false)}
            >
              <X aria-hidden="true" className="size-5" />
            </Button>
          </div>

          <div className="min-h-0 flex-1">
            {/* Падение одного блока не должно закрывать весь виджет (§4.1). */}
            <ErrorBoundary
              className="h-full"
              resetKey={open ? merchantId : ""}
              title="Чат не открылся"
              description="Попробуйте ещё раз — диалог сохранён."
            >
              {renderChat ? (
                renderChat(open)
              ) : (
                <div className="p-4 text-sm break-words text-secondary">
                  Чат консьержа ({merchantId}) · API:{" "}
                  <span className="font-mono text-xs break-all">{apiBaseUrl}</span>
                </div>
              )}
            </ErrorBoundary>
          </div>
        </dialog>
      ) : null}

      <Button
        ref={launcherRef}
        size="lg"
        // `mb` учитывает safe-area: иначе круглая кнопка на телефоне
        // попадает под системный жест «домой».
        className="m-4 mb-[calc(1rem+env(safe-area-inset-bottom))] size-14 rounded-pill p-0 shadow-overlay"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-label={open ? "Свернуть чат" : (merchant?.widget.title ?? "Открыть чат с консьержем")}
        onClick={() => setOpen((value) => !value)}
      >
        {open ? (
          <X aria-hidden="true" className="size-6" />
        ) : (
          <MessageCircle aria-hidden="true" className="size-6" />
        )}
      </Button>
    </div>
  );
}
