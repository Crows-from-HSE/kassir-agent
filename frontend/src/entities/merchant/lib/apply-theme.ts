import { resolveBrandTheme } from "../model/theme";

/** CSS-переменные, которые разрешено переопределять из данных продавца. */
export const BRAND_TOKEN = "--k-color-brand";
export const ON_BRAND_TOKEN = "--k-color-on-brand";

/**
 * Единственная точка инъекции цвета бренда. Значение приходит из API,
 * проверяется на WCAG AA (текст на бренде ≥ 4.5:1) и ставится как CSS-переменная.
 *
 * Невалидный или неконтрастный цвет — откат к дефолтным токенам Т-Банка:
 * лучше фирменный жёлтый по умолчанию, чем нечитаемая кнопка.
 */
export function applyBrandTheme(target: HTMLElement, color: string | null): void {
  const theme = resolveBrandTheme(color);

  if (!theme) {
    target.style.removeProperty(BRAND_TOKEN);
    target.style.removeProperty(ON_BRAND_TOKEN);
    return;
  }

  target.style.setProperty(BRAND_TOKEN, theme.brand);
  target.style.setProperty(ON_BRAND_TOKEN, theme.onBrand);
}
