import { Check, ExternalLink } from "lucide-react";
import { useId, useRef, useState, type FormEvent } from "react";
import { Link, useParams } from "react-router";
import {
  isSharePayable,
  SHARE_STATUS_META,
  SPLIT_STATUS_META,
  splitProgress,
  usePublicSplitQuery,
  type PublicShare,
} from "@/entities/split";
import { openCheckout } from "@/features/open-checkout";
import { usePayShareMutation } from "@/features/pay-share";
import { ThemeToggle } from "@/features/toggle-theme";
import { ApiError } from "@/shared/api";
import { routes } from "@/shared/config";
import { cn, formatDeadline, newIdempotenceKey } from "@/shared/lib";
import { Button, Card, Money, Page, PageHeader, StatusBadge } from "@/shared/ui";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function validatePayerName(value: string, share: PublicShare | undefined): string | null {
  if (share && !share.name && !value.trim()) {
    return "Укажите ваше имя, чтобы организатор видел, кто оплатил долю.";
  }
  if (value.trim().length > 50) {
    return "Имя не должно быть длиннее 50 символов.";
  }
  return null;
}

function validatePayerEmail(value: string): string | null {
  const clean = value.trim();
  if (!clean) return null;
  if (!EMAIL_PATTERN.test(clean)) {
    return "Укажите корректный email в формате name@example.com.";
  }
  return null;
}

function describeError(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  return error instanceof Error ? error.message : "Не удалось создать платёж";
}

/**
 * Публичная страница сбора: работает без токена гостя по `GET /public/splits/{public_token}`.
 */
export function SplitPage() {
  const { publicToken = "" } = useParams<{ publicToken: string }>();
  const nameId = useId();
  const emailId = useId();
  const nameErrorId = useId();
  const emailErrorId = useId();
  const nameRef = useRef<HTMLInputElement | null>(null);
  const emailRef = useRef<HTMLInputElement | null>(null);

  const [selectedShareId, setSelectedShareId] = useState<string | null>(null);
  const [payerName, setPayerName] = useState("");
  const [payerEmail, setPayerEmail] = useState("");
  const [nameError, setNameError] = useState<string | null>(null);
  const [emailError, setEmailError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [paymentUrl, setPaymentUrl] = useState<string | null>(null);
  const [attemptKey, setAttemptKey] = useState<{ shareId: string; key: string } | null>(null);

  const splitQuery = usePublicSplitQuery(publicToken);
  const payMutation = usePayShareMutation(publicToken);

  const split = splitQuery.data;
  const activeShare: PublicShare | undefined =
    split?.shares.find((share) => share.id === selectedShareId && isSharePayable(share)) ??
    split?.shares.find((share) => isSharePayable(share));

  const handleSelectShare = (shareId: string) => {
    setSelectedShareId(shareId);
    setPaymentUrl(null);
    setSubmitError(null);
    setNameError(null);
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!activeShare || payMutation.isPending) return;

    const nextNameErr = validatePayerName(payerName, activeShare);
    const nextEmailErr = validatePayerEmail(payerEmail);
    setNameError(nextNameErr);
    setEmailError(nextEmailErr);
    setSubmitError(null);

    if (nextNameErr) {
      nameRef.current?.focus();
      return;
    }
    if (nextEmailErr) {
      emailRef.current?.focus();
      return;
    }

    const idempotenceKey =
      attemptKey?.shareId === activeShare.id ? attemptKey.key : newIdempotenceKey();
    setAttemptKey({ shareId: activeShare.id, key: idempotenceKey });

    try {
      const link = await payMutation.mutateAsync({
        shareId: activeShare.id,
        payerName: payerName.trim() || activeShare.name,
        payerEmail: payerEmail.trim() || undefined,
        idempotenceKey,
      });
      setPaymentUrl(link.payment_url);
      openCheckout(link.payment_url);
    } catch (error) {
      setSubmitError(describeError(error));
    }
  };

  const progress = split ? splitProgress(split) : null;

  return (
    <Page width="reading">
      <nav aria-label="Навигация сбора" className="mb-4 flex items-center justify-between gap-2">
        <Link
          to={routes.landing}
          className="inline-flex min-h-11 items-center rounded-pill px-3 text-sm font-medium text-secondary hover:bg-surface-muted hover:text-ink"
        >
          kassir-agent
        </Link>
        <ThemeToggle />
      </nav>

      <PageHeader
        title={split?.title ?? "Сбор на заказ"}
        subtitle={
          split
            ? `${split.merchant.name} · организатор: ${split.organizer_name}`
            : "Оплата своей доли без регистрации"
        }
        actions={
          split ? (
            <StatusBadge tone={SPLIT_STATUS_META[split.status].tone}>
              {SPLIT_STATUS_META[split.status].label}
            </StatusBadge>
          ) : null
        }
      />

      {splitQuery.isLoading ? (
        <Card className="p-6 text-sm text-muted">Загружаем информацию о сборе…</Card>
      ) : splitQuery.isError || !split ? (
        <Card className="space-y-3 p-6">
          <p className="text-sm text-danger">
            {splitQuery.error
              ? describeError(splitQuery.error)
              : `Сбор по токену ${publicToken || "—"} не найден.`}
          </p>
          <Button size="sm" variant="secondary" onClick={() => void splitQuery.refetch()}>
            Повторить
          </Button>
        </Card>
      ) : (
        <div className="space-y-5">
          <Card className="space-y-3 p-5">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <p className="text-sm text-secondary">
                Собрано <Money amount={split.collected} strong className="text-ink" /> из{" "}
                <Money amount={split.total} />
              </p>
              <p className="text-xs text-muted">{formatDeadline(split.deadline)}</p>
            </div>

            {progress ? (
              <div className="space-y-1.5">
                <progress
                  className="h-2.5 w-full overflow-hidden rounded-pill accent-brand"
                  value={progress.percent}
                  max={100}
                  aria-label="Прогресс оплаты долей"
                />
                <p className="text-xs text-muted">
                  Оплачено долей: {progress.paid} из {progress.total}
                </p>
              </div>
            ) : null}

            {split.items.length > 0 ? (
              <ul className="space-y-1 border-t border-line pt-3 text-xs text-secondary">
                {split.items.map((item) => (
                  <li
                    key={`${item.product_id}-${item.variant_id ?? "base"}-${item.title}`}
                    className="flex justify-between gap-2"
                  >
                    <span>
                      {item.title} × {item.quantity}
                    </span>
                    <Money amount={item.amount} className="text-ink" />
                  </li>
                ))}
              </ul>
            ) : null}
          </Card>

          <Card className="space-y-4 p-5">
            <h2 className="text-base font-semibold text-ink">Доли участников</h2>

            <ul className="space-y-2">
              {split.shares.map((share, idx) => {
                const payable = isSharePayable(share);
                const selected = activeShare?.id === share.id;
                const meta = SHARE_STATUS_META[share.status];

                return (
                  <li key={share.id}>
                    <button
                      type="button"
                      disabled={!payable}
                      onClick={() => handleSelectShare(share.id)}
                      aria-pressed={selected}
                      className={cn(
                        "flex min-h-12 w-full items-center justify-between gap-3 rounded-lg border px-4 py-2.5 text-left",
                        selected
                          ? "border-line-strong bg-surface-muted"
                          : "border-line bg-surface hover:bg-surface-muted",
                        !payable && "cursor-default opacity-75 hover:bg-surface",
                      )}
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        {selected ? (
                          <Check aria-hidden="true" className="size-4 shrink-0 text-ink" />
                        ) : null}
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium text-ink">
                            {share.name ?? `Свободная доля #${idx + 1}`}
                          </p>
                          <p className="text-xs text-muted">
                            <Money amount={share.amount} />
                          </p>
                        </div>
                      </div>
                      <StatusBadge tone={meta.tone}>{meta.label}</StatusBadge>
                    </button>
                  </li>
                );
              })}
            </ul>

            {activeShare ? (
              <form
                noValidate
                onSubmit={handleSubmit}
                className="space-y-4 border-t border-line pt-4"
              >
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-1">
                    <label htmlFor={nameId} className="block text-xs font-medium text-secondary">
                      Ваше имя{activeShare.name ? " (необязательно)" : " *"}
                    </label>
                    <input
                      ref={nameRef}
                      id={nameId}
                      name="payer_name"
                      type="text"
                      autoComplete="name"
                      maxLength={50}
                      placeholder={activeShare.name ?? "Например, Олег"}
                      value={payerName}
                      aria-invalid={nameError ? "true" : "false"}
                      aria-describedby={nameError ? nameErrorId : undefined}
                      onBlur={() => setNameError(validatePayerName(payerName, activeShare))}
                      onChange={(event) => {
                        setPayerName(event.target.value);
                        if (nameError) setNameError(null);
                      }}
                      className="min-h-11 w-full rounded-md border border-line bg-canvas px-3 text-base text-ink placeholder:text-muted"
                    />
                    {nameError ? (
                      <p id={nameErrorId} className="text-xs text-danger">
                        {nameError}
                      </p>
                    ) : null}
                  </div>

                  <div className="space-y-1">
                    <label htmlFor={emailId} className="block text-xs font-medium text-secondary">
                      Email для чека по 54-ФЗ (необязательно)
                    </label>
                    <input
                      ref={emailRef}
                      id={emailId}
                      name="payer_email"
                      type="email"
                      inputMode="email"
                      autoComplete="email"
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      placeholder="name@example.com"
                      value={payerEmail}
                      aria-invalid={emailError ? "true" : "false"}
                      aria-describedby={emailError ? emailErrorId : undefined}
                      onBlur={() => setEmailError(validatePayerEmail(payerEmail))}
                      onChange={(event) => {
                        setPayerEmail(event.target.value);
                        if (emailError) setEmailError(null);
                      }}
                      className="min-h-11 w-full rounded-md border border-line bg-canvas px-3 text-base text-ink placeholder:text-muted"
                    />
                    {emailError ? (
                      <p id={emailErrorId} className="text-xs text-danger">
                        {emailError}
                      </p>
                    ) : null}
                  </div>
                </div>

                {submitError ? (
                  <p role="alert" className="text-sm text-danger">
                    {submitError}
                  </p>
                ) : null}

                <div className="flex flex-wrap items-center gap-3">
                  <Button
                    type="submit"
                    size="lg"
                    className="min-h-12"
                    loading={payMutation.isPending}
                    leading={<ExternalLink aria-hidden="true" className="size-4" />}
                  >
                    Оплатить <Money amount={activeShare.amount} className="ml-1" />
                  </Button>

                  {paymentUrl ? (
                    <a
                      href={paymentUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex min-h-11 items-center text-sm font-medium text-link hover:underline"
                    >
                      Открыть страницу оплаты ЮKassa
                    </a>
                  ) : null}
                </div>
              </form>
            ) : (
              <p className="border-t border-line pt-4 text-sm text-secondary">
                Свободных долей для оплаты больше нет.
              </p>
            )}
          </Card>
        </div>
      )}
    </Page>
  );
}
