import createClient from "openapi-fetch";
import { ApiError } from "./errors";
import type { paths } from "./schema";

const instantiate = () => createClient<paths>({ baseUrl: "" });

/** Типизированный клиент, сгенерированный из OpenAPI. */
export type Api = ReturnType<typeof instantiate>;

export type ApiResponse<T> = {
  data?: T;
  error?: unknown;
  response: Response;
};

export type ApiCall<T> = (api: Api) => Promise<ApiResponse<T>>;

export interface TokenStore {
  get: () => string | null;
}

export interface ApiClientConfig {
  /** Например, `/api` за прокси или `https://api.example.com`. */
  baseUrl: string;
  tokenStore?: TokenStore;
  /**
   * Вызывается один раз при 401: получить новый токен гостя.
   * Возвращает токен или null, если авторизоваться не удалось.
   */
  onUnauthorized?: () => Promise<string | null>;
  fetch?: typeof globalThis.fetch;
}

export interface ApiClient {
  readonly raw: Api;
  /** Единственный способ сходить в API: Bearer, один ретрай на 401, ApiError. */
  request: <T>(call: ApiCall<T>) => Promise<T>;
}

function unwrap<T>(result: ApiResponse<T>): T {
  if (result.error !== undefined || !result.response.ok) {
    throw ApiError.from(result.error, result.response.status);
  }
  return result.data as T;
}

export function createApi(config: ApiClientConfig): ApiClient {
  const client = createClient<paths>({
    baseUrl: config.baseUrl.replace(/\/$/, ""),
    fetch: config.fetch,
  });

  client.use({
    onRequest({ request }) {
      const token = config.tokenStore?.get() ?? null;
      if (token) {
        request.headers.set("Authorization", `Bearer ${token}`);
      }
      return request;
    },
  });

  const execute = async <T>(call: ApiCall<T>): Promise<ApiResponse<T>> => {
    try {
      return await call(client);
    } catch (cause) {
      if (cause instanceof ApiError) throw cause;
      throw ApiError.network();
    }
  };

  return {
    raw: client,
    async request<T>(call: ApiCall<T>): Promise<T> {
      const first = await execute(call);
      if (first.response.status !== 401 || !config.onUnauthorized) {
        return unwrap(first);
      }

      const token = await config.onUnauthorized();
      if (!token) return unwrap(first);

      // Повторяем исходный вызов, а не клонируем Request: тело POST
      // уже прочитано, клонирование в браузере упадёт.
      return unwrap(await execute(call));
    },
  };
}
