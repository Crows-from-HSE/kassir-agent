import type { StatusTone } from "@/shared/ui";
import type { SubscriptionStatus } from "./types";

export interface SubscriptionStatusMeta {
  label: string;
  tone: StatusTone;
}

/**
 * Метки и тон — строго по enum контракта (`active | canceled`).
 * `Record` не даст молча забыть новое значение при обновлении `schema.d.ts`.
 */
export const SUBSCRIPTION_STATUS_META: Record<SubscriptionStatus, SubscriptionStatusMeta> = {
  active: { label: "Активен", tone: "success" },
  canceled: { label: "Отключён", tone: "neutral" },
};

const UNKNOWN_SUBSCRIPTION_STATUS: SubscriptionStatusMeta = {
  label: "Неизвестный статус",
  tone: "neutral",
};

/** Безопасный lookup: новое значение enum не должно ронять список заказов. */
export function getSubscriptionStatusMeta(
  status: string | null | undefined,
): SubscriptionStatusMeta {
  if (!status) return UNKNOWN_SUBSCRIPTION_STATUS;
  return (
    SUBSCRIPTION_STATUS_META[status as SubscriptionStatus] ?? { label: status, tone: "neutral" }
  );
}

/** Списаний нет только у отключённого абонемента, отменять больше нечего. */
export const isSubscriptionCancelable = (status: SubscriptionStatus): boolean =>
  status === "active";
