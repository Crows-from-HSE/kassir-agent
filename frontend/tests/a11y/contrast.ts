import { readFileSync } from "node:fs";
import { join } from "node:path";
import { contrastRatio } from "@/entities/merchant";

/**
 * Читает реальные значения токенов из единственного источника правды —
 * `src/shared/ui/styles/tokens.css` — и считает контраст по WCAG 2.0.
 *
 * Палитра Т-Банка использует полупрозрачные цвета (#RRGGBBAA), поэтому
 * перед расчётом фон и текст композитятся на базовую поверхность — как это
 * делает браузер.
 *
 * Тесты не дублируют палитру: если кто-то поменяет цвет в токенах,
 * проверка AA сразу это поймает.
 */
const TOKENS_PATH = join(import.meta.dir, "../../src/shared/ui/styles/tokens.css");

export type Palette = ReadonlyMap<string, string>;

export interface Rgba {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
}

/** Светлая палитра — первый блок `:root, :host`, тёмная — блок в media. */
export function loadPalettes(): { light: Palette; dark: Palette } {
  const css = readFileSync(TOKENS_PATH, "utf8");
  const blocks = [...css.matchAll(/:root,\s*\n?\s*:host\s*\{([^}]*)\}/g)].map(
    (match) => match[1] ?? "",
  );

  const light = parseDeclarations(blocks[0] ?? "");
  const dark = new Map(light);

  for (const declaration of parseDeclarations(blocks[1] ?? "")) {
    dark.set(declaration[0], declaration[1]);
  }

  return { light, dark };
}

function parseDeclarations(block: string): Map<string, string> {
  const result = new Map<string, string>();
  for (const match of block.matchAll(/(--k-[a-z0-9-]+)\s*:\s*([^;]+);/g)) {
    const name = match[1];
    const value = match[2];
    if (!name || !value) continue;
    result.set(name, value.trim());
  }
  return result;
}

/** Разворачивает `var(--k-…)` до литерала; палитра плоская, циклов нет. */
export function resolveToken(palette: Palette, token: string, depth = 0): string {
  if (depth > 16) throw new Error(`Цикл в токенах: ${token}`);

  const value = palette.get(token);
  if (value === undefined) throw new Error(`Токен не объявлен: ${token}`);

  const reference = /^var\((--k-[a-z0-9-]+)\)$/.exec(value);
  if (reference?.[1]) return resolveToken(palette, reference[1], depth + 1);

  if (!/^#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?$/.test(value)) {
    throw new Error(`Токен ${token} не сводится к HEX: ${value}`);
  }
  return value;
}

export function parseColor(hex: string): Rgba {
  const source = hex.replace("#", "");
  return {
    r: Number.parseInt(source.slice(0, 2), 16),
    g: Number.parseInt(source.slice(2, 4), 16),
    b: Number.parseInt(source.slice(4, 6), 16),
    a: source.length === 8 ? Number.parseInt(source.slice(6, 8), 16) / 255 : 1,
  };
}

/** Композитинг `top` поверх `bottom` (source-over). */
export function composite(top: Rgba, bottom: Rgba): Rgba {
  const alpha = top.a + bottom.a * (1 - top.a);
  const mix = (t: number, b: number): number =>
    (t * top.a + b * bottom.a * (1 - top.a)) / (alpha || 1);

  return { r: mix(top.r, bottom.r), g: mix(top.g, bottom.g), b: mix(top.b, bottom.b), a: alpha };
}

function channelToLinear(channel: number): number {
  const value = channel / 255;
  return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

export function luminance(color: Rgba): number {
  return (
    0.2126 * channelToLinear(color.r) +
    0.7152 * channelToLinear(color.g) +
    0.0722 * channelToLinear(color.b)
  );
}

/** Цвет токена, скомпозитенный на базовую поверхность. */
function flatten(palette: Palette, token: string, base: Rgba): Rgba {
  return composite(parseColor(resolveToken(palette, token)), base);
}

export function colorOf(palette: Palette, token: string): Rgba {
  return flatten(palette, token, { r: 255, g: 255, b: 255, a: 1 });
}

export function luminanceOf(palette: Palette, token: string): number {
  return luminance(flatten(palette, token, parseColor(resolveToken(palette, "--k-bg-canvas"))));
}

/** Контраст пары токенов «текст / фон» с учётом прозрачности. */
export function contrastOf(palette: Palette, fg: string, bg: string): number {
  const canvas = parseColor(resolveToken(palette, "--k-bg-canvas"));
  const background = flatten(palette, bg, canvas);
  const foreground = composite(parseColor(resolveToken(palette, fg)), background);
  return contrastRatio(luminance(foreground), luminance(background));
}

export const formatRatio = (ratio: number): string => `${ratio.toFixed(2)}:1`;
