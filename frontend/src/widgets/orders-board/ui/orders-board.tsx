import { ExternalLink, RefreshCw, Users, XCircle } from "lucide-react";
import { useId, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router";
import type { Confirmation } from "@/entities/chat";
import {
  getOrderStatusMeta,
  isOrderCancelable,
  isOrderPayable,
  useCancelOrderMutation,
  useOrderQuery,
  useOrdersQuery,
  useRenewPaymentLinkMutation,
  type OrderStatus,
  type OrderSummary,
} from "@/entities/order";
import { useCreateSplitMutation } from "@/entities/split";
import {
  getSubscriptionStatusMeta,
  isSubscriptionCancelable,
  useSubscriptionsQuery,
  type Subscription,
} from "@/entities/subscription";
import { useCancelSubscriptionMutation } from "@/features/cancel-subscription";
import { useConfirmDecisionMutation } from "@/features/confirm-decision";
import { openCheckout } from "@/features/open-checkout";
import { ApiError } from "@/shared/api";
import { routes } from "@/shared/config";
import { formatDateTime, idempotenceKeys, paymentScope, safeHref } from "@/shared/lib";
import { Button, Card, Money, StatusBadge } from "@/shared/ui";

const FILTER_OPTIONS: { value: OrderStatus | "all"; label: string }[] = [
  { value: "all", label: "Все" },
  { value: "awaiting_payment", label: "Ждут оплаты" },
  { value: "collecting", label: "Идёт сбор" },
  { value: "paid", label: "Оплачены" },
  { value: "canceled", label: "Отменены" },
];

const SPLIT_MIN_LEAD_MS = 15 * 60 * 1000;

interface Feedback {
  readonly tone: "info" | "danger";
  readonly text: string;
  /** Кликабельный фолбэк, если попап заблокирован или ссылка небезопасна. */
  readonly href?: string;
}

interface CancelRequest {
  readonly order: OrderSummary;
  readonly confirmation: Confirmation;
}

function describeError(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  return error instanceof Error ? error.message : "Ошибка запроса";
}

/**
 * `4xx` (кроме `409`/`429`) — попытка бесполезна, ключ надо сбросить.
 * Сеть и `5xx` ключ сохраняют: сервер мог уже выполнить операцию.
 */
function isStaleAttempt(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  if (error.status === 0 || error.status < 400 || error.status >= 500) return false;
  return error.status !== 409 && error.status !== 429;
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
  const [payingOrderId, setPayingOrderId] = useState<string | null>(null);
  const [requestingCancelId, setRequestingCancelId] = useState<string | null>(null);
  const [confirmingCancelId, setConfirmingCancelId] = useState<string | null>(null);
  const [cancelRequest, setCancelRequest] = useState<CancelRequest | null>(null);
  const [subscriptionToCancel, setSubscriptionToCancel] = useState<Subscription | null>(null);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const subscriptionsHeadingId = useId();

  /** Синхронные гварды: `isPending` появляется только после ре-рендера. */
  const payInFlight = useRef(false);
  const cancelRequestInFlight = useRef(false);
  const cancelDecisionInFlight = useRef(false);
  const subscriptionInFlight = useRef(false);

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
    if (payInFlight.current) return;
    payInFlight.current = true;
    setPayingOrderId(orderId);
    setFeedback(null);
    const scope = paymentScope("order-payment-link", orderId);

    try {
      const link = await renewLinkMutation.mutateAsync({
        orderId,
        idempotenceKey: idempotenceKeys.issue(scope),
      });
      const safeUrl = safeHref(link.payment_url);

      if (!safeUrl) {
        setFeedback({
          tone: "danger",
          text: "Сервис вернул небезопасную ссылку на оплату. Запросите новую в чате.",
        });
        return;
      }

      // Ссылка выдана — следующая попытка должна создавать новую, а не
      // переиспользовать эту (иначе протухшая ссылка станет вечной).
      idempotenceKeys.reset(scope);

      if (!openCheckout(safeUrl)) {
        setFeedback({
          tone: "info",
          text: "Браузер заблокировал новую вкладку — перейдите к оплате по ссылке.",
          href: safeUrl,
        });
      }
    } catch (error) {
      if (isStaleAttempt(error)) idempotenceKeys.reset(scope);
      setFeedback({ tone: "danger", text: describeError(error) });
    } finally {
      setPayingOrderId(null);
      payInFlight.current = false;
    }
  };

  /**
   * Первый шаг отмены: бэкенд возвращает карточку подтверждения, но **не**
   * отменяет заказ. Возврат инициируется только явным `approve` ниже (§3.1).
   */
  const handleRequestCancel = async (order: OrderSummary): Promise<void> => {
    if (cancelRequestInFlight.current) return;
    cancelRequestInFlight.current = true;
    setRequestingCancelId(order.id);
    setFeedback(null);
    const scope = paymentScope("order-cancel", order.id);

    try {
      const confirmation = await cancelMutation.mutateAsync({
        orderId: order.id,
        idempotenceKey: idempotenceKeys.issue(scope),
      });
      setCancelRequest({ order, confirmation });
    } catch (error) {
      if (isStaleAttempt(error)) idempotenceKeys.reset(scope);
      setFeedback({ tone: "danger", text: describeError(error) });
    } finally {
      setRequestingCancelId(null);
      cancelRequestInFlight.current = false;
    }
  };

  const handleCancelDecision = async (decision: "approve" | "reject"): Promise<void> => {
    if (!cancelRequest || cancelDecisionInFlight.current) return;
    cancelDecisionInFlight.current = true;
    setConfirmingCancelId(cancelRequest.order.id);
    setFeedback(null);
    const decisionScope = paymentScope("order-cancel-decision", cancelRequest.confirmation.id);
    const requestScope = paymentScope("order-cancel", cancelRequest.order.id);

    try {
      const result = await confirmMutation.mutateAsync({
        confirmationId: cancelRequest.confirmation.id,
        decision,
        idempotenceKey: idempotenceKeys.issue(decisionScope),
      });

      idempotenceKeys.reset(decisionScope);
      idempotenceKeys.reset(requestScope);
      setCancelRequest(null);

      if (decision === "approve") {
        setFeedback({
          tone: "info",
          text:
            result.confirmation.status === "approved"
              ? `Отмена заказа ${cancelRequest.order.number} подтверждена.`
              : "Запрос на отмену отправлен.",
        });
      } else {
        setFeedback({ tone: "info", text: "Заказ остаётся в силе — отмена отклонена." });
      }
    } catch (error) {
      if (isStaleAttempt(error)) idempotenceKeys.reset(decisionScope);
      setFeedback({ tone: "danger", text: describeError(error) });
    } finally {
      setConfirmingCancelId(null);
      cancelDecisionInFlight.current = false;
    }
  };

  const handleCancelSubscription = async (subscription: Subscription): Promise<void> => {
    if (subscriptionInFlight.current) return;
    subscriptionInFlight.current = true;
    setCancelingSubscriptionId(subscription.id);
    setFeedback(null);
    const scope = paymentScope("subscription-cancel", subscription.id);

    try {
      const updated = await cancelSubscriptionMutation.mutateAsync({
        subscriptionId: subscription.id,
        idempotenceKey: idempotenceKeys.issue(scope),
      });
      idempotenceKeys.reset(scope);
      setSubscriptionToCancel(null);
      setFeedback({
        tone: "info",
        text:
          updated.status === "canceled"
            ? `Абонемент «${updated.title}» отключён — списаний больше не будет.`
            : "Абонемент обновлён.",
      });
    } catch (error) {
      if (isStaleAttempt(error)) idempotenceKeys.reset(scope);
      setFeedback({ tone: "danger", text: describeError(error) });
    } finally {
      setCancelingSubscriptionId(null);
      subscriptionInFlight.current = false;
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
              ? "space-y-1.5 rounded-lg bg-danger-bg px-4 py-3 text-sm text-danger-fg"
              : "space-y-1.5 rounded-lg bg-info-bg px-4 py-3 text-sm text-info-fg"
          }
        >
          <p className="break-words">{feedback.text}</p>
          {feedback.href ? (
            <a
              href={feedback.href}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-11 items-center font-medium break-all underline"
            >
              Перейти к оплате
            </a>
          ) : null}
        </div>
      ) : null}

      {ordersQuery.isLoading ? (
        <Card className="p-6 text-sm text-muted">Загружаем ваши заказы…</Card>
      ) : ordersQuery.isError ? (
        <Card className="space-y-3 p-6">
          <p className="text-sm break-words text-danger">{describeError(ordersQuery.error)}</p>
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
            const meta = getOrderStatusMeta(order.status);
            const isExpanded = selectedOrderId === order.id;
            const detail = isExpanded ? detailQuery.data : undefined;
            const isCancelRequested = cancelRequest?.order.id === order.id;
            const canRequestCancel =
              isOrderCancelable(order.status) &&
              !isCancelRequested &&
              (cancelRequest === null || cancelRequest.order.id === order.id);

            return (
              <li key={order.id}>
                <Card className="space-y-3 p-4 sm:p-5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-xs break-all text-muted">
                          {order.number}
                        </span>
                        <span className="text-xs break-words text-muted">
                          · {order.merchant.name}
                        </span>
                      </div>
                      <h2 className="text-base font-semibold break-words text-ink">
                        {order.title}
                      </h2>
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
                        loading={payingOrderId === order.id}
                        disabled={payingOrderId !== null && payingOrderId !== order.id}
                        leading={<ExternalLink aria-hidden="true" className="size-4" />}
                        onClick={() => void handlePay(order.id)}
                      >
                        Оплатить
                      </Button>
                    ) : null}

                    {canRequestCancel ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="min-h-11"
                        loading={requestingCancelId === order.id}
                        disabled={requestingCancelId !== null && requestingCancelId !== order.id}
                        leading={<XCircle aria-hidden="true" className="size-4" />}
                        onClick={() => void handleRequestCancel(order)}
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

                  {isCancelRequested && cancelRequest ? (
                    <fieldset className="space-y-2.5 rounded-lg border border-line bg-warning-bg p-3.5">
                      <legend className="text-sm font-medium break-words text-warning-fg">
                        Подтвердить отмену заказа {order.number}?
                      </legend>
                      <p className="text-xs break-words text-secondary">
                        {cancelRequest.confirmation.title}. Возврат:{" "}
                        <Money
                          amount={cancelRequest.confirmation.total}
                          strong
                          className="text-ink"
                        />
                      </p>
                      <div className="flex flex-wrap gap-2">
                        <Button
                          size="sm"
                          variant="danger"
                          className="min-h-11"
                          loading={confirmingCancelId === order.id}
                          onClick={() => void handleCancelDecision("approve")}
                        >
                          Подтвердить отмену
                        </Button>
                        <Button
                          size="sm"
                          variant="secondary"
                          className="min-h-11"
                          disabled={confirmingCancelId === order.id}
                          onClick={() => void handleCancelDecision("reject")}
                        >
                          Оставить
                        </Button>
                      </div>
                    </fieldset>
                  ) : null}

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
                                <span className="min-w-0 break-words">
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
            <p role="alert" className="text-sm break-words text-danger">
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
              const meta = getSubscriptionStatusMeta(subscription.status);
              const chargeNote =
                subscription.status === "active" && subscription.next_charge_at
                  ? `Следующее списание: ${formatDateTime(subscription.next_charge_at)}`
                  : subscription.canceled_at
                    ? `Отключён: ${formatDateTime(subscription.canceled_at)}`
                    : "Списаний больше не будет";
              const isConfirming = subscriptionToCancel?.id === subscription.id;

              return (
                <li key={subscription.id}>
                  <Card className="space-y-3 p-4 sm:p-5">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 space-y-1">
                        <p className="text-xs break-words text-muted">
                          {subscription.merchant.name}
                        </p>
                        <h3 className="text-base font-semibold break-words text-ink">
                          {subscription.title}
                        </h3>
                        <p className="text-sm text-secondary">
                          <Money amount={subscription.amount} strong className="text-ink" /> ·
                          каждые {subscription.period_days} дн.
                        </p>
                      </div>
                      <StatusBadge tone={meta.tone}>{meta.label}</StatusBadge>
                    </div>

                    <div className="space-y-2.5 border-t border-line pt-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-xs break-words text-muted">{chargeNote}</p>
                        {isSubscriptionCancelable(subscription.status) && !isConfirming ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            className="min-h-11"
                            disabled={
                              subscriptionToCancel !== null &&
                              subscriptionToCancel.id !== subscription.id
                            }
                            leading={<XCircle aria-hidden="true" className="size-4" />}
                            onClick={() => setSubscriptionToCancel(subscription)}
                          >
                            Отключить
                          </Button>
                        ) : null}
                      </div>

                      {isConfirming ? (
                        <fieldset className="space-y-2.5 rounded-lg border border-line bg-warning-bg p-3.5">
                          <legend className="text-sm font-medium break-words text-warning-fg">
                            Отключить абонемент «{subscription.title}»?
                          </legend>
                          <p className="text-xs break-words text-secondary">
                            Списаний больше не будет. Уже оплаченный период не возвращается.
                          </p>
                          <div className="flex flex-wrap gap-2">
                            <Button
                              size="sm"
                              variant="danger"
                              className="min-h-11"
                              loading={cancelingSubscriptionId === subscription.id}
                              onClick={() => void handleCancelSubscription(subscription)}
                            >
                              Подтвердить отключение
                            </Button>
                            <Button
                              size="sm"
                              variant="secondary"
                              className="min-h-11"
                              disabled={cancelingSubscriptionId === subscription.id}
                              onClick={() => setSubscriptionToCancel(null)}
                            >
                              Оставить
                            </Button>
                          </div>
                        </fieldset>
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

/** `1e1`, `0x10`, `2.0` — не число участников: нужны только десятичные цифры. */
function validateSplitCount(raw: string): string | null {
  const clean = raw.trim();
  if (!/^\d+$/.test(clean)) {
    return "Укажите целое число участников от 2 до 20.";
  }
  const num = Number(clean);
  if (!Number.isInteger(num) || num < 2 || num > 20) {
    return "Укажите целое число участников от 2 до 20.";
  }
  return null;
}

/** Срок — в будущем и не раньше 15 минут (правило контракта для `createSplit`). */
function validateSplitDeadline(raw: string): string | null {
  if (!raw) return "Укажите срок сбора.";
  const timestamp = new Date(raw).getTime();
  if (!Number.isFinite(timestamp)) {
    return "Укажите корректную дату срока сбора.";
  }
  if (timestamp < Date.now() + SPLIT_MIN_LEAD_MS) {
    return "Срок сбора — не раньше чем через 15 минут.";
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
  const deadlineErrorId = useId();
  const [count, setCount] = useState("2");
  const [deadline, setDeadline] = useState(defaultSplitDeadline);
  const [countError, setCountError] = useState<string | null>(null);
  const [deadlineError, setDeadlineError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const submittingRef = useRef(false);

  const createSplit = useCreateSplitMutation();
  const confirmMutation = useConfirmDecisionMutation();

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (submittingRef.current || createSplit.isPending || confirmMutation.isPending) return;

    const nextCountError = validateSplitCount(count);
    const nextDeadlineError = validateSplitDeadline(deadline);
    setCountError(nextCountError);
    setDeadlineError(nextDeadlineError);
    setSubmitError(null);
    if (nextCountError || nextDeadlineError) return;

    submittingRef.current = true;
    const scope = paymentScope("create-split", orderId);

    try {
      const participants = Array.from({ length: Number(count.trim()) }, () => ({}));
      const split = await createSplit.mutateAsync({
        order_id: orderId,
        mode: "equal",
        participants,
        deadline: new Date(deadline).toISOString(),
        idempotenceKey: idempotenceKeys.issue(scope),
      });

      if (split.confirmation_id) {
        const confirmationScope = paymentScope("create-split-confirmation", split.confirmation_id);
        try {
          await confirmMutation.mutateAsync({
            confirmationId: split.confirmation_id,
            decision: "approve",
            idempotenceKey: idempotenceKeys.issue(confirmationScope),
          });
          idempotenceKeys.reset(confirmationScope);
        } catch (error) {
          // Сбор создан, но не запущен. Ключ не сбрасываем: повторный клик
          // вернёт тот же сбор, а не создаст дубль.
          setSubmitError(
            `Сбор создан, но запуск не подтверждён: ${describeError(error)}. Повторите «Создать сбор».`,
          );
          return;
        }
      }

      idempotenceKeys.reset(scope);
      const publicUrl = safeHref(split.public_url);
      onCreated(publicUrl ? `Сбор создан: ${publicUrl}` : "Сбор создан — откройте чат для ссылки.");
    } catch (error) {
      if (isStaleAttempt(error)) idempotenceKeys.reset(scope);
      setSubmitError(describeError(error));
    } finally {
      submittingRef.current = false;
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
            aria-invalid={deadlineError ? "true" : "false"}
            aria-describedby={deadlineError ? deadlineErrorId : undefined}
            onBlur={() => setDeadlineError(validateSplitDeadline(deadline))}
            onChange={(event) => {
              setDeadline(event.target.value);
              if (deadlineError) setDeadlineError(null);
            }}
            className="min-h-11 w-full rounded-md border border-line bg-surface px-3 text-base text-ink"
          />
          {deadlineError ? (
            <p id={deadlineErrorId} className="text-xs text-danger">
              {deadlineError}
            </p>
          ) : null}
        </div>
      </div>

      {submitError ? (
        <p role="alert" className="text-xs break-words text-danger">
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
