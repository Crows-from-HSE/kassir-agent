import type { StatusTone } from "@/shared/ui";
import type { PaymentStatus } from "./types";

export interface PaymentStatusMeta {
  label: string;
  tone: StatusTone;
}

export const PAYMENT_STATUS_META: Record<PaymentStatus, PaymentStatusMeta> = {
  pending: { label: "Ждёт оплаты", tone: "warning" },
  waiting_for_capture: { label: "Подтверждаем", tone: "info" },
  succeeded: { label: "Оплачено", tone: "success" },
  canceled: { label: "Отменено", tone: "danger" },
};

const UNKNOWN_PAYMENT_STATUS: PaymentStatusMeta = { label: "Неизвестный статус", tone: "neutral" };

/** Безопасный lookup: новый enum от бэкенда не должен ронять страницу возврата. */
export function getPaymentStatusMeta(status: string | null | undefined): PaymentStatusMeta {
  if (!status) return UNKNOWN_PAYMENT_STATUS;
  return PAYMENT_STATUS_META[status as PaymentStatus] ?? { label: status, tone: "neutral" };
}

/** Пока платёж не финальный — страница возврата продолжает опрос. */
export const isPaymentSettled = (status: PaymentStatus): boolean =>
  status === "succeeded" || status === "canceled";
