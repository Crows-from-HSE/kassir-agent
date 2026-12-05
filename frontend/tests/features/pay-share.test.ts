import { describe, expect, test } from "bun:test";
import { payShare, sharePaymentScope } from "@/features/pay-share";
import { createApi } from "@/shared/api";
import { idempotenceKeys } from "@/shared/lib";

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

  test("без явного ключа повтор переиспользует ключ из sessionStorage", async () => {
    const keys: (string | null)[] = [];

    const fakeFetch = (async (input: RequestInfo | URL) => {
      const req = input instanceof Request ? input : null;
      keys.push(req?.headers.get("Idempotence-Key") ?? null);
      return new Response(
        JSON.stringify({
          payment_id: "pay_share_2",
          payment_url: "https://yookassa.ru/checkout/pay_share_2",
          amount: { value: "1000.00", currency: "RUB" },
          expires_at: "2026-12-05T20:00:00+03:00",
        }),
        { status: 201, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const api = createApi({ baseUrl: "http://api.test", fetch: fakeFetch });
    const token = "tok_persist";
    const shareId = "shr_persist";
    // Чистое состояние: тест не зависит от других сценариев и порядка файлов.
    idempotenceKeys.reset(sharePaymentScope(token, shareId));

    await payShare(api, { publicToken: token, shareId });
    // «Перезагрузка/повтор после таймаута»: тот же ключ, значит второй платёж не создаётся.
    await payShare(api, { publicToken: token, shareId });

    expect(keys).toHaveLength(2);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);

    // Явный сброс (протухшая ссылка) выдаёт новый ключ.
    idempotenceKeys.reset(sharePaymentScope(token, shareId));
    await payShare(api, { publicToken: token, shareId });
    expect(keys[2]).not.toBe(keys[0]);
  });
});
