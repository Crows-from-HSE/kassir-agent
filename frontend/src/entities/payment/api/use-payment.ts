import { useQuery } from "@tanstack/react-query";
import { useApi } from "@/shared/api";
import { isPaymentSettled } from "../model/status";
import { paymentKeys } from "./query-keys";

/**
 * Предел автоматического опроса статуса: 24 обновления по 2.5 с ≈ минута.
 * Дальше страница предлагает обновить вручную, а не штормит API вечно (§3.5).
 */
export const PAYMENT_POLL_LIMIT = 24;

/**
 * Опрос статуса платежа после возврата со страницы ЮKassa:
 * останавливается автоматически, когда статус стал финальным (`succeeded`/`canceled`)
 * или когда исчерпан лимит попыток.
 */
export function usePaymentQuery(paymentId: string) {
  const api = useApi();

  return useQuery({
    queryKey: paymentKeys.detail(paymentId),
    enabled: Boolean(paymentId),
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      if (status && isPaymentSettled(status)) return false;
      const attempts = query.state.dataUpdateCount + query.state.errorUpdateCount;
      if (attempts >= PAYMENT_POLL_LIMIT) return false;
      return 2500;
    },
    queryFn: () =>
      api.request((client) =>
        client.GET("/payments/{payment_id}", {
          params: { path: { payment_id: paymentId } },
        }),
      ),
  });
}
