import { describe, expect, test } from "bun:test";
import {
  AA_MIN_CONTRAST,
  LUMINANCE_ON_BRAND_DARK,
  LUMINANCE_ON_BRAND_LIGHT,
  ON_BRAND_DARK_VAR,
  ON_BRAND_LIGHT_VAR,
  contrastRatio,
  relativeLuminance,
  resolveBrandTheme,
  resolveWidgetTheme,
} from "@/entities/merchant";
import type { WidgetSettings } from "@/entities/merchant";
import { applyBrandTheme, BRAND_TOKEN, ON_BRAND_TOKEN } from "@/app/providers/theme-provider";
import { luminanceOf, loadPalettes, resolveToken } from "./contrast";

/**
 * Цвет бренда приходит из конфига продавца — это данные, а не дизайн-решение.
 * Значит, именно он чаще всего ломает AA. Здесь проверяем, что пара
 * «бренд + текст на бренде» либо проходит 4.5:1, либо цвет отклоняется.
 */
const ACCEPTED = [
  "#ffdd2d", // жёлтый Т-Банка → чернила #333333
  "#ffffff", // белый бренд → тёмный текст
  "#000000", // чёрный бренд → светлый текст
  "#ffeb3b", // светло-жёлтый → тёмный текст
  "#0a1f44", // тёмно-синий → светлый текст
  "#2e7d32", // тёмно-зелёный → светлый текст
];

const REJECTED = ["#7a7a7a", "#787878"];

describe("resolveBrandTheme", () => {
  test("константы яркости совпадают с реальными токенами Т-Банка", () => {
    const { light } = loadPalettes();
    expect(luminanceOf(light, "--k-tbank-white")).toBeCloseTo(LUMINANCE_ON_BRAND_LIGHT, 6);
    expect(luminanceOf(light, "--k-tbank-ink")).toBeCloseTo(LUMINANCE_ON_BRAND_DARK, 6);
  });

  for (const color of ACCEPTED) {
    test(`бренд ${color} проходит AA`, () => {
      const theme = resolveBrandTheme(color);
      expect(theme).not.toBeNull();
      expect(theme?.brand).toBe(color);

      const { light } = loadPalettes();
      const onBrandToken =
        theme?.onBrand === ON_BRAND_DARK_VAR ? "--k-tbank-ink" : "--k-tbank-white";
      const ratio = contrastRatio(relativeLuminance(color), luminanceOf(light, onBrandToken));

      expect(ratio, `${color} на ${theme?.onBrand}: ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(
        AA_MIN_CONTRAST,
      );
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
  test("валидный цвет ставит обе переменные", () => {
    const host = document.createElement("div");
    applyBrandTheme(host, "#ffdd2d");

    expect(host.style.getPropertyValue(BRAND_TOKEN)).toBe("#ffdd2d");
    expect(host.style.getPropertyValue(ON_BRAND_TOKEN)).toBe(ON_BRAND_DARK_VAR);
  });

  test("неконтрастный цвет откатывает тему к дефолтным токенам", () => {
    const host = document.createElement("div");
    applyBrandTheme(host, "#ffdd2d");
    applyBrandTheme(host, "#7a7a7a");

    expect(host.style.getPropertyValue(BRAND_TOKEN)).toBe("");
    expect(host.style.getPropertyValue(ON_BRAND_TOKEN)).toBe("");
  });
});
