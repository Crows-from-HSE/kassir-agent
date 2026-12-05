import { useMutation, useQueryClient } from "@tanstack/react-query";
import { chatKeys, mergeMessages, type Message } from "@/entities/chat";
import { useApi, type ApiClient } from "@/shared/api";

/**
 * Фича = одно действие пользователя. Здесь только вызов контракта,
 * без React: так её можно тестировать и переиспользовать в виджете/боте.
 */
export type SendMessageInput =
  | { readonly chatId: string; readonly text: string; readonly optionId?: never }
  | { readonly chatId: string; readonly optionId: string; readonly text?: never };

export function sendMessage(api: ApiClient, input: SendMessageInput) {
  return api.request((client) =>
    client.POST("/chats/{chat_id}/messages", {
      params: { path: { chat_id: input.chatId } },
      body: input.optionId ? { option_id: input.optionId } : { text: input.text },
    }),
  );
}

export function useSendMessageMutation(chatId: string | null) {
  const api = useApi();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: { text: string } | { optionId: string }) => {
      if (!chatId) throw new Error("Чат ещё не открыт");
      return sendMessage(api, { chatId, ...input } as SendMessageInput);
    },
    onSuccess: (data) => {
      if (!chatId) return;
      queryClient.setQueryData<Message[]>(chatKeys.messages(chatId), (prev) =>
        mergeMessages(prev ?? [], data.messages),
      );
    },
  });
}
