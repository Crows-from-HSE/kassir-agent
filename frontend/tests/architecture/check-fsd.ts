#!/usr/bin/env bun
/**
 * Проверка границ FSD. Запускается в CI (`bun run lint:arch`).
 *
 * Правила (ARCHITECTURE.md §1):
 *  1. импорт только в слой ниже;
 *  2. между слайсами одного слоя — нельзя (кроме shared);
 *  3. в чужой слайс — только через публичный API (index.ts);
 *  4. у каждого слайса есть index.ts;
 *  5. запрещены устаревшие имена слоёв (views/screens/processes).
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

const ROOT = resolve(import.meta.dir, "../..");
const SRC = join(ROOT, "src");

const LAYERS = ["shared", "entities", "features", "widgets", "pages", "app"] as const;
type Layer = (typeof LAYERS)[number];

const RANK: Record<Layer, number> = {
  shared: 0,
  entities: 1,
  features: 2,
  widgets: 3,
  pages: 4,
  app: 5,
};

const LEGACY_LAYERS = new Set(["views", "screens", "processes"]);
const PUBLIC_API_LAYERS = new Set<Layer>(["entities", "features", "widgets", "pages"]);
const CODE_EXTENSIONS = /\.(?:ts|tsx|js|jsx|mts|cts)$/;
const SKIP_DIRS = new Set(["node_modules", "dist", "coverage", ".git"]);
/** Генерённые и декларативные файлы не участвуют в проверке импортов. */
const SKIP_FILES = new Set(["schema.d.ts", "vite-env.d.ts"]);

interface Violation {
  file: string;
  line: number;
  rule: string;
  message: string;
}

const violations: Violation[] = [];

const rel = (path: string): string => relative(ROOT, path).split(sep).join("/");

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      if (LEGACY_LAYERS.has(entry.name)) {
        violations.push({
          file: rel(join(dir, entry.name)),
          line: 0,
          rule: "legacy-layer",
          message: `устаревший слой «${entry.name}»: используйте FSD-слои`,
        });
      }
      walk(join(dir, entry.name), out);
      continue;
    }
    if (CODE_EXTENSIONS.test(entry.name) && !SKIP_FILES.has(entry.name)) {
      out.push(join(dir, entry.name));
    }
  }
  return out;
}

interface Location {
  layer: Layer;
  slice: string;
  segments: string[];
}

function locate(pathInsideSrc: string): Location | null {
  const parts = pathInsideSrc.split(sep);
  const layer = parts[0] as Layer | undefined;
  if (!layer || !(layer in RANK)) return null;
  return {
    layer,
    slice: layer === "app" ? "app" : (parts[1] ?? ""),
    segments: parts,
  };
}

function extractImportSpecifiers(source: string): { specifier: string; line: number }[] {
  const withoutComments = source.replace(/\/\*[\s\S]*?\*\//g, (match) =>
    match.replace(/[^\n]/g, " "),
  );
  const pattern = /(?:from\s*|import\s*\(?\s*|require\s*\(\s*)["']([^"']+)["']/g;
  const result: { specifier: string; line: number }[] = [];

  for (const match of withoutComments.matchAll(pattern)) {
    const specifier = match[1];
    if (!specifier) continue;
    const index = match.index ?? 0;
    const line = withoutComments.slice(0, index).split("\n").length;
    result.push({ specifier, line });
  }
  return result;
}

/** Резолвим только внутренние пути: внешние пакеты нас не интересуют. */
function resolveInternal(file: string, specifier: string): string | null {
  if (specifier.startsWith("@/")) return join(SRC, specifier.slice(2));
  if (specifier.startsWith(".")) return resolve(dirname(file), specifier);
  return null;
}

function checkImport(file: string, line: number, target: string): void {
  const fromPath = relative(SRC, file);
  const toPath = relative(SRC, target);
  if (toPath.startsWith("..")) return;

  const from = locate(fromPath);
  const to = locate(toPath.split(sep).filter(Boolean).join(sep));
  if (!from || !to) return;

  // shared — плоский слой с сегментами, внутри него импорты свободны.
  const sameShared = from.layer === "shared" && to.layer === "shared";
  const sameSlice = from.layer === to.layer && from.slice === to.slice;

  if (RANK[to.layer] > RANK[from.layer] && !sameShared) {
    violations.push({
      file: rel(file),
      line,
      rule: "upward-import",
      message: `${from.layer} импортирует ${to.layer} — импорт разрешён только вниз`,
    });
    return;
  }

  if (from.layer === to.layer && !sameSlice && !sameShared && from.layer !== "app") {
    violations.push({
      file: rel(file),
      line,
      rule: "cross-import",
      message: `слайс «${from.slice}» импортирует «${to.slice}»: между слайсами одного слоя нельзя`,
    });
    return;
  }

  if (sameSlice || sameShared || from.layer === "app" || to.layer === "shared") return;

  const depth = to.segments.length;
  const entry = to.segments[2];
  if (depth > 2 && entry !== "index.ts" && entry !== "index.tsx" && entry !== "index") {
    violations.push({
      file: rel(file),
      line,
      rule: "deep-import",
      message: `импорт вглубь «${to.layer}/${to.slice}»: нужен публичный API «@/${to.layer}/${to.slice}»`,
    });
  }
}

function checkPublicApi(files: string[]): void {
  const slices = new Map<string, string[]>();

  for (const file of files) {
    const location = locate(relative(SRC, file));
    if (!location || !PUBLIC_API_LAYERS.has(location.layer)) continue;
    const key = `${location.layer}/${location.slice}`;
    const list = slices.get(key) ?? [];
    list.push(file);
    slices.set(key, list);
  }

  for (const [key, sliceFiles] of slices) {
    const dir = join(SRC, key);
    if (!statSync(dir).isDirectory()) continue;
    const hasIndex = ["index.ts", "index.tsx", "index.js"].some((name) =>
      existsSync(join(dir, name)),
    );
    if (!hasIndex) {
      violations.push({
        file: rel(dir),
        line: 0,
        rule: "missing-public-api",
        message: `у слайса «${key}» нет index.ts (публичный API); файлов: ${sliceFiles.length}`,
      });
    }
  }
}

const files = walk(SRC);

for (const file of files) {
  const source = readFileSync(file, "utf8");
  for (const { specifier, line } of extractImportSpecifiers(source)) {
    const target = resolveInternal(file, specifier);
    if (target) checkImport(file, line, target);
  }
}

checkPublicApi(files);

if (violations.length === 0) {
  process.stdout.write(`FSD: ок — ${files.length} файлов, границы слоёв соблюдены
`);
  process.exit(0);
}

for (const violation of violations) {
  const position = violation.line > 0 ? `:${violation.line}` : "";
  console.error(`${violation.file}${position}  [${violation.rule}] ${violation.message}`);
}
console.error(`\nFSD: ${violations.length} нарушений`);
process.exit(1);
