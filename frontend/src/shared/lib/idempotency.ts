import { safeStorage, createStringStore, type StringStore } from "./storage";

/**
 * Ключ идемпотентности для операций с деньгами.
 * Генерируется на попытку оплаты, живёт до ответа: повторная отправка того же
 * ключа не создаёт второй платёж.
 *
 * `crypto.randomUUID` существует только в secure context: на стенде по
 * `http://<IP>:5173` его нет, и синхронный `TypeError` ломал кнопку «Оплатить».
 */
export function newIdempotenceKey(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
  } catch {
    // Не-secure origin / заблокированный Web Crypto — идём в фолбэк.
  }

  return fallbackKey();
}

/** RFC 4122 v4 из `crypto.getRandomValues`, если `randomUUID` недоступен. */
function fallbackKey(): string {
  try {
    const bytes = new Uint8Array(16);
    if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
      crypto.getRandomValues(bytes);
    } else {
      for (let index = 0; index < bytes.length; index += 1) {
        bytes[index] = Math.floor(Math.random() * 256);
      }
    }

    bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
    bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;

    const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  } catch {
    return `fallback-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }
}

/**
 * Ключ идемпотентности переживает перезагрузку страницы: иначе после сетевого
 * таймаута (сервер платёж уже создал) повтор создаст второй.
 *
 * Хранится в `sessionStorage` с привязкой к ключу операции
 * (`public_token` + `share_id`), поэтому у каждой доли свой ключ.
 */
export interface IdempotenceStore {
  /** Уже выданный ключ операции, если он есть. */
  read: (scope: string) => string | null;
  /** Вернуть существующий ключ или выдать и сохранить новый. */
  issue: (scope: string) => string;
  /** Сбросить ключ (ссылка оплаты протухла, нужна новая попытка). */
  reset: (scope: string) => void;
}

/** Ключ операции из произвольных частей: `paymentScope(token, shareId)`. */
export function paymentScope(...parts: readonly (string | null | undefined)[]): string {
  return parts
    .filter((part): part is string => typeof part === "string" && part.trim() !== "")
    .map((part) => part.trim())
    .join(":");
}

export function createIdempotenceStore(
  store: StringStore = createStringStore(safeStorage("session"), "kassir.idempotence."),
): IdempotenceStore {
  return {
    read(scope) {
      const key = store.get(scope);
      return key && key.trim() !== "" ? key : null;
    },
    issue(scope) {
      const existing = store.get(scope);
      if (existing && existing.trim() !== "") return existing;

      const key = newIdempotenceKey();
      store.set(scope, key);
      return key;
    },
    reset(scope) {
      store.remove(scope);
    },
  };
}

/**
 * Ключи на вкладку: после F5 ключ тот же, после закрытия вкладки — новый.
 * `sessionStorage` недоступен (приватный режим) → каждый вызов выдаёт новый ключ.
 */
export const idempotenceKeys: IdempotenceStore = createIdempotenceStore();
