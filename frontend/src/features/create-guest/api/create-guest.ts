import { createGuestSessionStore, type GuestSessionStore } from "@/entities/guest";
import type { ApiClient } from "@/shared/api";
import { createJsonStore } from "@/shared/lib";

export interface CreatedGuest {
  readonly accessToken: string;
  readonly expiresAt: string;
  readonly guestId: string;
}

export interface CreateGuestOptions {
  /** Куда сложить сессию; по умолчанию localStorage текущего origin. */
  readonly store?: GuestSessionStore;
}

/**
 * Анонимный гость: единственное действие, доступное без чата.
 * Токен сразу сохраняем — дальше клиент подставит его сам.
 */
export async function createGuest(
  api: ApiClient,
  options: CreateGuestOptions = {},
): Promise<CreatedGuest> {
  const auth = await api.request((client) => client.POST("/auth/guest"));

  const store = options.store ?? createGuestSessionStore(createJsonStore());
  store.write({ accessToken: auth.access_token, expiresAt: auth.expires_at });

  return {
    accessToken: auth.access_token,
    expiresAt: auth.expires_at,
    guestId: auth.guest.id,
  };
}
