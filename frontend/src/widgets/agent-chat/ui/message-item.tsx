import { assertNever, type Message, type MessageBlock } from "@/entities/chat";
import { cn, formatTime } from "@/shared/lib";
import { StatusBadge } from "@/shared/ui";
import { renderInlineMarkdown } from "../lib/format-inline";
import { BlockRenderer } from "./blocks/block-renderer";

export interface MessageItemProps {
  readonly message: Message;
  readonly timeZone?: string;
  readonly busy?: boolean;
  readonly pendingConfirmationId?: string | null;
  readonly onSelectOption: (optionId: string) => void;
  readonly onDecideConfirmation: (confirmationId: string, decision: "approve" | "reject") => void;
  readonly onOpenOrder?: (orderId: string) => void;
}

function blockKey(block: MessageBlock): string {
  switch (block.type) {
    case "options":
      return block.options.map((opt) => opt.id).join(",");
    case "products":
      return block.products.map((prod) => prod.product_id).join(",");
    case "confirmation":
      return block.confirmation.id;
    case "payment_link":
      return block.payment_link.payment_id;
    case "payment_status":
      return `${block.payment_id}-${block.status}`;
    case "order":
      return block.order.id;
    case "split":
      return block.split.id;
    default:
      return assertNever(block);
  }
}

export function MessageItem({
  message,
  timeZone,
  busy = false,
  pendingConfirmationId = null,
  onSelectOption,
  onDecideConfirmation,
  onOpenOrder,
}: MessageItemProps) {
  const isGuest = message.role === "guest";
  const isStaff = message.author === "staff";

  return (
    <article
      className={cn("flex flex-col gap-2", isGuest ? "items-end" : "items-start")}
      aria-label={isGuest ? "Сообщение гостя" : isStaff ? "Ответ сотрудника" : "Ответ консьержа"}
    >
      {message.text ? (
        <div
          className={cn(
            "max-w-[85%] rounded-card px-4 py-2.5 text-sm leading-relaxed",
            isGuest
              ? "bg-bubble-guest text-bubble-guest-fg"
              : "border border-line bg-bubble-agent text-bubble-agent-fg",
          )}
        >
          {isStaff ? (
            <div className="mb-1.5">
              <StatusBadge tone="info">Сотрудник на связи</StatusBadge>
            </div>
          ) : null}
          <p className="break-words">{renderInlineMarkdown(message.text)}</p>
        </div>
      ) : null}

      {message.blocks.length > 0 ? (
        <div className="w-full space-y-2">
          {message.blocks.map((block) => (
            <BlockRenderer
              key={`${message.id}-${block.type}-${blockKey(block)}`}
              block={block}
              timeZone={timeZone}
              disabled={busy}
              pendingConfirmationId={pendingConfirmationId}
              onSelectOption={onSelectOption}
              onDecideConfirmation={onDecideConfirmation}
              onOpenOrder={onOpenOrder}
            />
          ))}
        </div>
      ) : null}

      <time dateTime={message.created_at} className="px-1 text-xs text-muted">
        {formatTime(message.created_at, timeZone)}
      </time>
    </article>
  );
}
