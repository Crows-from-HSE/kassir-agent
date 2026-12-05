/**
 * Публичный API слоя shared/api.
 * Правило проекта: никто не импортирует `./client` напрямую, только `@/shared/api`.
 */
export type { Api, ApiCall, ApiClient, ApiClientConfig, ApiResponse, TokenStore } from "./client";
export { createApi } from "./client";
export type { ApiErrorBody } from "./errors";
export { ApiError, isErrorBody } from "./errors";
export { ApiProvider, useApi, type ApiProviderProps } from "./context";
export { createQueryClient } from "./query-client";
export type { components, operations, paths } from "./schema";

import type { components } from "./schema";

/* Часто используемые типы контракта. Доменные имена — в entities/*. */
export type Amount = components["schemas"]["Amount"];
export type MerchantRef = components["schemas"]["MerchantRef"];
export type Health = components["schemas"]["Health"];
