import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useApi } from "@/shared/api";
import type { OrderStatus } from "../model/types";
import { orderKeys } from "./query-keys";

export interface OrdersFilter {
  merchantId?: string;
  status?: OrderStatus;
}

export function useOrdersQuery(filter: OrdersFilter = {}) {
  const api = useApi();

  return useQuery({
    queryKey: orderKeys.list({ merchantId: filter.merchantId, status: filter.status }),
    queryFn: () =>
      api.request((client) =>
        client.GET("/orders", {
          params: {
            query: {
              ...(filter.merchantId ? { merchant_id: filter.merchantId } : {}),
              ...(filter.status ? { status: [filter.status] } : {}),
              limit: 30,
            },
          },
        }),
      ),
  });
}

export function useOrderQuery(orderId: string | null) {
  const api = useApi();

  return useQuery({
    queryKey: orderKeys.detail(orderId ?? ""),
    enabled: Boolean(orderId),
    queryFn: () =>
      api.request((client) =>
        client.GET("/orders/{order_id}", {
          params: { path: { order_id: orderId ?? "" } },
        }),
      ),
  });
}

export interface CancelOrderInput {
  readonly orderId: string;
  readonly reason?: string;
  /** Ключ можно передать извне: повтор после таймаута не создаст вторую карточку. */
  readonly idempotenceKey?: string;
}

export function useCancelOrderMutation() {
  const api = useApi();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: CancelOrderInput) =>
      api.request((client) =>
        client.POST("/orders/{order_id}/cancel", {
          params: { path: { order_id: input.orderId } },
          body: input.reason ? { reason: input.reason } : {},
          ...(input.idempotenceKey ? { headers: { "Idempotence-Key": input.idempotenceKey } } : {}),
        }),
      ),
    onSuccess: (_data, variables) => {
      void queryClient.invalidateQueries({ queryKey: orderKeys.detail(variables.orderId) });
      void queryClient.invalidateQueries({ queryKey: orderKeys.lists() });
    },
  });
}

export interface RenewPaymentLinkInput {
  readonly orderId: string;
  readonly idempotenceKey?: string;
}

export function useRenewPaymentLinkMutation() {
  const api = useApi();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: RenewPaymentLinkInput) =>
      api.request((client) =>
        client.POST("/orders/{order_id}/payment-link", {
          params: { path: { order_id: input.orderId } },
          ...(input.idempotenceKey ? { headers: { "Idempotence-Key": input.idempotenceKey } } : {}),
        }),
      ),
    onSuccess: (_data, variables) => {
      void queryClient.invalidateQueries({ queryKey: orderKeys.detail(variables.orderId) });
      void queryClient.invalidateQueries({ queryKey: orderKeys.lists() });
    },
  });
}
