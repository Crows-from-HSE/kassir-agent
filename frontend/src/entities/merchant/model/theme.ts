import type { WidgetPosition, WidgetSettings } from "./types";

/**
 * Валидация бренд-цвета из конфига продавца.
 * Цвет — данные, а не код: он приходит из API и подставляется в CSS-переменную.
 * В исходниках фронта HEX не появляется (см. ARCHITECTURE.md §4).
 */
export const BRAND_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;

export const isBrandColor = (value: string): boolean => BRAND_COLOR_PATTERN.test(value);

export const DEFAULT_BRAND_VAR = "var(--k-color-brand)";

/* Токены Т-Банка, между которыми выбираем цвет текста на бренде:
   белый и чернила --tui-text-primary-on-accent-1. */
export const ON_BRAND_LIGHT_VAR = "var(--k-tbank-white)";
export const ON_BRAND_DARK_VAR = "var(--k-tbank-ink)";

/** WCAG 2.0 AA, критерий 1.4.3 — обычный текст. */
export const AA_MIN_CONTRAST = 4.5;

/* Относительные яркости токенов ON_BRAND_*. Совпадение с tokens.css
   проверяется тестом tests/a11y/brand-theme.test.ts: если палитра
   изменится, тест упадёт и заставит обновить константы. */
export const LUMINANCE_ON_BRAND_LIGHT = 1;
export const LUMINANCE_ON_BRAND_DARK = 0.033105;

/** sRGB-канал 0…255 → линейное значение по WCAG 2.0. */
function channelToLinear(channel: number): number {
  const value = channel / 255;
  return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

/** Относительная яркость цвета по WCAG 2.0. Ожидает валидный `#rrggbb`. */
export function relativeLuminance(hex: string): number {
  const source = hex.replace("#", "");
  const red = Number.parseInt(source.slice(0, 2), 16);
  const green = Number.parseInt(source.slice(2, 4), 16);
  const blue = Number.parseInt(source.slice(4, 6), 16);
  return (
    0.2126 * channelToLinear(red) + 0.7152 * channelToLinear(green) + 0.0722 * channelToLinear(blue)
  );
}

/** Коэффициент контраста по WCAG 2.0 (1…21). */
export function contrastRatio(firstLuminance: number, secondLuminance: number): number {
  const lighter = Math.max(firstLuminance, secondLuminance);
  const darker = Math.min(firstLuminance, secondLuminance);
  return (lighter + 0.05) / (darker + 0.05);
}

export interface BrandTheme {
  /** Цвет из конфига продавца (уже провалидирован). */
  readonly brand: string;
  /** Токен цвета текста/иконок на бренде, гарантирующий AA. */
  readonly onBrand: string;
}

/**
 * Подбирает пару «бренд + текст на бренде».
 *
 * Произвольный цвет продавца может не дать AA ни с белым, ни с чернилами
 * Т-Банка. Такой цвет отклоняем — виджет остаётся на жёлтом
 * бренде по умолчанию, а не показывает нечитаемый текст.
 */
export function resolveBrandTheme(color: string | null | undefined): BrandTheme | null {
  if (!color || !isBrandColor(color)) return null;

  const luminance = relativeLuminance(color);
  const withLight = contrastRatio(luminance, LUMINANCE_ON_BRAND_LIGHT);
  const withDark = contrastRatio(luminance, LUMINANCE_ON_BRAND_DARK);

  if (Math.max(withLight, withDark) < AA_MIN_CONTRAST) return null;

  return {
    brand: color,
    onBrand: withLight >= withDark ? ON_BRAND_LIGHT_VAR : ON_BRAND_DARK_VAR,
  };
}

export interface ResolvedWidgetTheme {
  title: string;
  greeting: string;
  primaryColor: string | null;
  position: WidgetPosition;
  quickReplies: string[];
}

export function resolveWidgetTheme(settings: WidgetSettings): ResolvedWidgetTheme {
  return {
    title: settings.title,
    greeting: settings.greeting,
    primaryColor: resolveBrandTheme(settings.primary_color)?.brand ?? null,
    position: settings.position,
    quickReplies: settings.quick_replies,
  };
}
