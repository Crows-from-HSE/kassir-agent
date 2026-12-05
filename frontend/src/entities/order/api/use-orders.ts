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

export function useCancelOrderMutation() {
  const api = useApi();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: { orderId: string; reason?: string }) =>
      api.request((client) =>
        client.POST("/orders/{order_id}/cancel", {
          params: { path: { order_id: input.orderId } },
          body: input.reason ? { reason: input.reason } : {},
        }),
      ),
    onSuccess: (_data, variables) => {
      void queryClient.invalidateQueries({ queryKey: orderKeys.detail(variables.orderId) });
      void queryClient.invalidateQueries({ queryKey: orderKeys.lists() });
    },
  });
}

export function useRenewPaymentLinkMutation() {
  const api = useApi();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (orderId: string) =>
      api.request((client) =>
        client.POST("/orders/{order_id}/payment-link", {
          params: { path: { order_id: orderId } },
        }),
      ),
    onSuccess: (_data, orderId) => {
      void queryClient.invalidateQueries({ queryKey: orderKeys.detail(orderId) });
      void queryClient.invalidateQueries({ queryKey: orderKeys.lists() });
    },
  });
}
