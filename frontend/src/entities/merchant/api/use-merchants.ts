import { useQuery } from "@tanstack/react-query";
import { useApi } from "@/shared/api";
import { merchantKeys } from "./query-keys";

export function useMerchantsQuery() {
  const api = useApi();

  return useQuery({
    queryKey: merchantKeys.list(),
    queryFn: () => api.request((client) => client.GET("/merchants")),
    staleTime: 60_000,
  });
}

export function useMerchantQuery(merchantId: string) {
  const api = useApi();

  return useQuery({
    queryKey: merchantKeys.detail(merchantId),
    queryFn: () =>
      api.request((client) =>
        client.GET("/merchants/{merchant_id}", {
          params: { path: { merchant_id: merchantId } },
        }),
      ),
    enabled: Boolean(merchantId),
    staleTime: 60_000,
  });
}
