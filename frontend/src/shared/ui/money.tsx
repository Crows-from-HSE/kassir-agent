import type { Amount } from "../api";
import { cn } from "../lib/cn";
import { formatAmount } from "../lib/format";

export interface MoneyProps {
  amount: Amount;
  className?: string;
  strong?: boolean;
}

/** Сумма из контракта: строка + валюта, форматируется в одном месте. */
export function Money({ amount, className, strong = false }: MoneyProps) {
  return (
    <span className={cn("tabular-nums whitespace-nowrap", strong && "font-semibold", className)}>
      {formatAmount(amount)}
    </span>
  );
}
