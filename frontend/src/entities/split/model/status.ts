import type { StatusTone } from "@/shared/ui";
import type { PublicShare, PublicSplit, ShareStatus, SplitStatus } from "./types";

export const SPLIT_STATUS_META: Record<SplitStatus, { label: string; tone: StatusTone }> = {
  awaiting_confirmation: { label: "Ждёт подтверждения", tone: "warning" },
  collecting: { label: "Идёт сбор", tone: "info" },
  completed: { label: "Собрано", tone: "success" },
  expired: { label: "Срок истёк", tone: "danger" },
  canceling: { label: "Отменяется", tone: "warning" },
  canceled: { label: "Отменён", tone: "danger" },
};

export const SHARE_STATUS_META: Record<ShareStatus, { label: string; tone: StatusTone }> = {
  free: { label: "Свободна", tone: "warning" },
  pending: { label: "Оплачивается", tone: "info" },
  paid: { label: "Оплачена", tone: "success" },
  covered: { label: "Доплатил организатор", tone: "success" },
  refunded: { label: "Возврат", tone: "neutral" },
  canceled: { label: "Отменена", tone: "neutral" },
};

export const isSharePayable = (share: PublicShare): boolean =>
  share.status === "free" || share.status === "pending";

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
