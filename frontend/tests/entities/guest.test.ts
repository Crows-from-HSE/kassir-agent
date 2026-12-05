import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { createElement, type ReactElement, type ReactNode } from "react";
import { guestKeys, useGuestProfileQuery, useUpdateGuestProfileMutation } from "@/entities/guest";
import type { Guest } from "@/entities/guest";
import { ApiError, ApiProvider, createApi, createQueryClient } from "@/shared/api";
import type { ApiProviderProps } from "@/shared/api";

afterEach(cleanup);

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const PROFILE: Guest = {
  id: "gst_1Ab2Cd",
  name: "Артём",
  phone: "+79990000000",
  room: "214",
  preferences: { allergies: ["орехи"], notes: "Предпочитает вечернее время" },
  created_at: "2026-12-05T17:00:00+03:00",
};

interface Harness {
  queryClient: QueryClient;
  wrapper: (props: { children: ReactNode }) => ReactElement;
}

/** Клиент + QueryClient с той же политикой ретраев, что в приложении. */
const setup = (fetchImpl: typeof fetch): Harness => {
  const api = createApi({ baseUrl: "http://api.test", fetch: fetchImpl });
  const queryClient = createQueryClient();
  const wrapper = ({ children }: { children: ReactNode }): ReactElement =>
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(ApiProvider, { client: api } as ApiProviderProps, children),
    );
  return { queryClient, wrapper };
};

const requestOf = (input: RequestInfo | URL, init?: RequestInit): Request =>
  input instanceof Request ? input : new Request(input, init);

describe("useGuestProfileQuery", () => {
  test("успешный GET /me отдаёт профиль гостя", async () => {
    const calls: string[] = [];

    const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = requestOf(input, init);
      calls.push(`${request.method} ${new URL(request.url).pathname}`);
      return json(PROFILE);
    }) as unknown as typeof fetch;

    const { wrapper } = setup(fakeFetch);
    const { result } = renderHook(() => useGuestProfileQuery(), { wrapper });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(calls).toEqual(["GET /me"]);
    expect(result.current.data).toEqual(PROFILE);
  });

  test("401 превращается в ApiError и не ретраится", async () => {
    let calls = 0;

    const fakeFetch = (async () => {
      calls += 1;
      return json({ code: "unauthorized", message: "Токен истёк" }, 401);
    }) as unknown as typeof fetch;

    const { wrapper } = setup(fakeFetch);
    const { result } = renderHook(() => useGuestProfileQuery(), { wrapper });

    await waitFor(() => expect(result.current.isError).toBe(true));

    const error = result.current.error;
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(401);
    expect((error as ApiError).isUnauthorized).toBe(true);
    expect((error as ApiError).message).toBe("Токен истёк");
    expect(calls).toBe(1);
  });
});

describe("useUpdateGuestProfileMutation", () => {
  test("PATCH /me отправляет только изменённые поля и обновляет кеш", async () => {
    const captured: { method: string; body: unknown } = { method: "", body: null };
    const updated: Guest = { ...PROFILE, room: "215" };

    const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = requestOf(input, init);
      captured.method = request.method;
      captured.body = await request.json();
      return json(updated);
    }) as unknown as typeof fetch;

    const { queryClient, wrapper } = setup(fakeFetch);
    queryClient.setQueryData<Guest>(guestKeys.me(), PROFILE);

    const { result } = renderHook(() => useUpdateGuestProfileMutation(), { wrapper });

    act(() => {
      result.current.mutate({ room: "215" });
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(captured.method).toBe("PATCH");
    expect(captured.body).toEqual({ room: "215" });
    expect(queryClient.getQueryData(guestKeys.me())).toEqual(updated);
  });

  test("422 не портит кеш профиля и приходит как ApiError", async () => {
    const captured: { body: unknown } = { body: null };

    const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = requestOf(input, init);
      captured.body = await request.json();
      return json({ code: "validation_error", message: "Некорректный email" }, 422);
    }) as unknown as typeof fetch;

    const { queryClient, wrapper } = setup(fakeFetch);
    queryClient.setQueryData<Guest>(guestKeys.me(), PROFILE);

    const { result } = renderHook(() => useUpdateGuestProfileMutation(), { wrapper });

    act(() => {
      result.current.mutate({ email: "не-email" });
    });
    await waitFor(() => expect(result.current.isError).toBe(true));

    const error = result.current.error;
    expect(captured.body).toEqual({ email: "не-email" });
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(422);
    expect((error as ApiError).code).toBe("validation_error");
    expect(queryClient.getQueryData(guestKeys.me())).toEqual(PROFILE);
  });
});
