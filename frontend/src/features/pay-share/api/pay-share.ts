import { useMutation, useQueryClient } from "@tanstack/react-query";
import { splitKeys } from "@/entities/split";
import { useApi, type ApiClient } from "@/shared/api";
import { idempotenceKeys, paymentScope } from "@/shared/lib";

export interface PayShareInput {
  readonly publicToken: string;
  readonly shareId: string;
  /** Имя плательщика; обязательно, если доля свободна. */
  readonly payerName?: string;
  /** Почта для электронного чека по 54-ФЗ. */
  readonly payerEmail?: string;
  /** Ключ можно передать извне (например, при ретрае после сетевой ошибки). */
  readonly idempotenceKey?: string;
}

/** Ключ операции: у каждой пары «сбор + доля» своя попытка, переживающая F5. */
export function sharePaymentScope(publicToken: string, shareId: string): string {
  return paymentScope("share-payment", publicToken, shareId);
}

/**
 * Оплата своей доли. Ключ идемпотентности выдаётся из `sessionStorage`:
 * повторная отправка того же ключа не создаст второй платёж, а перезагрузка
 * после сетевого таймаута не приведёт к двойному списанию.
 */
export function payShare(api: ApiClient, input: PayShareInput) {
  const scope = sharePaymentScope(input.publicToken, input.shareId);
  const idempotenceKey = input.idempotenceKey ?? idempotenceKeys.issue(scope);

  return api.request((client) =>
    client.POST("/public/splits/{public_token}/shares/{share_id}/payment", {
      params: {
        path: { public_token: input.publicToken, share_id: input.shareId },
        header: { "Idempotence-Key": idempotenceKey },
      },
      body: {
        ...(input.payerName ? { payer_name: input.payerName } : {}),
        ...(input.payerEmail ? { payer_email: input.payerEmail } : {}),
      },
    }),
  );
}

export function usePayShareMutation(publicToken: string) {
  const api = useApi();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: Omit<PayShareInput, "publicToken">) =>
      payShare(api, { publicToken, ...input }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: splitKeys.public(publicToken) });
    },
  });
}
