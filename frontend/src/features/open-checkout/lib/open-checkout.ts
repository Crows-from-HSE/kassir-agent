import { isSafeHttpUrl } from "@/shared/lib";

export type CheckoutOpener = (url: string) => boolean | void;

/**
 * Платёжная ссылка приходит от бэкенда (по сути — от ЮKassa), но фронт
 * всё равно проверяет схему: `javascript:` в URL — это XSS.
 */
export const isSafeCheckoutUrl = isSafeHttpUrl;

const defaultOpener: CheckoutOpener = (url) => {
  try {
    // `noopener` в feature-string заставляет `window.open` вернуть `null`
    // навсегда, поэтому отличить «вкладка открыта» от «заблокирована» нельзя.
    // Открываем без него и сразу отвязываем opener вручную.
    const opened = window.open(url, "_blank");
    if (!opened) return false;
    try {
      opened.opener = null;
    } catch {
      // Кросс-оригин окно может запретить запись — вкладка всё равно открыта.
    }
    return true;
  } catch {
    return false;
  }
};

export interface OpenCheckoutOptions {
  readonly opener?: CheckoutOpener;
}

/**
 * @returns `true`, только если вкладка действительно открыта.
 * `false` — небезопасный URL или попап-блокировщик: UI обязан показать
 * кликабельную ссылку-фолбэк, иначе «Оплатить» выглядит как мёртвая кнопка.
 */
export function openCheckout(url: string, options: OpenCheckoutOptions = {}): boolean {
  if (!isSafeHttpUrl(url)) return false;
  return (options.opener ?? defaultOpener)(url) !== false;
}
