import { describe, expect, test } from "bun:test";
import { isSafeCheckoutUrl } from "@/features/open-checkout";

describe("isSafeCheckoutUrl", () => {
  test("http и https разрешены", () => {
    expect(isSafeCheckoutUrl("https://yookassa.ru/checkout/abc")).toBe(true);
    expect(isSafeCheckoutUrl("http://127.0.0.1:4010/pay")).toBe(true);
  });

  test("javascript: и data: запрещены", () => {
    expect(isSafeCheckoutUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeCheckoutUrl("data:text/html,<script>alert(1)</script>")).toBe(false);
  });

  test("мусор не проходит", () => {
    expect(isSafeCheckoutUrl("not a url")).toBe(false);
    expect(isSafeCheckoutUrl("")).toBe(false);
  });
});
