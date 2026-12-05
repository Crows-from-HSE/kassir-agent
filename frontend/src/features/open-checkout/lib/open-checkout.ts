export type CheckoutOpener = (url: string) => void;

const SAFE_PROTOCOLS = new Set(["http:", "https:"]);

/**
 * Платёжная ссылка приходит от бэкенда (по сути — от ЮKassa), но фронт
 * всё равно проверяет схему: `javascript:` в URL — это XSS.
 */
export function isSafeCheckoutUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return SAFE_PROTOCOLS.has(parsed.protocol);
  } catch {
    return false;
  }
}

const defaultOpener: CheckoutOpener = (url) => {
  window.open(url, "_blank", "noopener,noreferrer");
};

export interface OpenCheckoutOptions {
  readonly opener?: CheckoutOpener;
}

export function openCheckout(url: string, options: OpenCheckoutOptions = {}): boolean {
  if (!isSafeCheckoutUrl(url)) return false;
  (options.opener ?? defaultOpener)(url);
  return true;
}
