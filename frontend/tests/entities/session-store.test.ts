import { describe, expect, test } from "bun:test";
import { createGuestSessionStore, GUEST_EXPIRES_KEY, GUEST_TOKEN_KEY } from "@/entities/guest";
import type { JsonStore } from "@/shared/lib/storage";

interface MemoryStore extends JsonStore {
  readonly data: Map<string, unknown>;
}

const memoryStore = (): MemoryStore => {
  const data = new Map<string, unknown>();
  return {
    data,
    get<T>(key: string): T | null {
      return (data.get(key) as T | undefined) ?? null;
    },
    set(key: string, value: unknown): void {
      data.set(key, value);
    },
    remove(key: string): void {
      data.delete(key);
    },
  };
};

const future = (): string => new Date(Date.now() + 60 * 60_000).toISOString();
const past = (): string => new Date(Date.now() - 60_000).toISOString();

describe("createGuestSessionStore", () => {
  test("без сохранённых данных возвращает null", () => {
    expect(createGuestSessionStore(memoryStore()).read()).toBeNull();
  });

  test("сохраняет и читает живую сессию", () => {
    const store = createGuestSessionStore(memoryStore());
    const session = { accessToken: "gst_token", expiresAt: future() };

    store.write(session);
    expect(store.read()).toEqual(session);
  });

  test("просроченный токен забывается, а не отдаётся дальше", () => {
    const json = memoryStore();
    const store = createGuestSessionStore(json);
    store.write({ accessToken: "gst_old", expiresAt: past() });

    expect(store.read()).toBeNull();
    expect(json.data.has(GUEST_TOKEN_KEY)).toBe(false);
    expect(json.data.has(GUEST_EXPIRES_KEY)).toBe(false);
  });

  test("невалидная дата истечения не считается живой сессией", () => {
    const json = memoryStore();
    json.set(GUEST_TOKEN_KEY, "gst_token");
    json.set(GUEST_EXPIRES_KEY, "не дата");

    expect(createGuestSessionStore(json).read()).toBeNull();
  });

  test("значения чужого типа (число/объект) не ломают чтение", () => {
    const json = memoryStore();
    json.set(GUEST_TOKEN_KEY, 42);
    json.set(GUEST_EXPIRES_KEY, { some: "object" });

    expect(createGuestSessionStore(json).read()).toBeNull();
  });

  test("методы можно деструктурировать — `this` не используется", () => {
    const store = createGuestSessionStore(memoryStore());
    const { read, write, clear } = store;
    const session = { accessToken: "gst_token", expiresAt: future() };

    expect(() => write(session)).not.toThrow();
    expect(read()).toEqual(session);
    expect(() => clear()).not.toThrow();
    expect(read()).toBeNull();
  });

  test("clear удаляет оба ключа", () => {
    const json = memoryStore();
    const store = createGuestSessionStore(json);
    store.write({ accessToken: "gst_token", expiresAt: future() });

    store.clear();
    expect(json.data.size).toBe(0);
  });

  test("бросающее хранилище не роняет провайдер", () => {
    const hostile: JsonStore = {
      get() {
        throw new Error("SecurityError");
      },
      set() {
        throw new Error("QuotaExceededError");
      },
      remove() {
        throw new Error("SecurityError");
      },
    };
    const store = createGuestSessionStore(hostile);

    expect(store.read()).toBeNull();
    expect(() => store.write({ accessToken: "a", expiresAt: future() })).not.toThrow();
    expect(() => store.clear()).not.toThrow();
  });
});
