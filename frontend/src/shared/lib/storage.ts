const PREFIX = "kassir.";

export interface JsonStore {
  get: <T>(key: string) => T | null;
  set: (key: string, value: unknown) => void;
  remove: (key: string) => void;
}

/**
 * Тонкая обёртка над localStorage с общим префиксом.
 * Используется сущностями guest (токен) и chat (id открытого чата).
 *
 * В виджете тот же фабричный метод создаёт хранилище с префиксом продавца:
 * у каждого продавца свой гость и свой чат.
 */
export function createJsonStore(storage: Storage = localStorage, prefix = PREFIX): JsonStore {
  return {
    get<T>(key: string): T | null {
      try {
        const raw = storage.getItem(prefix + key);
        return raw === null ? null : (JSON.parse(raw) as T);
      } catch {
        return null;
      }
    },
    set(key: string, value: unknown): void {
      try {
        storage.setItem(prefix + key, JSON.stringify(value));
      } catch {
        // Приватный режим и переполненное хранилище не должны ломать чат.
      }
    },
    remove(key: string): void {
      storage.removeItem(prefix + key);
    },
  };
}
