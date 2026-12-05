/**
 * Allowlist для ссылок, которые приходят из API (`payment_url`, `public_url`,
 * `image_url`). Браузер сам не даёт выполнить `javascript:` из `<a href>`,
 * но React-атрибуты и `window.open` — последняя линия обороны, а не первая:
 * ссылка может уйти в `share`, в буфер обмена или в новую вкладку.
 */
const SAFE_PROTOCOLS = new Set(["http:", "https:"]);

/** Безопасный `href`: только `http:`/`https:` или относительный путь `/...`. */
export function isSafeHttpUrl(url: string | null | undefined): boolean {
  if (typeof url !== "string") return false;

  const value = url.trim();
  if (!value) return false;

  // Протокол-относительный `//evil.example` — это внешний хост, не наш путь.
  if (value.startsWith("//")) return false;

  // Относительные адреса (`/payment/return`, `/s/token`) безопасны по определению.
  if (value.startsWith("/")) return true;

  try {
    return SAFE_PROTOCOLS.has(new URL(value).protocol);
  } catch {
    return false;
  }
}

/**
 * Нормализованный `href` для рендера или `null`, если ссылку показывать нельзя.
 * `null` заставляет вызывающий код явно выбрать фолбэк, а не отрендерить мусор.
 */
export function safeHref(url: string | null | undefined): string | null {
  if (!isSafeHttpUrl(url) || typeof url !== "string") return null;
  return url.trim();
}
