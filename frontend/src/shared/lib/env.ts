export interface FrontendEnv {
  readonly apiBaseUrl: string;
  readonly defaultMerchantId: string;
}

const trimTrailingSlash = (value: string): string => value.replace(/\/+$/, "");

/**
 * В Vite `import.meta.env` есть всегда, в bun test — нет.
 * Читаем через безопасный каст, чтобы модуль импортировался в тестах.
 */
const runtimeEnv: ImportMetaEnv =
  (import.meta as { env?: ImportMetaEnv }).env ?? ({} as ImportMetaEnv);

/**
 * Единственное место чтения переменных окружения.
 * Виджет не использует env: его база API приходит из `data-api` / origin скрипта.
 */
export const env: FrontendEnv = {
  apiBaseUrl: trimTrailingSlash(runtimeEnv.VITE_API_BASE_URL ?? "/api"),
  defaultMerchantId: runtimeEnv.VITE_DEFAULT_MERCHANT_ID ?? "park-hotel",
};
