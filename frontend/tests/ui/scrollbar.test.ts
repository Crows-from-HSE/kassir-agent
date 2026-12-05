import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

/**
 * Трек скроллбара ВСЕГДА прозрачный — на всех страницах, во всех элементах
 * и внутри Shadow DOM виджета.
 *
 * Причина бага: в ленте чата (`AgentChat`) желоб скроллбара рисовался тёмным
 * непрозрачным прямоугольником — он читается как «дыра» в поверхности.
 * Правило живёт в одном месте (`shared/ui/styles/index.css`, `@layer base`),
 * потому что `index.css` импортируется и в приложение, и в shadow root виджета.
 *
 * Тест ловит четыре типовые регрессии:
 *  1. пропало глобальное `scrollbar-color: <thumb> transparent`;
 *  2. пропали/перекрашены `::-webkit-scrollbar*` правила (Chromium/Windows);
 *  3. кто-то закрасил трек непрозрачным цветом в любом CSS-файле;
 *  4. в правила скроллбара занесли сырой цвет вместо токена.
 */
const ROOT = resolve(import.meta.dir, "../..");
const SRC = join(ROOT, "src");
const TOKENS_FILE = join(SRC, "shared/ui/styles/tokens.css");
const STYLES_FILE = join(SRC, "shared/ui/styles/index.css");
const TOKENS = readFileSync(TOKENS_FILE, "utf8");

const walk = (dir: string, out: string[] = []): string[] => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walk(path, out);
    else out.push(path);
  }
  return out;
};

const cssFiles = walk(SRC).filter((file) => file.endsWith(".css"));

interface Rule {
  file: string;
  selector: string;
  body: string;
}

const stripComments = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/.*$/gm, " ");

/**
 * Плоский разбор CSS: `@layer`/`@media` раскрываются, а нам нужны только
 * сами объявления и их селекторы, поэтому достаточно самых внутренних блоков.
 */
const parseRules = (source: string, file: string): Rule[] => {
  const rules: Rule[] = [];
  for (const match of stripComments(source).matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = (match[1] ?? "").trim().replace(/\s+/g, " ");
    const body = (match[2] ?? "").trim();
    if (selector.length > 0) rules.push({ file, selector, body });
  }
  return rules;
};

const rules: Rule[] = cssFiles.flatMap((file) => parseRules(readFileSync(file, "utf8"), file));

const decl = (body: string, property: string): string | null => {
  const match = new RegExp(`(?:^|;)\\s*${property}\\s*:\\s*([^;]+)`, "i").exec(body);
  return match?.[1]?.trim() ?? null;
};

const short = (file: string): string => relative(ROOT, file).split("\\").join("/");

const rulesMatching = (pattern: RegExp): Rule[] =>
  rules.filter((rule) => pattern.test(rule.selector));

const ALLOWED_COLOR =
  /^(?:transparent|currentcolor|inherit|none|initial|unset|revert)$|^var\(--k-[a-z0-9-]+\)$/i;

/** Значение цвета — либо ключевое слово, либо `var(--k-…)`. Больше ничего. */
const isTokenColor = (value: string): boolean => ALLOWED_COLOR.test(value.trim().toLowerCase());

describe("Скроллбар: трек прозрачный во всём приложении", () => {
  test("есть CSS-файлы для проверки", () => {
    expect(cssFiles.length).toBeGreaterThan(0);
    expect(rules.length).toBeGreaterThan(0);
  });

  test("глобальное правило задаёт прозрачный трек для всех элементов", () => {
    const globalRules = rulesMatching(/(?:^|,)\s*\*\s*(?:,|$)/).filter(
      (rule) => decl(rule.body, "scrollbar-color") !== null,
    );

    expect(globalRules.length).toBeGreaterThan(0);

    for (const rule of globalRules) {
      const value = decl(rule.body, "scrollbar-color") ?? "";
      const parts = value.split(/\s+/).filter(Boolean);

      // scrollbar-color: <thumb> <track>
      expect(parts).toHaveLength(2);

      const track = parts[1]?.toLowerCase() ?? "";
      expect({ file: short(rule.file), track }).toEqual({
        file: short(rule.file),
        track: "transparent",
      });

      const thumb = parts[0] ?? "";
      expect({ file: short(rule.file), thumb, ok: isTokenColor(thumb) }).toEqual({
        file: short(rule.file),
        thumb,
        ok: true,
      });
    }
  });

  test("глобальные правила покрывают и Shadow DOM (`:host`)", () => {
    const hostScrollbarColor = rules.filter((rule) => {
      const selector = rule.selector;
      return selector.includes(":host") && decl(rule.body, "scrollbar-color") !== null;
    });

    expect(hostScrollbarColor.length).toBeGreaterThan(0);
    // `:host`, `:host *` — и сам хост, и всё внутри shadow root.
    expect(hostScrollbarColor.some((rule) => /:host\s*\*/.test(rule.selector))).toBe(true);
  });

  test("scrollbar-width: thin задан глобально", () => {
    const widths = rulesMatching(/(?:^|,)\s*\*\s*(?:,|$)/).filter(
      (rule) => decl(rule.body, "scrollbar-width") !== null,
    );

    expect(widths.length).toBeGreaterThan(0);
    for (const rule of widths) {
      expect({ file: short(rule.file), width: decl(rule.body, "scrollbar-width") }).toEqual({
        file: short(rule.file),
        width: "thin",
      });
    }
  });

  test("::-webkit-scrollbar, -track, -track-piece и -corner прозрачны", () => {
    const required = [
      "::-webkit-scrollbar",
      "::-webkit-scrollbar-track",
      "::-webkit-scrollbar-track-piece",
      "::-webkit-scrollbar-corner",
    ];

    for (const pseudo of required) {
      const matches = rulesMatching(
        new RegExp(`${pseudo.replace(/[-]/g, "\\-")}(?![a-z-])`),
      ).filter(
        (rule) =>
          decl(rule.body, "background-color") !== null || decl(rule.body, "background") !== null,
      );

      expect({ pseudo, found: matches.length > 0 }).toEqual({ pseudo, found: true });

      for (const rule of matches) {
        const value = decl(rule.body, "background-color") ?? decl(rule.body, "background") ?? "";
        expect({ pseudo, file: short(rule.file), value: value.toLowerCase() }).toEqual({
          pseudo,
          file: short(rule.file),
          value: "transparent",
        });
      }
    }
  });

  test("::-webkit-scrollbar-thumb закрашен токеном, а не литералом", () => {
    const thumbs = rulesMatching(/::-webkit-scrollbar-thumb(?![a-z-])/);

    expect(thumbs.length).toBeGreaterThan(0);

    for (const rule of thumbs) {
      const value = decl(rule.body, "background-color") ?? decl(rule.body, "background") ?? "";
      const ok = /^var\(--k-[a-z0-9-]+\)$/i.test(value) || value.toLowerCase() === "transparent";
      expect({ file: short(rule.file), value, ok }).toEqual({
        file: short(rule.file),
        value,
        ok: true,
      });
    }
  });

  test("кнопки-стрелки скроллбара скрыты (Chromium/Windows рисует их тёмными)", () => {
    const buttons = rulesMatching(/::-webkit-scrollbar-button(?![a-z-])/);

    expect(buttons.length).toBeGreaterThan(0);
    for (const rule of buttons) {
      expect({ file: short(rule.file), display: decl(rule.body, "display") }).toEqual({
        file: short(rule.file),
        display: "none",
      });
    }
  });

  test("нет ни одного непрозрачного фона у трека скроллбара", () => {
    const trackRules = rules.filter((rule) =>
      /scrollbar-track|scrollbar-corner/.test(rule.selector),
    );

    const offenders = trackRules
      .map((rule) => {
        const value = decl(rule.body, "background-color") ?? decl(rule.body, "background");
        if (value === null) return null; // правило не про фон — не наша забота
        return value.trim().toLowerCase() === "transparent"
          ? null
          : `${short(rule.file)} → ${rule.selector} { background: ${value} }`;
      })
      .filter((problem): problem is string => problem !== null);

    expect(offenders).toEqual([]);
  });

  test("нет `scrollbar-color` с непрозрачным треком (второе значение)", () => {
    const offenders = rules
      .filter((rule) => decl(rule.body, "scrollbar-color") !== null)
      .map((rule) => {
        const parts = (decl(rule.body, "scrollbar-color") ?? "").split(/\s+/).filter(Boolean);
        const track = (parts[1] ?? "").toLowerCase();
        return track === "transparent"
          ? null
          : `${short(rule.file)} → ${rule.selector} { ${rule.body} }`;
      })
      .filter((problem): problem is string => problem !== null);

    expect(offenders).toEqual([]);
  });

  test("в правилах скроллбара только токены, без сырых цветов", () => {
    const RAW = /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/;

    const offenders = rules
      .filter((rule) => /scrollbar/.test(rule.selector) || /scrollbar/.test(rule.body))
      .filter((rule) => RAW.test(rule.body) || RAW.test(rule.selector))
      .map((rule) => `${short(rule.file)} → ${rule.selector}`);

    expect(offenders).toEqual([]);
  });

  test("все цвета скроллбара ссылаются на объявленные токены", () => {
    const defined = new Set(
      [...TOKENS.matchAll(/(--k-[a-z0-9-]+)\s*:/g)].map((match) => match[1] as string),
    );

    const used = rules
      .filter((rule) => /scrollbar/.test(rule.selector) || /scrollbar/.test(rule.body))
      .flatMap((rule) => [...rule.body.matchAll(/var\((--k-[a-z0-9-]+)\)/g)])
      .map((match) => match[1] as string);

    expect(used.length).toBeGreaterThan(0);
    expect(used.filter((token) => !defined.has(token))).toEqual([]);
  });

  test("стили виджета (Shadow DOM) собираются из того же index.css", () => {
    const mount = readFileSync(join(SRC, "widgets/widget-launcher/lib/mount.tsx"), "utf8");

    // Инлайн-импорт кладёт правила прямо в shadow root — значит скроллбар
    // виджета наследует глобальные правила из index.css.
    expect(mount).toContain("shared/ui/styles/index.css?inline");
    expect(readFileSync(STYLES_FILE, "utf8")).toContain("::-webkit-scrollbar-track");
  });
});
