import type { HTMLAttributes } from "react";
import { cn } from "../lib/cn";

export type StatusTone = "success" | "warning" | "danger" | "info" | "neutral";

export interface StatusBadgeProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: StatusTone;
}

const TONES: Record<StatusTone, string> = {
  success: "bg-success-bg text-success-fg",
  warning: "bg-warning-bg text-warning-fg",
  danger: "bg-danger-bg text-danger-fg",
  info: "bg-info-bg text-info-fg",
  neutral: "bg-neutral-bg text-neutral-fg",
};

/** Статус заказа/платежа/доли: пара фон+текст всегда из токенов статуса. */
export function StatusBadge({ tone = "neutral", className, children, ...rest }: StatusBadgeProps) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-pill px-2 py-0.5 text-xs font-medium",
        // Неизвестный статус от бэкенда не должен остаться без стилей.
        TONES[tone] ?? TONES.neutral,
        className,
      )}
      {...rest}
    >
      {children}
    </span>
  );
}
