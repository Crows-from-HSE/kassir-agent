import { useMutation, useQueryClient } from "@tanstack/react-query";
import { chatKeys, mergeMessages, type Message } from "@/entities/chat";
import { useApi, type ApiClient } from "@/shared/api";

export interface EscalateChatInput {
  readonly chatId: string;
  readonly reason?: string;
}

/** Вызов живого сотрудника продавца в текущий диалог (`POST /chats/{chat_id}/escalate`). */
export function escalateChat(api: ApiClient, input: EscalateChatInput) {
  return api.request((client) =>
    client.POST("/chats/{chat_id}/escalate", {
      params: { path: { chat_id: input.chatId } },
      body: input.reason ? { reason: input.reason } : {},
    }),
  );
}

export function useEscalateChatMutation(chatId: string | null) {
  const api = useApi();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (reason?: string) => {
      if (!chatId) throw new Error("Чат ещё не открыт");
      return escalateChat(api, { chatId, reason });
    },
    onSuccess: (data) => {
      if (!chatId) return;
      queryClient.setQueryData<Message[]>(chatKeys.messages(chatId), (prev) =>
        mergeMessages(prev ?? [], data.messages),
      );
    },
  });
}
