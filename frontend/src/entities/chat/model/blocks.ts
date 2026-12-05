import type { BlockType, Message, MessageBlock } from "./types";

/**
 * Полный список типов блоков контракта.
 * Рендерер обязан покрыть все: `unknownBlockType` в default-ветке ловит
 * добавление нового типа на этапе компиляции, а неизвестный тип из API
 * приводит к заглушке, а не к падению всего чата.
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

const timestampOf = (message: Message): number | null => {
  const value = Date.parse(message.created_at);
  return Number.isFinite(value) ? value : null;
};

/**
 * Сортировка по `created_at`: ответ сотрудника может прийти с более ранней
 * меткой, чем последнее сообщение агента, и «дописывание в конец» даёт
 * визуально неверный порядок. Порядок стабильный, исходный массив
 * возвращается тем же, если он уже отсортирован.
 */
export function sortMessages(messages: Message[]): Message[] {
  const times = messages.map(timestampOf);
  if (times.some((time) => time === null)) return messages;

  const sorted = messages
    .map((message, index) => ({ message, index, time: times[index] ?? 0 }))
    .toSorted((a, b) => a.time - b.time || a.index - b.index)
    .map((entry) => entry.message);

  return sorted.every((message, index) => message === messages[index]) ? messages : sorted;
}

/**
 * Склейка истории: сервер может вернуть пересечение по `after`.
 * Ничего не удаляет — удаление возможно только через `reset`.
 */
export function mergeMessages(current: Message[], incoming: Message[]): Message[] {
  if (!Array.isArray(incoming) || incoming.length === 0) return current;
  const seen = new Set(current.map((message) => message.id));
  const fresh = incoming.filter((message) => !seen.has(message.id));
  return fresh.length === 0 ? current : sortMessages([...current, ...fresh]);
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
