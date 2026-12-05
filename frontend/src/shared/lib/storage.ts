const PREFIX = "kassir.";

/** Какое из браузерных хранилищ нужно: долговременное или на вкладку. */
export type StorageKind = "local" | "session";

export interface StringStore {
  get: (key: string) => string | null;
  set: (key: string, value: string) => void;
  remove: (key: string) => void;
}

export interface JsonStore {
  get: <T>(key: string) => T | null;
  set: (key: string, value: unknown) => void;
  remove: (key: string) => void;
}

/**
 * Доступ к самому объекту `Storage` тоже может бросить: песочница iframe без
 * `allow-same-origin`, Safari в приватном режиме с заблокированными cookie,
 * WebView с отключённым хранилищем → `SecurityError` из геттера
 * `window.localStorage`. Поэтому даже получение хранилища — в try/catch,
 * а `null` означает «работаем без сохранения», а не «падаем».
 */
export function safeStorage(kind: StorageKind = "local"): Storage | null {
  try {
    if (typeof window === "undefined") return null;
    return kind === "session" ? window.sessionStorage : window.localStorage;
  } catch {
    return null;
  }
}

/**
 * Строковое хранилище с общим префиксом. Все операции безопасны:
 * `setItem` в приватном режиме кидает `QuotaExceededError`, а `removeItem` —
 * `SecurityError`; ни то, ни другое не должно ломать запросы и чат.
 */
export function createStringStore(
  storage: Storage | null = safeStorage("local"),
  prefix = PREFIX,
): StringStore {
  return {
    get(key) {
      if (!storage) return null;
      try {
        return storage.getItem(prefix + key);
      } catch {
        return null;
      }
    },
    set(key, value) {
      if (!storage) return;
      try {
        storage.setItem(prefix + key, value);
      } catch {
        // Приватный режим и переполненное хранилище не должны ломать интерфейс.
      }
    },
    remove(key) {
      if (!storage) return;
      try {
        storage.removeItem(prefix + key);
      } catch {
        // Симметрично `set`: удаление не гарантировано, но и не фатально.
      }
    },
  };
}

/**
 * Тонкая обёртка над localStorage с общим префиксом.
 * Используется сущностями guest (токен) и chat (id открытого чата).
 *
 * В виджете тот же фабричный метод создаёт хранилище с префиксом продавца:
 * у каждого продавца свой гость и свой чат.
 */
export function createJsonStore(
  storage: Storage | null = safeStorage("local"),
  prefix = PREFIX,
): JsonStore {
  const strings = createStringStore(storage, prefix);

  return {
    get<T>(key: string): T | null {
      const raw = strings.get(key);
      if (raw === null) return null;
      try {
        return JSON.parse(raw) as T;
      } catch {
        return null;
      }
    },
    set(key: string, value: unknown): void {
      let raw: string | undefined;
      try {
        raw = JSON.stringify(value);
      } catch {
        return; // Циклические ссылки и BigInt не сериализуются — пропускаем.
      }
      if (raw !== undefined) strings.set(key, raw);
    },
    remove(key: string): void {
      strings.remove(key);
    },
  };
}
