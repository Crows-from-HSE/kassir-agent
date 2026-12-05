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
 */
export function createGuestSessionStore(store: JsonStore): GuestSessionStore {
  return {
    read() {
      const accessToken = store.get<string>(GUEST_TOKEN_KEY);
      const expiresAt = store.get<string>(GUEST_EXPIRES_KEY);
      if (!accessToken || !expiresAt) return null;

      const session = { accessToken, expiresAt };
      if (!isFresh(session)) {
        this.clear();
        return null;
      }
      return session;
    },
    write(session) {
      store.set(GUEST_TOKEN_KEY, session.accessToken);
      store.set(GUEST_EXPIRES_KEY, session.expiresAt);
    },
    clear() {
      store.remove(GUEST_TOKEN_KEY);
      store.remove(GUEST_EXPIRES_KEY);
    },
  };
}
