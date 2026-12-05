import { describe, expect, test } from "bun:test";
import {
  AA_MIN_CONTRAST,
  LUMINANCE_CANVAS_DARK,
  LUMINANCE_CANVAS_LIGHT,
  LUMINANCE_ON_BRAND_DARK,
  LUMINANCE_ON_BRAND_LIGHT,
  ON_BRAND_DARK_VAR,
  ON_BRAND_LIGHT_VAR,
  contrastRatio,
  relativeLuminance,
  resolveBrandTheme,
  resolveWidgetTheme,
  type BrandTheme,
  type WidgetSettings,
} from "@/entities/merchant";
import {
  applyBrandTheme,
  BRAND_HOVER_TOKEN,
  BRAND_SOFT_TOKEN,
  BRAND_TOKEN,
  ON_BRAND_TOKEN,
} from "@/app/providers/theme-provider";
import {
  colorOf,
  contrastOf,
  formatRatio,
  luminance,
  luminanceOf,
  loadPalettes,
  resolveToken,
} from "./contrast";
/**
 * Цвет бренда приходит из конфига продавца — это данные, а не дизайн-решение.
 * Значит, именно он чаще всего ломает AA. Здесь проверяем, что пара
 * «бренд + текст на бренде» либо проходит 4.5:1, либо цвет отклоняется.
 * С §1.20 то же требование распространяется и на производные цвета:
 * `brand-hover` (текст на нём в состоянии наведения) и `brand-soft`.
 */
const ACCEPTED = [
  "#ffdd2d", // ярко-жёлтый бренд → чернила #333333
  "#ffffff", // белый бренд → тёмный текст
  "#000000", // чёрный бренд → светлый текст
  "#ffeb3b", // светло-жёлтый → тёмный текст
  "#0a1f44", // тёмно-синий → светлый текст
  "#2e7d32", // тёмно-зелёный → светлый текст
];

const REJECTED = ["#7a7a7a", "#787878"];

const SCHEMES = ["light", "dark"] as const;

/** Палитра темы с подставленными токенами продавца. */
function brandPalette(color: string, scheme: (typeof SCHEMES)[number]) {
  const theme = themeOrThrow(color);
  const palette = new Map(loadPalettes()[scheme]);
  palette.set("--k-color-brand", theme.brand);
  palette.set("--k-color-brand-hover", theme.brandHover);
  palette.set("--k-color-brand-soft", theme.brandSoft);
  palette.set("--k-color-on-brand", theme.onBrand);
  return palette;
}

function themeOrThrow(color: string): BrandTheme {
  const theme = resolveBrandTheme(color);
  if (!theme) throw new Error(`Бренд ${color} должен приниматься`);
  return theme;
}

describe("resolveBrandTheme", () => {
  test("константы яркости совпадают с реальными токенами палитры", () => {
    const { light, dark } = loadPalettes();
    expect(luminanceOf(light, "--k-palette-white")).toBeCloseTo(LUMINANCE_ON_BRAND_LIGHT, 6);
    expect(luminanceOf(light, "--k-palette-ink")).toBeCloseTo(LUMINANCE_ON_BRAND_DARK, 6);
    expect(luminanceOf(light, "--k-bg-canvas")).toBeCloseTo(LUMINANCE_CANVAS_LIGHT, 6);
    expect(luminanceOf(dark, "--k-bg-canvas")).toBeCloseTo(LUMINANCE_CANVAS_DARK, 6);
  });

  test("основной текст обеих тем — те яркости, на которые рассчитан тинт бренда", () => {
    const { light, dark } = loadPalettes();
    // Светлая тема: --k-text-primary полупрозрачный, на белом даёт чернила.
    expect(luminance(colorOf(light, "--k-text-primary"))).toBeCloseTo(LUMINANCE_ON_BRAND_DARK, 6);
    expect(luminance(colorOf(dark, "--k-text-primary"))).toBeCloseTo(LUMINANCE_ON_BRAND_LIGHT, 6);
  });

  for (const color of ACCEPTED) {
    test(`бренд ${color} проходит AA`, () => {
      const theme = themeOrThrow(color);
      expect(theme.brand).toBe(color);

      const { light } = loadPalettes();
      const onBrandToken =
        theme.onBrand === ON_BRAND_DARK_VAR ? "--k-palette-ink" : "--k-palette-white";
      const ratio = contrastRatio(relativeLuminance(color), luminanceOf(light, onBrandToken));

      expect(ratio, `${color} на ${theme.onBrand}: ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(
        AA_MIN_CONTRAST,
      );
    });

    test(`бренд ${color}: on-brand на brand-hover проходит AA`, () => {
      const theme = themeOrThrow(color);
      expect(theme.brandHover).not.toBe(theme.brand);

      for (const scheme of SCHEMES) {
        const ratio = contrastOf(
          brandPalette(color, scheme),
          "--k-color-on-brand",
          "--k-color-brand-hover",
        );
        expect(
          ratio,
          `${scheme}: ${theme.onBrand} на ${theme.brandHover} — ${formatRatio(ratio)}`,
        ).toBeGreaterThanOrEqual(AA_MIN_CONTRAST);
      }
    });

    test(`бренд ${color}: brand-soft не съедает контраст основного текста`, () => {
      for (const scheme of SCHEMES) {
        const ratio = contrastOf(
          brandPalette(color, scheme),
          "--k-text-primary",
          "--k-color-brand-soft",
        );
        expect(ratio, `${scheme} · brand-soft: ${formatRatio(ratio)}`).toBeGreaterThanOrEqual(
          AA_MIN_CONTRAST,
        );
      }
    });
  }

  for (const color of REJECTED) {
    test(`бренд ${color} отклоняется — AA недостижим`, () => {
      expect(resolveBrandTheme(color)).toBeNull();
    });
  }

  test("невалидный HEX не принимается", () => {
    expect(resolveBrandTheme("green")).toBeNull();
    expect(resolveBrandTheme("#fff")).toBeNull();
    expect(resolveBrandTheme("")).toBeNull();
    expect(resolveBrandTheme(null)).toBeNull();
  });

  test("светлый бренд получает чернила, тёмный — белый текст", () => {
    expect(resolveBrandTheme("#ffdd2d")?.onBrand).toBe(ON_BRAND_DARK_VAR);
    expect(resolveBrandTheme("#ffeb3b")?.onBrand).toBe(ON_BRAND_DARK_VAR);
    expect(resolveBrandTheme("#0a1f44")?.onBrand).toBe(ON_BRAND_LIGHT_VAR);
  });

  test("дефолтный жёлтый сохраняет привычный вид: затемнение и тинт 30 %", () => {
    const theme = themeOrThrow("#ffdd2d");
    // Тинт совпадает с `--k-palette-yellow-pale` (30 % непрозрачности).
    expect(theme.brandSoft.endsWith("4d")).toBe(true);
    expect(resolveToken(loadPalettes().light, "--k-palette-yellow-pale")).toBe("#ffdd2d4d");
  });

  test("resolveWidgetTheme не пропускает неконтрастный цвет продавца", () => {
    const settings: WidgetSettings = {
      title: "Консьерж",
      greeting: "Здравствуйте!",
      primary_color: "#7a7a7a",
      position: "right",
      quick_replies: [],
    };

    expect(resolveWidgetTheme(settings).primaryColor).toBeNull();
    expect(resolveToken(loadPalettes().light, "--k-color-brand")).toMatch(/^#[0-9a-fA-F]{6}$/);
  });
});

describe("applyBrandTheme", () => {
  test("валидный цвет ставит все четыре токена бренда", () => {
    const host = document.createElement("div");
    applyBrandTheme(host, "#ffdd2d");

    const theme = themeOrThrow("#ffdd2d");
    expect(host.style.getPropertyValue(BRAND_TOKEN)).toBe(theme.brand);
    expect(host.style.getPropertyValue(BRAND_HOVER_TOKEN)).toBe(theme.brandHover);
    expect(host.style.getPropertyValue(BRAND_SOFT_TOKEN)).toBe(theme.brandSoft);
    expect(host.style.getPropertyValue(ON_BRAND_TOKEN)).toBe(ON_BRAND_DARK_VAR);
  });

  test("тёмный бренд больше не получает жёлтый hover", () => {
    const host = document.createElement("div");
    applyBrandTheme(host, "#0a1f44");

    expect(host.style.getPropertyValue(ON_BRAND_TOKEN)).toBe(ON_BRAND_LIGHT_VAR);
    expect(host.style.getPropertyValue(BRAND_HOVER_TOKEN)).not.toBe(
      resolveToken(loadPalettes().light, "--k-palette-yellow-hover"),
    );
  });

  test("неконтрастный цвет откатывает тему к дефолтным токенам", () => {
    const host = document.createElement("div");
    applyBrandTheme(host, "#ffdd2d");
    applyBrandTheme(host, "#7a7a7a");

    expect(host.style.getPropertyValue(BRAND_TOKEN)).toBe("");
    expect(host.style.getPropertyValue(BRAND_HOVER_TOKEN)).toBe("");
    expect(host.style.getPropertyValue(BRAND_SOFT_TOKEN)).toBe("");
    expect(host.style.getPropertyValue(ON_BRAND_TOKEN)).toBe("");
  });
});
