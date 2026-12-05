import { afterEach, describe, expect, test } from "bun:test";
import { createIdempotenceStore, newIdempotenceKey, paymentScope } from "@/shared/lib/idempotency";
import { createStringStore } from "@/shared/lib/storage";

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

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** Подмена Web Crypto: на не-secure origin `randomUUID` просто нет. */
const setRandomUUID = (value: typeof globalThis.crypto.randomUUID | undefined): void => {
  Object.defineProperty(globalThis.crypto, "randomUUID", {
    configurable: true,
    writable: true,
    value,
  });
};

describe("newIdempotenceKey", () => {
  const original = globalThis.crypto.randomUUID;

  afterEach(() => {
    setRandomUUID(original);
  });

  test("на secure origin использует crypto.randomUUID", () => {
    expect(newIdempotenceKey()).toMatch(UUID_V4);
  });

  test("без randomUUID (не-HTTPS origin) не бросает и выдаёт уникальный ключ", () => {
    // Как на http://<IP>:5173, где Web Crypto урезан.
    setRandomUUID(undefined);

    const first = newIdempotenceKey();
    const second = newIdempotenceKey();

    expect(first).toMatch(UUID_V4);
    expect(first).not.toBe(second);
  });

  test("randomUUID, бросающий TypeError, тоже не роняет кнопку «Оплатить»", () => {
    // WebView с заблокированным Web Crypto.
    setRandomUUID(() => {
      throw new TypeError("crypto.randomUUID is not a function");
    });

    expect(() => newIdempotenceKey()).not.toThrow();
    expect(newIdempotenceKey()).toMatch(UUID_V4);
  });
});

describe("paymentScope", () => {
  test("собирает ключ операции и выкидывает пустые части", () => {
    expect(paymentScope("tok_1", "share_2")).toBe("tok_1:share_2");
    expect(paymentScope("tok_1", null, undefined, "  ", "share_2")).toBe("tok_1:share_2");
    expect(paymentScope()).toBe("");
  });
});

describe("createIdempotenceStore", () => {
  test("ключ переживает перезагрузку страницы до сброса", () => {
    const storage = memoryStorage();
    const beforeReload = createIdempotenceStore(createStringStore(storage, "idem."));
    const scope = paymentScope("tok_1", "share_2");

    const issued = beforeReload.issue(scope);
    expect(issued).toMatch(UUID_V4);

    // «Перезагрузка»: новый инстанс стора читает то же sessionStorage.
    const afterReload = createIdempotenceStore(createStringStore(storage, "idem."));
    expect(afterReload.read(scope)).toBe(issued);
    expect(afterReload.issue(scope)).toBe(issued);
  });

  test("разные доли получают разные ключи", () => {
    const store = createIdempotenceStore(createStringStore(memoryStorage(), "idem."));

    const first = store.issue(paymentScope("tok_1", "share_1"));
    const second = store.issue(paymentScope("tok_1", "share_2"));

    expect(first).not.toBe(second);
  });

  test("reset выдаёт новый ключ — протухшая ссылка оплаты не переиспользуется", () => {
    const store = createIdempotenceStore(createStringStore(memoryStorage(), "idem."));
    const scope = paymentScope("tok_1", "share_1");

    const stale = store.issue(scope);
    store.reset(scope);

    expect(store.read(scope)).toBeNull();
    expect(store.issue(scope)).not.toBe(stale);
  });

  test("без sessionStorage каждый issue даёт новый ключ, но не бросает", () => {
    const store = createIdempotenceStore(createStringStore(null));
    const scope = paymentScope("tok_1", "share_1");

    expect(store.read(scope)).toBeNull();
    expect(store.issue(scope)).not.toBe(store.issue(scope));
  });

  test("пустое значение в хранилище считается отсутствующим", () => {
    const storage = memoryStorage();
    storage.setItem("idem.tok_1:share_1", "   ");
    const store = createIdempotenceStore(createStringStore(storage, "idem."));

    const key = store.issue(paymentScope("tok_1", "share_1"));
    expect(key).toMatch(UUID_V4);
    expect(storage.getItem("idem.tok_1:share_1")).toBe(key);
  });
});
