import type { JsonStore } from "@/shared/lib";

/**
 * Токен анонимного гостя. Хранится на устройстве, привязан к префиксу хранилища:
 * у сайта один, у виджета на домене продавца — свой.
 */
export const GUEST_TOKEN_KEY = "guest-token";
export const GUEST_EXPIRES_KEY = "guest-expires-at";

export interface GuestSession {
  accessToken: string;
  expiresAt: string;
}

export interface GuestSessionStore {
  read: () => GuestSession | null;
  write: (session: GuestSession) => void;
  clear: () => void;
}

const isFresh = (session: GuestSession): boolean =>
  Number.isFinite(Date.parse(session.expiresAt)) &&
  Date.parse(session.expiresAt) > Date.now() + 30_000;

/**
 * Хранилище сессии: читает только валидный токен, просроченный — забывает.
 * Сетевого кода здесь нет: `POST /auth/guest` вызывает app-провайдер.
 *
 * Методы замкнуты на `store` и не используют `this`: при деструктуризации
 * (`const { read } = store`) `this` был бы `undefined` → `TypeError`.
 */
export function createGuestSessionStore(store: JsonStore): GuestSessionStore {
  const clear = (): void => {
    try {
      store.remove(GUEST_TOKEN_KEY);
      store.remove(GUEST_EXPIRES_KEY);
    } catch {
      // Приватный режим: удаление может бросить — это не повод падать.
    }
  };

  const write = (session: GuestSession): void => {
    try {
      store.set(GUEST_TOKEN_KEY, session.accessToken);
      store.set(GUEST_EXPIRES_KEY, session.expiresAt);
    } catch {
      // Переполненное хранилище оставит гостя без сессии на этой вкладке,
      // но интерфейс продолжит работать.
    }
  };

  const read = (): GuestSession | null => {
    try {
      const accessToken = store.get<string>(GUEST_TOKEN_KEY);
      const expiresAt = store.get<string>(GUEST_EXPIRES_KEY);

      // В localStorage могло оказаться что угодно: число, объект, битый JSON.
      if (typeof accessToken !== "string" || typeof expiresAt !== "string") return null;
      if (!accessToken || !expiresAt) return null;

      const session = { accessToken, expiresAt };
      if (!isFresh(session)) {
        clear();
        return null;
      }
      return session;
    } catch {
      // Хранилище в приватном режиме не должно ронять провайдер.
      return null;
    }
  };

  return { read, write, clear };
}
