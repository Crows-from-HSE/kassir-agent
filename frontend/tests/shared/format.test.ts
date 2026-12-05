import { beforeEach, describe, expect, test } from "bun:test";
import type { Amount } from "@/shared/api";
import {
  FALLBACK_TIME_ZONE,
  formatAmount,
  formatDateTime,
  formatDeadline,
  formatTime,
  resetFormatCaches,
} from "@/shared/lib/format";

const rub = (value: string, currency: Amount["currency"] = "RUB"): Amount => ({ value, currency });

/** NBSP в выводе невидим — для читаемых ожиданий приводим его к обычному пробелу. */
const plain = (text: string): string => text.split("\u00a0").join(" ");

describe("formatAmount", () => {
  test("целые рубли — без копеек и с пробелом между разрядами", () => {
    const text = formatAmount(rub("5000.00"));
    expect(text).toMatch(/^5\s000\s₽$/u);
  });

  test("копейки показываются, когда они есть", () => {
    const text = formatAmount(rub("1000.50"));
    expect(text).toMatch(/^1\s000,50\s₽$/u);
  });

  test("ноль остаётся нулём", () => {
    expect(formatAmount(rub("0.00"))).toMatch(/^0\s₽$/u);
  });

  test("крупная сумма не теряет точность: строка, а не Number", () => {
    expect(plain(formatAmount(rub("12345678901234567.89")))).toBe("12 345 678 901 234 567,89 ₽");
  });

  test("запятая как разделитель дробной части принимается", () => {
    expect(plain(formatAmount(rub("5000,50")))).toBe("5 000,50 ₽");
  });

  test("дробная точность не округляется до копеек", () => {
    // Number("0.005") + Intl давали «0,01 ₽» — сумма на экране ≠ списываемой.
    expect(plain(formatAmount(rub("0.005")))).toBe("0,005 ₽");
  });

  test.each(["", "   ", "1e3", "abc", "NaN", "5000.00 ₽", "1 000"])(
    "невалидное значение %p не превращается в NaN",
    (value) => {
      const text = plain(formatAmount(rub(value)));
      expect(text).not.toContain("NaN");
      expect(text).toBe("— ₽");
    },
  );

  test("невалидный код валюты не бросает RangeError", () => {
    // Враждебный контракт: «руб» вместо ISO-4217. Схема такого не обещает,
    // но раньше конструктор Intl кидал RangeError прямо во время рендера.
    const hostile = { value: "100.00", currency: "руб" } as unknown as Amount;

    expect(() => formatAmount(hostile)).not.toThrow();
    expect(plain(formatAmount(hostile))).toBe("100 руб");
  });

  test("форматтеры кешируются, а не создаются на каждый рендер", () => {
    resetFormatCaches();
    const original = Intl.NumberFormat;
    let created = 0;

    Intl.NumberFormat = function patched(
      this: unknown,
      ...args: ConstructorParameters<typeof Intl.NumberFormat>
    ): Intl.NumberFormat {
      created += 1;
      return new original(...args);
    } as unknown as typeof Intl.NumberFormat;

    try {
      for (let index = 0; index < 20; index += 1) formatAmount(rub("1999.00"));
    } finally {
      Intl.NumberFormat = original;
    }

    expect(created).toBe(1);
  });
});

describe("formatDateTime / formatTime", () => {
  const iso = "2026-12-05T17:00:00Z";

  test("валидный timeZone продавца используется", () => {
    expect(formatTime(iso, "Europe/Moscow")).toContain("20:00");
    expect(formatTime(iso, "UTC")).toContain("17:00");
  });

  test("битый timeZone из API не бросает RangeError", () => {
    for (const broken of ["MSK", "Europe/Moscow ", "GMT+3", "не/зона"]) {
      expect(() => formatTime(iso, broken)).not.toThrow();
      expect(formatTime(iso, broken)).toBe(formatTime(iso, FALLBACK_TIME_ZONE));
    }
  });

  test("без timeZone используется локальная зона", () => {
    expect(() => formatTime(iso)).not.toThrow();
  });

  test("невалидная дата даёт плейсхолдер, а не RangeError", () => {
    expect(formatDateTime("не дата")).toBe("—");
    expect(formatTime("")).toBe("—");
    expect(formatDateTime("2026-13-45T99:99:99Z")).toBe("—");
  });

  test("форматтер даты кешируется по timeZone", () => {
    resetFormatCaches();
    const original = Intl.DateTimeFormat;
    let created = 0;

    Intl.DateTimeFormat = function patched(
      this: unknown,
      ...args: ConstructorParameters<typeof Intl.DateTimeFormat>
    ): Intl.DateTimeFormat {
      created += 1;
      return new original(...args);
    } as unknown as typeof Intl.DateTimeFormat;

    try {
      for (let index = 0; index < 20; index += 1) formatDateTime(iso, "Europe/Moscow");
      for (let index = 0; index < 20; index += 1) formatTime(iso, "Europe/Moscow");
    } finally {
      Intl.DateTimeFormat = original;
    }

    // Два разных форматтера (дата+время и только время), остальные — из кеша.
    expect(created).toBe(2);
  });
});

describe("formatDeadline", () => {
  test("пустой или битый дедлайн даёт плейсхолдер", () => {
    expect(formatDeadline("—")).toBe("—");
  });

  test("прошедший срок", () => {
    expect(formatDeadline(new Date(Date.now() - 60_000).toISOString())).toBe("срок истёк");
  });

  test("скорый срок — в минутах, дальний — дата", () => {
    expect(formatDeadline(new Date(Date.now() + 10 * 60_000).toISOString())).toMatch(
      /^осталось \d+ мин$/,
    );
    const far = new Date(Date.now() + 3 * 24 * 60 * 60_000);
    expect(formatDeadline(far.toISOString())).toStartWith("до ");
  });
});

beforeEach(() => {
  resetFormatCaches();
});
