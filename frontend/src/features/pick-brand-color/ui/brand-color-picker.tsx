import { useId, useState } from "react";
import { applyBrandTheme, resolveBrandTheme } from "@/entities/merchant";
import { StatusBadge } from "@/shared/ui";

/**
 * Бренд-цвет продавца в песочнице: тот же код, что применяет виджет.
 * Неконтрастный цвет не применяется — показываем причину (WCAG AA).
 */
/* Последний фолбэк, если computed value токена недоступен:
   <input type="color"> принимает только литерал. */
const FALLBACK_BRAND_COLOR =
  // @color-token-exception: input[type=color] требует литерал, значение = --k-color-brand
  "#ffdd2d";

function readBrandColor(): string {
  const fromToken = getComputedStyle(document.documentElement)
    .getPropertyValue("--k-color-brand")
    .trim();

  return /^#[0-9a-fA-F]{6}$/.test(fromToken) ? fromToken.toLowerCase() : FALLBACK_BRAND_COLOR;
}

export function BrandColorPicker() {
  const id = useId();
  const [color, setColor] = useState(readBrandColor);
  const [applied, setApplied] = useState<string | null>(null);

  const theme = resolveBrandTheme(color);

  const apply = (): void => {
    applyBrandTheme(document.documentElement, color);
    setApplied(theme ? color : null);
  };

  const reset = (): void => {
    applyBrandTheme(document.documentElement, null);
    setApplied(null);
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={id} className="text-sm text-secondary">
          Цвет бренда
        </label>
        <input
          id={id}
          type="color"
          value={color}
          onChange={(event) => setColor(event.target.value)}
          className="h-8 w-12 cursor-pointer rounded-md border border-line bg-surface"
        />
        <span className="font-mono text-xs text-muted">{color}</span>
        <StatusBadge tone={theme ? "success" : "danger"}>
          {theme ? "AA пройден" : "AA не пройден — не применим"}
        </StatusBadge>
      </div>

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={apply}
          className="rounded-pill bg-brand px-3 py-1.5 text-sm font-medium text-on-brand"
        >
          Применить
        </button>
        <button
          type="button"
          onClick={reset}
          className="rounded-pill bg-surface-muted px-3 py-1.5 text-sm text-ink"
        >
          Сбросить
        </button>
        {applied ? (
          <span className="self-center text-xs text-muted">применён {applied}</span>
        ) : null}
      </div>
    </div>
  );
}
