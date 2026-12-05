import { QueryClient } from "@tanstack/react-query";
import { ApiError } from "./errors";

const RETRYABLE_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504]);

/**
 * Общая политика TanStack Query для SPA и Shadow DOM виджета:
 * ошибки 4xx (кроме 408/425/429) не ретраятся, денежные мутации не ретраятся никогда.
 *
 * `networkMode: "always"` — осознанно: в режиме `online` (по умолчанию)
 * TanStack при `navigator.onLine === false` ставит запрос в `paused`.
 * На мобильном Safari этот флаг часто врёт, и денежная мутация «крутится»
 * вечным спиннером без ошибки (§4.6 CORNER_CASES).
 */
export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        gcTime: 5 * 60_000,
        refetchOnWindowFocus: false,
        networkMode: "always",
        retry: (attempt, error) => {
          if (error instanceof ApiError && !RETRYABLE_STATUSES.has(error.status)) return false;
          return attempt < 2;
        },
        // Экспоненциальный backoff: опрос с `refetchInterval` не должен
        // устраивать «шторм» из трёх запросов каждые 2.5 с (§4.5).
        retryDelay: (attempt) => Math.min(500 * 2 ** attempt, 4_000),
      },
      mutations: {
        // Деньги не ретраим автоматически: повтор — только по действию человека
        // и с тем же Idempotence-Key.
        retry: false,
        // Офлайн-ошибка обязана дойти до UI, а не зависнуть в `paused`.
        networkMode: "always",
      },
    },
  });
}
