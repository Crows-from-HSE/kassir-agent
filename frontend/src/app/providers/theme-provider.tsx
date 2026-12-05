import type { ReactNode } from "react";
import {
  applyBrandTheme,
  BRAND_HOVER_TOKEN,
  BRAND_SOFT_TOKEN,
  BRAND_TOKEN,
  BRAND_TOKENS,
  ON_BRAND_TOKEN,
} from "@/entities/merchant";

export {
  applyBrandTheme,
  BRAND_HOVER_TOKEN,
  BRAND_SOFT_TOKEN,
  BRAND_TOKEN,
  BRAND_TOKENS,
  ON_BRAND_TOKEN,
};

export interface ThemeProviderProps {
  /** Носитель темы: document.documentElement для сайта, host виджета для Shadow DOM. */
  target?: HTMLElement;
  brandColor?: string | null;
  children: ReactNode;
}

/**
 * Тема применяется к переданному элементу. Провайдер намеренно не хранит
 * состояние: источник правды — настройки продавца из API.
 */
export function ThemeProvider({ target, brandColor, children }: ThemeProviderProps) {
  if (target) applyBrandTheme(target, brandColor ?? null);
  return <>{children}</>;
}
