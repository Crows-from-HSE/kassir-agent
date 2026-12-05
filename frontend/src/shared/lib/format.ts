import type { Amount } from "../api";

const NBSP = "\u00a0";
const LOCALE = "ru-RU";

/**
 * Часовой пояс по умолчанию для сетевых отелей: подставляется, когда
 * `merchant.timezone` из API битый («MSK», «Europe/Moscow » с пробелом).
 * Падать из-за данных нельзя — чат не должен превращаться в белый экран.
 */
export const FALLBACK_TIME_ZONE = "Europe/Moscow";

/** Плейсхолдер для данных, которые нельзя показать честно (битая дата/сумма). */
export const FORMAT_FALLBACK = "—";

/* Форматтеры дорогие: на списке из 30 заказов их создавали сотни за рендер.
   Кеш ограничен, чтобы произвольный набор timeZone/валют не тёк бесконечно. */
const CACHE_LIMIT = 64;

function cached<T>(cache: Map<string, T>, key: string, create: () => T): T | null {
  const hit = cache.get(key);
  if (hit !== undefined) return hit;

  let value: T;
  try {
    value = create();
  } catch {
    return null;
  }

  if (cache.size >= CACHE_LIMIT) cache.clear();
  cache.set(key, value);
  return value;
}

/* ── Суммы ─────────────────────────────────────────────────────────── */

interface ParsedAmount {
  readonly sign: string;
  readonly integer: string;
  readonly fraction: string;
}

/**
 * `Amount.value` — строка (`"1200.00"`), а не число: `Number()` теряет точность
 * на больших суммах и молча превращает `"1e3"`/`"5000,00"` в мусор.
 * Разбираем строку руками; всё, что не похоже на десятичную сумму, — `null`.
 */
function parseAmountValue(value: unknown): ParsedAmount | null {
  if (typeof value !== "string") return null;

  const match = /^([+-]?)(\d+)(?:[.,](\d+))?$/.exec(value.trim());
  if (!match) return null;

  const [, rawSign = "", rawInteger = "", fraction = ""] = match;
  return {
    sign: rawSign === "-" ? "−" : "",
    integer: rawInteger.replace(/^0+(?=\d)/, ""),
    fraction,
  };
}

const groupDigits = (digits: string): string => digits.replace(/\B(?=(\d{3})+(?!\d))/g, NBSP);

/**
 * Сколько знаков после запятой показать: 0 для целых, минимум 2 для копеек,
 * больше — если бэкенд прислал точнее (0.005 нельзя «округлять» до 0,01:
 * показанная сумма должна совпадать со списываемой).
 */
function fractionLength(fraction: string): number {
  if (!/[1-9]/.test(fraction)) return 0;
  return Math.max(2, fraction.replace(/0+$/, "").length);
}

const formatFraction = (fraction: string): string => {
  const digits = fractionLength(fraction);
  return digits === 0 ? "" : `,${fraction.slice(0, digits).padEnd(digits, "0")}`;
};

const numberFormats = new Map<string, Intl.NumberFormat>();
const currencySymbols = new Map<string, string | null>();

/** Символ валюты через `Intl`; неизвестный код не роняет рендер. */
function currencySymbol(currency: unknown): string | null {
  const code = typeof currency === "string" ? currency.trim().toUpperCase() : "";
  if (currencySymbols.has(code)) return currencySymbols.get(code) ?? null;

  let symbol: string | null = null;
  if (/^[A-Z]{3}$/.test(code)) {
    const format = cached(
      numberFormats,
      code,
      () =>
        new Intl.NumberFormat(LOCALE, {
          style: "currency",
          currency: code,
          currencyDisplay: "narrowSymbol",
        }),
    );
    try {
      symbol = format?.formatToParts(0).find((part) => part.type === "currency")?.value ?? null;
    } catch {
      symbol = null;
    }
  }

  if (currencySymbols.size >= CACHE_LIMIT) currencySymbols.clear();
  currencySymbols.set(code, symbol);
  return symbol;
}

/**
 * Сумма из контракта: «5 000 ₽», копейки — только если они есть.
 * Невалидное значение (`""`, `"1e3"`, `"5000,00 ₽"`) показывается как «—»,
 * а не как «NaN ₽».
 */
export function formatAmount(amount: Amount): string {
  const currency = typeof amount.currency === "string" ? amount.currency.trim() : "";
  const symbol = currencySymbol(currency);
  const suffix = symbol ?? currency;
  const parsed = parseAmountValue(amount.value);

  if (!parsed) return suffix ? `${FORMAT_FALLBACK}${NBSP}${suffix}` : FORMAT_FALLBACK;

  const body = `${parsed.sign}${groupDigits(parsed.integer)}${formatFraction(parsed.fraction)}`;
  return suffix ? `${body}${NBSP}${suffix}` : body;
}

/* ── Даты ──────────────────────────────────────────────────────────── */

const DATE_TIME_OPTIONS: Intl.DateTimeFormatOptions = {
  day: "numeric",
  month: "long",
  hour: "2-digit",
  minute: "2-digit",
};

const TIME_OPTIONS: Intl.DateTimeFormatOptions = { hour: "2-digit", minute: "2-digit" };

const dateTimeFormats = new Map<string, Intl.DateTimeFormat>();

const toDate = (iso: unknown): Date | null => {
  if (typeof iso !== "string" || iso.trim() === "") return null;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date;
};

/**
 * Форматтер с кешем по (вид, timeZone). Битый `timeZone` из API — не повод
 * уронить страницу: откатываемся на Москву (сеть отелей), затем на локальную зону.
 */
function dateTimeFormat(kind: "dateTime" | "time", timeZone?: string): Intl.DateTimeFormat | null {
  const zone = typeof timeZone === "string" ? timeZone.trim() : "";
  const options = kind === "dateTime" ? DATE_TIME_OPTIONS : TIME_OPTIONS;

  return cached(dateTimeFormats, `${kind}|${zone || "local"}`, () => {
    if (!zone) return new Intl.DateTimeFormat(LOCALE, options);
    try {
      return new Intl.DateTimeFormat(LOCALE, { ...options, timeZone: zone });
    } catch {
      try {
        return new Intl.DateTimeFormat(LOCALE, { ...options, timeZone: FALLBACK_TIME_ZONE });
      } catch {
        return new Intl.DateTimeFormat(LOCALE, options);
      }
    }
  });
}

export function formatDateTime(iso: string, timeZone?: string): string {
  const date = toDate(iso);
  const format = dateTimeFormat("dateTime", timeZone);
  if (!date || !format) return FORMAT_FALLBACK;

  try {
    return format.format(date);
  } catch {
    return FORMAT_FALLBACK;
  }
}

export function formatTime(iso: string, timeZone?: string): string {
  const date = toDate(iso);
  const format = dateTimeFormat("time", timeZone);
  if (!date || !format) return FORMAT_FALLBACK;

  try {
    return format.format(date);
  } catch {
    return FORMAT_FALLBACK;
  }
}

export function formatDeadline(iso: string, timeZone?: string): string {
  const target = toDate(iso)?.getTime();
  if (target === undefined) return FORMAT_FALLBACK;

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

/**
 * Сброс кеша форматтеров. Нужен тестам (порядок тестов не должен влиять)
 * и полезен при смене локали на лету.
 */
export function resetFormatCaches(): void {
  numberFormats.clear();
  currencySymbols.clear();
  dateTimeFormats.clear();
}
