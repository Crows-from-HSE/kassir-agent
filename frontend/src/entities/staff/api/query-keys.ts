import type { EscalationStatus } from "../model/types";

/**
 * Ключи кеша кабинета продавца. Отдельный корень `staff`, чтобы инвалидация
 * рядом с гостевыми данными не могла задеть чужой кеш.
 */
export const staffKeys = {
  all: ["staff"] as const,
  escalations: (merchantId: string, status: EscalationStatus | "all") =>
    [...staffKeys.all, "escalations", merchantId, status] as const,
  chat: (merchantId: string, chatId: string) =>
    [...staffKeys.all, "chat", merchantId, chatId] as const,
  operations: (merchantId: string) => [...staffKeys.all, "operations", merchantId] as const,
  subscriptions: (merchantId: string) => [...staffKeys.all, "subscriptions", merchantId] as const,
};
