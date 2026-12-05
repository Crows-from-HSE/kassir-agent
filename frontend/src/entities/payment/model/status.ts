import type { StatusTone } from "@/shared/ui";
import type { PaymentStatus } from "./types";

export const PAYMENT_STATUS_META: Record<PaymentStatus, { label: string; tone: StatusTone }> = {
  pending: { label: "Ждёт оплаты", tone: "warning" },
  waiting_for_capture: { label: "Подтверждаем", tone: "info" },
  succeeded: { label: "Оплачено", tone: "success" },
  canceled: { label: "Отменено", tone: "danger" },
};

/** Пока платёж не финальный — страница возврата продолжает опрос. */
export const isPaymentSettled = (status: PaymentStatus): boolean =>
  status === "succeeded" || status === "canceled";
