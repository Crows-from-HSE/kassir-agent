import type { StatusTone } from "@/shared/ui";
import type { PublicShare, PublicSplit, ShareStatus, SplitStatus } from "./types";

export interface SplitStatusMeta {
  label: string;
  tone: StatusTone;
}

export const SPLIT_STATUS_META: Record<SplitStatus, SplitStatusMeta> = {
  awaiting_confirmation: { label: "Ждёт подтверждения", tone: "warning" },
  collecting: { label: "Идёт сбор", tone: "info" },
  completed: { label: "Собрано", tone: "success" },
  expired: { label: "Срок истёк", tone: "danger" },
  canceling: { label: "Отменяется", tone: "warning" },
  canceled: { label: "Отменён", tone: "danger" },
};

export const SHARE_STATUS_META: Record<ShareStatus, SplitStatusMeta> = {
  free: { label: "Свободна", tone: "warning" },
  pending: { label: "Оплачивается", tone: "info" },
  paid: { label: "Оплачена", tone: "success" },
  covered: { label: "Доплатил организатор", tone: "success" },
  refunded: { label: "Возврат", tone: "neutral" },
  canceled: { label: "Отменена", tone: "neutral" },
};

const UNKNOWN_SPLIT_STATUS: SplitStatusMeta = { label: "Неизвестный статус", tone: "neutral" };

/** Безопасный lookup статуса сбора: новый enum не роняет публичную страницу. */
export function getSplitStatusMeta(status: string | null | undefined): SplitStatusMeta {
  if (!status) return UNKNOWN_SPLIT_STATUS;
  return SPLIT_STATUS_META[status as SplitStatus] ?? { label: status, tone: "neutral" };
}

/** Безопасный lookup статуса доли. */
export function getShareStatusMeta(status: string | null | undefined): SplitStatusMeta {
  if (!status) return UNKNOWN_SPLIT_STATUS;
  return SHARE_STATUS_META[status as ShareStatus] ?? { label: status, tone: "neutral" };
}

export const isSharePayable = (share: PublicShare): boolean => share.status === "free";

/**
 * Финальные статусы сбора: опрос пора остановить.
 * `expired` раньше опрашивался вечно каждые 3 секунды (§3.5).
 */
export const isSplitSettled = (status: SplitStatus): boolean =>
  status === "completed" || status === "canceled" || status === "expired";

export interface SplitProgress {
  paid: number;
  total: number;
  percent: number;
}

export function splitProgress(split: Pick<PublicSplit, "shares">): SplitProgress {
  const total = split.shares.length;
  const paid = split.shares.filter(
    (share) => share.status === "paid" || share.status === "covered",
  ).length;
  return { paid, total, percent: total === 0 ? 0 : Math.round((paid / total) * 100) };
}
