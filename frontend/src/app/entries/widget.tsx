import { AgentChat } from "@/widgets/agent-chat";
import { mountWidget } from "@/widgets/widget-launcher";

/**
 * Точка входа виджета. Продавец вставляет одну строку:
 *
 * <script src="https://<host>/widget.js" data-merchant="park-hotel" async></script>
 *
 * `data-api` — опционально: если API живёт на другом домене.
 * `data-position` — `left` | `right`.
 */
const script = document.currentScript as HTMLScriptElement | null;

function resolveApiBaseUrl(element: HTMLScriptElement | null): string {
  const fromAttribute = element?.dataset.api?.trim();
  if (fromAttribute) return fromAttribute.replace(/\/+$/, "");

  const src = element?.src;
  if (src) {
    try {
      const origin = new URL(src).origin;
      return origin === window.location.origin ? `${origin}/api` : `${origin}/api/v1`;
    } catch {
      // Некорректный src не должен ломать страницу продавца.
    }
  }
  return `${window.location.origin}/api`;
}

const merchantId = script?.dataset.merchant?.trim();

if (!merchantId) {
  console.warn("[kassir] виджет не запущен: не указан data-merchant");
} else {
  const position = script?.dataset.position === "left" ? "left" : "right";
  mountWidget({
    merchantId,
    apiBaseUrl: resolveApiBaseUrl(script),
    position,
    renderChat: (open) => (
      <AgentChat
        merchantId={merchantId}
        pageUrl={window.location.href}
        pollEnabled={open}
        height="full"
        className="rounded-none border-0 sm:rounded-card sm:border"
      />
    ),
  });
}
