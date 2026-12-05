import { describe, expect, test } from "bun:test";
import { isSafeHttpUrl, safeHref } from "@/shared/lib";

describe("isSafeHttpUrl", () => {
  test("http и https разрешены", () => {
    expect(isSafeHttpUrl("https://yookassa.ru/checkout/abc")).toBe(true);
    expect(isSafeHttpUrl("http://127.0.0.1:4010/pay")).toBe(true);
  });

  test("относительные пути разрешены", () => {
    expect(isSafeHttpUrl("/payment/return?payment_id=pay_1")).toBe(true);
    expect(isSafeHttpUrl("/s/tok_abc")).toBe(true);
  });

  test("javascript:, data: и прочие схемы запрещены", () => {
    expect(isSafeHttpUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeHttpUrl(" JavaScript:alert(1) ")).toBe(false);
    expect(isSafeHttpUrl("data:text/html,<script>alert(1)</script>")).toBe(false);
    expect(isSafeHttpUrl("vbscript:msgbox(1)")).toBe(false);
    expect(isSafeHttpUrl("file:///etc/passwd")).toBe(false);
  });

  test("протокол-относительные ссылки — это чужой хост", () => {
    expect(isSafeHttpUrl("//evil.example/pay")).toBe(false);
  });

  test("мусор и пустые значения не проходят", () => {
    expect(isSafeHttpUrl("not a url")).toBe(false);
    expect(isSafeHttpUrl("example.com/pay")).toBe(false);
    expect(isSafeHttpUrl("")).toBe(false);
    expect(isSafeHttpUrl("   ")).toBe(false);
    expect(isSafeHttpUrl(null)).toBe(false);
    expect(isSafeHttpUrl(undefined)).toBe(false);
  });
});

describe("safeHref", () => {
  test("возвращает нормализованную безопасную ссылку", () => {
    expect(safeHref("  https://yookassa.ru/checkout/abc  ")).toBe(
      "https://yookassa.ru/checkout/abc",
    );
    expect(safeHref("/s/tok_abc")).toBe("/s/tok_abc");
  });

  test("небезопасный URL превращается в null, а не в мусорный href", () => {
    expect(safeHref("javascript:alert(1)")).toBeNull();
    expect(safeHref("data:text/html,pwned")).toBeNull();
    expect(safeHref("//evil.example")).toBeNull();
    expect(safeHref(undefined)).toBeNull();
  });
});
