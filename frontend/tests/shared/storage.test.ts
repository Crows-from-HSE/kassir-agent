import { afterEach, describe, expect, test } from "bun:test";
import { createJsonStore, createStringStore, safeStorage } from "@/shared/lib/storage";

const boom = (): never => {
  throw new Error("SecurityError: storage is disabled");
};

/** Хранилище, каждый метод которого бросает — приватный режим Safari / CSP. */
const hostileStorage = (): Storage => {
  return {
    get length(): number {
      return boom();
    },
    clear: boom,
    getItem: boom,
    key: boom,
    removeItem: boom,
    setItem: boom,
  } as unknown as Storage;
};

interface MemoryStorage extends Storage {
  readonly data: Map<string, string>;
}

const memoryStorage = (): MemoryStorage => {
  const data = new Map<string, string>();
  return {
    data,
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (key: string) => data.get(key) ?? null,
    key: (index: number) => [...data.keys()][index] ?? null,
    removeItem: (key: string) => {
      data.delete(key);
    },
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
  } as MemoryStorage;
};

describe("safeStorage", () => {
  const restore = { local: Object.getOwnPropertyDescriptor(window, "localStorage") };

  afterEach(() => {
    if (restore.local) Object.defineProperty(window, "localStorage", restore.local);
  });

  test("возвращает хранилище, когда оно доступно", () => {
    expect(safeStorage("local")).toBe(window.localStorage);
    expect(safeStorage("session")).toBe(window.sessionStorage);
  });

  test("геттер, бросающий SecurityError, не роняет вызов", () => {
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      get() {
        throw new Error("SecurityError");
      },
    });

    expect(() => safeStorage("local")).not.toThrow();
    expect(safeStorage("local")).toBeNull();
  });

  test("без window возвращает null", () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, "window");
    // @ts-expect-error — намеренно ломаем окружение, как в worker/SSR.
    delete globalThis.window;

    try {
      expect(safeStorage("local")).toBeNull();
    } finally {
      if (descriptor) Object.defineProperty(globalThis, "window", descriptor);
    }
  });
});

describe("createStringStore", () => {
  test("пишет и читает с префиксом", () => {
    const storage = memoryStorage();
    const store = createStringStore(storage, "app.");

    store.set("token", "abc");
    expect(store.get("token")).toBe("abc");
    expect(storage.getItem("app.token")).toBe("abc");

    store.remove("token");
    expect(store.get("token")).toBeNull();
  });

  test("хранилище, бросающее на любую операцию, не ломает вызывающий код", () => {
    const store = createStringStore(hostileStorage());

    expect(() => store.set("token", "abc")).not.toThrow();
    expect(store.get("token")).toBeNull();
    expect(() => store.remove("token")).not.toThrow();
  });

  test("без хранилища работает как «ничего не сохраняем»", () => {
    const store = createStringStore(null);

    expect(() => store.set("token", "abc")).not.toThrow();
    expect(store.get("token")).toBeNull();
    expect(() => store.remove("token")).not.toThrow();
  });
});

describe("createJsonStore", () => {
  test("сериализует и разбирает JSON", () => {
    const store = createJsonStore(memoryStorage(), "kassir.");

    store.set("session", { accessToken: "token", expiresAt: "2026-12-05T17:00:00Z" });
    expect(store.get<{ accessToken: string }>("session")?.accessToken).toBe("token");
  });

  test("битый JSON и значения чужого формата читаются как null", () => {
    const storage = memoryStorage();
    const store = createJsonStore(storage, "kassir.");

    storage.setItem("kassir.session", "{не json");
    expect(store.get("session")).toBeNull();

    storage.setItem("kassir.other", "42");
    expect(store.get<number>("other")).toBe(42);
  });

  test("несериализуемое значение (циклическая ссылка) не бросает", () => {
    const store = createJsonStore(memoryStorage(), "kassir.");
    const loop: Record<string, unknown> = {};
    loop.self = loop;

    expect(() => store.set("loop", loop)).not.toThrow();
    expect(store.get("loop")).toBeNull();
  });

  test("без хранилища чтение даёт null, запись не бросает", () => {
    const store = createJsonStore(null);

    expect(store.get("session")).toBeNull();
    expect(() => store.set("session", { a: 1 })).not.toThrow();
    expect(() => store.remove("session")).not.toThrow();
  });

  test("префикс продавца изолирует данные виджета", () => {
    const storage = memoryStorage();
    const site = createJsonStore(storage, "kassir.");
    const widget = createJsonStore(storage, "kassir.park-hotel.");

    site.set("guest-token", "site");
    widget.set("guest-token", "widget");

    expect(site.get<string>("guest-token")).toBe("site");
    expect(widget.get<string>("guest-token")).toBe("widget");
  });

  test("hostile storage: ни один метод не бросает", () => {
    const store = createJsonStore(hostileStorage());

    expect(store.get("session")).toBeNull();
    expect(() => store.set("session", { a: 1 })).not.toThrow();
    expect(() => store.remove("session")).not.toThrow();
  });
});
