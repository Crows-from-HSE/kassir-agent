export const orderKeys = {
  all: ["order"] as const,
  lists: () => [...orderKeys.all, "list"] as const,
  list: (filter?: { merchantId?: string; status?: string }) =>
    [...orderKeys.lists(), filter ?? {}] as const,
  detail: (orderId: string) => [...orderKeys.all, "detail", orderId] as const,
};
