import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fireEvent, waitFor } from "@testing-library/react";
import { AgentChat } from "@/widgets/agent-chat";
import { mountWidget, type WidgetInstance } from "@/widgets/widget-launcher";

/**
 * Issue #21: демо-сайт продавца — **статическая** страница, на которую
 * консьерж встраивается ровно одной строкой `<script>`.
 *
 * Тест держит два инварианта, которые легко потерять:
 *  1. страница не превращается в SPA (нет `#root`, нет `type="module"`,
 *     нет бандлера) — иначе «одна строка» перестаёт быть правдой;
 *  2. виджет монтируется в изолированный Shadow DOM и не зависит от CSS страницы.
 */
const ROOT = resolve(import.meta.dir, "../..");
const PAGE_PATH = join(ROOT, "public", "demo-hotel.html");
const SNIPPET = '<script src="/widget.js" data-merchant="park-hotel" async>';

let instance: WidgetInstance | null = null;
const originalFetch = globalThis.fetch;

afterEach(() => {
  instance?.unmount();
  instance = null;
  globalThis.fetch = originalFetch;
});

const readPage = (): string => readFileSync(PAGE_PATH, "utf8");

describe("demo-hotel.html", () => {
  test("виджет подключается ровно одной строкой", () => {
    const html = readPage();
    const scripts = html.match(/<script\b[^>]*>/g) ?? [];

    expect(scripts).toHaveLength(1);
    expect(scripts[0]).toBe(SNIPPET);
    expect(html).toContain('data-merchant="park-hotel"');
    expect(scripts[0]).toContain("async");
  });

  test("это статическая страница, а не SPA", () => {
    const html = readPage();

    expect(html).not.toContain('id="root"');
    expect(html).not.toMatch(/type="module"/);
    expect(html).not.toMatch(/src="\/src\//);
    expect(html).not.toMatch(/\bimport\s+/);
    expect(html).toMatch(/<html lang="ru">/);
    expect(html).toContain('name="viewport"');
  });

  test("никаких внешних запросов: стили и шрифты — системные", () => {
    const html = readPage();
    const external = html.match(/https?:\/\/[^\s"'<>]+/g) ?? [];

    // Единственное исключение — текст «демо» в комментариях/ссылке tel:.
    expect(external).toEqual([]);
    expect(html).toContain("system-ui");
  });

  test("внутри страницы виджет монтируется в Shadow DOM и открывается", async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url =
        typeof input === "string" ? input : input instanceof Request ? input.url : String(input);

      if (url.endsWith("/merchants/park-hotel")) {
        return new Response(
          JSON.stringify({
            id: "park-hotel",
            name: "Парк-отель «Сосны»",
            short_description: "Ресторан, спа, прокат",
            description: "Демо-отель",
            timezone: "Europe/Moscow",
            widget: {
              title: "Консьерж отеля",
              greeting: "Здравствуйте!",
              primary_color: "#1f6f4a",
              position: "right",
              quick_replies: [],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      if (url.endsWith("/auth/guest")) {
        return new Response(
          JSON.stringify({
            access_token: "tok",
            token_type: "Bearer",
            expires_at: "2027-01-01T00:00:00Z",
            guest: { id: "gst_1" },
          }),
          { status: 201, headers: { "content-type": "application/json" } },
        );
      }

      return new Response(
        JSON.stringify({
          chat: {
            id: "cht_demo",
            merchant: { id: "park-hotel", name: "Парк-отель «Сосны»" },
            status: "active",
            created_at: "2026-12-05T17:00:00+03:00",
            last_message_at: "2026-12-05T17:00:00+03:00",
          },
          messages: [],
        }),
        { status: 201, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    // Имитируем страницу продавца: свойство `body { font-size: 10px }` и т.п.
    const page = document.createElement("div");
    page.innerHTML = readPage()
      .replace(/[\s\S]*<body[^>]*>/, "")
      .replace(/<\/body>[\s\S]*/, "");
    document.body.append(page);

    // Узкая колонка продавца: мобильная панель не должна зависеть от неё.
    const container = document.createElement("div");
    container.style.width = "320px";
    page.append(container);

    instance = mountWidget({
      merchantId: "park-hotel",
      apiBaseUrl: "http://127.0.0.1:4010",
      container,
      renderChat: (open) => <AgentChat merchantId="park-hotel" pollEnabled={open} />,
    });

    const shadow = instance.host.shadowRoot;
    expect(shadow).toBeTruthy();
    // Стили виджета живут в shadow root, а не в документе продавца.
    expect(shadow?.querySelector("style")).toBeTruthy();
    expect(document.querySelectorAll("style").length).toBe(0);

    const toggle = await waitFor(() => {
      const button = shadow?.querySelector("button");
      expect(button).toBeTruthy();
      return button;
    });
    if (toggle) fireEvent.click(toggle);

    await waitFor(() => {
      expect(shadow?.textContent).toContain("Позвать человека");
    });

    // Мобильный fullscreen: базовые классы панели — `fixed inset-0` на весь
    // вьюпорт (с safe-area), а «карточка в углу» включается только с `sm:`.
    // Так панель не зажата в 320px колонку страницы продавца.
    const panel = await waitFor(() => {
      const dialog = shadow?.querySelector("dialog");
      expect(dialog).toBeTruthy();
      return dialog;
    });
    const classes = panel?.className ?? "";
    expect(classes).toContain("fixed inset-0");
    expect(classes).toContain("h-[100dvh]");
    expect(classes).toContain("w-full");
    expect(classes).toContain("pt-[env(safe-area-inset-top)]");
    expect(classes).toContain("pb-[env(safe-area-inset-bottom)]");
    expect(classes).toContain("sm:w-96");

    instance.unmount();
    instance = null;
    page.remove();
  });
});
