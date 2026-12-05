import { cn } from "@/shared/lib";
import type { StaffMessage } from "../model/types";

/**
 * Пузырь сообщения в переписке кабинета продавца.
 *
 * Ширина — здесь, а не на странице: `pages/**` не имеют права задавать
 * `max-w-*` (инвариант `tests/ui/page-width.test.ts` — ширина принадлежит
 * компоненту `Page`). Пузырю 85% нужно, чтобы длинный ответ не растягивался
 * на всю карточку.
 */
export function StaffMessageBubble({
  message,
  createdAt,
}: {
  message: Pick<StaffMessage, "author" | "role" | "text">;
  createdAt: string;
}) {
  const mine = message.author === "staff";
  const authorLabel = mine ? "вы" : message.role === "guest" ? "гость" : "консьерж";

  return (
    <div className={cn("flex flex-col gap-0.5", mine ? "items-end" : "items-start")}>
      <div
        className={cn(
          "inline-block max-w-[85%] rounded-lg px-3 py-2 text-sm",
          mine
            ? "bg-brand text-left text-on-brand"
            : "border border-line bg-surface-muted text-ink",
        )}
      >
        <p className="break-words">{message.text}</p>
      </div>
      <p className="text-xs text-muted">
        {authorLabel} · {createdAt}
      </p>
    </div>
  );
}
