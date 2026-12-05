import { useQuery } from "@tanstack/react-query";
import { useApi } from "@/shared/api";
import { isPaymentSettled } from "../model/status";
import { paymentKeys } from "./query-keys";

/**
 * Опрос статуса платежа после возврата со страницы ЮKassa:
 * останавливается автоматически, когда статус стал финальным (`succeeded`/`canceled`).
 */
export function usePaymentQuery(paymentId: string) {
  const api = useApi();

  return useQuery({
    queryKey: paymentKeys.detail(paymentId),
    enabled: Boolean(paymentId),
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      return status && isPaymentSettled(status) ? false : 2500;
    },
    queryFn: () =>
      api.request((client) =>
        client.GET("/payments/{payment_id}", {
          params: { path: { payment_id: paymentId } },
        }),
      ),
  });
}
