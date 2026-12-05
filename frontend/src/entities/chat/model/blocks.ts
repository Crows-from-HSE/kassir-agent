import type { BlockType, Message, MessageBlock } from "./types";

/**
 * Полный список типов блоков контракта.
 * Рендерер обязан покрыть все: `assertNever` в default-ветке ловит
 * добавление нового типа на этапе компиляции.
 */
export const BLOCK_TYPES = [
  "options",
  "products",
  "confirmation",
  "payment_link",
  "payment_status",
  "order",
  "split",
] as const satisfies readonly BlockType[];

export const isBlockType = (value: string): value is BlockType =>
  (BLOCK_TYPES as readonly string[]).includes(value);

/** Склейка истории: сервер может вернуть пересечение по `after`. */
export function mergeMessages(current: Message[], incoming: Message[]): Message[] {
  if (incoming.length === 0) return current;
  const seen = new Set(current.map((message) => message.id));
  const fresh = incoming.filter((message) => !seen.has(message.id));
  return fresh.length === 0 ? current : [...current, ...fresh];
}

/** Курсор для polling `?after=`. */
export const lastMessageId = (messages: Message[]): string | undefined => messages.at(-1)?.id;

/** Сужаем блок до конкретного типа без `as` в компонентах. */
export function blockOfType<T extends BlockType>(
  block: MessageBlock,
  type: T,
): Extract<MessageBlock, { type: T }> | null {
  return block.type === type ? (block as Extract<MessageBlock, { type: T }>) : null;
}

export function assertNever(value: never): never {
  throw new Error(`Неизвестный тип блока: ${JSON.stringify(value)}`);
}
