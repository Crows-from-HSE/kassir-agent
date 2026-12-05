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

  const fontDirs = [join(ROOT, "public", "fonts"), join(ROOT, "src", "shared", "ui", "fonts")];

  test("шрифтовые файлы лежат только вместе с лицензией", () => {
    const problems: string[] = [];

    for (const dir of fontDirs) {
      const files = walk(dir);
      const fonts = files.filter((path) => FONT_EXTENSIONS.has(path.slice(path.lastIndexOf("."))));
      if (fonts.length === 0) continue;

      const hasLicense = files.some((path) => LICENSE_PATTERN.test(rel(path)));
      if (!hasLicense) problems.push(`${rel(dir)} — шрифты без файла лицензии (OFL/LICENSE)`);

      for (const font of fonts) {
        if (font.toLowerCase().includes("tinkoff") || /neue\s*haas/i.test(font)) {
          problems.push(`${rel(font)} — проприетарный шрифт`);
        }
      }
    }

    expect(problems).toEqual([]);
  });

  test("типографика не тянет шрифты с чужих доменов", () => {
    const css = walk(join(ROOT, "src"))
      .filter((path) => path.endsWith(".css"))
      .map((path) => ({ path, text: readFileSync(path, "utf8") }))
      .filter(({ text }) => /@font-face/.test(text));

    const problems: string[] = [];

    for (const { path, text } of css) {
      // Внешние источники шрифтов запрещены: IP гостя не уходит третьим лицам.
      const external = text.match(/url\(\s*["']?https?:\/\/[^)]+/g) ?? [];
      for (const url of external) problems.push(`${rel(path)} — внешний шрифт ${url}`);

      // Файл обязан лежать в репозитории, рядом — лицензия (проверка выше).
      const local = text.match(/url\(\s*["']?(\.\.?\/[^)"']+\.woff2)/g) ?? [];
      if (local.length === 0) problems.push(`${rel(path)} — @font-face без локального .woff2`);

      // Без `unicode-range` браузер качает все подмножества сразу.
      if (!/unicode-range:/.test(text)) problems.push(`${rel(path)} — нет unicode-range`);
      // `block`/`optional` дают невидимый текст или подмену после загрузки.
      if (!/font-display:\s*swap/.test(text))
        problems.push(`${rel(path)} — нет font-display: swap`);
    }

    expect(problems).toEqual([]);
  });

  test("в токенах типографика начинается с локального Inter и имеет fallback", () => {
    const tokens = readFileSync(join(ROOT, "src/shared/ui/styles/tokens.css"), "utf8");
    expect(tokens).toMatch(/--k-font-sans:\s*"Inter",\s*system-ui/);
    expect(tokens).toContain("--k-font-mono:");

    // Шрифт подключает только SPA-точка входа: виджет инлайнит CSS в Shadow DOM,
    // и data-URI шрифта добавили бы ~78 КБ gzip на каждой странице продавца.
    const entry = readFileSync(join(ROOT, "src/app/entries/web.tsx"), "utf8");
    expect(entry).toContain('import "@/shared/ui/styles/fonts.css"');

    const shared = readFileSync(join(ROOT, "src/shared/ui/styles/index.css"), "utf8");
    expect(shared).not.toContain('@import "./fonts.css"');
  });
});
