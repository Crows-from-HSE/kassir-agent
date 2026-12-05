import { useMutation, useQueryClient } from "@tanstack/react-query";
import { chatKeys, mergeMessages, type ConfirmationDecision, type Message } from "@/entities/chat";
import { orderKeys } from "@/entities/order";
import { useApi, type ApiClient } from "@/shared/api";

export interface DecideConfirmationInput {
  readonly confirmationId: string;
  readonly decision: ConfirmationDecision["decision"];
  /** Повтор после таймаута с тем же ключом не создаёт второе списание/возврат. */
  readonly idempotenceKey?: string;
}

/**
 * Подтверждение/отклонение карточки операции с деньгами.
 * Здесь нет оптимистичных обновлений: результат — источник правды,
 * и он приходит с новыми сообщениями агента.
 */
export function decideConfirmation(api: ApiClient, input: DecideConfirmationInput) {
  return api.request((client) =>
    client.POST("/confirmations/{confirmation_id}", {
      params: { path: { confirmation_id: input.confirmationId } },
      body: { decision: input.decision },
      ...(input.idempotenceKey ? { headers: { "Idempotence-Key": input.idempotenceKey } } : {}),
    }),
  );
}

export function useConfirmDecisionMutation(chatId?: string | null) {
  const api = useApi();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: DecideConfirmationInput) => decideConfirmation(api, input),
    onSuccess: (result) => {
      const targetChatId = result.confirmation.chat_id ?? chatId;
      if (targetChatId) {
        queryClient.setQueryData<Message[]>(chatKeys.messages(targetChatId), (prev) =>
          mergeMessages(prev ?? [], result.messages),
        );
      }
      if (result.order) {
        void queryClient.invalidateQueries({ queryKey: orderKeys.detail(result.order.id) });
      }
      void queryClient.invalidateQueries({ queryKey: orderKeys.lists() });
    },
  });
}
