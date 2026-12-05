import { afterEach, describe, expect, test } from "bun:test";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, renderHook, screen, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import {
  chatKeys,
  lastMessageId,
  mergeMessages,
  useChatMessagesQuery,
  useResetChatMutation,
  type Message,
  type MessageBlock,
} from "@/entities/chat";
import { useSendMessageMutation } from "@/features/send-message";
import { ApiProvider, createApi, createQueryClient } from "@/shared/api";
import { BlockRenderer } from "@/widgets/agent-chat/ui/blocks/block-renderer";

afterEach(() => {
  cleanup();
});

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const message = (id: string, role: Message["role"] = "agent"): Message => ({
  id,
  chat_id: "cht_1",
  role,
  created_at: "2026-12-05T17:00:00+03:00",
  text: id,
  blocks: [],
});

const requestUrl = (input: RequestInfo | URL): URL =>
  new URL(
    typeof input === "string" ? input : input instanceof Request ? input.url : String(input),
    "http://api.test",
  );

const requestMethod = (input: RequestInfo | URL, init?: RequestInit): string =>
  (input instanceof Request ? input.method : (init?.method ?? "GET")).toUpperCase();

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((fulfil) => {
    resolve = fulfil;
  });
  return { promise, resolve };
}

/** Обёртка «как в приложении», но без ретраев: гонки не должны ждать backoff. */
function createHarness(fetchImpl: typeof fetch) {
  const api = createApi({ baseUrl: "http://api.test", fetch: fetchImpl });
  const queryClient = createQueryClient();
  queryClient.setDefaultOptions({
    queries: { retry: false, retryDelay: 0, refetchOnWindowFocus: false },
  });

  const wrapper = ({ children }: { readonly children: ReactNode }): ReactNode =>
    createElement(
      ApiProvider,
      { client: api },
      createElement(QueryClientProvider, { client: queryClient }, children),
    );

  return { wrapper, queryClient };
}

describe("mergeMessages", () => {
  test("добавляет только новые сообщения, сохраняя порядок", () => {
    const current = [message("msg_1"), message("msg_2")];
    const merged = mergeMessages(current, [message("msg_2"), message("msg_3")]);
    expect(merged.map((item) => item.id)).toEqual(["msg_1", "msg_2", "msg_3"]);
  });

  test("без новых сообщений возвращает тот же массив", () => {
    const current = [message("msg_1")];
    expect(mergeMessages(current, [message("msg_1")])).toBe(current);
  });

  test("пустой ответ не меняет историю", () => {
    const current = [message("msg_1")];
    expect(mergeMessages(current, [])).toBe(current);
  });

  test("частичный контракт без blocks не роняет склейку", () => {
    const current = [message("msg_1")];
    const broken = { ...message("msg_2"), blocks: undefined } as unknown as Message;
    expect(mergeMessages(current, [broken]).map((item) => item.id)).toEqual(["msg_1", "msg_2"]);
  });

  test("сообщение с более ранним created_at встаёт на своё место, а не в конец", () => {
    const later: Message = { ...message("msg_3"), created_at: "2026-12-05T17:10:00+03:00" };
    const earlier: Message = { ...message("msg_2"), created_at: "2026-12-05T17:05:00+03:00" };
    const merged = mergeMessages([message("msg_1"), later], [earlier]);
    expect(merged.map((item) => item.id)).toEqual(["msg_1", "msg_2", "msg_3"]);
  });
});

describe("lastMessageId", () => {
  test("курсор — id последнего сообщения", () => {
    expect(lastMessageId([message("msg_1"), message("msg_2")])).toBe("msg_2");
  });

  test("для пустой истории курсора нет", () => {
    expect(lastMessageId([])).toBeUndefined();
  });
});

describe("гонки кеша сообщений", () => {
  test("ответ опроса, прилетевший после reset, не воскрешает удалённую историю", async () => {
    const stalePoll = deferred<Response>();
    let messagesCalls = 0;

    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      const method = requestMethod(input, init);

      if (method === "POST" && url.pathname === "/chats/cht_1/reset") {
        return json({ messages: [], has_more: false });
      }
      if (method === "GET" && url.pathname === "/chats/cht_1/messages") {
        messagesCalls += 1;
        if (messagesCalls === 1) return json({ messages: [message("msg_1")], has_more: false });
        return stalePoll.promise;
      }
      return json({ code: "not_found", message: "Не найдено" }, 404);
    }) as unknown as typeof fetch;

    const { wrapper } = createHarness(fetchImpl);
    const { result } = renderHook(
      () => ({
        messages: useChatMessagesQuery("cht_1"),
        reset: useResetChatMutation("cht_1"),
      }),
      { wrapper },
    );

    await waitFor(() => {
      expect(result.current.messages.data?.map((item) => item.id)).toEqual(["msg_1"]);
    });

    let poll: Promise<unknown> = Promise.resolve();
    await act(async () => {
      poll = result.current.messages.refetch();
      await result.current.reset.mutateAsync();
    });
    await waitFor(() => {
      expect(result.current.messages.data).toEqual([]);
    });

    // Опрос начался до сброса и вернул «доисторический» снимок.
    await act(async () => {
      stalePoll.resolve(json({ messages: [message("msg_1")], has_more: false }));
      await poll;
    });

    await waitFor(() => {
      expect(result.current.messages.data).toEqual([]);
    });
  });

  test("ответ опроса не удаляет сообщение, отправленное во время тика", async () => {
    const stalePoll = deferred<Response>();
    let messagesCalls = 0;

    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      const method = requestMethod(input, init);

      if (method === "POST" && url.pathname === "/chats/cht_1/messages") {
        return json({ messages: [message("msg_2", "guest")], has_more: false });
      }
      if (method === "GET" && url.pathname === "/chats/cht_1/messages") {
        messagesCalls += 1;
        if (messagesCalls === 1) return json({ messages: [message("msg_1")], has_more: false });
        return stalePoll.promise;
      }
      return json({ code: "not_found", message: "Не найдено" }, 404);
    }) as unknown as typeof fetch;

    const { wrapper } = createHarness(fetchImpl);
    const { result } = renderHook(
      () => ({
        messages: useChatMessagesQuery("cht_1"),
        send: useSendMessageMutation("cht_1"),
      }),
      { wrapper },
    );

    await waitFor(() => {
      expect(result.current.messages.data?.map((item) => item.id)).toEqual(["msg_1"]);
    });

    let poll: Promise<unknown> = Promise.resolve();
    await act(async () => {
      poll = result.current.messages.refetch();
      await result.current.send.mutateAsync({ text: "Хочу ужин" });
    });
    await waitFor(() => {
      expect(result.current.messages.data?.map((item) => item.id)).toEqual(["msg_1", "msg_2"]);
    });

    // Тик опроса начался до отправки и новых сообщений не содержит.
    await act(async () => {
      stalePoll.resolve(json({ messages: [], has_more: false }));
      await poll;
    });

    await waitFor(() => {
      expect(result.current.messages.data?.map((item) => item.id)).toEqual(["msg_1", "msg_2"]);
    });
  });

  test("has_more добирает всю страницу, а не оставляет дырку в истории", async () => {
    const afterCalls: (string | null)[] = [];
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = requestUrl(input);
      if (url.pathname === "/chats/cht_1/messages") {
        const after = url.searchParams.get("after");
        afterCalls.push(after);
        if (after === null) {
          return json({ messages: [message("msg_1"), message("msg_2")], has_more: true });
        }
        return json({ messages: [message("msg_3")], has_more: false });
      }
      return json({ code: "not_found", message: "Не найдено" }, 404);
    }) as unknown as typeof fetch;

    const { wrapper, queryClient } = createHarness(fetchImpl);
    queryClient.setQueryData<Message[]>(chatKeys.messages("cht_1"), []);

    const { result } = renderHook(() => useChatMessagesQuery("cht_1"), { wrapper });

    await waitFor(() => {
      expect(result.current.data?.map((item) => item.id)).toEqual(["msg_1", "msg_2", "msg_3"]);
    });
    expect(afterCalls).toEqual([null, "msg_2"]);
  });
});

const noop = () => {};

describe("UnknownBlock", () => {
  test("неизвестный тип блока показывает заглушку вместо падения чата", () => {
    const block = { type: "promo", title: "Скидка 20%" } as unknown as MessageBlock;

    render(
      createElement(BlockRenderer, {
        block,
        onSelectOption: noop,
        onDecideConfirmation: noop,
      }),
    );

    expect(screen.getByText("Новый блок от консьержа")).toBeTruthy();
    expect(screen.getByText(/тип «promo»/)).toBeTruthy();
  });
});
