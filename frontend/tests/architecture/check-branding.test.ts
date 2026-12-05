import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

/**
 * Юридический инвариант репозитория (issue #18): во фронтенде нет
 * проприетарных шрифтов и чужих брендов — ни в файлах, ни в документации.
 *
 * Почему это тест, а не код-ревью: лицензионная претензия не ловится
 * ни линтером, ни сборкой, а стоит дороже любой другой ошибки в PR.
 */
const ROOT = resolve(import.meta.dir, "../..");
const TEXT_DIRS = [join(ROOT, "src"), join(ROOT, "public")];
const TEXT_FILES = ["index.html", "DESIGN.md", "README.md", "ARCHITECTURE.md"].map((name) =>
  join(ROOT, name),
);
const TEXT_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".css",
  ".md",
  ".html",
  ".svg",
  ".txt",
]);
const FONT_EXTENSIONS = new Set([".woff", ".woff2", ".ttf", ".otf", ".eot"]);
const LICENSE_PATTERN = /ofl|open font license|licen[cs]e|apache/i;

/**
 * Запрещённые бренды и семейства. Границы слов обязательны: без них
 * `t-sans` ловится внутри `font-sans`, а «т-банк» — внутри «от банка».
 */
const BANNED: readonly { label: string; pattern: RegExp }[] = [
  { label: "tbank", pattern: /\bt-?bank\b/i },
  { label: "tinkoff", pattern: /tinkoff/i },
  { label: "т-банк", pattern: /т-?банк/i },
  { label: "neue haas", pattern: /neue\s*haas/i },
  { label: "t-sans", pattern: /\bt-sans\b/i },
  { label: "мастерсам", pattern: /мастерсам/i },
];

const EXTERNAL_ASSET = /cdn\.[a-z0-9-]+\.[a-z]{2,}|\/fonts\/[^\s)`]*\.woff/i;

const walk = (dir: string, out: string[] = []): string[] => {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(path, out);
      continue;
    }
    out.push(path);
  }
  return out;
};

const rel = (path: string): string => relative(ROOT, path).split("\\").join("/");

describe("Брендинг и лицензии", () => {
  const textFiles = [...TEXT_DIRS.flatMap((dir) => walk(dir)), ...TEXT_FILES].filter(
    (path) => existsSync(path) && TEXT_EXTENSIONS.has(path.slice(path.lastIndexOf("."))),
  );

  test("в исходниках и публичных ассетах нет чужих брендов", () => {
    const problems: string[] = [];

    for (const file of textFiles) {
      for (const { label, pattern } of BANNED) {
        if (pattern.test(rel(file))) {
          problems.push(`${rel(file)} — бренд «${label}» в имени файла`);
        }
        readFileSync(file, "utf8")
          .split("\n")
          .forEach((line, index) => {
            if (pattern.test(line)) problems.push(`${rel(file)}:${index + 1} — бренд «${label}»`);
          });
      }
    }

    expect(problems).toEqual([]);
  });

  test("в документации нет внешних CDN-ссылок и брендовых ассетов", () => {
    const problems = TEXT_FILES.filter((path) => existsSync(path)).filter((path) =>
      EXTERNAL_ASSET.test(readFileSync(path, "utf8")),
    );

    expect(problems.map(rel)).toEqual([]);
  });

  test("шрифтовые файлы лежат только вместе с лицензией", () => {
    const fonts = walk(join(ROOT, "public", "fonts")).filter((path) =>
      FONT_EXTENSIONS.has(path.slice(path.lastIndexOf("."))),
    );

    // Ни одного бандла — это и есть дефолтное состояние проекта.
    if (fonts.length === 0) {
      expect(fonts).toEqual([]);
      return;
    }

    const hasLicense = walk(join(ROOT, "public", "fonts")).some((path) =>
      LICENSE_PATTERN.test(rel(path)),
    );
    expect(hasLicense, "рядом со шрифтами нет файла лицензии (OFL/LICENSE)").toBe(true);
  });

  test("типографика собрана на системном стеке, без @font-face", () => {
    const tokens = readFileSync(join(ROOT, "src/shared/ui/styles/tokens.css"), "utf8");
    expect(tokens).toMatch(/--k-font-sans:\s*system-ui/);
    expect(tokens).toContain("--k-font-mono:");

    const withFontFace = walk(join(ROOT, "src"))
      .filter((path) => path.endsWith(".css"))
      .filter((path) => /@font-face/.test(readFileSync(path, "utf8")));
    expect(withFontFace.map(rel)).toEqual([]);
  });
});
