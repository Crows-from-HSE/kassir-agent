import { afterEach, describe, expect, test } from "bun:test";
import { fireEvent, waitFor } from "@testing-library/react";
import { AgentChat } from "@/widgets/agent-chat";
import { mountWidget, type WidgetInstance } from "@/widgets/widget-launcher";

let instance: WidgetInstance | null = null;
const originalFetch = globalThis.fetch;

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

/** Минимальный контракт API: гость, мерчант и пустой чат. */
function stubFetch(): void {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url =
      typeof input === "string" ? input : input instanceof Request ? input.url : String(input);

    if (url.endsWith("/auth/guest")) {
      return json(
        {
          access_token: "tok",
          token_type: "Bearer",
          expires_at: "2026-12-31T00:00:00Z",
          guest: { id: "gst_1" },
        },
        201,
      );
    }

    if (url.includes("/merchants/")) {
      return json({
        id: "park-hotel",
        name: "Парк-отель",
        short_description: "Отель",
        description: "Отель",
        timezone: "Europe/Moscow",
        widget: {
          title: "Консьерж",
          greeting: "Привет!",
          primary_color: "#2e7d32",
          position: "right",
          quick_replies: [],
        },
      });
    }

    return json(
      {
        chat: {
          id: "cht_w1",
          merchant: { id: "park-hotel", name: "Парк-отель" },
          status: "active",
          created_at: "2026-12-05T17:00:00+03:00",
          last_message_at: "2026-12-05T17:00:00+03:00",
        },
        messages: [],
      },
      201,
    );
  }) as unknown as typeof fetch;
}

/** Панель живёт в Shadow DOM: `document.activeElement` там — это host. */
function focused(shadow: ShadowRoot | null | undefined): Element | null {
  return shadow?.activeElement ?? document.activeElement;
}

afterEach(() => {
  instance?.unmount();
  instance = null;
  globalThis.fetch = originalFetch;
  delete document.documentElement.dataset.theme;
  // Страховка: упавший тест не должен оставлять host следующему (глобальное состояние §7.3).
  for (const stale of document.querySelectorAll("#kassir-widget-host")) stale.remove();
});

describe("mountWidget", () => {
  test("монтирует Shadow DOM с провайдерами и открывает панель чата", async () => {
    stubFetch();

    const container = document.createElement("div");
    document.body.append(container);

    instance = mountWidget({
      merchantId: "park-hotel",
      apiBaseUrl: "http://127.0.0.1:4010",
      container,
      renderChat: (open) => <AgentChat merchantId="park-hotel" pollEnabled={open} />,
    });

    const shadow = instance.host.shadowRoot;
    expect(shadow).toBeTruthy();
    expect(shadow?.querySelector("style")?.textContent?.length).toBeGreaterThan(0);

    const toggle = await waitFor(() => {
      const button = shadow?.querySelector("button");
      expect(button).toBeTruthy();
      return button;
    });

    if (toggle) {
      fireEvent.click(toggle);
    }

    await waitFor(() => {
      expect(shadow?.textContent).toContain("Позвать человека");
    });

    instance.unmount();
    expect(container.querySelector("#kassir-widget-host")).toBeNull();
    instance = null;
    container.remove();
  });

  test("второй скрипт не создаёт вторую кнопку-лаунчер (§5.4)", async () => {
    stubFetch();

    const container = document.createElement("div");
    document.body.append(container);

    const first = mountWidget({
      merchantId: "park-hotel",
      apiBaseUrl: "http://127.0.0.1:4010",
      container,
    });
    const second = mountWidget({
      merchantId: "park-hotel",
      apiBaseUrl: "http://127.0.0.1:4010",
      container,
      position: "left",
    });

    expect(container.querySelectorAll("#kassir-widget-host").length).toBe(1);
    expect(second.host).toBe(first.host);
    await waitFor(() => expect(first.host.shadowRoot?.querySelectorAll("button").length).toBe(1));

    instance = second;
    instance.unmount();
    instance = null;

    expect(container.querySelector("#kassir-widget-host")).toBeNull();
    container.remove();
  });

  test("тёмная тема сайта переносится на host виджета (§5.2)", async () => {
    stubFetch();

    const container = document.createElement("div");
    document.body.append(container);
    document.documentElement.dataset.theme = "dark";

    instance = mountWidget({
      merchantId: "park-hotel",
      apiBaseUrl: "http://127.0.0.1:4010",
      container,
    });

    expect(instance.host.dataset.theme).toBe("dark");

    // Переключение на сайте подхватывается без перемонтирования.
    document.documentElement.dataset.theme = "light";
    await waitFor(() => expect(instance?.host.dataset.theme).toBe("light"));

    // «Системная» тема — снимаем атрибут, решает медиазапрос в токенах.
    delete document.documentElement.dataset.theme;
    await waitFor(() => expect(instance?.host.dataset.theme).toBeUndefined());
  });

  test("корень виджета: lang=ru и сброс наследуемых от продавца стилей (§5.2, §5.8)", () => {
    stubFetch();

    const container = document.createElement("div");
    document.body.append(container);

    instance = mountWidget({
      merchantId: "park-hotel",
      apiBaseUrl: "http://127.0.0.1:4010",
      container,
    });

    const root = [...(instance.host.shadowRoot?.children ?? [])].find(
      (element): element is HTMLElement =>
        element instanceof HTMLElement && element.tagName === "DIV",
    );
    expect(root?.getAttribute("lang")).toBe("ru");
    expect(root?.dir).toBe("ltr");
    expect(root?.style.direction).toBe("ltr");
    expect(root?.style.textAlign).toBe("left");
    // Кегль фиксируется в px: `html{font-size:10px}` продавца больше не сжимает виджет.
    expect(root?.style.fontSize).toBe("17.6px");

    container.remove();
  });

  test("панель — модальный диалог: focus-trap и возврат фокуса на лаунчер (§5.7)", async () => {
    stubFetch();

    const container = document.createElement("div");
    document.body.append(container);

    instance = mountWidget({
      merchantId: "park-hotel",
      apiBaseUrl: "http://127.0.0.1:4010",
      container,
      renderChat: () => (
        <div>
          <button type="button">Первая</button>
          <button type="button">Вторая</button>
        </div>
      ),
    });

    const shadow = instance.host.shadowRoot;
    const toggle = await waitFor(() => {
      const button = shadow?.querySelector("button") ?? null;
      expect(button).toBeTruthy();
      return button;
    });

    if (!toggle) return;
    fireEvent.click(toggle);

    const panel = await waitFor(() => {
      // Нативный `<dialog>`: роль `dialog` неявная, `aria-modal` — явный.
      const dialog = shadow?.querySelector<HTMLDialogElement>("dialog, [role='dialog']");
      expect(dialog).toBeTruthy();
      return dialog;
    });

    expect(panel?.getAttribute("aria-modal")).toBe("true");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(toggle.getAttribute("aria-controls")).toBe(panel?.id ?? "");

    const items = [...(panel?.querySelectorAll("button") ?? [])];
    const first = items[0];
    const last = items.at(-1);
    expect(first && last).toBeTruthy();
    if (!first || !last) return;

    // Tab с последнего элемента уходит на первый, а не в страницу под оверлеем.
    last.focus();
    fireEvent.keyDown(last, { key: "Tab" });
    expect(focused(shadow)).toBe(first);

    // Shift+Tab с первого — на последний.
    fireEvent.keyDown(first, { key: "Tab", shiftKey: true });
    expect(focused(shadow)).toBe(last);

    // Escape закрывает панель и возвращает фокус на кнопку-лаунчер.
    fireEvent.keyDown(last, { key: "Escape" });
    await waitFor(() => expect(shadow?.querySelector("dialog")).toBeNull());
    await waitFor(() => expect(focused(shadow)).toBe(toggle));

    container.remove();
  });
});
