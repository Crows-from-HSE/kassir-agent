import type { StatusTone } from "@/shared/ui";
import type { OrderStatus } from "./types";

interface OrderStatusMeta {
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

export const isOrderPayable = (status: OrderStatus): boolean => status === "awaiting_payment";

export const isOrderCancelable = (status: OrderStatus): boolean =>
  status === "awaiting_confirmation" || status === "awaiting_payment" || status === "collecting";
