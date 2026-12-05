import { Headset, RotateCcw, Send } from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { useChatMessagesQuery, useEnsureChat, useResetChatMutation } from "@/entities/chat";
import { useMerchantQuery } from "@/entities/merchant";
import { useConfirmDecisionMutation } from "@/features/confirm-decision";
import { useEscalateChatMutation } from "@/features/escalate-chat";
import { useSendMessageMutation } from "@/features/send-message";
import { ApiError } from "@/shared/api";
import { cn } from "@/shared/lib";
import { Button, StatusBadge } from "@/shared/ui";
import { MessageItem } from "./message-item";

export interface AgentChatProps {
  readonly merchantId: string;
  readonly pageUrl?: string;
  readonly showHeader?: boolean;
  readonly pollEnabled?: boolean;
  readonly className?: string;
  readonly onOpenOrder?: (orderId: string) => void;
}

function describeError(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  return error instanceof Error ? error.message : "Не удалось выполнить запрос";
}

export function AgentChat({
  merchantId,
  pageUrl,
  showHeader = true,
  pollEnabled = true,
  className,
  onOpenOrder,
}: AgentChatProps) {
  const inputId = useId();
  const feedRef = useRef<HTMLDivElement | null>(null);
  const [draft, setDraft] = useState("");
  const [pendingConfirmationId, setPendingConfirmationId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const merchantQuery = useMerchantQuery(merchantId);
  const merchant = merchantQuery.data;

  const {
    chat,
    isLoading: openingChat,
    isError: openError,
    error: openErrObj,
    retry,
  } = useEnsureChat(merchantId, pageUrl);

  const chatId = chat?.id ?? null;
  const messagesQuery = useChatMessagesQuery(chatId, pollEnabled);
  const sendMutation = useSendMessageMutation(chatId);
  const confirmMutation = useConfirmDecisionMutation(chatId);
  const escalateMutation = useEscalateChatMutation(chatId);
  const resetMutation = useResetChatMutation(chatId);

  const messages = messagesQuery.data ?? [];
  const lastMsgId = messages.at(-1)?.id;
  const isSending = sendMutation.isPending;
  const isBusy = isSending || resetMutation.isPending;

  useEffect(() => {
    if (!lastMsgId && !isSending) return;
    const feed = feedRef.current;
    if (!feed) return;
    feed.scrollTop = feed.scrollHeight;
  }, [lastMsgId, isSending]);

  const submitText = async (text: string): Promise<void> => {
    const clean = text.trim();
    if (!clean || !chatId || isBusy) return;
    setActionError(null);
    setDraft("");
    try {
      await sendMutation.mutateAsync({ text: clean });
    } catch (error) {
      setDraft(clean);
      setActionError(describeError(error));
    }
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    void submitText(draft);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void submitText(draft);
    }
  };

  const handleOption = async (optionId: string): Promise<void> => {
    if (!chatId || isBusy) return;
    setActionError(null);
    try {
      await sendMutation.mutateAsync({ optionId });
    } catch (error) {
      setActionError(describeError(error));
    }
  };

  const handleDecide = async (
    confirmationId: string,
    decision: "approve" | "reject",
  ): Promise<void> => {
    if (confirmMutation.isPending) return;
    setActionError(null);
    setPendingConfirmationId(confirmationId);
    try {
      await confirmMutation.mutateAsync({ confirmationId, decision });
    } catch (error) {
      setActionError(describeError(error));
    } finally {
      setPendingConfirmationId(null);
    }
  };

  const handleEscalate = async (): Promise<void> => {
    if (!chatId || escalateMutation.isPending) return;
    setActionError(null);
    try {
      await escalateMutation.mutateAsync(undefined);
    } catch (error) {
      setActionError(describeError(error));
    }
  };

  const handleReset = async (): Promise<void> => {
    if (!chatId || resetMutation.isPending) return;
    setActionError(null);
    setDraft("");
    try {
      await resetMutation.mutateAsync();
    } catch (error) {
      setActionError(describeError(error));
    }
  };

  const quickReplies = merchant?.widget.quick_replies ?? [];
  const hasOptionBlocks = messages.some((m) => m.blocks.some((b) => b.type === "options"));
  const hasExplicitHeight = /\bh-/.test(className ?? "");

  return (
    <section
      aria-label="Чат с консьержем"
      className={cn(
        "flex min-h-0 flex-col overflow-hidden rounded-card border border-line bg-surface",
        !hasExplicitHeight && "h-full",
        className,
      )}
    >
      {showHeader ? (
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-surface px-4 py-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="truncate text-sm font-semibold text-ink">
                {merchant?.widget.title ?? "Консьерж"}
              </h2>
              <StatusBadge tone="neutral">{merchant?.name ?? merchantId}</StatusBadge>
            </div>
            {merchant?.short_description ? (
              <p className="truncate text-xs text-muted">{merchant.short_description}</p>
            ) : null}
          </div>

          <div className="flex items-center gap-1.5">
            <Button
              size="sm"
              variant="secondary"
              className="min-h-11 px-3"
              disabled={!chatId || escalateMutation.isPending}
              loading={escalateMutation.isPending}
              leading={<Headset aria-hidden="true" className="size-4" />}
              onClick={() => void handleEscalate()}
            >
              Позвать человека
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="min-h-11 px-3"
              title="Начать диалог заново"
              aria-label="Начать диалог заново"
              disabled={!chatId || resetMutation.isPending}
              loading={resetMutation.isPending}
              leading={<RotateCcw aria-hidden="true" className="size-4" />}
              onClick={() => void handleReset()}
            >
              Сбросить
            </Button>
          </div>
        </header>
      ) : null}

      <div
        ref={feedRef}
        role="log"
        aria-live="polite"
        aria-relevant="additions"
        className="min-h-0 flex-1 space-y-4 overflow-y-auto bg-canvas p-4"
      >
        {openingChat ? (
          <p className="text-sm text-muted">Подключаемся к консьержу…</p>
        ) : openError ? (
          <div
            role="alert"
            className="space-y-2 rounded-lg bg-danger-bg p-3 text-sm text-danger-fg"
          >
            <p>{describeError(openErrObj)}</p>
            <Button size="sm" variant="secondary" onClick={retry}>
              Повторить
            </Button>
          </div>
        ) : messages.length === 0 ? (
          <p className="text-sm text-secondary">
            {merchant?.widget.greeting ?? "Здравствуйте! Подскажите, что подобрать?"}
          </p>
        ) : (
          messages.map((message) => (
            <MessageItem
              key={message.id}
              message={message}
              timeZone={merchant?.timezone}
              busy={isBusy}
              pendingConfirmationId={pendingConfirmationId}
              onSelectOption={(optionId) => void handleOption(optionId)}
              onDecideConfirmation={(id, decision) => void handleDecide(id, decision)}
              onOpenOrder={onOpenOrder}
            />
          ))
        )}

        {sendMutation.isPending ? (
          <div className="flex items-center gap-2 text-xs text-muted" aria-live="polite">
            <span className="size-2 rounded-pill bg-brand motion-safe:animate-pulse" />
            <span>Консьерж подбирает ответ…</span>
          </div>
        ) : null}
      </div>

      {actionError ? (
        <div
          role="alert"
          className="border-t border-line bg-danger-bg px-4 py-2 text-xs text-danger-fg"
        >
          {actionError}
        </div>
      ) : null}

      {quickReplies.length > 0 && messages.length <= 1 && !hasOptionBlocks ? (
        <div
          className="flex flex-wrap gap-1.5 border-t border-line bg-surface px-4 py-2.5"
          aria-label="Быстрые подсказки"
        >
          {quickReplies.map((reply) => (
            <button
              key={reply}
              type="button"
              disabled={!chatId || isBusy}
              onClick={() => void submitText(reply)}
              className="min-h-11 rounded-pill border border-line bg-surface-muted px-3 py-1.5 text-xs font-medium text-ink hover:bg-line disabled:opacity-50"
            >
              {reply}
            </button>
          ))}
        </div>
      ) : null}

      <form
        onSubmit={handleSubmit}
        className="flex items-end gap-2 border-t border-line bg-surface p-3"
      >
        <label htmlFor={inputId} className="visually-hidden">
          Сообщение консьержу
        </label>
        <textarea
          id={inputId}
          name="message"
          rows={1}
          maxLength={2000}
          placeholder="Спросите консьержа…"
          value={draft}
          disabled={!chatId}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={handleKeyDown}
          className="min-h-11 max-h-28 flex-1 resize-y rounded-lg border border-line bg-canvas px-3 py-2.5 text-base text-ink placeholder:text-muted disabled:opacity-50"
        />
        <Button
          type="submit"
          size="md"
          className="min-h-11 shrink-0 px-4"
          disabled={!chatId || !draft.trim() || isBusy}
          loading={sendMutation.isPending}
          aria-label="Отправить сообщение"
        >
          <Send aria-hidden="true" className="size-4" />
        </Button>
      </form>
    </section>
  );
}
