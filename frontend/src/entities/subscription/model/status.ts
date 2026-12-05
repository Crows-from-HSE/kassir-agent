import type { StatusTone } from "@/shared/ui";
import type { SubscriptionStatus } from "./types";

interface SubscriptionStatusMeta {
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

/** Списаний нет только у отключённого абонемента, отменять больше нечего. */
export const isSubscriptionCancelable = (status: SubscriptionStatus): boolean =>
  status === "active";
