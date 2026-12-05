import { useMemo, type ReactNode } from "react";
import { createGuestSessionStore } from "@/entities/guest";
import { createApi, ApiProvider } from "@/shared/api";
import { createJsonStore, env } from "@/shared/lib";

/**
 * Сборка API-клиента: база из env, Bearer из сессии гостя,
 * один автоматический `POST /auth/guest` при 401.
 *
 * Токен-клиент создаётся отдельно и без авторизации, иначе получится рекурсия.
 */
export function ApiProviderRoot({ children }: { children: ReactNode }) {
  const client = useMemo(() => {
    const session = createGuestSessionStore(createJsonStore());
    const anonymous = createApi({ baseUrl: env.apiBaseUrl });

    return createApi({
      baseUrl: env.apiBaseUrl,
      tokenStore: { get: () => session.read()?.accessToken ?? null },
      onUnauthorized: async () => {
        const auth = await anonymous.request((api) => api.POST("/auth/guest"));
        session.write({ accessToken: auth.access_token, expiresAt: auth.expires_at });
        return auth.access_token;
      },
    });
  }, []);

  return <ApiProvider client={client}>{children}</ApiProvider>;
}
