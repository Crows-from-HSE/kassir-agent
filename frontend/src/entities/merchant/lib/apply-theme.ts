import { resolveBrandTheme } from "../model/theme";

/** CSS-переменные, которые разрешено переопределять из данных продавца. */
export const BRAND_TOKEN = "--k-color-brand";
export const BRAND_HOVER_TOKEN = "--k-color-brand-hover";
export const BRAND_SOFT_TOKEN = "--k-color-brand-soft";
export const ON_BRAND_TOKEN = "--k-color-on-brand";

/**
 * Порядок важен для отката: снимаем ровно то, что могли поставить,
 * иначе на элементе остаётся «полубренд» — синяя кнопка с жёлтым ховером (§1.20).
 */
export const BRAND_TOKENS: readonly string[] = [
  BRAND_TOKEN,
  BRAND_HOVER_TOKEN,
  BRAND_SOFT_TOKEN,
  ON_BRAND_TOKEN,
];

/**
 * Единственная точка инъекции цвета бренда. Значение приходит из API,
 * проверяется на WCAG AA (текст на бренде ≥ 4.5:1) и ставится как CSS-переменная.
 *
 * Пересчитываются ВСЕ четыре токена: `brand-hover` и `brand-soft` тоже
 * производные от `primary_color`, поэтому светлый ховер по умолчанию на тёмном бренде
 * продавца больше не даёт белый текст на жёлтом (§1.20).
 *
 * Невалидный или неконтрастный цвет — откат к дефолтным токенам проекта:
 * лучше фирменный жёлтый по умолчанию, чем нечитаемая кнопка.
 */
export function applyBrandTheme(target: HTMLElement, color: string | null): void {
  const theme = resolveBrandTheme(color);

  if (!theme) {
    for (const token of BRAND_TOKENS) target.style.removeProperty(token);
    return;
  }

  target.style.setProperty(BRAND_TOKEN, theme.brand);
  target.style.setProperty(BRAND_HOVER_TOKEN, theme.brandHover);
  target.style.setProperty(BRAND_SOFT_TOKEN, theme.brandSoft);
  target.style.setProperty(ON_BRAND_TOKEN, theme.onBrand);
}
