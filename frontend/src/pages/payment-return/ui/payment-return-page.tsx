import { ArrowLeft, CheckCircle2, Clock, XCircle } from "lucide-react";
import { Link, useSearchParams } from "react-router";
import { getPaymentStatusMeta, isPaymentSettled, usePaymentQuery } from "@/entities/payment";
import { ThemeToggle } from "@/features/toggle-theme";
import { ApiError } from "@/shared/api";
import { routes } from "@/shared/config";
import { env, formatDateTime } from "@/shared/lib";
import { Button, Card, Money, Page, PageHeader, StatusBadge } from "@/shared/ui";

function describeError(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  return error instanceof Error ? error.message : "Не удалось проверить платёж";
}

/** Куда ЮKassa возвращает гостя: `GET /payments/{id}` и опрос до финального статуса. */
export function PaymentReturnPage() {
  const [params] = useSearchParams();
  const paymentId = params.get("payment_id") ?? "";
  const orderId = params.get("order_id") ?? "";

  const paymentQuery = usePaymentQuery(paymentId);
  const payment = paymentQuery.data;
  const meta = payment ? getPaymentStatusMeta(payment.status) : null;
  const settled = payment ? isPaymentSettled(payment.status) : false;

  return (
    <Page>
      <nav aria-label="Навигация оплаты" className="mb-4 flex items-center justify-between gap-2">
        <Link
          to={routes.landing}
          className="inline-flex min-h-11 items-center gap-1.5 rounded-pill px-3 text-sm font-medium text-ink hover:bg-surface-muted"
        >
          <ArrowLeft aria-hidden="true" className="size-4" />
          <span>На главную</span>
        </Link>
        <ThemeToggle />
      </nav>

      <PageHeader
        title="Статус оплаты"
        subtitle={
          orderId ? (
            <span className="break-all">Заказ {orderId}</span>
          ) : (
            "Проверяем результат платежа в ЮKassa"
          )
        }
      />

      {!paymentId ? (
        <Card className="space-y-3 p-6">
          <p className="text-sm text-secondary">
            В адресе страницы не указан <code className="font-mono text-xs">payment_id</code>.
          </p>
          <Link
            to={routes.orders}
            className="inline-flex min-h-11 items-center rounded-pill bg-brand px-4 text-sm font-medium text-on-brand"
          >
            Перейти к заказам
          </Link>
        </Card>
      ) : paymentQuery.isLoading ? (
        <Card className="p-6 text-sm text-muted">Уточняем статус платежа…</Card>
      ) : paymentQuery.isError || !payment ? (
        <Card className="space-y-3 p-6">
          <p role="alert" className="text-sm text-danger">
            {describeError(paymentQuery.error)}
          </p>
          <Button size="sm" variant="secondary" onClick={() => void paymentQuery.refetch()}>
            Проверить снова
          </Button>
        </Card>
      ) : (
        <Card className="space-y-4 p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              {payment.status === "succeeded" ? (
                <CheckCircle2 aria-hidden="true" className="size-6 text-ink" />
              ) : payment.status === "canceled" ? (
                <XCircle aria-hidden="true" className="size-6 text-danger" />
              ) : (
                <Clock aria-hidden="true" className="size-6 text-muted" />
              )}
              <div>
                <p className="text-xs text-muted">Сумма</p>
                <Money amount={payment.amount} strong className="text-xl text-ink" />
              </div>
            </div>

            {meta ? <StatusBadge tone={meta.tone}>{meta.label}</StatusBadge> : null}
          </div>

          <dl className="grid gap-2 border-t border-line pt-3 text-sm sm:grid-cols-2">
            <div>
              <dt className="text-xs text-muted">Платёж</dt>
              <dd className="font-mono text-xs break-all text-ink">{payment.id}</dd>
            </div>
            {payment.method ? (
              <div>
                <dt className="text-xs text-muted">Способ оплаты</dt>
                <dd className="text-ink">{payment.method}</dd>
              </div>
            ) : null}
            {payment.paid_at ? (
              <div>
                <dt className="text-xs text-muted">Оплачен</dt>
                <dd className="text-ink">{formatDateTime(payment.paid_at)}</dd>
              </div>
            ) : null}
          </dl>

          {!settled ? (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
              <output className="text-xs text-muted">
                Статус обновляется автоматически каждые несколько секунд. Если платёж долго не
                меняется — обновите вручную.
              </output>
              <Button
                size="sm"
                variant="ghost"
                className="min-h-11"
                loading={paymentQuery.isFetching}
                onClick={() => void paymentQuery.refetch()}
              >
                Обновить статус вручную
              </Button>
            </div>
          ) : null}

          <div className="flex flex-wrap gap-2 pt-1">
            <Link
              to={routes.orders}
              className="inline-flex min-h-11 items-center rounded-pill bg-brand px-5 text-sm font-medium text-on-brand hover:bg-brand-hover"
            >
              Мои заказы
            </Link>
            <Link
              to={routes.chat(env.defaultMerchantId)}
              className="inline-flex min-h-11 items-center rounded-pill bg-surface-muted px-5 text-sm font-medium text-ink hover:bg-line"
            >
              Вернуться в чат
            </Link>
          </div>
        </Card>
      )}
    </Page>
  );
}
