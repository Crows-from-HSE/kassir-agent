import { describe, expect, test } from "bun:test";
import { AA_MIN_CONTRAST } from "@/entities/merchant";
import { contrastOf, formatRatio, loadPalettes, resolveToken } from "./contrast";

/**
 * WCAG 2.0, критерий 1.4.3 Contrast (Minimum), уровень AA:
 * обычный текст — не ниже 4.5:1.
 *
 * Проверяем не «примерно», а все семантические пары, которые реально
 * используются компонентами: текст на карточке, на канвасе, на приглушённой
 * поверхности, статусные бейджи, кнопки, пузыри чата, лаунчер виджета.
 */
interface ContrastPair {
  readonly label: string;
  readonly fg: string;
  readonly bg: string;
  readonly min?: number;
}

const TEXT_PAIRS: readonly ContrastPair[] = [
  // Текст поверх карточек и страниц
  { label: "основной текст / карточка", fg: "--k-text-primary", bg: "--k-bg-surface" },
  { label: "основной текст / фон страницы", fg: "--k-text-primary", bg: "--k-bg-canvas" },
  { label: "основной текст / muted surface", fg: "--k-text-primary", bg: "--k-bg-surface-muted" },
  { label: "вторичный текст / карточка", fg: "--k-text-secondary", bg: "--k-bg-surface" },
  { label: "вторичный текст / фон страницы", fg: "--k-text-secondary", bg: "--k-bg-canvas" },
  { label: "приглушённый текст / карточка", fg: "--k-text-muted", bg: "--k-bg-surface" },
  { label: "приглушённый текст / фон страницы", fg: "--k-text-muted", bg: "--k-bg-canvas" },
  { label: "приглушённый текст / muted surface", fg: "--k-text-muted", bg: "--k-bg-surface-muted" },
  { label: "ссылка / карточка", fg: "--k-text-link", bg: "--k-bg-surface" },
  { label: "ссылка / muted surface", fg: "--k-text-link", bg: "--k-bg-surface-muted" },
  { label: "ошибка / карточка", fg: "--k-text-danger", bg: "--k-bg-surface" },
  { label: "инверсный текст / inverse", fg: "--k-text-inverse", bg: "--k-bg-inverse" },

  // Статусы (пары фон+текст из токенов, а не подобранные в компоненте)
  { label: "бейдж success", fg: "--k-status-success-fg", bg: "--k-status-success-bg" },
  { label: "бейдж warning", fg: "--k-status-warning-fg", bg: "--k-status-warning-bg" },
  { label: "бейдж danger", fg: "--k-status-danger-fg", bg: "--k-status-danger-bg" },
  { label: "бейдж info", fg: "--k-status-info-fg", bg: "--k-status-info-bg" },
  { label: "бейдж neutral", fg: "--k-status-neutral-fg", bg: "--k-status-neutral-bg" },

  // Кнопки
  { label: "primary button", fg: "--k-button-primary-fg", bg: "--k-button-primary-bg" },
  { label: "primary button hover", fg: "--k-button-primary-fg", bg: "--k-button-primary-bg-hover" },
  { label: "secondary button", fg: "--k-button-secondary-fg", bg: "--k-button-secondary-bg" },

  // Чат и виджет
  { label: "пузырь агента", fg: "--k-bubble-agent-fg", bg: "--k-bubble-agent-bg" },
  { label: "пузырь гостя", fg: "--k-bubble-guest-fg", bg: "--k-bubble-guest-bg" },
  { label: "текст на поверхности чата", fg: "--k-text-primary", bg: "--k-chat-surface" },
  { label: "шапка чата", fg: "--k-text-primary", bg: "--k-chat-header-bg" },
  { label: "композер чата", fg: "--k-text-primary", bg: "--k-chat-composer-bg" },
  { label: "кнопка-лаунчер", fg: "--k-launcher-fg", bg: "--k-launcher-bg" },

  // Выделение текста: пара общая для всего проекта (см. selection.test.ts)
  { label: "выделенный текст", fg: "--k-selection-fg", bg: "--k-selection-bg" },

  // Бренд: любой текст на бренде обязан пройти AA (проверяется и для цвета продавца)
  { label: "текст на бренде", fg: "--k-color-on-brand", bg: "--k-color-brand" },
  { label: "текст на бренде (hover)", fg: "--k-color-on-brand", bg: "--k-color-brand-hover" },
];

/** WCAG 2.0 не нормирует неф-текст; 3:1 — требование 1.4.11 (2.1 AA), держим как минимум. */
const NON_TEXT_PAIRS: readonly ContrastPair[] = [
  { label: "фокус-ринг / карточка", fg: "--k-border-focus", bg: "--k-bg-surface", min: 3 },
  { label: "фокус-ринг / фон страницы", fg: "--k-border-focus", bg: "--k-bg-canvas", min: 3 },
];

/** Семантические цвета текста: их нельзя оставить без проверки контраста. */
const TEXT_TOKEN_PATTERN =
  /^(?:--k-text-(?:primary|secondary|muted|inverse|link|danger)|--k-color-on-brand|--k-[a-z0-9-]+-fg)$/;

function isColorToken(palette: ReturnType<typeof loadPalettes>["light"], token: string): boolean {
  try {
    resolveToken(palette, token);
    return true;
  } catch {
    return false;
  }
}

describe("Покрытие матрицы контраста", () => {
  test("все семантические цвета текста участвуют в проверке AA", () => {
    const { light } = loadPalettes();
    const covered = new Set(TEXT_PAIRS.map((pair) => pair.fg));

    const uncovered = [...light.keys()].filter(
      (token) =>
        TEXT_TOKEN_PATTERN.test(token) && isColorToken(light, token) && !covered.has(token),
    );

    expect(uncovered, `добавьте пару в TEXT_PAIRS: ${uncovered.join(", ")}`).toEqual([]);
  });
});

/**
 * Регрессия §7.1: регулярка находила только блок `:root, :host`, поэтому
 * `dark` был копией `light`, и все «тёмные» проверки AA считали светлую палитру.
 */
describe("Палитра тёмной темы", () => {
  test("парсится отдельно от светлой и отличается от неё", () => {
    const { light, dark } = loadPalettes();

    const changed = [...dark.entries()].filter(([token, value]) => light.get(token) !== value);

    expect(changed.length, "тёмная палитра не должна дублировать светлую").toBeGreaterThan(0);
    expect(dark.get("--k-bg-canvas")).not.toBe(light.get("--k-bg-canvas"));
    expect(dark.get("--k-text-primary")).not.toBe(light.get("--k-text-primary"));
  });

  test("системная тёмная тема совпадает с явным переключателем", () => {
    const { dark, darkFromMedia } = loadPalettes();
    const fromMedia = [...darkFromMedia.entries()].filter(
      ([token, value]) => dark.get(token) !== value,
    );

    expect(fromMedia, `расхождения: ${fromMedia.map(([token]) => token).join(", ")}`).toEqual([]);
  });

  test("тёмная палитра объявляет те же токены, что и светлая", () => {
    const { light, dark } = loadPalettes();
    expect([...dark.keys()].toSorted()).toEqual([...light.keys()].toSorted());
  });
});

describe.each(["light", "dark"] as const)("WCAG 2.0 AA · %s тема", (scheme) => {
  const palette = loadPalettes()[scheme];

  for (const pair of TEXT_PAIRS) {
    test(`${pair.label} ≥ 4.5:1`, () => {
      const ratio = contrastOf(palette, pair.fg, pair.bg);
      expect(ratio, `${pair.label}: ${formatRatio(ratio)}`).toBeGreaterThanOrEqual(
        pair.min ?? AA_MIN_CONTRAST,
      );
    });
  }

  for (const pair of NON_TEXT_PAIRS) {
    test(`${pair.label} ≥ ${pair.min ?? 3}:1`, () => {
      const ratio = contrastOf(palette, pair.fg, pair.bg);
      expect(ratio, `${pair.label}: ${formatRatio(ratio)}`).toBeGreaterThanOrEqual(pair.min ?? 3);
    });
  }
});
