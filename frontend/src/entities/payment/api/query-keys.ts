export const paymentKeys = {
  all: ["payment"] as const,
  detail: (paymentId: string) => [...paymentKeys.all, "detail", paymentId] as const,
};
