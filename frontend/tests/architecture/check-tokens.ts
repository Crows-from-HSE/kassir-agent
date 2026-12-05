#!/usr/bin/env bun
/**
 * Запрет «сырых» цветов. Запускается в CI (`bun run lint:tokens`).
 *
 * 1. HEX / rgb() / hsl() разрешены только в src/shared/ui/styles/tokens.css.
 * 2. Каждая ссылка var(--k-…), использованная в коде, обязана существовать
 *    в tokens.css: нельзя придумывать токены по месту.
 *
 * Осознанное исключение — комментарий строкой выше:
 *   // @color-token-exception: цвет приходит из API продавца
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";

const ROOT = resolve(import.meta.dir, "../..");
const SRC = join(ROOT, "src");
const TOKENS_FILE = join(SRC, "shared", "ui", "styles", "tokens.css");

const SCAN_EXTENSIONS = /\.(?:ts|tsx|js|jsx|css|html)$/;
const SKIP_DIRS = new Set(["node_modules", "dist", "coverage", ".git"]);
const SKIP_FILES = new Set(["schema.d.ts"]);
const EXCEPTION = "@color-token-exception";

const RAW_COLOR_PATTERNS = [
  { name: "hex", pattern: /#[0-9a-fA-F]{3,8}\b/g },
  { name: "rgb", pattern: /\brgba?\s*\(/g },
  { name: "hsl", pattern: /\bhsla?\s*\(/g },
];

interface Problem {
  file: string;
  line: number;
  text: string;
  message: string;
}

const problems: Problem[] = [];

const rel = (path: string): string => relative(ROOT, path).split(sep).join("/");

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walk(join(dir, entry.name), out);
      continue;
    }
    if (SCAN_EXTENSIONS.test(entry.name) && !SKIP_FILES.has(entry.name)) {
      out.push(join(dir, entry.name));
    }
  }
  return out;
}

const tokensSource = readFileSync(TOKENS_FILE, "utf8");
const definedTokens = new Set(
  [...tokensSource.matchAll(/(--k-[a-z0-9-]+)\s*:/g)].map((match) => match[1] as string),
);

const referenced = new Map<string, { file: string; line: number }>();

for (const file of walk(SRC)) {
  if (file === TOKENS_FILE) continue;

  const lines = readFileSync(file, "utf8").split("\n");

  lines.forEach((lineText, index) => {
    const line = index + 1;
    const hasException = [lines[index - 1] ?? "", lines[index - 2] ?? ""].some((candidate) =>
      candidate.includes(EXCEPTION),
    );
    if (hasException) return;

    for (const { name, pattern } of RAW_COLOR_PATTERNS) {
      pattern.lastIndex = 0;
      for (const match of lineText.matchAll(pattern)) {
        problems.push({
          file: rel(file),
          line,
          text: match[0],
          message: `сырой цвет (${name}) — используйте семантический токен`,
        });
      }
    }

    for (const match of lineText.matchAll(/var\((--k-[a-z0-9-]+)/g)) {
      const token = match[1] as string;
      if (!definedTokens.has(token)) {
        const first = referenced.get(token);
        if (!first) referenced.set(token, { file: rel(file), line });
      }
    }
  });
}

for (const [token, place] of referenced) {
  problems.push({
    file: place.file,
    line: place.line,
    text: `var(${token})`,
    message: `токен ${token} не объявлен в tokens.css`,
  });
}

if (problems.length === 0) {
  process.stdout.write(`Токены: ок — ${definedTokens.size} токенов, сырых цветов нет
`);
  process.exit(0);
}

for (const problem of problems) {
  console.error(`${problem.file}:${problem.line}  ${problem.text}  ${problem.message}`);
}
console.error(`\nТокены: ${problems.length} проблем`);
process.exit(1);
