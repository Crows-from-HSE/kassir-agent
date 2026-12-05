import type { Amount } from "../api";

const NBSP = "\u00a0";

/**
 * Сумма из контракта — строка `"5000.00"`, не число.
 * Показываем в рублях с пробелами: «5 000 ₽», копейки — только если они есть.
 */
export function formatAmount(amount: Amount): string {
  const value = Number(amount.value);
  const isWhole = Number.isInteger(value);
  const digits = isWhole ? 0 : 2;

  const formatted = new Intl.NumberFormat("ru-RU", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(value);

  const symbol = new Intl.NumberFormat("ru-RU", {
    style: "currency",
    currency: amount.currency,
    currencyDisplay: "narrowSymbol",
  })
    .formatToParts(0)
    .find((part) => part.type === "currency")?.value;

  return `${formatted.replace(/\s/g, NBSP)}${NBSP}${symbol ?? amount.currency}`;
}

export function formatDateTime(iso: string, timeZone?: string): string {
  return new Intl.DateTimeFormat("ru-RU", {
    day: "numeric",
    month: "long",
    hour: "2-digit",
    minute: "2-digit",
    timeZone,
  }).format(new Date(iso));
}

export function formatTime(iso: string, timeZone?: string): string {
  return new Intl.DateTimeFormat("ru-RU", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone,
  }).format(new Date(iso));
}

export function formatDeadline(iso: string, timeZone?: string): string {
  const target = new Date(iso).getTime();
  const diffMs = target - Date.now();
  if (diffMs <= 0) return "срок истёк";

  const hours = Math.floor(diffMs / 3_600_000);
  if (hours < 24) {
    return hours < 1
      ? `осталось ${Math.max(1, Math.floor(diffMs / 60_000))} мин`
      : `осталось ${hours} ч`;
  }
  return `до ${formatDateTime(iso, timeZone)}`;
}
