import { Check, ExternalLink } from "lucide-react";
import { useId, useRef, useState, type FormEvent } from "react";
import { Link, useParams } from "react-router";
import {
  getShareStatusMeta,
  getSplitStatusMeta,
  isSharePayable,
  isSplitSettled,
  splitProgress,
  usePublicSplitQuery,
  type PublicShare,
} from "@/entities/split";
import { openCheckout } from "@/features/open-checkout";
import { sharePaymentScope, usePayShareMutation } from "@/features/pay-share";
import { ThemeToggle } from "@/features/toggle-theme";
import { ApiError } from "@/shared/api";
import { routes } from "@/shared/config";
import { cn, formatDeadline, idempotenceKeys, safeHref } from "@/shared/lib";
import { Button, Card, Money, Page, PageHeader, StatusBadge } from "@/shared/ui";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * `4xx` (кроме `409`/`429`) означает, что попытка бесполезна: ссылка оплаты
 * протухла или долю уже заняли. Ключ надо сбросить, иначе повторный клик
 * получит тот же сохранённый мёртвый ответ (§2.8).
 * Сеть и `5xx` ключ сохраняют: сервер мог уже создать платёж.
 */
function isStaleAttempt(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  if (error.status === 0 || error.status < 400 || error.status >= 500) return false;
  return error.status !== 409 && error.status !== 429;
}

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
  /** Синхронный гвард: `isPending` появляется только после ре-рендера. */
  const submittingRef = useRef(false);

  const [userShareSelection, setUserShareSelection] = useState<{
    token: string;
    shareId: string | null;
  } | null>(null);
  const [payerName, setPayerName] = useState("");
  const [payerEmail, setPayerEmail] = useState("");
  const [nameError, setNameError] = useState<string | null>(null);
  const [emailError, setEmailError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [paymentUrl, setPaymentUrl] = useState<string | null>(null);
  const [popupBlocked, setPopupBlocked] = useState(false);

  const splitQuery = usePublicSplitQuery(publicToken);
  const payMutation = usePayShareMutation(publicToken);

  const split = splitQuery.data;

  // Первую свободную долю фиксируем один раз на токен. Дальше refetch не должен
  // «переключать» долю под пальцем, если её оплатили в другой вкладке (§2.7).
  // Паттерн React «adjust state when props change»: setState в рендере того же
  // компонента допустим и останавливается, как только токен зафиксирован.
  if (split && userShareSelection?.token !== publicToken) {
    setUserShareSelection({
      token: publicToken,
      shareId: split.shares.find((share) => isSharePayable(share))?.id ?? null,
    });
  }

  const selectedShareId =
    userShareSelection?.token === publicToken ? userShareSelection.shareId : null;
  const selectedShare = split?.shares.find((share) => share.id === selectedShareId) ?? null;
  const activeShare = selectedShare && isSharePayable(selectedShare) ? selectedShare : undefined;
  const selectionUnavailable = Boolean(selectedShare && !isSharePayable(selectedShare));
  const settled = split ? isSplitSettled(split.status) : false;

  const handleSelectShare = (shareId: string) => {
    setUserShareSelection({ token: publicToken, shareId });
    setPaymentUrl(null);
    setPopupBlocked(false);
    setSubmitError(null);
    setNameError(null);
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (submittingRef.current || !activeShare || payMutation.isPending) return;

    const share = activeShare;
    const nextNameErr = validatePayerName(payerName, share);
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

    submittingRef.current = true;
    setPopupBlocked(false);
    const scope = sharePaymentScope(publicToken, share.id);

    try {
      // Ключ из sessionStorage: F5/таймаут не создают второй платёж.
      const idempotenceKey = idempotenceKeys.issue(scope);
      const link = await payMutation.mutateAsync({
        shareId: share.id,
        payerName: payerName.trim() || share.name,
        payerEmail: payerEmail.trim() || undefined,
        idempotenceKey,
      });

      const safeUrl = safeHref(link.payment_url);
      if (!safeUrl) {
        setSubmitError("Сервис вернул небезопасную ссылку на оплату.");
        return;
      }

      setPaymentUrl(safeUrl);
      setPopupBlocked(!openCheckout(safeUrl));
    } catch (error) {
      if (isStaleAttempt(error)) idempotenceKeys.reset(scope);
      setSubmitError(describeError(error));
    } finally {
      submittingRef.current = false;
    }
  };

  const progress = split ? splitProgress(split) : null;
  const splitMeta = getSplitStatusMeta(split?.status);
  const safePaymentUrl = safeHref(paymentUrl);

  return (
    <Page>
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
        actions={split ? <StatusBadge tone={splitMeta.tone}>{splitMeta.label}</StatusBadge> : null}
      />

      {splitQuery.isLoading ? (
        <Card className="p-6 text-sm text-muted">Загружаем информацию о сборе…</Card>
      ) : splitQuery.isError || !split ? (
        <Card className="space-y-3 p-6">
          <p className="text-sm break-words text-danger">
            {splitQuery.error
              ? describeError(splitQuery.error)
              : `Сбор по токену ${publicToken || "—"} не найден.`}
          </p>
          <p className="text-xs break-all text-muted">
            {publicToken ? `Токен: ${publicToken}` : null}
          </p>
          <Button size="sm" variant="secondary" onClick={() => void splitQuery.refetch()}>
            Повторить
          </Button>
        </Card>
      ) : (
        <div className="space-y-5">
          <Card className="space-y-3 p-5">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <p className="min-w-0 text-sm break-words text-secondary">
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
                    <span className="min-w-0 break-words">
                      {item.title} × {item.quantity}
                    </span>
                    <Money amount={item.amount} className="text-ink" />
                  </li>
                ))}
              </ul>
            ) : null}

            {!settled ? (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
                <p className="text-xs text-muted">
                  Статус обновляется автоматически, пока сбор активен.
                </p>
                <Button
                  size="sm"
                  variant="ghost"
                  className="min-h-11"
                  loading={splitQuery.isFetching}
                  onClick={() => void splitQuery.refetch()}
                >
                  Обновить статус вручную
                </Button>
              </div>
            ) : null}
          </Card>

          <Card className="space-y-4 p-5">
            <h2 className="text-base font-semibold text-ink">Доли участников</h2>

            <ul className="space-y-2">
              {split.shares.map((share, idx) => {
                const payable = isSharePayable(share);
                const selected = selectedShareId === share.id;
                const meta = getShareStatusMeta(share.status);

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
                  <p role="alert" className="text-sm break-words text-danger">
                    {submitError}
                  </p>
                ) : null}

                <div className="flex min-w-0 flex-wrap items-center gap-3">
                  <Button
                    type="submit"
                    size="lg"
                    className="min-h-12"
                    loading={payMutation.isPending}
                    leading={<ExternalLink aria-hidden="true" className="size-4" />}
                  >
                    Оплатить <Money amount={activeShare.amount} className="ml-1" />
                  </Button>
                </div>
              </form>
            ) : selectionUnavailable ? (
              <p className="border-t border-line pt-4 text-sm text-secondary">
                Эта доля уже оплачена или занята. Выберите другую долю в списке выше.
              </p>
            ) : (
              <p className="border-t border-line pt-4 text-sm text-secondary">
                Свободных долей для оплаты больше нет.
              </p>
            )}

            {/* Ссылка-фолбэк живёт вне формы: после оплаты доля становится
                `pending`, форма исчезает, а ссылка должна остаться кликабельной. */}
            {safePaymentUrl ? (
              <div className="min-w-0 space-y-1 border-t border-line pt-4">
                <a
                  href={safePaymentUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-11 items-center text-sm font-medium break-all text-link hover:underline"
                >
                  Перейти к оплате
                </a>
                <p className="text-xs break-words text-secondary">
                  {popupBlocked
                    ? "Браузер заблокировал новую вкладку — нажмите на ссылку выше, чтобы перейти к оплате."
                    : "Ссылка на оплату готова — откройте её, если вкладка не открылась."}
                </p>
              </div>
            ) : paymentUrl ? (
              <p role="alert" className="border-t border-line pt-4 text-xs break-words text-danger">
                Сервис вернул небезопасную ссылку на оплату.
              </p>
            ) : null}
          </Card>
        </div>
      )}
    </Page>
  );
}
