import { AlertTriangle, Home, RotateCcw } from "lucide-react";
import { Component, type ErrorInfo, type ReactNode } from "react";
import { routes } from "../config";
import { cn } from "../lib";
import { Button } from "./button";
import { Card } from "./card";

export interface ErrorBoundaryProps {
  readonly children: ReactNode;
  /** Заголовок спокойного fallback-UI. */
  readonly title?: string;
  readonly description?: string;
  /** Куда вести по «На главную»; по умолчанию — лендинг. */
  readonly homeHref?: string;
  readonly homeLabel?: string;
  /** Дополнительное действие при «Попробовать снова» (например, refetch). */
  readonly onReset?: () => void;
  /** Смена значения (route/chatId) автоматически снимает состояние ошибки. */
  readonly resetKey?: string;
  readonly className?: string;
}

interface ErrorBoundaryState {
  readonly error: Error | null;
}

/**
 * Последний рубеж: React 19 размонтирует всё дерево при исключении в рендере.
 * Без границы новый тип блока/статуса от бэкенда = белый экран (§4.1).
 *
 * Граница обязана быть «спокойной»: объясняет, что случилось, и даёт два
 * выхода — повторить и вернуться на главную. Цвета — только токены.
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    // Без этого диагностика в консоли теряется: в fallback нет стека.
    console.error("[ErrorBoundary]", error, info.componentStack);
  }

  override componentDidUpdate(previous: ErrorBoundaryProps): void {
    if (this.state.error && previous.resetKey !== this.props.resetKey) this.handleReset();
  }

  private readonly handleReset = (): void => {
    this.setState({ error: null });
    this.props.onReset?.();
  };

  override render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;

    const {
      title = "Что-то пошло не так",
      description = "Экран не удалось показать. Попробуйте ещё раз — данные не потеряны.",
      homeHref = routes.landing,
      homeLabel = "На главную",
      className,
    } = this.props;

    return (
      <div
        role="alert"
        className={cn("flex min-h-0 w-full items-center justify-center p-4", className)}
      >
        <Card className="w-full max-w-md space-y-3">
          <div className="flex items-start gap-2">
            <AlertTriangle aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-muted" />
            <div className="min-w-0">
              <p className="text-base font-semibold break-words text-ink">{title}</p>
              <p className="mt-0.5 text-sm break-words text-secondary">{description}</p>
            </div>
          </div>

          <p className="max-h-24 overflow-y-auto rounded-lg bg-surface-muted p-2 font-mono text-xs break-words text-muted">
            {error.message || "Неизвестная ошибка"}
          </p>

          <div className="flex flex-wrap gap-2">
            <Button
              size="md"
              className="min-h-11 px-4"
              leading={<RotateCcw aria-hidden="true" className="size-4" />}
              onClick={this.handleReset}
            >
              Попробовать снова
            </Button>
            <a
              href={homeHref}
              className="inline-flex min-h-11 items-center gap-2 rounded-pill border border-line px-4 text-sm font-medium text-ink hover:bg-surface-muted"
            >
              <Home aria-hidden="true" className="size-4" />
              {homeLabel}
            </a>
          </div>
        </Card>
      </div>
    );
  }
}
