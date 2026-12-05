/**
 * Ключи кеша абонементов отделены от заказов и платежей:
 * отмена абонемента не должна инвалидировать список заказов.
 */
export const subscriptionKeys = {
  all: ["subscription"] as const,
  lists: () => [...subscriptionKeys.all, "list"] as const,
  list: (merchantId?: string) => [...subscriptionKeys.lists(), merchantId ?? ""] as const,
  detail: (subscriptionId: string) => [...subscriptionKeys.all, "detail", subscriptionId] as const,
};
