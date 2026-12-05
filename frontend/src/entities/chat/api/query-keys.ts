import type { BlockType, Message } from "../model/types";

/**
 * Ключи кеша TanStack Query. Иерархия обязательна: инвалидация чата
 * не должна трогать заказы.
 */
export const chatKeys = {
  all: ["chat"] as const,
  list: (merchantId?: string) => [...chatKeys.all, "list", merchantId ?? ""] as const,
  open: (merchantId: string) => [...chatKeys.all, "open", merchantId] as const,
  detail: (chatId: string) => [...chatKeys.all, "detail", chatId] as const,
  messages: (chatId: string) => [...chatKeys.detail(chatId), "messages"] as const,
  block: (chatId: string, type: BlockType) => [...chatKeys.messages(chatId), type] as const,
  confirmation: (confirmationId: string) =>
    [...chatKeys.all, "confirmation", confirmationId] as const,
};

export type ChatMessageCache = {
  messages: Message[];
  cursor?: string;
};
