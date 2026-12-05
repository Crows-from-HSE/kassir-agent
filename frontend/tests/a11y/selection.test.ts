import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { AA_MIN_CONTRAST } from "@/entities/merchant";
import { contrastOf, formatRatio, loadPalettes, resolveToken } from "./contrast";

const ROOT = resolve(import.meta.dir, "../..");
const SRC = join(ROOT, "src");
const STYLES = join(SRC, "shared", "ui", "styles");

/**
 * Выделение текста — не отдельный критерий WCAG 2.0, но нарушает 1.4.3:
 * если `::selection` задан «белым по белому» или поверх бренда без пары,
 * выделенный текст перестаёт читаться.
 *
 * Гарантии:
 *  1. пара `--k-selection-fg` / `--k-selection-bg` проходит AA в обеих темах;
 *  2. `::selection` объявлен РОВНО ОДИН раз — глобально, значит работает
 *     в любом месте документа и в Shadow DOM виджета;
 *  3. в правиле нет сырых цветов, только токены.
 */
describe.each(["light", "dark"] as const)("Выделение текста · %s тема", (scheme) => {
  const palette = loadPalettes()[scheme];

  test("пара токенов выделения проходит AA", () => {
    const ratio = contrastOf(palette, "--k-selection-fg", "--k-selection-bg");
    expect(ratio, `выделение: ${formatRatio(ratio)}`).toBeGreaterThanOrEqual(AA_MIN_CONTRAST);
  });

  test("оба токена выделения объявлены", () => {
    expect(resolveToken(palette, "--k-selection-fg")).toMatch(
      /^#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?$/,
    );
    expect(resolveToken(palette, "--k-selection-bg")).toMatch(
      /^#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?$/,
    );
  });
});

describe("Правило ::selection", () => {
  test("объявлено глобально ровно один раз", () => {
    const hits: { file: string; count: number }[] = [];

    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(path);
          continue;
        }
        if (!/\.(?:css|ts|tsx)$/.test(entry.name)) continue;

        const count = (readFileSync(path, "utf8").match(/::selection/g) ?? []).length;
        if (count > 0) {
          hits.push({ file: relative(ROOT, path).split("\\").join("/"), count });
        }
      }
    };

    walk(SRC);
    // Ровно одно правило на весь проект: выделение одинаково везде,
    // включая Shadow DOM виджета, и его нельзя перетереть локально.
    expect(hits).toEqual([{ file: "src/shared/ui/styles/index.css", count: 1 }]);
    expect(hits.reduce((total, hit) => total + hit.count, 0)).toBe(1);
  });

  test("использует только токены выделения", () => {
    const css = readFileSync(join(STYLES, "index.css"), "utf8");
    const rule = /::selection\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";

    expect(rule).toContain("background-color: var(--k-selection-bg)");
    expect(rule).toContain("color: var(--k-selection-fg)");
    expect(rule).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(rule).not.toMatch(/\b(?:rgba?|hsla?)\s*\(/);
  });

  test("правило живёт в слое base — его не перетирают утилиты", () => {
    const css = readFileSync(join(STYLES, "index.css"), "utf8");
    const baseIndex = css.indexOf("@layer base");
    const selectionIndex = css.indexOf("::selection");

    expect(baseIndex).toBeGreaterThan(-1);
    expect(selectionIndex).toBeGreaterThan(baseIndex);
  });
});
