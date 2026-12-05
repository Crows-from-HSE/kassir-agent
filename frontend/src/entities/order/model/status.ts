import type { StatusTone } from "@/shared/ui";
import type { OrderStatus } from "./types";

export interface OrderStatusMeta {
  label: string;
  tone: StatusTone;
}

/** Подписи и тон статуса — в модели, чтобы страница и виджет не расходились. */
export const ORDER_STATUS_META: Record<OrderStatus, OrderStatusMeta> = {
  awaiting_confirmation: { label: "Ждёт подтверждения", tone: "warning" },
  awaiting_payment: { label: "Ждёт оплаты", tone: "warning" },
  collecting: { label: "Идёт сбор", tone: "info" },
  paid: { label: "Оплачен", tone: "success" },
  completed: { label: "Выполнен", tone: "neutral" },
  canceled: { label: "Отменён", tone: "danger" },
};

/** Статус, которого нет в контракте: бэкенд добавил значение раньше фронта. */
const UNKNOWN_ORDER_STATUS: OrderStatusMeta = { label: "Неизвестный статус", tone: "neutral" };

/**
 * Безопасный lookup: `ORDER_STATUS_META[status]` для нового enum даёт `undefined`,
 * а `meta.tone` в рендере — `TypeError` и белый экран вместо одной карточки.
 */
export function getOrderStatusMeta(status: string | null | undefined): OrderStatusMeta {
  if (!status) return UNKNOWN_ORDER_STATUS;
  return ORDER_STATUS_META[status as OrderStatus] ?? { label: status, tone: "neutral" };
}

export const isOrderPayable = (status: OrderStatus): boolean => status === "awaiting_payment";

export const isOrderCancelable = (status: OrderStatus): boolean =>
  status === "awaiting_confirmation" || status === "awaiting_payment" || status === "collecting";
