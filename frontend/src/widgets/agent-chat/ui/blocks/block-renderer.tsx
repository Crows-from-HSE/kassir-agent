import { AlertTriangle, Check, Copy, ExternalLink, ShoppingBag, Users, X } from "lucide-react";
import { useState } from "react";
import {
  type ConfirmationAction,
  type ConfirmationBlock,
  type ConfirmationStatus,
  type MessageBlock,
  type OptionsBlock,
  type OrderBlock,
  type PaymentLinkBlock,
  type PaymentStatusBlock,
  type ProductsBlock,
  type SplitBlock,
} from "@/entities/chat";
import { getOrderStatusMeta } from "@/entities/order";
import { getPaymentStatusMeta } from "@/entities/payment";
import { getSplitStatusMeta } from "@/entities/split";
import { openCheckout } from "@/features/open-checkout";
import { shareSplitLink } from "@/features/share-split";
import { formatDeadline, safeHref } from "@/shared/lib";
import { Button, Card, Money, StatusBadge, type StatusTone } from "@/shared/ui";

const CONFIRMATION_LABELS: Record<ConfirmationAction, { title: string; approve: string }> = {
  create_payment: { title: "Оплата", approve: "Подтвердить и оплатить" },
  create_invoice: { title: "Счёт на оплату", approve: "Подтвердить счёт" },
  create_booking: { title: "Бесплатная запись", approve: "Записаться" },
  cancel_order: { title: "Отмена заказа", approve: "Подтвердить отмену" },
  recurring_charge: { title: "Продление подписки", approve: "Списать с сохранённой карты" },
  create_split: { title: "Сбор вскладчину", approve: "Создать сбор" },
  cover_split: { title: "Доплата остатка", approve: "Доплатить остаток" },
  cancel_split: { title: "Отмена сбора", approve: "Отменить и вернуть доли" },
};

const CONFIRMATION_STATUS_LABELS = {
  pending: { label: "Ждёт решения", tone: "warning" },
  approved: { label: "Подтверждено", tone: "success" },
  rejected: { label: "Отклонено", tone: "neutral" },
  expired: { label: "Срок истёк", tone: "danger" },
} as const;

/**
 * Новые значения enum от бэкенда не должны приводить к белому экрану:
 * `undefined.title` в рендере = `TypeError` и размонтирование всего чата.
 */
const UNKNOWN_CONFIRMATION = { title: "Подтверждение", approve: "Подтвердить" };

const confirmationLabel = (action: ConfirmationAction): { title: string; approve: string } =>
  CONFIRMATION_LABELS[action] ?? UNKNOWN_CONFIRMATION;

const confirmationStatusLabel = (status: ConfirmationStatus): { label: string; tone: StatusTone } =>
  CONFIRMATION_STATUS_LABELS[status] ?? { label: status, tone: "neutral" };

/**
 * Заглушка вместо `assertNever`: если бэкенд добавил 8-й тип блока,
 * гость увидит спокойную карточку, а не белый экран (§4.1).
 * `block: never` в сигнатуре сохраняет проверку полноты switch на компиляции.
 */
function unknownBlockType(block: never): string {
  const value = (block as { readonly type?: unknown }).type;
  return typeof value === "string" ? value : "";
}

function UnknownBlock({ type }: { readonly type: string }) {
  return (
    <Card className="flex items-start gap-2 p-3.5">
      <AlertTriangle aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted" />
      <div className="min-w-0">
        <p className="text-sm font-medium break-words text-ink">Новый блок от консьержа</p>
        <p className="mt-0.5 text-xs break-words text-muted">
          Обновите страницу, чтобы увидеть содержимое
          {type ? ` (тип «${type}»)` : ""}.
        </p>
      </div>
    </Card>
  );
}

export interface BlockRendererProps {
  readonly block: MessageBlock;
  readonly timeZone?: string;
  readonly disabled?: boolean;
  readonly pendingConfirmationId?: string | null;
  readonly onSelectOption: (optionId: string) => void;
  readonly onDecideConfirmation: (confirmationId: string, decision: "approve" | "reject") => void;
  readonly onOpenOrder?: (orderId: string) => void;
}

export function BlockRenderer({
  block,
  timeZone,
  disabled = false,
  pendingConfirmationId = null,
  onSelectOption,
  onDecideConfirmation,
  onOpenOrder,
}: BlockRendererProps) {
  switch (block.type) {
    case "options":
      return <OptionsView block={block} disabled={disabled} onSelectOption={onSelectOption} />;
    case "products":
      return <ProductsView block={block} disabled={disabled} onSelectOption={onSelectOption} />;
    case "confirmation":
      return (
        <ConfirmationView
          block={block}
          timeZone={timeZone}
          busy={pendingConfirmationId === block.confirmation.id}
          onDecide={onDecideConfirmation}
        />
      );
    case "payment_link":
      return <PaymentLinkView block={block} timeZone={timeZone} />;
    case "payment_status":
      return <PaymentStatusView block={block} />;
    case "order":
      return <OrderView block={block} onOpenOrder={onOpenOrder} />;
    case "split":
      return <SplitView block={block} timeZone={timeZone} />;
    default:
      return <UnknownBlock type={unknownBlockType(block)} />;
  }
}

function OptionsView({
  block,
  disabled,
  onSelectOption,
}: {
  block: OptionsBlock;
  disabled: boolean;
  onSelectOption: (optionId: string) => void;
}) {
  return (
    <fieldset className="flex flex-wrap gap-2 border-0 p-0">
      <legend className="visually-hidden">Варианты ответа</legend>
      {block.options.map((option) => (
        <button
          key={option.id}
          type="button"
          disabled={disabled}
          onClick={() => onSelectOption(option.id)}
          className="inline-flex min-h-11 flex-col items-start justify-center rounded-lg border border-line bg-surface px-3.5 py-2 text-left text-sm text-ink hover:bg-surface-muted disabled:pointer-events-none disabled:opacity-50"
        >
          <span className="flex items-center gap-2 font-medium">
            <span>{option.label}</span>
            {option.price ? (
              <Money amount={option.price} className="text-xs text-secondary" />
            ) : null}
          </span>
          {option.description ? (
            <span className="mt-0.5 text-xs text-muted">{option.description}</span>
          ) : null}
        </button>
      ))}
    </fieldset>
  );
}

function ProductsView({
  block,
  disabled,
  onSelectOption,
}: {
  block: ProductsBlock;
  disabled: boolean;
  onSelectOption: (optionId: string) => void;
}) {
  return (
    <div className="grid gap-2.5 sm:grid-cols-2">
      {block.products.map((product) => {
        const imageSrc = safeHref(product.image_url);
        return (
          <Card key={product.product_id} className="flex flex-col justify-between gap-3 p-3.5">
            <div className="space-y-1.5">
              {imageSrc ? (
                <img
                  src={imageSrc}
                  alt={product.title}
                  loading="lazy"
                  referrerPolicy="no-referrer"
                  className="h-28 w-full rounded-md object-cover"
                />
              ) : null}
              <p className="text-sm font-semibold break-words text-ink">{product.title}</p>
              {product.subtitle ? (
                <p className="text-xs break-words text-secondary">{product.subtitle}</p>
              ) : null}
              {product.availability_note ? (
                <p className="text-xs text-muted">{product.availability_note}</p>
              ) : null}
            </div>

            <div className="flex items-center justify-between gap-2 pt-1">
              <div className="min-w-0">
                <Money amount={product.price} strong className="text-sm text-ink" />
                {product.price_note ? (
                  <span className="ml-1 text-xs text-muted">{product.price_note}</span>
                ) : null}
              </div>
              <Button
                size="sm"
                variant="secondary"
                className="min-h-11 shrink-0 px-4"
                disabled={disabled}
                onClick={() => onSelectOption(product.option_id)}
              >
                Выбрать
              </Button>
            </div>
          </Card>
        );
      })}
    </div>
  );
}

function ConfirmationView({
  block,
  timeZone,
  busy,
  onDecide,
}: {
  block: ConfirmationBlock;
  timeZone?: string;
  busy: boolean;
  onDecide: (confirmationId: string, decision: "approve" | "reject") => void;
}) {
  const { confirmation } = block;
  const actionMeta = confirmationLabel(confirmation.action);
  const statusMeta = confirmationStatusLabel(confirmation.status);
  const isPending = confirmation.status === "pending";

  return (
    <Card className="space-y-3 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-xs font-medium text-muted">{actionMeta.title}</p>
          <p className="mt-0.5 text-sm font-semibold break-words text-ink">{confirmation.title}</p>
        </div>
        <StatusBadge tone={statusMeta.tone}>{statusMeta.label}</StatusBadge>
      </div>

      {confirmation.items && confirmation.items.length > 0 ? (
        <ul className="space-y-1.5 border-t border-line pt-2.5 text-xs text-secondary">
          {confirmation.items.map((item) => (
            <li
              key={`${item.product_id}-${item.variant_id ?? "base"}-${item.title}`}
              className="flex items-baseline justify-between gap-2"
            >
              <span className="min-w-0 truncate">
                {item.title}
                {item.quantity > 1 ? ` × ${item.quantity}` : ""}
              </span>
              <Money amount={item.amount} className="shrink-0 text-ink" />
            </li>
          ))}
        </ul>
      ) : null}

      {confirmation.warnings && confirmation.warnings.length > 0 ? (
        <div className="space-y-1 rounded-md bg-warning-bg p-2.5 text-xs text-warning-fg">
          {confirmation.warnings.map((warning) => (
            <p key={warning} className="flex items-start gap-1.5">
              <AlertTriangle aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
              <span className="min-w-0 break-words">{warning}</span>
            </p>
          ))}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-2.5">
        <div>
          <p className="text-xs text-muted">Итого</p>
          <Money amount={confirmation.total} strong className="text-base text-ink" />
        </div>
        {isPending ? (
          <p className="text-xs text-muted">{formatDeadline(confirmation.expires_at, timeZone)}</p>
        ) : null}
      </div>

      {isPending ? (
        <div className="flex flex-wrap gap-2 pt-1">
          <Button
            size="md"
            className="min-h-11 flex-1"
            loading={busy}
            leading={<Check aria-hidden="true" className="size-4" />}
            onClick={() => onDecide(confirmation.id, "approve")}
          >
            {actionMeta.approve}
          </Button>
          <Button
            size="md"
            variant="secondary"
            className="min-h-11"
            disabled={busy}
            leading={<X aria-hidden="true" className="size-4" />}
            onClick={() => onDecide(confirmation.id, "reject")}
          >
            Отклонить
          </Button>
        </div>
      ) : null}
    </Card>
  );
}

function PaymentLinkView({ block, timeZone }: { block: PaymentLinkBlock; timeZone?: string }) {
  const { payment_link: link } = block;
  const safeUrl = safeHref(link.payment_url);
  const [blockedNotice, setBlockedNotice] = useState(false);

  const handleOpen = () => {
    if (!safeUrl) return;
    setBlockedNotice(!openCheckout(safeUrl));
  };

  return (
    <Card className="space-y-2.5 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-xs text-muted">К оплате через ЮKassa</p>
          <Money amount={link.amount} strong className="text-base text-ink" />
        </div>
        <p className="text-xs text-muted">{formatDeadline(link.expires_at, timeZone)}</p>
      </div>

      {safeUrl ? (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="md"
              className="min-h-11 flex-1"
              leading={<ExternalLink aria-hidden="true" className="size-4" />}
              onClick={handleOpen}
            >
              Оплатить
            </Button>
            <a
              href={safeUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-11 items-center rounded-pill px-3 text-xs font-medium break-all text-link hover:underline"
            >
              Открыть ссылку
            </a>
          </div>

          {blockedNotice ? (
            <p className="text-xs break-words text-secondary">
              Браузер заблокировал новую вкладку — нажмите{" "}
              <a
                href={safeUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium break-all text-link hover:underline"
              >
                «Перейти к оплате»
              </a>
              .
            </p>
          ) : null}
        </>
      ) : (
        <p role="alert" className="text-xs break-words text-danger">
          Сервис вернул небезопасную ссылку на оплату — перейдите в чат и запросите новую.
        </p>
      )}
    </Card>
  );
}

function PaymentStatusView({ block }: { block: PaymentStatusBlock }) {
  const meta = getPaymentStatusMeta(block.status);

  return (
    <Card className="flex items-center justify-between gap-3 p-3.5">
      <div className="min-w-0">
        <p className="text-xs text-muted">Платёж</p>
        <Money amount={block.amount} strong className="text-sm text-ink" />
      </div>
      <StatusBadge tone={meta.tone}>{meta.label}</StatusBadge>
    </Card>
  );
}

function OrderView({
  block,
  onOpenOrder,
}: {
  block: OrderBlock;
  onOpenOrder?: (orderId: string) => void;
}) {
  const { order } = block;
  const meta = getOrderStatusMeta(order.status);

  return (
    <Card className="space-y-2.5 p-3.5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-xs text-muted">
            <ShoppingBag aria-hidden="true" className="mr-1 inline size-3.5 align-text-bottom" />
            Заказ {order.number}
          </p>
          <p className="mt-0.5 text-sm font-semibold break-words text-ink">{order.title}</p>
        </div>
        <StatusBadge tone={meta.tone}>{meta.label}</StatusBadge>
      </div>

      <div className="flex items-center justify-between gap-2">
        <Money amount={order.total} strong className="text-sm text-ink" />
        {onOpenOrder ? (
          <Button
            size="sm"
            variant="secondary"
            className="min-h-11 px-4"
            onClick={() => onOpenOrder(order.id)}
          >
            К заказам
          </Button>
        ) : null}
      </div>
    </Card>
  );
}

function SplitView({ block, timeZone }: { block: SplitBlock; timeZone?: string }) {
  const { split } = block;
  const meta = getSplitStatusMeta(split.status);
  const publicUrl = safeHref(split.public_url);
  const [copied, setCopied] = useState(false);

  const handleShare = async () => {
    if (!publicUrl) return;
    const outcome = await shareSplitLink(publicUrl, split.title);
    if (outcome !== "unavailable") {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  const percent =
    split.shares_total > 0 ? Math.round((split.shares_paid / split.shares_total) * 100) : 0;

  return (
    <Card className="space-y-3 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-xs text-muted">
            <Users aria-hidden="true" className="mr-1 inline size-3.5 align-text-bottom" />
            Оплата вскладчину
          </p>
          <p className="mt-0.5 text-sm font-semibold break-words text-ink">{split.title}</p>
        </div>
        <StatusBadge tone={meta.tone}>{meta.label}</StatusBadge>
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-xs text-secondary">
          <span>
            Оплатили {split.shares_paid} из {split.shares_total}
          </span>
          <span>
            <Money amount={split.collected} strong className="text-ink" /> /{" "}
            <Money amount={split.total} />
          </span>
        </div>
        <progress
          className="h-2 w-full overflow-hidden rounded-pill accent-brand"
          value={percent}
          max={100}
          aria-label="Прогресс сбора долей"
        />
        <p className="text-xs text-muted">{formatDeadline(split.deadline, timeZone)}</p>
      </div>

      {publicUrl ? (
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="secondary"
            className="min-h-11 flex-1"
            leading={
              copied ? (
                <Check aria-hidden="true" className="size-4" />
              ) : (
                <Copy aria-hidden="true" className="size-4" />
              )
            }
            onClick={() => void handleShare()}
          >
            {copied ? "Ссылка скопирована" : "Поделиться ссылкой"}
          </Button>
          <a
            href={publicUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-11 items-center rounded-pill px-3 text-xs font-medium break-all text-link hover:underline"
          >
            Открыть сбор
          </a>
        </div>
      ) : null}
    </Card>
  );
}
