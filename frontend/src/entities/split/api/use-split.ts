import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useApi } from "@/shared/api";
import type { CreateSplitRequest } from "../model/types";
import { isSplitSettled } from "../model/status";
import { splitKeys } from "./query-keys";

/**
 * Предел автоматического опроса публичного сбора: 20 обновлений по 3 с ≈ минута.
 * Дальше статус можно обновить кнопкой вручную — иначе `expired`-сбор
 * опрашивался бы вечно и штормил API (§3.5).
 */
export const PUBLIC_SPLIT_POLL_LIMIT = 20;

export function usePublicSplitQuery(publicToken: string) {
  const api = useApi();

  return useQuery({
    queryKey: splitKeys.public(publicToken),
    enabled: Boolean(publicToken),
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      if (status && isSplitSettled(status)) return false;
      const attempts = query.state.dataUpdateCount + query.state.errorUpdateCount;
      if (attempts >= PUBLIC_SPLIT_POLL_LIMIT) return false;
      return 3000;
    },
    queryFn: () =>
      api.request((client) =>
        client.GET("/public/splits/{public_token}", {
          params: { path: { public_token: publicToken } },
        }),
      ),
  });
}

export function useSplitQuery(splitId: string | null) {
  const api = useApi();

  return useQuery({
    queryKey: splitKeys.detail(splitId ?? ""),
    enabled: Boolean(splitId),
    queryFn: () =>
      api.request((client) =>
        client.GET("/splits/{split_id}", {
          params: { path: { split_id: splitId ?? "" } },
        }),
      ),
  });
}

export function useCreateSplitMutation() {
  const api = useApi();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: CreateSplitRequest & { idempotenceKey?: string }) => {
      const { idempotenceKey, ...body } = input;
      return api.request((client) =>
        client.POST("/splits", {
          body,
          ...(idempotenceKey ? { headers: { "Idempotence-Key": idempotenceKey } } : {}),
        }),
      );
    },
    onSuccess: (split) => {
      queryClient.setQueryData(splitKeys.detail(split.id), split);
    },
  });
}

export function useCoverSplitMutation() {
  const api = useApi();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (splitId: string) =>
      api.request((client) =>
        client.POST("/splits/{split_id}/cover", {
          params: { path: { split_id: splitId } },
        }),
      ),
    onSuccess: (_data, splitId) => {
      void queryClient.invalidateQueries({ queryKey: splitKeys.detail(splitId) });
    },
  });
}

export function useCancelSplitMutation() {
  const api = useApi();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (splitId: string) =>
      api.request((client) =>
        client.POST("/splits/{split_id}/cancel", {
          params: { path: { split_id: splitId } },
        }),
      ),
    onSuccess: (_data, splitId) => {
      void queryClient.invalidateQueries({ queryKey: splitKeys.detail(splitId) });
    },
  });
}
