import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import {
  applyAndSaveTheme,
  applyThemeMode,
  readThemeMode,
  THEME_STORAGE_KEY,
} from "@/features/toggle-theme";

/**
 * Смена темы должна быть мгновенной: атрибут на <html> переключает CSS-переменные,
 * Tailwind-утилиты читают их через var(), а никаких transition/animation на цветах нет.
 *
 * Тест ловит три типовые причины «тупой задержки»:
 *  1. transition/animation на color/background/border — тема «перетекает»;
 *  2. Tailwind-утилиты с захардкоженным цветом вместо var(--k-…) — не переключаются;
 *  3. асинхронная установка темы (setTimeout/rAF) — задержка перед применением.
 */
const ROOT = resolve(import.meta.dir, "../..");
const SRC = join(ROOT, "src");
const TOKENS = readFileSync(join(SRC, "shared/ui/styles/tokens.css"), "utf8");
const STYLES = readFileSync(join(SRC, "shared/ui/styles/index.css"), "utf8");

const walk = (dir: string, out: string[] = []): string[] => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walk(path, out);
    else out.push(path);
  }
  return out;
};

const sourceFiles = walk(SRC);
const cssFiles = sourceFiles.filter((file) => file.endsWith(".css"));
const codeFiles = sourceFiles.filter((file) => /\.(?:ts|tsx)$/.test(file));

const parseDeclarations = (block: string): Map<string, string> => {
  const result = new Map<string, string>();
  for (const match of block.matchAll(/(--k-[a-z0-9-]+)\s*:\s*([^;]+);/g)) {
    const name = match[1];
    const value = match[2];
    if (name && value) result.set(name, value.trim());
  }
  return result;
};

const explicitDark = parseDeclarations(
  /:root\[data-theme="dark"\][\s\S]*?\{([^}]*)\}/.exec(TOKENS)?.[1] ?? "",
);
const mediaDark = parseDeclarations(
  /@media \(prefers-color-scheme: dark\)\s*\{[\s\S]*?:root:not\(\[data-theme="light"\]\)[^{]*\{([^}]*)\}/.exec(
    TOKENS,
  )?.[1] ?? "",
);

describe("Тема применяется синхронно", () => {
  test("applyThemeMode ставит и снимает атрибут в том же тике", () => {
    const root = document.createElement("div");

    applyThemeMode("dark", root);
    expect(root.dataset.theme).toBe("dark");

    applyThemeMode("light", root);
    expect(root.dataset.theme).toBe("light");

    applyThemeMode("system", root);
    expect(root.dataset.theme).toBeUndefined();
  });

  test("applyAndSaveTheme и запоминает, и применяет сразу", () => {
    applyAndSaveTheme("dark");

    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("dark");
    expect(readThemeMode()).toBe("dark");

    applyAndSaveTheme("system");
    expect(document.documentElement.dataset.theme).toBeUndefined();
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBeNull();
  });

  test("в установке темы нет таймеров и микротасок", () => {
    const source = readFileSync(join(SRC, "features/toggle-theme/lib/theme.ts"), "utf8");
    expect(source).not.toMatch(/\bsetTimeout\b|\bsetInterval\b|requestAnimationFrame/);
    expect(source).not.toMatch(/\basync\b|\bawait\b|new Promise/);
  });
});

describe("CSS переключается переменными, а не перерисовкой", () => {
  test("явная тёмная тема и системная дают одинаковые значения", () => {
    expect(explicitDark.size).toBeGreaterThan(10);
    expect(Object.fromEntries(explicitDark)).toEqual(Object.fromEntries(mediaDark));
  });

  test("`data-theme=light` принудительно светлый даже в тёмной системе", () => {
    expect(TOKENS).toContain(':root:not([data-theme="light"])');
  });

  test("в tokens.css нет transition/animation", () => {
    expect(TOKENS).not.toMatch(/\btransition\b|\banimation\b|@keyframes/);
  });

  test("в наших CSS нет transition на цветах", () => {
    const colorTransition =
      /transition(?:-property)?\s*:[^;]*(?:color|background|border|fill|stroke|outline|box-shadow)/i;

    const offenders = cssFiles.filter((file) => colorTransition.test(readFileSync(file, "utf8")));

    expect(offenders.map((file) => relative(ROOT, file))).toEqual([]);
  });
});

describe("Tailwind-утилиты читают токены, а не литералы", () => {
  const themeBlock = /@theme inline\s*\{([\s\S]*?)\n\}/.exec(STYLES)?.[1] ?? "";
  const colorUtilities = [...themeBlock.matchAll(/(--color-[a-z0-9-]+)\s*:\s*([^;]+);/g)];

  test("@theme содержит цвета", () => {
    expect(colorUtilities.length).toBeGreaterThan(10);
  });

  test("каждый цвет маппится на var(--k-…)", () => {
    const hardcoded = colorUtilities
      .filter(([, , value]) => !/^var\(--k-[a-z0-9-]+\)$/.test((value ?? "").trim()))
      .map(([name, , value]) => `${name}: ${value}`);

    expect(hardcoded).toEqual([]);
  });
});

/** Комментарии не считаются: в них можно объяснять, почему transition запрещён. */
const stripComments = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/.*$/gm, " ");

describe("В коде нет классов, анимирующих цвет", () => {
  test("transition-colors / transition-all / transition не используются", () => {
    const pattern = /\btransition(?:-colors|-all)?\b/;

    const offenders = codeFiles
      .filter((file) => pattern.test(stripComments(readFileSync(file, "utf8"))))
      .map((file) => relative(ROOT, file));

    expect(offenders).toEqual([]);
  });
});
