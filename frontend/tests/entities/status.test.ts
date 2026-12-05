import { describe, expect, test } from "bun:test";
import {
  getOrderStatusMeta,
  isOrderCancelable,
  isOrderPayable,
  ORDER_STATUS_META,
} from "@/entities/order";
import { getPaymentStatusMeta, PAYMENT_STATUS_META } from "@/entities/payment";
import { getShareStatusMeta, getSplitStatusMeta } from "@/entities/split";
import { getSubscriptionStatusMeta } from "@/entities/subscription";

/**
 * §4.1: бэкенд добавил значение enum (`refunded`, `failed`, `partially_refunded`)
 * раньше, чем фронт. `META[status]` даёт `undefined`, `meta.tone` в рендере —
 * `TypeError`, React 19 размонтирует всё дерево → белый экран.
 */
describe("getOrderStatusMeta", () => {
  test("известные статусы берутся из справочника", () => {
    for (const [status, meta] of Object.entries(ORDER_STATUS_META)) {
      expect(getOrderStatusMeta(status)).toEqual(meta);
    }
  });

  test("неизвестный статус не роняет интерфейс", () => {
    expect(getOrderStatusMeta("refunded")).toEqual({ label: "refunded", tone: "neutral" });
    expect(getOrderStatusMeta("partially_refunded").tone).toBe("neutral");
  });

  test("пустой статус тоже безопасен", () => {
    expect(getOrderStatusMeta(undefined).tone).toBe("neutral");
    expect(getOrderStatusMeta(null).tone).toBe("neutral");
    expect(getOrderStatusMeta("").tone).toBe("neutral");
  });
});

describe("getPaymentStatusMeta", () => {
  test("известные статусы берутся из справочника", () => {
    for (const [status, meta] of Object.entries(PAYMENT_STATUS_META)) {
      expect(getPaymentStatusMeta(status)).toEqual(meta);
    }
  });

  test("новые статусы (`failed`, `refunded`) дают нейтральный бейдж", () => {
    expect(getPaymentStatusMeta("failed")).toEqual({ label: "failed", tone: "neutral" });
    expect(getPaymentStatusMeta("refunded")).toEqual({ label: "refunded", tone: "neutral" });
    expect(getPaymentStatusMeta("").tone).toBe("neutral");
  });
});

describe("getSplitStatusMeta / getShareStatusMeta", () => {
  test("известные статусы не меняются", () => {
    expect(getSplitStatusMeta("collecting")).toEqual({ label: "Идёт сбор", tone: "info" });
    expect(getShareStatusMeta("covered")).toEqual({
      label: "Доплатил организатор",
      tone: "success",
    });
  });

  test("неизвестные статусы сбора и доли безопасны", () => {
    expect(getSplitStatusMeta("frozen")).toEqual({ label: "frozen", tone: "neutral" });
    expect(getShareStatusMeta("disputed")).toEqual({ label: "disputed", tone: "neutral" });
    expect(getSplitStatusMeta(undefined).tone).toBe("neutral");
    expect(getShareStatusMeta(null).tone).toBe("neutral");
  });
});

describe("getSubscriptionStatusMeta", () => {
  test("известные статусы не меняются", () => {
    expect(getSubscriptionStatusMeta("active")).toEqual({ label: "Активен", tone: "success" });
    expect(getSubscriptionStatusMeta("canceled")).toEqual({ label: "Отключён", tone: "neutral" });
  });

  test("неизвестный статус безопасен", () => {
    expect(getSubscriptionStatusMeta("paused")).toEqual({ label: "paused", tone: "neutral" });
    expect(getSubscriptionStatusMeta(undefined).tone).toBe("neutral");
  });
});

describe("предикаты статусов", () => {
  test("неизвестный статус — не оплачиваем и не отменяем", () => {
    // Предикаты принимают только enum контракта; неизвестное значение
    // не должно совпасть ни с одним из разрешённых.
    expect(isOrderPayable("refunded" as never)).toBe(false);
    expect(isOrderCancelable("refunded" as never)).toBe(false);
  });
});
