import { describe, expect, test } from "bun:test";
import { isSafeCheckoutUrl, openCheckout } from "@/features/open-checkout";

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

describe("openCheckout", () => {
  test("небезопасный URL не открывается вообще", () => {
    let opened = 0;
    const result = openCheckout("javascript:alert(1)", {
      opener: () => {
        opened += 1;
      },
    });

    expect(result).toBe(false);
    expect(opened).toBe(0);
  });

  test("возвращает true, если opener сообщил об успехе", () => {
    const urls: string[] = [];
    const result = openCheckout("https://yookassa.ru/checkout/abc", {
      opener: (url) => {
        urls.push(url);
        return true;
      },
    });

    expect(result).toBe(true);
    expect(urls).toEqual(["https://yookassa.ru/checkout/abc"]);
  });

  test("попап-блокировщик (opener вернул false) — это false, а не успех", () => {
    const result = openCheckout("https://yookassa.ru/checkout/abc", {
      opener: () => false,
    });

    expect(result).toBe(false);
  });
});
