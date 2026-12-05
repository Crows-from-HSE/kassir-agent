import { useQuery } from "@tanstack/react-query";
import { useApi } from "@/shared/api";
import { subscriptionKeys } from "./query-keys";

/** Мои абонементы. `merchantId` сужает список до одного продавца. */
export function useSubscriptionsQuery(merchantId?: string) {
  const api = useApi();

  return useQuery({
    queryKey: subscriptionKeys.list(merchantId),
    queryFn: () =>
      api.request((client) =>
        client.GET("/subscriptions", {
          params: {
            query: merchantId ? { merchant_id: merchantId } : {},
          },
        }),
      ),
  });
}
