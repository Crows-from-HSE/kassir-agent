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

/* Цвета считаются каналами, а не HEX-строками: сырой HEX вне tokens.css
   запрещён (lint:tokens). Всё, что уходит в CSS, собирается в `#rrggbb`. */
interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

const CHANNEL_MAX = 255;
const BLACK_RGB: Rgb = { r: 0, g: 0, b: 0 };
const WHITE_RGB: Rgb = { r: CHANNEL_MAX, g: CHANNEL_MAX, b: CHANNEL_MAX };

/* Канвас обеих тем — те же значения, что `--k-bg-canvas` в tokens.css
   (белый в светлой, `--k-tbank-base-dark` в тёмной). Нужны, чтобы проверить
   полупрозрачный `brand-soft`-тинт на обоих фонах. Совпадение с токенами
   проверяет tests/a11y/brand-theme.test.ts. */
const LIGHT_CANVAS_RGB: Rgb = { r: 255, g: 255, b: 255 };
const DARK_CANVAS_RGB: Rgb = { r: 32, g: 32, b: 32 };

function hexToRgb(hex: string): Rgb {
  const source = hex.replace("#", "");
  return {
    r: Number.parseInt(source.slice(0, 2), 16),
    g: Number.parseInt(source.slice(2, 4), 16),
    b: Number.parseInt(source.slice(4, 6), 16),
  };
}

const toChannelHex = (channel: number): string =>
  Math.round(Math.min(CHANNEL_MAX, Math.max(0, channel)))
    .toString(16)
    .padStart(2, "0");

function rgbToHex(color: Rgb): string {
  return `#${toChannelHex(color.r)}${toChannelHex(color.g)}${toChannelHex(color.b)}`;
}

/** Смешивание в sRGB: `t = 0` → `from`, `t = 1` → `to`. */
function mixRgb(from: Rgb, to: Rgb, t: number): Rgb {
  return {
    r: from.r + (to.r - from.r) * t,
    g: from.g + (to.g - from.g) * t,
    b: from.b + (to.b - from.b) * t,
  };
}

/** Source-over композитинг полупрозрачного слоя на фон — как в браузере. */
function compositeRgb(top: Rgb, alpha: number, bottom: Rgb): Rgb {
  return mixRgb(bottom, top, alpha);
}

/** Яркость по WCAG 2.0 для каналов (без разбора строки). */
function luminanceOfRgb(color: Rgb): number {
  return (
    0.2126 * channelToLinear(color.r) +
    0.7152 * channelToLinear(color.g) +
    0.0722 * channelToLinear(color.b)
  );
}

/** Относительная яркость цвета по WCAG 2.0. Ожидает валидный `#rrggbb`. */
export function relativeLuminance(hex: string): number {
  return luminanceOfRgb(hexToRgb(hex));
}

/** Коэффициент контраста по WCAG 2.0 (1…21). */
export function contrastRatio(firstLuminance: number, secondLuminance: number): number {
  const lighter = Math.max(firstLuminance, secondLuminance);
  const darker = Math.min(firstLuminance, secondLuminance);
  return (lighter + 0.05) / (darker + 0.05);
}

/**
 * Шаг производных цветов бренда: 8 % — состояние наведения заметно глазу,
 * но остаётся тем же брендом (у Т-Банка палитра отличается именно на столько).
 */
const DERIVATION_STEP = 0.08;
const MAX_DERIVATION_STEPS = 12;

/**
 * `brand-hover`: сначала привычное затемнение на 8 %.
 * Если затемнение роняет контраст текста ниже AA (светлый бренд + тёмный текст),
 * уходим в сторону ОТ цвета текста — тогда контраст только растёт и пара
 * гарантированно проходит.
 */
function deriveBrandHover(brand: string, onBrandLuminance: number): string | null {
  const brandRgb = hexToRgb(brand);

  for (const towards of [BLACK_RGB, WHITE_RGB]) {
    for (let step = 1; step <= MAX_DERIVATION_STEPS; step += 1) {
      const candidate = rgbToHex(mixRgb(brandRgb, towards, step * DERIVATION_STEP));
      // Чёрный темнить некуда — состояние наведения должно быть заметно.
      if (candidate === brand) continue;
      const ratio = contrastRatio(relativeLuminance(candidate), onBrandLuminance);
      if (ratio >= AA_MIN_CONTRAST) return candidate;
    }
  }

  return null;
}

/* Тинт бренда для мягких поверхностей (`bg-brand-soft`): доля цвета в фоне.
   0.30 совпадает с текущим `--k-tbank-yellow-pale`, поэтому дефолтный жёлтый
   бренд выглядит как раньше. Если тинт съедает контраст основного текста
   хотя бы в одной теме — доля уменьшается: поверхность приближается канвасу,
   а контраст — к гарантированно проходной паре «текст / канвас». */
const SOFT_ALPHA_START = 0.3;
const SOFT_ALPHA_MIN = 0.06;
const SOFT_ALPHA_STEP = 0.04;

/**
 * Пары «фон / основной текст» обеих тем. В светлой теме `--k-text-primary`
 * полупрозрачный и на белом даёт яркость чернил, в тёмной — чистый белый.
 */
const THEME_TEXT_GUARDS: readonly { canvas: Rgb; textLuminance: number }[] = [
  { canvas: LIGHT_CANVAS_RGB, textLuminance: LUMINANCE_ON_BRAND_DARK },
  { canvas: DARK_CANVAS_RGB, textLuminance: LUMINANCE_ON_BRAND_LIGHT },
];

function deriveBrandSoft(brand: string): string | null {
  const brandRgb = hexToRgb(brand);

  for (let alpha = SOFT_ALPHA_START; alpha >= SOFT_ALPHA_MIN - 1e-9; alpha -= SOFT_ALPHA_STEP) {
    const passes = THEME_TEXT_GUARDS.every(({ canvas, textLuminance }) => {
      const surface = compositeRgb(brandRgb, alpha, canvas);
      return contrastRatio(luminanceOfRgb(surface), textLuminance) >= AA_MIN_CONTRAST;
    });

    if (passes) {
      const alphaHex = Math.round(alpha * CHANNEL_MAX)
        .toString(16)
        .padStart(2, "0");
      return `${brand}${alphaHex}`;
    }
  }

  return null;
}

/** Яркость светлого канваса (совпадает с `--k-bg-canvas` светлой темы). */
export const LUMINANCE_CANVAS_LIGHT = luminanceOfRgb(LIGHT_CANVAS_RGB);
/** Яркость тёмного канваса (совпадает с `--k-bg-canvas` тёмной темы). */
export const LUMINANCE_CANVAS_DARK = luminanceOfRgb(DARK_CANVAS_RGB);

export interface BrandTheme {
  /** Цвет из конфига продавца (уже провалидирован). */
  readonly brand: string;
  /** Наведение: тот же бренд, но с гарантированным AA для `onBrand` (§1.20). */
  readonly brandHover: string;
  /** Мягкая поверхность: полупрозрачный тинт бренда (`#rrggbbaa`). */
  readonly brandSoft: string;
  /** Токен цвета текста/иконок на бренде, гарантирующий AA. */
  readonly onBrand: string;
}

/**
 * Подбирает пару «бренд + текст на бренде» и производные от неё цвета.
 *
 * Произвольный цвет продавца может не дать AA ни с белым, ни с чернилами
 * Т-Банка — или из него не получается контрастное состояние наведения.
 * Такой цвет отклоняем целиком: виджет остаётся на жёлтом бренде
 * по умолчанию, а не показывает нечитаемый текст (в т.ч. в `:hover`).
 */
export function resolveBrandTheme(color: string | null | undefined): BrandTheme | null {
  if (!color || !isBrandColor(color)) return null;

  const luminance = relativeLuminance(color);
  const withLight = contrastRatio(luminance, LUMINANCE_ON_BRAND_LIGHT);
  const withDark = contrastRatio(luminance, LUMINANCE_ON_BRAND_DARK);

  if (Math.max(withLight, withDark) < AA_MIN_CONTRAST) return null;

  const lightText = withLight >= withDark;
  const onBrandLuminance = lightText ? LUMINANCE_ON_BRAND_LIGHT : LUMINANCE_ON_BRAND_DARK;
  const brandHover = deriveBrandHover(color, onBrandLuminance);
  const brandSoft = deriveBrandSoft(color);

  // Производные обязаны проходить AA не хуже основного цвета — иначе откат.
  if (!brandHover || !brandSoft) return null;

  return {
    brand: color,
    brandHover,
    brandSoft,
    onBrand: lightText ? ON_BRAND_LIGHT_VAR : ON_BRAND_DARK_VAR,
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
