import { describe, expect, test } from "bun:test";
import {
  isSubscriptionCancelable,
  SUBSCRIPTION_STATUS_META,
  subscriptionKeys,
} from "@/entities/subscription";

describe("абонемент: статусы", () => {
  test("метки и тона покрывают все значения контракта", () => {
    expect(Object.keys(SUBSCRIPTION_STATUS_META).toSorted()).toEqual(["active", "canceled"]);
    expect(SUBSCRIPTION_STATUS_META.active.tone).toBe("success");
    expect(SUBSCRIPTION_STATUS_META.canceled.tone).toBe("neutral");
  });

  test("отключить можно только активный абонемент", () => {
    expect(isSubscriptionCancelable("active")).toBe(true);
    expect(isSubscriptionCancelable("canceled")).toBe(false);
  });
});

describe("абонемент: ключи кеша", () => {
  test("списки иерархичны и не пересекаются с заказами", () => {
    expect(subscriptionKeys.list()).toEqual(["subscription", "list", ""]);
    expect(subscriptionKeys.list("park-hotel")).toEqual(["subscription", "list", "park-hotel"]);
    expect(subscriptionKeys.detail("sub_1")).toEqual(["subscription", "detail", "sub_1"]);
    expect(subscriptionKeys.all[0]).not.toBe("order");
  });
});
