import { ExternalLink, RefreshCw, Users, XCircle } from "lucide-react";
import { useId, useState, type FormEvent } from "react";
import { Link } from "react-router";
import {
  isOrderCancelable,
  isOrderPayable,
  ORDER_STATUS_META,
  useCancelOrderMutation,
  useOrderQuery,
  useOrdersQuery,
  useRenewPaymentLinkMutation,
  type OrderStatus,
  type OrderSummary,
} from "@/entities/order";
import { useCreateSplitMutation } from "@/entities/split";
import {
  isSubscriptionCancelable,
  SUBSCRIPTION_STATUS_META,
  useSubscriptionsQuery,
  type Subscription,
} from "@/entities/subscription";
import { useCancelSubscriptionMutation } from "@/features/cancel-subscription";
import { useConfirmDecisionMutation } from "@/features/confirm-decision";
import { openCheckout } from "@/features/open-checkout";
import { ApiError } from "@/shared/api";
import { routes } from "@/shared/config";
import { formatDateTime } from "@/shared/lib";
import { Button, Card, Money, StatusBadge } from "@/shared/ui";

const FILTER_OPTIONS: { value: OrderStatus | "all"; label: string }[] = [
  { value: "all", label: "Все" },
  { value: "awaiting_payment", label: "Ждут оплаты" },
  { value: "collecting", label: "Идёт сбор" },
  { value: "paid", label: "Оплачены" },
  { value: "canceled", label: "Отменены" },
];

function describeError(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  return error instanceof Error ? error.message : "Ошибка запроса";
}

function defaultSplitDeadline(): string {
  const date = new Date(Date.now() + 24 * 60 * 60 * 1000);
  date.setSeconds(0, 0);
  return date.toISOString().slice(0, 16);
}

export function OrdersBoard() {
  const [statusFilter, setStatusFilter] = useState<OrderStatus | "all">("all");
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);
  const [splitOrderId, setSplitOrderId] = useState<string | null>(null);
  const [cancelingSubscriptionId, setCancelingSubscriptionId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ tone: "info" | "danger"; text: string } | null>(null);
  const subscriptionsHeadingId = useId();

  const ordersQuery = useOrdersQuery(statusFilter === "all" ? {} : { status: statusFilter });
  const detailQuery = useOrderQuery(selectedOrderId);
  const subscriptionsQuery = useSubscriptionsQuery();
  const renewLinkMutation = useRenewPaymentLinkMutation();
  const cancelMutation = useCancelOrderMutation();
  const cancelSubscriptionMutation = useCancelSubscriptionMutation();
  const confirmMutation = useConfirmDecisionMutation();

  const orders = ordersQuery.data?.items ?? [];
  const subscriptions = subscriptionsQuery.data?.items ?? [];

  const handlePay = async (orderId: string): Promise<void> => {
    setFeedback(null);
    try {
      const link = await renewLinkMutation.mutateAsync(orderId);
      const opened = openCheckout(link.payment_url);
      if (!opened) {
        setFeedback({
          tone: "info",
          text: `Ссылка на оплату готова: ${link.payment_url}`,
        });
      }
    } catch (error) {
      setFeedback({ tone: "danger", text: describeError(error) });
    }
  };

  const handleCancel = async (order: OrderSummary): Promise<void> => {
    setFeedback(null);
    try {
      const confirmation = await cancelMutation.mutateAsync({ orderId: order.id });
      const result = await confirmMutation.mutateAsync({
        confirmationId: confirmation.id,
        decision: "approve",
      });
      setFeedback({
        tone: "info",
        text:
          result.confirmation.status === "approved"
            ? `Отмена заказа ${order.number} подтверждена.`
            : "Запрос на отмену отправлен.",
      });
    } catch (error) {
      setFeedback({ tone: "danger", text: describeError(error) });
    }
  };

  const handleCancelSubscription = async (subscription: Subscription): Promise<void> => {
    if (cancelSubscriptionMutation.isPending) return;
    setFeedback(null);
    setCancelingSubscriptionId(subscription.id);
    try {
      const updated = await cancelSubscriptionMutation.mutateAsync(subscription.id);
      setFeedback({
        tone: "info",
        text:
          updated.status === "canceled"
            ? `Абонемент «${updated.title}» отключён — списаний больше не будет.`
            : "Абонемент обновлён.",
      });
    } catch (error) {
      setFeedback({ tone: "danger", text: describeError(error) });
    } finally {
      setCancelingSubscriptionId(null);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <fieldset className="flex flex-wrap gap-1.5 border-0 p-0">
          <legend className="visually-hidden">Фильтр по статусу</legend>
          {FILTER_OPTIONS.map((option) => (
            <Button
              key={option.value}
              size="sm"
              variant={statusFilter === option.value ? "primary" : "secondary"}
              className="min-h-11 px-4"
              aria-pressed={statusFilter === option.value}
              onClick={() => setStatusFilter(option.value)}
            >
              {option.label}
            </Button>
          ))}
        </fieldset>

        <Button
          size="sm"
          variant="ghost"
          className="min-h-11"
          leading={<RefreshCw aria-hidden="true" className="size-4" />}
          onClick={() => void ordersQuery.refetch()}
        >
          Обновить
        </Button>
      </div>

      {feedback ? (
        <div
          role={feedback.tone === "danger" ? "alert" : "status"}
          className={
            feedback.tone === "danger"
              ? "rounded-lg bg-danger-bg px-4 py-3 text-sm text-danger-fg"
              : "rounded-lg bg-info-bg px-4 py-3 text-sm text-info-fg"
          }
        >
          {feedback.text}
        </div>
      ) : null}

      {ordersQuery.isLoading ? (
        <Card className="p-6 text-sm text-muted">Загружаем ваши заказы…</Card>
      ) : ordersQuery.isError ? (
        <Card className="space-y-3 p-6">
          <p className="text-sm text-danger">{describeError(ordersQuery.error)}</p>
          <Button size="sm" variant="secondary" onClick={() => void ordersQuery.refetch()}>
            Повторить
          </Button>
        </Card>
      ) : orders.length === 0 ? (
        <Card className="space-y-3 p-6 text-center">
          <p className="text-sm text-secondary">Пока нет заказов в этой категории.</p>
          <div>
            <Link
              to={routes.landing}
              className="inline-flex min-h-11 items-center rounded-pill bg-brand px-5 text-sm font-medium text-on-brand hover:bg-brand-hover"
            >
              Перейти к консьержу
            </Link>
          </div>
        </Card>
      ) : (
        <ul className="space-y-3">
          {orders.map((order) => {
            const meta = ORDER_STATUS_META[order.status];
            const isExpanded = selectedOrderId === order.id;
            const detail = isExpanded ? detailQuery.data : undefined;

            return (
              <li key={order.id}>
                <Card className="space-y-3 p-4 sm:p-5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-xs text-muted">{order.number}</span>
                        <span className="text-xs text-muted">· {order.merchant.name}</span>
                      </div>
                      <h2 className="text-base font-semibold text-ink">{order.title}</h2>
                      <p className="text-xs text-muted">
                        Создан: {formatDateTime(order.created_at)}
                        {order.starts_at ? ` · Начало: ${formatDateTime(order.starts_at)}` : ""}
                      </p>
                    </div>

                    <div className="flex flex-col items-end gap-1.5">
                      <StatusBadge tone={meta.tone}>{meta.label}</StatusBadge>
                      <Money amount={order.total} strong className="text-base text-ink" />
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
                    <Button
                      size="sm"
                      variant="secondary"
                      className="min-h-11"
                      aria-expanded={isExpanded}
                      onClick={() => setSelectedOrderId(isExpanded ? null : order.id)}
                    >
                      {isExpanded ? "Скрыть детали" : "Детали"}
                    </Button>

                    {isOrderPayable(order.status) ? (
                      <Button
                        size="sm"
                        className="min-h-11"
                        loading={renewLinkMutation.isPending}
                        leading={<ExternalLink aria-hidden="true" className="size-4" />}
                        onClick={() => void handlePay(order.id)}
                      >
                        Оплатить
                      </Button>
                    ) : null}

                    {isOrderCancelable(order.status) ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="min-h-11"
                        loading={cancelMutation.isPending || confirmMutation.isPending}
                        leading={<XCircle aria-hidden="true" className="size-4" />}
                        onClick={() => void handleCancel(order)}
                      >
                        Отменить
                      </Button>
                    ) : null}

                    {detail?.can_split ? (
                      <Button
                        size="sm"
                        variant="secondary"
                        className="min-h-11"
                        leading={<Users aria-hidden="true" className="size-4" />}
                        onClick={() => setSplitOrderId(splitOrderId === order.id ? null : order.id)}
                      >
                        Разделить оплату
                      </Button>
                    ) : null}
                  </div>

                  {isExpanded ? (
                    <div className="space-y-3 border-t border-line pt-3 text-sm">
                      {detailQuery.isLoading ? (
                        <p className="text-muted">Загружаем состав заказа…</p>
                      ) : detail ? (
                        <>
                          <ul className="space-y-1.5 text-secondary">
                            {detail.items.map((item) => (
                              <li
                                key={`${item.product_id}-${item.variant_id ?? "base"}-${item.title}`}
                                className="flex items-baseline justify-between gap-2"
                              >
                                <span>
                                  {item.title} × {item.quantity}
                                </span>
                                <Money amount={item.amount} className="text-ink" />
                              </li>
                            ))}
                          </ul>

                          <div className="flex flex-wrap gap-4 text-xs text-muted">
                            <span>
                              Оплачено: <Money amount={detail.paid_amount} className="text-ink" />
                            </span>
                            <span>
                              Возвращено:{" "}
                              <Money amount={detail.refunded_amount} className="text-ink" />
                            </span>
                          </div>
                        </>
                      ) : null}
                    </div>
                  ) : null}

                  {splitOrderId === order.id ? (
                    <CreateSplitForm
                      orderId={order.id}
                      onCreated={(message) => {
                        setSplitOrderId(null);
                        setFeedback({ tone: "info", text: message });
                      }}
                      onCancel={() => setSplitOrderId(null)}
                    />
                  ) : null}
                </Card>
              </li>
            );
          })}
        </ul>
      )}

      <section aria-labelledby={subscriptionsHeadingId} className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id={subscriptionsHeadingId} className="text-base font-semibold text-ink">
            Абонементы
          </h2>
          <Button
            size="sm"
            variant="ghost"
            className="min-h-11"
            leading={<RefreshCw aria-hidden="true" className="size-4" />}
            onClick={() => void subscriptionsQuery.refetch()}
          >
            Обновить
          </Button>
        </div>

        {subscriptionsQuery.isLoading ? (
          <Card className="p-5 text-sm text-muted">Загружаем абонементы…</Card>
        ) : subscriptionsQuery.isError ? (
          <Card className="space-y-3 p-5">
            <p role="alert" className="text-sm text-danger">
              {describeError(subscriptionsQuery.error)}
            </p>
            <Button
              size="sm"
              variant="secondary"
              className="min-h-11"
              onClick={() => void subscriptionsQuery.refetch()}
            >
              Повторить
            </Button>
          </Card>
        ) : subscriptions.length === 0 ? (
          <Card className="p-5 text-sm text-secondary">
            Абонементов пока нет. Оформите его в чате — продления появятся здесь.
          </Card>
        ) : (
          <ul className="space-y-3">
            {subscriptions.map((subscription) => {
              const meta = SUBSCRIPTION_STATUS_META[subscription.status];
              const chargeNote =
                subscription.status === "active" && subscription.next_charge_at
                  ? `Следующее списание: ${formatDateTime(subscription.next_charge_at)}`
                  : subscription.canceled_at
                    ? `Отключён: ${formatDateTime(subscription.canceled_at)}`
                    : "Списаний больше не будет";

              return (
                <li key={subscription.id}>
                  <Card className="space-y-3 p-4 sm:p-5">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 space-y-1">
                        <p className="text-xs text-muted">{subscription.merchant.name}</p>
                        <h3 className="text-base font-semibold text-ink">{subscription.title}</h3>
                        <p className="text-sm text-secondary">
                          <Money amount={subscription.amount} strong className="text-ink" /> ·
                          каждые {subscription.period_days} дн.
                        </p>
                      </div>
                      <StatusBadge tone={meta.tone}>{meta.label}</StatusBadge>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
                      <p className="text-xs text-muted">{chargeNote}</p>
                      {isSubscriptionCancelable(subscription.status) ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          className="min-h-11"
                          loading={cancelingSubscriptionId === subscription.id}
                          disabled={cancelSubscriptionMutation.isPending}
                          leading={<XCircle aria-hidden="true" className="size-4" />}
                          onClick={() => void handleCancelSubscription(subscription)}
                        >
                          Отключить
                        </Button>
                      ) : null}
                    </div>
                  </Card>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}

function validateSplitCount(raw: string): string | null {
  const num = Number(raw);
  if (!Number.isInteger(num) || num < 2 || num > 20) {
    return "Укажите целое число участников от 2 до 20.";
  }
  return null;
}

function CreateSplitForm({
  orderId,
  onCreated,
  onCancel,
}: {
  orderId: string;
  onCreated: (message: string) => void;
  onCancel: () => void;
}) {
  const countId = useId();
  const deadlineId = useId();
  const countErrorId = useId();
  const [count, setCount] = useState("2");
  const [deadline, setDeadline] = useState(defaultSplitDeadline);
  const [countError, setCountError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const createSplit = useCreateSplitMutation();
  const confirmMutation = useConfirmDecisionMutation();

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const err = validateSplitCount(count);
    setCountError(err);
    setSubmitError(null);
    if (err) return;

    try {
      const participants = Array.from({ length: Number(count) }, () => ({}));
      const split = await createSplit.mutateAsync({
        order_id: orderId,
        mode: "equal",
        participants,
        deadline: new Date(deadline).toISOString(),
      });

      if (split.confirmation_id) {
        await confirmMutation.mutateAsync({
          confirmationId: split.confirmation_id,
          decision: "approve",
        });
      }

      onCreated(
        split.public_url
          ? `Сбор создан: ${split.public_url}`
          : "Сбор создан — откройте чат для ссылки.",
      );
    } catch (error) {
      setSubmitError(describeError(error));
    }
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="space-y-3 rounded-lg border border-line bg-surface-muted p-3.5"
    >
      <p className="text-sm font-medium text-ink">Разделить оплату поровну</p>

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <label htmlFor={countId} className="block text-xs font-medium text-secondary">
            Сколько участников (2–20)
          </label>
          <input
            id={countId}
            type="text"
            inputMode="numeric"
            value={count}
            aria-invalid={countError ? "true" : "false"}
            aria-describedby={countError ? countErrorId : undefined}
            onBlur={() => setCountError(validateSplitCount(count))}
            onChange={(event) => {
              setCount(event.target.value);
              if (countError) setCountError(null);
            }}
            className="min-h-11 w-full rounded-md border border-line bg-surface px-3 text-base text-ink"
          />
          {countError ? (
            <p id={countErrorId} className="text-xs text-danger">
              {countError}
            </p>
          ) : null}
        </div>

        <div className="space-y-1">
          <label htmlFor={deadlineId} className="block text-xs font-medium text-secondary">
            Срок сбора
          </label>
          <input
            id={deadlineId}
            type="datetime-local"
            value={deadline}
            required
            onChange={(event) => setDeadline(event.target.value)}
            className="min-h-11 w-full rounded-md border border-line bg-surface px-3 text-base text-ink"
          />
        </div>
      </div>

      {submitError ? (
        <p role="alert" className="text-xs text-danger">
          {submitError}
        </p>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          size="sm"
          className="min-h-11"
          loading={createSplit.isPending || confirmMutation.isPending}
        >
          Создать сбор
        </Button>
        <Button type="button" size="sm" variant="ghost" className="min-h-11" onClick={onCancel}>
          Отмена
        </Button>
      </div>
    </form>
  );
}
