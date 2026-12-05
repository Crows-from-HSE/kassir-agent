import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { ApiError, createApi, type ApiClient, type ApiResponse } from "@/shared/api";
import { env } from "@/shared/lib";
import { readStaffToken } from "../lib/session";
import type { EscalationStatus, OperationList } from "../model/types";
import { staffKeys } from "./query-keys";

/**
 * Клиент кабинета продавца: `Authorization: Bearer <STAFF_TOKEN>`.
 *
 * Намеренно **не** берём `useApi()` — там гостевой токен и автосоздание гостя
 * на 401. Для продавца такое поведение было бы утечкой: 401 значит «неверный
 * токен сотрудника», а не «заведи нового гостя».
 */
export function useStaffApi(): ApiClient {
  return useMemo(
    () =>
      createApi({
        baseUrl: env.apiBaseUrl,
        tokenStore: { get: () => readStaffToken() },
      }),
    [],
  );
}

const canRequest = (merchantId: string, token: string | null): boolean =>
  Boolean(merchantId) && Boolean(token);

export function useStaffEscalationsQuery(
  merchantId: string,
  token: string | null,
  status: EscalationStatus | "all" = "open",
) {
  const api = useStaffApi();

  return useQuery({
    queryKey: staffKeys.escalations(merchantId, status),
    enabled: canRequest(merchantId, token),
    refetchInterval: 10_000,
    queryFn: () =>
      api.request((client) =>
        client.GET("/staff/merchants/{merchant_id}/escalations", {
          params: { path: { merchant_id: merchantId }, query: { status } },
        }),
      ),
  });
}

export function useStaffChatQuery(merchantId: string, chatId: string | null, token: string | null) {
  const api = useStaffApi();

  return useQuery({
    queryKey: staffKeys.chat(merchantId, chatId ?? ""),
    enabled: canRequest(merchantId, token) && Boolean(chatId),
    // Гость может писать, пока сотрудник смотрит переписку: без опроса
    // новые сообщения видно только после перезагрузки страницы.
    refetchInterval: 5_000,
    queryFn: () =>
      api.request((client) =>
        client.GET("/staff/merchants/{merchant_id}/chats/{chat_id}", {
          params: { path: { merchant_id: merchantId, chat_id: chatId ?? "" } },
        }),
      ),
  });
}

export function useStaffReplyMutation(merchantId: string, chatId: string | null) {
  const api = useStaffApi();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (text: string) => {
      if (!chatId) throw new Error("Чат не выбран");
      return api.request((client) =>
        client.POST("/staff/merchants/{merchant_id}/chats/{chat_id}/messages", {
          params: { path: { merchant_id: merchantId, chat_id: chatId } },
          body: { text },
        }),
      );
    },
    onSuccess: () => {
      if (!chatId) return;
      void queryClient.invalidateQueries({ queryKey: staffKeys.chat(merchantId, chatId) });
      void queryClient.invalidateQueries({ queryKey: staffKeys.all });
    },
  });
}

export function useStaffResolveMutation(merchantId: string, chatId: string | null) {
  const api = useStaffApi();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: () => {
      if (!chatId) throw new Error("Чат не выбран");
      return api.request((client) =>
        client.POST("/staff/merchants/{merchant_id}/escalations/{chat_id}/resolve", {
          params: { path: { merchant_id: merchantId, chat_id: chatId } },
        }),
      );
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: staffKeys.all });
    },
  });
}

export function useStaffOperationsQuery(merchantId: string, token: string | null) {
  const api = useStaffApi();

  return useQuery({
    queryKey: staffKeys.operations(merchantId),
    enabled: canRequest(merchantId, token),
    // Контракт допускает `text/csv` на том же пути, поэтому JSON-ветку
    // фиксируем явно: CSV забирается отдельной функцией ниже.
    queryFn: () =>
      api.request<OperationList>(
        (client) =>
          client.GET("/staff/merchants/{merchant_id}/operations", {
            params: { path: { merchant_id: merchantId }, query: { limit: 50 } },
          }) as unknown as Promise<ApiResponse<OperationList>>,
      ),
  });
}

/** CSV отдаётся как `text/csv`, поэтому парсим вручную, а не через JSON-обёртку. */
export async function fetchStaffOperationsCsv(api: ApiClient, merchantId: string): Promise<string> {
  const result = await api.raw.GET("/staff/merchants/{merchant_id}/operations", {
    params: { path: { merchant_id: merchantId }, query: { format: "csv" } },
    parseAs: "text",
  });

  if (!result.response.ok) throw ApiError.from(result.error, result.response.status);
  return typeof result.data === "string" ? result.data : "";
}

export function useStaffSubscriptionsQuery(merchantId: string, token: string | null) {
  const api = useStaffApi();

  return useQuery({
    queryKey: staffKeys.subscriptions(merchantId),
    enabled: canRequest(merchantId, token),
    queryFn: () =>
      api.request((client) =>
        client.GET("/staff/merchants/{merchant_id}/subscriptions", {
          params: { path: { merchant_id: merchantId } },
        }),
      ),
  });
}

export function useStaffBillMutation(merchantId: string) {
  const api = useStaffApi();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (subscriptionId: string) =>
      api.request((client) =>
        client.POST("/staff/merchants/{merchant_id}/subscriptions/{subscription_id}/bill", {
          params: { path: { merchant_id: merchantId, subscription_id: subscriptionId } },
        }),
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: staffKeys.all });
    },
  });
}
