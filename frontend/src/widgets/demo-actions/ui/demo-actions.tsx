import { useState } from "react";
import { createGuest } from "@/features/create-guest";
import { BrandColorPicker } from "@/features/pick-brand-color";
import { ThemeToggle } from "@/features/toggle-theme";
import { ApiError, useApi } from "@/shared/api";
import { env } from "@/shared/lib";
import { Button, Card, StatusBadge } from "@/shared/ui";

type Tone = "success" | "danger" | "info";

interface LogEntry {
  readonly id: number;
  readonly tone: Tone;
  readonly text: string;
}

const WIDGET_SNIPPET = `<script src="${typeof window === "undefined" ? "" : window.location.origin}/widget.js" data-merchant="${env.defaultMerchantId}" async></script>`;

function describeError(error: unknown): string {
  if (error instanceof ApiError) return `${error.code}: ${error.message}`;
  return error instanceof Error ? error.message : String(error);
}

/**
 * Песочница: минимальный набор действий, чтобы потрогать систему руками.
 * Всё, что делает кнопка, — реальный код фич, а не заглушка.
 */
export function DemoActions() {
  const api = useApi();
  const [busy, setBusy] = useState<string | null>(null);
  const [log, setLog] = useState<readonly LogEntry[]>([]);

  const push = (tone: Tone, text: string): void => {
    setLog((entries) => [{ id: Date.now() + entries.length, tone, text }, ...entries].slice(0, 6));
  };

  const run = async (name: string, action: () => Promise<string>): Promise<void> => {
    setBusy(name);
    try {
      push("success", await action());
    } catch (error) {
      push("danger", describeError(error));
    } finally {
      setBusy(null);
    }
  };

  const onGuest = (): Promise<void> =>
    run("guest", async () => {
      const guest = await createGuest(api);
      return `Гость ${guest.guestId} создан, токен сохранён`;
    });

  const onHealth = (): Promise<void> =>
    run("health", async () => {
      const health = await api.request((client) => client.GET("/health"));
      return `GET /health → ${String(health.status ?? "ok")}`;
    });

  const onSnippet = (): Promise<void> =>
    run("snippet", async () => {
      await navigator.clipboard.writeText(WIDGET_SNIPPET);
      return "Сниппет виджета в буфере обмена";
    });

  return (
    <Card className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold text-ink">Песочница</h2>
        <StatusBadge tone="info">API: {env.apiBaseUrl}</StatusBadge>
      </div>

      <section className="space-y-2">
        <p className="text-xs font-medium tracking-wide text-muted uppercase">Тема</p>
        <ThemeToggle />
      </section>

      <section className="space-y-2">
        <p className="text-xs font-medium tracking-wide text-muted uppercase">Бренд продавца</p>
        <BrandColorPicker />
      </section>

      <section className="flex flex-wrap gap-2">
        <Button size="sm" loading={busy === "guest"} onClick={() => void onGuest()}>
          Создать гостя
        </Button>
        <Button
          size="sm"
          variant="secondary"
          loading={busy === "health"}
          onClick={() => void onHealth()}
        >
          Проверить /health
        </Button>
        <Button
          size="sm"
          variant="ghost"
          loading={busy === "snippet"}
          onClick={() => void onSnippet()}
        >
          Скопировать виджет
        </Button>
      </section>

      <section aria-live="polite" className="space-y-1">
        {log.length === 0 ? (
          <p className="text-sm text-muted">
            Нажмите кнопку — здесь появится результат. API по умолчанию{" "}
            <code className="font-mono text-xs">{env.apiBaseUrl}</code> (поднимите{" "}
            <code className="font-mono text-xs">bun run mock</code>).
          </p>
        ) : (
          log.map((entry) => (
            <p
              key={entry.id}
              className={
                entry.tone === "danger"
                  ? "truncate text-sm text-danger"
                  : "truncate text-sm text-secondary"
              }
              title={entry.text}
            >
              {entry.text}
            </p>
          ))
        )}
      </section>
    </Card>
  );
}
