/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** База API. По умолчанию `/api` (прокси в dev, reverse-proxy в prod). */
  readonly VITE_API_BASE_URL?: string;
  /** Продавец для демо-страницы и полноэкранного чата. */
  readonly VITE_DEFAULT_MERCHANT_ID?: string;
  /** Куда dev-сервер проксирует `/api`. */
  readonly VITE_API_PROXY_TARGET?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
