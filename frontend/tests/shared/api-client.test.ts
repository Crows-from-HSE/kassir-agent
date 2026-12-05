import { describe, expect, test } from "bun:test";
import { ApiError, createApi } from "@/shared/api";

const json = (body: unknown, status: number): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

describe("api client", () => {
  test("на 401 получает нового гостя и повторяет запрос ровно один раз", async () => {
    let token: string | null = "expired";
    let calls = 0;

    const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls += 1;
      const headers =
        input instanceof Request ? new Headers(input.headers) : new Headers(init?.headers);
      if (headers.get("Authorization") !== "Bearer fresh") {
        return json({ code: "unauthorized", message: "Токен истёк" }, 401);
      }
      return json({ messages: [], has_more: false }, 200);
    }) as unknown as typeof fetch;

    const api = createApi({
      baseUrl: "http://api.test",
      tokenStore: { get: () => token },
      onUnauthorized: async () => {
        token = "fresh";
        return token;
      },
      fetch: fakeFetch,
    });

    const result = await api.request((client) =>
      client.GET("/chats/{chat_id}/messages", {
        params: { path: { chat_id: "cht_1" } },
      }),
    );

    expect(calls).toBe(2);
    expect(result.messages).toEqual([]);
  });

  test("ошибка контракта превращается в ApiError с русским текстом", async () => {
    const fakeFetch = (async () =>
      json({ code: "conflict", message: "Агент уже отвечает" }, 409)) as unknown as typeof fetch;

    const api = createApi({ baseUrl: "http://api.test", fetch: fakeFetch });

    const error = await api
      .request((client) => client.GET("/me"))
      .then(() => null)
      .catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe("conflict");
    expect((error as ApiError).isBusy).toBe(true);
    expect((error as ApiError).status).toBe(409);
  });

  test("сетевая ошибка не теряется", async () => {
    const fakeFetch = (async () => {
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch;

    const api = createApi({ baseUrl: "http://api.test", fetch: fakeFetch });

    const error = await api.request((client) => client.GET("/me")).catch((cause) => cause);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).isNetwork).toBe(true);
  });
});
