import { useMutation, useQueryClient } from "@tanstack/react-query";
import { subscriptionKeys, type SubscriptionList } from "@/entities/subscription";
import { useApi, type ApiClient } from "@/shared/api";

/**
 * Отключение абонемента. Списаний больше не будет, уже оплаченное не возвращается.
 * Чистая функция без React — переиспользуется сайтом, виджетом и тестами.
 */
export function cancelSubscription(api: ApiClient, subscriptionId: string) {
  return api.request((client) =>
    client.POST("/subscriptions/{subscription_id}/cancel", {
      params: { path: { subscription_id: subscriptionId } },
    }),
  );
}

export function useCancelSubscriptionMutation() {
  const api = useApi();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (subscriptionId: string) => cancelSubscription(api, subscriptionId),
    onSuccess: (subscription) => {
      // Источник правды — ответ бэкенда: подставляем его сразу,
      // затем инвалидируем списки, чтобы поймать другие расхождения.
      queryClient.setQueryData(subscriptionKeys.detail(subscription.id), subscription);
      queryClient.setQueriesData<SubscriptionList>(
        { queryKey: subscriptionKeys.lists() },
        (previous) =>
          previous
            ? {
                ...previous,
                items: previous.items.map((item) =>
                  item.id === subscription.id ? subscription : item,
                ),
              }
            : previous,
      );
      void queryClient.invalidateQueries({ queryKey: subscriptionKeys.lists() });
    },
  });
}
