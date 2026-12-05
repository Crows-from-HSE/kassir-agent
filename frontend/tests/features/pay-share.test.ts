import { describe, expect, test } from "bun:test";
import { payShare } from "@/features/pay-share";
import { createApi } from "@/shared/api";

describe("payShare", () => {
  test("передаёт Idempotence-Key, имя и email для чека по 54-ФЗ", async () => {
    const captured: { key: string | null; body: Record<string, unknown> | null } = {
      key: null,
      body: null,
    };

    const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = input instanceof Request ? input : null;
      captured.key = req
        ? req.headers.get("Idempotence-Key")
        : new Headers(init?.headers).get("Idempotence-Key");
      captured.body = req
        ? ((await req.json()) as Record<string, unknown>)
        : (JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);

      return new Response(
        JSON.stringify({
          payment_id: "pay_share_1",
          payment_url: "https://yookassa.ru/checkout/pay_share_1",
          amount: { value: "1000.00", currency: "RUB" },
          expires_at: "2026-12-05T20:00:00+03:00",
        }),
        { status: 201, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const api = createApi({ baseUrl: "http://api.test", fetch: fakeFetch });

    const link = await payShare(api, {
      publicToken: "tok_abc",
      shareId: "shr_3",
      payerName: "Олег",
      payerEmail: "oleg@example.com",
      idempotenceKey: "idem-fixed-123",
    });

    expect(link.payment_id).toBe("pay_share_1");
    expect(captured.key).toBe("idem-fixed-123");
    expect(captured.body).toEqual({
      payer_name: "Олег",
      payer_email: "oleg@example.com",
    });
  });
});
