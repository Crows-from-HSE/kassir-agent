import { QueryClient } from "@tanstack/react-query";
import { ApiError } from "./errors";

const RETRYABLE_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504]);

/**
 * Общая политика TanStack Query для SPA и Shadow DOM виджета:
 * ошибки 4xx (кроме 408/425/429) не ретраятся, денежные мутации не ретраятся никогда.
 */
export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        gcTime: 5 * 60_000,
        refetchOnWindowFocus: false,
        retry: (attempt, error) => {
          if (error instanceof ApiError && !RETRYABLE_STATUSES.has(error.status)) return false;
          return attempt < 2;
        },
      },
      mutations: {
        // Деньги не ретраим автоматически: повтор — только по действию человека
        // и с тем же Idempotence-Key.
        retry: false,
      },
    },
  });
}
