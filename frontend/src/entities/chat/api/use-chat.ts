import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useApi } from "@/shared/api";
import { lastMessageId, mergeMessages } from "../model/blocks";
import type { ChatWithMessages, Message } from "../model/types";
import { chatKeys } from "./query-keys";

const POLL_INTERVAL_MS = 2500;
const MESSAGES_PAGE_SIZE = 50;
/** Защита от бесконечной пагинации, если бэкенд всегда отдаёт `has_more: true`. */
const MESSAGES_MAX_PAGES = 20;

/**
 * Поколение истории на чат. `reset` его увеличивает: ответ опроса,
 * отправленный до сброса, уже не имеет права вернуть удалённые сообщения
 * в кеш (гонка «сброс vs polling», §2.2 CORNER_CASES).
 */
const messageGenerations = new Map<string, number>();

const readGeneration = (chatId: string): number => messageGenerations.get(chatId) ?? 0;

const bumpGeneration = (chatId: string): void => {
  messageGenerations.set(chatId, readGeneration(chatId) + 1);
};

/**
 * Мои чаты. `merchantId` необязателен: без него возвращаются чаты со всеми
 * продавцами, с ним — только с выбранным.
 */
export function useChatsQuery(merchantId?: string) {
  const api = useApi();

  return useQuery({
    queryKey: chatKeys.list(merchantId),
    queryFn: () =>
      api.request((client) =>
        client.GET("/chats", {
          params: {
            query: {
              ...(merchantId ? { merchant_id: merchantId } : {}),
              limit: 30,
            },
          },
        }),
      ),
  });
}

/** Чат без сообщений. Без `chatId` запрос не уходит (`enabled: false`). */
export function useChatQuery(chatId: string | null) {
  const api = useApi();

  return useQuery({
    queryKey: chatKeys.detail(chatId ?? ""),
    enabled: Boolean(chatId),
    queryFn: () =>
      api.request((client) =>
        client.GET("/chats/{chat_id}", {
          params: { path: { chat_id: chatId ?? "" } },
        }),
      ),
  });
}

/** Карточка подтверждения. Без `confirmationId` запрос не уходит. */
export function useConfirmationQuery(confirmationId: string | null) {
  const api = useApi();

  return useQuery({
    queryKey: chatKeys.confirmation(confirmationId ?? ""),
    enabled: Boolean(confirmationId),
    queryFn: () =>
      api.request((client) =>
        client.GET("/confirmations/{confirmation_id}", {
          params: { path: { confirmation_id: confirmationId ?? "" } },
        }),
      ),
  });
}

function useDocumentVisible(): boolean {
  const [visible, setVisible] = useState(() => typeof document === "undefined" || !document.hidden);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const onVisibility = () => setVisible(!document.hidden);
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  return visible;
}

/**
 * Открывает (или переиспользует активный) чат с продавцом и складывает
 * начальную историю в кеш TanStack Query.
 */
export function useOpenChatMutation() {
  const api = useApi();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: { merchantId: string; pageUrl?: string }) =>
      api.request((client) =>
        client.POST("/chats", {
          body: {
            merchant_id: input.merchantId,
            ...(input.pageUrl ? { page_url: input.pageUrl } : {}),
          },
        }),
      ),
    onSuccess: (data) => {
      queryClient.setQueryData(chatKeys.open(data.chat.merchant.id), data);
      queryClient.setQueryData(chatKeys.detail(data.chat.id), data.chat);
      queryClient.setQueryData<Message[]>(chatKeys.messages(data.chat.id), data.messages ?? []);
    },
  });
}

/**
 * Единая точка открытия чата для экрана/виджета: при монтировании открывает
 * чат выбранного продавца и держит в кеше актуальный список сообщений.
 */
export function useEnsureChat(merchantId: string, pageUrl?: string) {
  const queryClient = useQueryClient();
  const cached = queryClient.getQueryData<ChatWithMessages>(chatKeys.open(merchantId));
  const openChat = useOpenChatMutation();
  const { mutate, isPending, isError, error, reset } = openChat;
  // StrictMode прогоняет эффект дважды: без идемпотентного ключа это второй
  // `POST /chats` и «сирота» на бэкенде (§2.4).
  const requestedFor = useRef<string | null>(null);

  useEffect(() => {
    if (!merchantId || cached) return;
    if (requestedFor.current === merchantId) return;
    requestedFor.current = merchantId;
    reset();
    mutate(
      { merchantId, pageUrl },
      {
        onError: () => {
          requestedFor.current = null;
        },
      },
    );
  }, [merchantId, pageUrl, cached, mutate, reset]);

  // Мутация переживает смену продавца: чужой ответ нельзя показывать (§2.5).
  const openedChat = openChat.data?.chat?.merchant?.id === merchantId ? openChat.data : undefined;

  return {
    chat: cached?.chat ?? openedChat?.chat ?? null,
    isLoading: !cached && isPending,
    isError,
    error,
    retry: () => {
      if (!merchantId || isPending) return;
      mutate({ merchantId, pageUrl });
    },
  };
}

/**
 * Опрос новых сообщений по `?after=`: работает только пока вкладка видима
 * и чат открыт (`enabled`). Склейка через `mergeMessages` без дубликатов.
 */
export function useChatMessagesQuery(chatId: string | null, enabled = true) {
  const api = useApi();
  const queryClient = useQueryClient();
  const isVisible = useDocumentVisible();

  return useQuery({
    queryKey: chatKeys.messages(chatId ?? ""),
    enabled: Boolean(chatId) && enabled,
    refetchInterval: enabled && isVisible ? POLL_INTERVAL_MS : false,
    queryFn: async () => {
      if (!chatId) return [] as Message[];
      const key = chatKeys.messages(chatId);
      const startedAtGeneration = readGeneration(chatId);

      // `has_more` нельзя игнорировать: иначе «середина» истории теряется
      // навсегда, как только между тиками пришло больше `limit` сообщений.
      const batch: Message[] = [];
      let after = lastMessageId(queryClient.getQueryData<Message[]>(key) ?? []);
      for (let page = 0; page < MESSAGES_MAX_PAGES; page += 1) {
        // Курсор страницы зависит от предыдущей: параллельно нельзя.
        // eslint-disable-next-line no-await-in-loop
        const response = await api.request((client) =>
          client.GET("/chats/{chat_id}/messages", {
            params: {
              path: { chat_id: chatId },
              query: after ? { after, limit: MESSAGES_PAGE_SIZE } : { limit: MESSAGES_PAGE_SIZE },
            },
          }),
        );
        batch.push(...(response.messages ?? []));
        const cursor = lastMessageId(response.messages ?? []);
        if (!response.has_more || !cursor) break;
        after = cursor;
      }

      // Пока шёл запрос, чат сбросили: ответ описывает уже удалённую историю.
      if (readGeneration(chatId) !== startedAtGeneration) {
        return queryClient.getQueryData<Message[]>(key) ?? [];
      }

      // Единственный источник правды — кеш. Возвращаем не «снимок до сети»,
      // иначе ответ опроса затрёт сообщения, дописанные мутациями (§2.1).
      return (
        queryClient.setQueryData<Message[]>(key, (prev) => mergeMessages(prev ?? [], batch)) ??
        batch
      );
    },
  });
}

export function useResetChatMutation(chatId: string | null) {
  const api = useApi();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: () => {
      if (!chatId) throw new Error("Чат не открыт");
      return api.request((client) =>
        client.POST("/chats/{chat_id}/reset", {
          params: { path: { chat_id: chatId } },
        }),
      );
    },
    onMutate: async () => {
      if (!chatId) return;
      // Новое поколение: ответ текущего тика уже неактуален.
      bumpGeneration(chatId);
    },
    onSuccess: (data) => {
      if (!chatId) return;
      queryClient.setQueryData<Message[]>(chatKeys.messages(chatId), data.messages ?? []);
    },
  });
}
