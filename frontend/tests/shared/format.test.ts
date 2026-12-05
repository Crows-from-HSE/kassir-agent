import { describe, expect, test } from "bun:test";
import { formatAmount } from "@/shared/lib/format";

const rub = (value: string) => ({ value, currency: "RUB" as const });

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
});
