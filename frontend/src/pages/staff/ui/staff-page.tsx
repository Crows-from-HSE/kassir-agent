import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useParams } from "react-router";
import {
  clearStaffToken,
  fetchStaffOperationsCsv,
  readStaffToken,
  useStaffApi,
  useStaffBillMutation,
  useStaffChatQuery,
  useStaffEscalationsQuery,
  useStaffOperationsQuery,
  useStaffReplyMutation,
  useStaffResolveMutation,
  useStaffSubscriptionsQuery,
  writeStaffToken,
  type Escalation,
  type StaffMessage,
} from "@/entities/staff";
import { ApiError } from "@/shared/api";
import { formatDateTime } from "@/shared/lib";
import { Button, Card, Money, Page, PageHeader, StatusBadge } from "@/shared/ui";

/**
 * Кабинет продавца (`/staff/:merchantId`): эскалации, журнал операций, абонементы.
 *
 * Доступ — токен сотрудника (`STAFF_TOKEN_*`) в `sessionStorage`.
 * С публичных страниц ссылок сюда нет (проверяет `staff-page.test.tsx`),
 * плюс на время жизни экрана ставится `noindex`.
 */
export function StaffPage() {
  const { merchantId = "" } = useParams<{ merchantId: string }>();
  const [token, setToken] = useState<string | null>(() => readStaffToken());
  const [tab, setTab] = useState<"escalations" | "operations" | "subscriptions">("escalations");

  useNoindex();

  const logout = (): void => {
    clearStaffToken();
    setToken(null);
  };

  if (!token) {
    return (
      <Page>
        <PageHeader
          title="Кабинет продавца"
          subtitle={merchantId ? `Продавец: ${merchantId}` : "Укажите продавца в адресе"}
        />
        <StaffLogin
          merchantId={merchantId}
          onLogin={(value) => {
            writeStaffToken(value);
            setToken(value);
          }}
        />
      </Page>
    );
  }

  return (
    <Page>
      <PageHeader
        title="Кабинет продавца"
        subtitle={`Продавец: ${merchantId}`}
        actions={
          <Button size="sm" variant="ghost" className="min-h-11" onClick={logout}>
            Выйти
          </Button>
        }
      />

      <nav aria-label="Разделы кабинета" className="mb-4 flex flex-wrap gap-1.5">
        {TABS.map((item) => (
          <Button
            key={item.id}
            size="sm"
            variant={tab === item.id ? "primary" : "secondary"}
            className="min-h-11 px-4"
            aria-pressed={tab === item.id}
            onClick={() => setTab(item.id)}
          >
            {item.label}
          </Button>
        ))}
      </nav>

      {tab === "escalations" ? <EscalationsTab merchantId={merchantId} token={token} /> : null}
      {tab === "operations" ? <OperationsTab merchantId={merchantId} token={token} /> : null}
      {tab === "subscriptions" ? <SubscriptionsTab merchantId={merchantId} token={token} /> : null}
    </Page>
  );
}

const TABS = [
  { id: "escalations", label: "Эскалации" },
  { id: "operations", label: "Журнал операций" },
  { id: "subscriptions", label: "Абонементы" },
] as const;

function useNoindex(): void {
  // Страница не для поиска: в ней переписка гостей и выручка продавца.
  useEffect(() => {
    const meta = document.createElement("meta");
    meta.name = "robots";
    meta.content = "noindex,nofollow";
    document.head.append(meta);
    return () => meta.remove();
  }, []);
}

function describeError(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  return error instanceof Error ? error.message : "Запрос не выполнен";
}

function StaffLogin({
  merchantId,
  onLogin,
}: {
  merchantId: string;
  onLogin: (token: string) => void;
}) {
  const id = useId();
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (!value.trim()) {
      setError("Вставьте токен сотрудника продавца.");
      return;
    }
    setError(null);
    onLogin(value);
  };

  return (
    <Card className="max-w-xl space-y-4 p-6">
      <p className="text-sm text-secondary">
        Токен сотрудника выдаёт администратор продавца (переменная окружения{" "}
        <code className="font-mono text-xs">STAFF_TOKEN_*</code>). Он даёт доступ к переписке
        гостей, поэтому хранится только в этой вкладке и забывается при её закрытии.
      </p>

      <form onSubmit={submit} className="space-y-3" noValidate>
        <div className="space-y-1">
          <label htmlFor={id} className="block text-xs font-medium text-secondary">
            Токен сотрудника
          </label>
          <input
            id={id}
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={value}
            aria-invalid={error ? "true" : "false"}
            aria-describedby={error ? `${id}-error` : undefined}
            onChange={(event) => {
              setValue(event.target.value);
              if (error) setError(null);
            }}
            className="min-h-11 w-full rounded-md border border-line-strong bg-surface px-3 text-base text-ink"
          />
          {error ? (
            <p id={`${id}-error`} role="alert" className="text-xs text-danger">
              {error}
            </p>
          ) : null}
        </div>

        <Button type="submit" size="sm" className="min-h-11 px-5" disabled={!merchantId}>
          Войти
        </Button>
        {!merchantId ? (
          <p className="text-xs text-danger">В адресе нет продавца: нужен `/staff/:merchantId`.</p>
        ) : null}
      </form>
    </Card>
  );
}

function EscalationsTab({ merchantId, token }: { merchantId: string; token: string }) {
  const [status, setStatus] = useState<"open" | "resolved" | "all">("open");
  const [chatId, setChatId] = useState<string | null>(null);
  const query = useStaffEscalationsQuery(merchantId, token, status);
  const items = query.data?.items ?? [];
  const selected = items.find((item) => item.chat_id === chatId) ?? null;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-1.5">
        {(["open", "resolved", "all"] as const).map((value) => (
          <Button
            key={value}
            size="sm"
            variant={status === value ? "primary" : "secondary"}
            className="min-h-11 px-4"
            aria-pressed={status === value}
            onClick={() => {
              setStatus(value);
              setChatId(null);
            }}
          >
            {status === value ? STATUS_LABELS[value].active : STATUS_LABELS[value].idle}
          </Button>
        ))}
      </div>

      {query.isLoading ? (
        <Card className="p-5 text-sm text-muted">Загружаем эскалации…</Card>
      ) : query.isError ? (
        <ErrorCard message={describeError(query.error)} onRetry={() => void query.refetch()} />
      ) : items.length === 0 ? (
        <Card className="p-5 text-sm text-secondary">Открытых эскалаций нет.</Card>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[22rem_1fr] lg:items-start">
          <ul className="space-y-2">
            {items.map((item) => (
              <li key={item.chat_id}>
                <button
                  type="button"
                  onClick={() => setChatId(item.chat_id)}
                  aria-pressed={selected?.chat_id === item.chat_id}
                  className="w-full rounded-lg border border-line bg-surface p-3 text-left hover:bg-surface-muted aria-pressed:border-line-strong aria-pressed:bg-surface-muted"
                >
                  <EscalationHeader escalation={item} />
                </button>
              </li>
            ))}
          </ul>

          {selected ? (
            <ChatPanel merchantId={merchantId} token={token} escalation={selected} />
          ) : (
            <Card className="p-5 text-sm text-secondary">Выберите эскалацию слева.</Card>
          )}
        </div>
      )}
    </div>
  );
}

const STATUS_LABELS = {
  open: { active: "Открытые", idle: "Открытые" },
  resolved: { active: "Закрытые", idle: "Закрытые" },
  all: { active: "Все", idle: "Все" },
} as const;

function EscalationHeader({ escalation }: { escalation: Escalation }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div className="min-w-0">
        <p className="truncate text-sm font-medium text-ink">
          {escalation.guest.name?.trim() || `Гость ${escalation.guest.id}`}
        </p>
        <p className="mt-0.5 line-clamp-2 text-xs text-secondary">{escalation.reason}</p>
        <p className="mt-1 text-xs text-muted">
          {formatDateTime(escalation.created_at)} ·{" "}
          {escalation.source === "agent" ? "агент" : "гость"}
        </p>
      </div>
      <StatusBadge tone={escalation.status === "open" ? "warning" : "neutral"}>
        {escalation.status === "open" ? "Открыта" : "Закрыта"}
      </StatusBadge>
    </div>
  );
}

function ChatPanel({
  merchantId,
  token,
  escalation,
}: {
  merchantId: string;
  token: string;
  escalation: Escalation;
}) {
  const inputId = useId();
  const [draft, setDraft] = useState("");
  const [feedback, setFeedback] = useState<string | null>(null);
  // Синхронные гварды: `isPending` из React-состояния не успевает обновиться
  // между двумя кликами в одном тике — это давало два POST.
  const replyRef = useRef(false);
  const resolveRef = useRef(false);
  const query = useStaffChatQuery(merchantId, escalation.chat_id, token);
  const reply = useStaffReplyMutation(merchantId, escalation.chat_id);
  const resolve = useStaffResolveMutation(merchantId, escalation.chat_id);
  const messages = query.data?.messages ?? [];

  const send = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    const text = draft.trim();
    if (!text || replyRef.current) return;
    replyRef.current = true;
    try {
      await reply.mutateAsync(text);
      setDraft("");
      setFeedback("Ответ отправлен гостю.");
    } catch (error) {
      setFeedback(describeError(error));
    } finally {
      replyRef.current = false;
    }
  };

  const close = async (): Promise<void> => {
    if (resolveRef.current) return;
    resolveRef.current = true;
    try {
      await resolve.mutateAsync();
      setFeedback("Эскалация закрыта.");
    } catch (error) {
      setFeedback(describeError(error));
    } finally {
      resolveRef.current = false;
    }
  };

  return (
    <Card className="space-y-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-semibold text-ink">Переписка</p>
        {escalation.status === "open" ? (
          <Button
            size="sm"
            variant="secondary"
            className="min-h-11"
            loading={resolve.isPending}
            onClick={() => void close()}
          >
            Закрыть эскалацию
          </Button>
        ) : null}
      </div>

      {query.isLoading ? (
        <p className="text-sm text-muted">Загружаем сообщения…</p>
      ) : query.isError ? (
        <ErrorCard message={describeError(query.error)} onRetry={() => void query.refetch()} />
      ) : (
        <ul className="max-h-80 space-y-2 overflow-y-auto pr-1">
          {messages.map((message) => (
            <li key={message.id}>
              <StaffMessageRow message={message} />
            </li>
          ))}
        </ul>
      )}

      <form onSubmit={(event) => void send(event)} className="space-y-2">
        <label htmlFor={inputId} className="block text-xs font-medium text-secondary">
          Ответ гостю
        </label>
        <textarea
          id={inputId}
          rows={2}
          maxLength={2000}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          className="min-h-16 w-full rounded-md border border-line-strong bg-surface px-3 py-2 text-base text-ink"
        />
        <Button type="submit" size="sm" className="min-h-11 px-5" loading={reply.isPending}>
          Отправить
        </Button>
      </form>

      {feedback ? (
        <output className="block text-xs text-secondary" aria-live="polite">
          {feedback}
        </output>
      ) : null}
    </Card>
  );
}

function StaffMessageRow({ message }: { message: StaffMessage }) {
  const mine = message.author === "staff";
  return (
    <div className={mine ? "text-right" : "text-left"}>
      <div
        className={
          mine
            ? "inline-block max-w-[85%] rounded-lg bg-brand px-3 py-2 text-left text-sm text-on-brand"
            : "inline-block max-w-[85%] rounded-lg border border-line bg-surface-muted px-3 py-2 text-sm text-ink"
        }
      >
        <p className="break-words">{message.text}</p>
      </div>
      <p className="mt-0.5 text-xs text-muted">
        {mine ? "вы" : message.role === "guest" ? "гость" : "консьерж"} ·{" "}
        {formatDateTime(message.created_at)}
      </p>
    </div>
  );
}

function OperationsTab({ merchantId, token }: { merchantId: string; token: string }) {
  const api = useStaffApi();
  const query = useStaffOperationsQuery(merchantId, token);
  const [feedback, setFeedback] = useState<string | null>(null);
  const items = query.data?.items ?? [];

  const download = async (): Promise<void> => {
    try {
      const csv = await fetchStaffOperationsCsv(api, merchantId);
      // BOM нужен, иначе Excel на Windows открывает кириллицу в UTF-8 как «кракозябры».
      // Бэкенд отдаёт CSV без BOM, поэтому добавляем один раз здесь.
      const blob = new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `operations-${merchantId}.csv`;
      document.body.append(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      setFeedback("CSV выгружен.");
    } catch (error) {
      setFeedback(describeError(error));
    }
  };

  return (
    <Card className="space-y-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-semibold text-ink">Последние вызовы MCP</p>
        <div className="flex gap-2">
          <Button
            size="sm"
            variant="secondary"
            className="min-h-11"
            onClick={() => void download()}
          >
            Выгрузить CSV
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="min-h-11"
            onClick={() => void query.refetch()}
          >
            Обновить
          </Button>
        </div>
      </div>

      {query.isLoading ? (
        <p className="text-sm text-muted">Загружаем журнал…</p>
      ) : query.isError ? (
        <ErrorCard message={describeError(query.error)} onRetry={() => void query.refetch()} />
      ) : items.length === 0 ? (
        <p className="text-sm text-secondary">Операций пока нет.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="text-muted">
              <tr>
                <th scope="col" className="py-1.5 pr-3 font-medium">
                  Время
                </th>
                <th scope="col" className="py-1.5 pr-3 font-medium">
                  Вызов
                </th>
                <th scope="col" className="py-1.5 pr-3 font-medium">
                  Статус
                </th>
                <th scope="col" className="py-1.5 font-medium">
                  мс
                </th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr
                  key={`${item.created_at}-${item.tool}-${item.duration_ms}`}
                  className="border-t border-line"
                >
                  <td className="py-1.5 pr-3 text-secondary">{formatDateTime(item.created_at)}</td>
                  <td className="py-1.5 pr-3 font-mono text-ink">{item.tool}</td>
                  <td className="py-1.5 pr-3">
                    <StatusBadge tone={item.status === "ok" ? "success" : "danger"}>
                      {item.status === "ok" ? "ок" : "ошибка"}
                    </StatusBadge>
                  </td>
                  <td className="py-1.5 text-secondary">{item.duration_ms}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {feedback ? (
        <output className="block text-xs text-secondary" aria-live="polite">
          {feedback}
        </output>
      ) : null}
    </Card>
  );
}

function SubscriptionsTab({ merchantId, token }: { merchantId: string; token: string }) {
  const query = useStaffSubscriptionsQuery(merchantId, token);
  const bill = useStaffBillMutation(merchantId);
  const [feedback, setFeedback] = useState<string | null>(null);
  const billRef = useRef(false);
  const items = query.data?.items ?? [];

  const propose = async (subscriptionId: string): Promise<void> => {
    if (billRef.current) return;
    billRef.current = true;
    try {
      const confirmation = await bill.mutateAsync(subscriptionId);
      setFeedback(
        confirmation.status === "pending"
          ? "Продление выставлено: гость увидит карточку подтверждения в чате."
          : `Продление: ${confirmation.status}.`,
      );
    } catch (error) {
      setFeedback(describeError(error));
    } finally {
      billRef.current = false;
    }
  };

  return (
    <Card className="space-y-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-semibold text-ink">Абонементы гостей</p>
        <Button size="sm" variant="ghost" className="min-h-11" onClick={() => void query.refetch()}>
          Обновить
        </Button>
      </div>

      {query.isLoading ? (
        <p className="text-sm text-muted">Загружаем абонементы…</p>
      ) : query.isError ? (
        <ErrorCard message={describeError(query.error)} onRetry={() => void query.refetch()} />
      ) : items.length === 0 ? (
        <p className="text-sm text-secondary">Абонементов нет.</p>
      ) : (
        <ul className="space-y-2">
          {items.map((item) => (
            <li
              key={item.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-surface p-3"
            >
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-ink">{item.title}</p>
                <p className="mt-0.5 text-xs text-secondary">
                  <Money amount={item.amount} className="text-ink" /> · каждые {item.period_days}{" "}
                  дн.
                  {item.next_charge_at ? ` · следующее ${formatDateTime(item.next_charge_at)}` : ""}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <StatusBadge tone={item.status === "active" ? "success" : "neutral"}>
                  {item.status === "active" ? "Активен" : "Отключён"}
                </StatusBadge>
                {item.status === "active" ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    className="min-h-11"
                    loading={bill.isPending}
                    onClick={() => void propose(item.id)}
                  >
                    Предложить продление
                  </Button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}

      {feedback ? (
        <output className="block text-xs text-secondary" aria-live="polite">
          {feedback}
        </output>
      ) : null}
    </Card>
  );
}

function ErrorCard({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div role="alert" className="space-y-2 rounded-lg bg-danger-bg p-3 text-sm text-danger-fg">
      <p>{message}</p>
      <Button size="sm" variant="secondary" className="min-h-11" onClick={onRetry}>
        Повторить
      </Button>
    </div>
  );
}
