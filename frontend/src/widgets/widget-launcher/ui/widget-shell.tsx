import { MessageCircle, X } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { applyBrandTheme, useMerchantQuery } from "@/entities/merchant";
import { cn } from "@/shared/lib";
import { Button } from "@/shared/ui";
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
 * Оболочка виджета: кнопка в углу, панель чата в Shadow DOM, тема продавца.
 * На узких экранах открывается во весь экран.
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
  const merchantQuery = useMerchantQuery(merchantId);
  const merchant = merchantQuery.data;

  useEffect(() => {
    if (!themeTarget) return;
    applyBrandTheme(themeTarget, merchant?.widget.primary_color ?? null);
  }, [themeTarget, merchant?.widget.primary_color]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);

  return (
    <div className={cn("flex flex-col", position === "left" ? "items-start" : "items-end")}>
      {open ? (
        <section
          aria-label={merchant?.widget.title ?? "Чат с консьержем"}
          className={cn(
            "fixed inset-0 z-overlay flex flex-col bg-canvas p-0",
            "sm:static sm:mb-3 sm:h-[34rem] sm:w-96 sm:rounded-card sm:shadow-overlay",
          )}
        >
          <div className="flex items-center justify-between gap-2 border-b border-line bg-surface px-4 py-2.5 sm:hidden">
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold text-ink">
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
            {renderChat ? (
              renderChat(open)
            ) : (
              <div className="p-4 text-sm text-secondary">
                Чат консьержа ({merchantId}) · API:{" "}
                <span className="font-mono text-xs">{apiBaseUrl}</span>
              </div>
            )}
          </div>
        </section>
      ) : null}

      <Button
        size="lg"
        className="m-4 size-14 rounded-pill p-0 shadow-overlay"
        aria-expanded={open}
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
