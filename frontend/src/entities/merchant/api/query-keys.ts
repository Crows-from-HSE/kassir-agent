export const merchantKeys = {
  all: ["merchants"] as const,
  list: () => [...merchantKeys.all, "list"] as const,
  detail: (merchantId: string) => [...merchantKeys.all, "detail", merchantId] as const,
};
