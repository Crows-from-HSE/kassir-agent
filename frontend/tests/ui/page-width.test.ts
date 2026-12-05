import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

/**
 * Ширина страницы не должна зависеть от длины контента.
 *
 * Причина бага «/ уже, чем /orders»: на длинной странице появляется
 * вертикальный скроллбар, на короткой — нет, и область контента меняется
 * на его ширину. Лечится резервированием желоба скроллбара (scrollbar-gutter)
 * и единым владельцем ширины — компонентом `Page`.
 */
const ROOT = resolve(import.meta.dir, "../..");
const SRC = join(ROOT, "src");
const STYLES = readFileSync(join(SRC, "shared/ui/styles/index.css"), "utf8");
const PAGE_COMPONENT = readFileSync(join(SRC, "shared/ui/page.tsx"), "utf8");

const walk = (dir: string, out: string[] = []): string[] => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walk(path, out);
    else out.push(path);
  }
  return out;
};

// Разделитель пути обязателен в обе стороны: на Windows `/ui/` не матчится,
// и раньше тест молча не сканировал ни одной страницы (проходил «вхолостую»).
const pageFiles = walk(join(SRC, "pages")).filter((file) => /[\\/]ui[\\/][^\\/]+\.tsx$/.test(file));

type Width = "app" | "reading" | "full";

const resolveWidth = (file: string): Width => {
  const source = readFileSync(file, "utf8");
  const match = /<Page(?:\s+width="(app|reading|full)")?[\s>]/.exec(source);
  if (!match) throw new Error(`Страница без <Page>: ${relative(ROOT, file)}`);
  return (match[1] as Width | undefined) ?? "app";
};

const widthByPage = new Map(
  pageFiles.map((file) => [relative(SRC, file).split("\\").join("/"), resolveWidth(file)]),
);

describe("Ширина страницы не зависит от скроллбара", () => {
  test("страницы вообще найдены (иначе проверки ниже пустые)", () => {
    // Защита от «зелёного» теста: кривой разделитель пути на Windows
    // оставлял список пустым, и все инварианты выполнялись ни на чём.
    expect(pageFiles.length).toBeGreaterThan(0);
  });

  test("желоб вертикального скроллбара зарезервирован всегда", () => {
    expect(STYLES).toContain("scrollbar-gutter: stable");
    // Фолбэк для браузеров без scrollbar-gutter.
    expect(STYLES).toMatch(/overflow-y:\s*scroll/);
  });

  test("ширина — ответственность одного компонента Page", () => {
    expect(PAGE_COMPONENT).toMatch(/WIDTHS\s*=/);
    expect(PAGE_COMPONENT).toContain("w-full");

    // Ни одна страница не задаёт max-w сама: иначе ширины разъедутся.
    const offenders = pageFiles.filter((file) =>
      /className="[^"]*\bmax-w-/.test(readFileSync(file, "utf8")),
    );
    expect(offenders.map((file) => relative(ROOT, file))).toEqual([]);
  });

  test("главная и заказы используют одинаковую ширину", () => {
    expect(widthByPage.get("pages/landing/ui/landing-page.tsx")).toBe(
      widthByPage.get("pages/orders/ui/orders-page.tsx"),
    );
  });

  test("все страницы используют один из известных вариантов ширины", () => {
    const unknown = [...widthByPage.entries()].filter(
      ([, width]) => !["app", "reading", "full"].includes(width),
    );

    expect(unknown).toEqual([]);
  });

  test("Page не добавляет внешних отступов, ломающих центровку", () => {
    expect(PAGE_COMPONENT).toContain("mx-auto");
    expect(PAGE_COMPONENT).toMatch(/px-4/);
  });
});
