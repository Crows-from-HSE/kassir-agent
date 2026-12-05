import { afterEach, describe, expect, test } from "bun:test";
import { fireEvent, waitFor } from "@testing-library/react";
import { AgentChat } from "@/widgets/agent-chat";
import { mountWidget, type WidgetInstance } from "@/widgets/widget-launcher";

let instance: WidgetInstance | null = null;
const originalFetch = globalThis.fetch;

afterEach(() => {
  instance?.unmount();
  instance = null;
  globalThis.fetch = originalFetch;
});

describe("mountWidget", () => {
  test("монтирует Shadow DOM с провайдерами и открывает панель чата", async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url =
        typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/auth/guest")) {
        return new Response(
          JSON.stringify({
            access_token: "tok",
            token_type: "Bearer",
            expires_at: "2026-12-31T00:00:00Z",
            guest: { id: "gst_1" },
          }),
          { status: 201, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith("/merchants/park-hotel")) {
        return new Response(
          JSON.stringify({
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
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          chat: {
            id: "cht_w1",
            merchant: { id: "park-hotel", name: "Парк-отель" },
            status: "active",
            created_at: "2026-12-05T17:00:00+03:00",
            last_message_at: "2026-12-05T17:00:00+03:00",
          },
          messages: [],
        }),
        { status: 201, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;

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
});
