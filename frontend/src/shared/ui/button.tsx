import type { ButtonHTMLAttributes, ReactNode, Ref } from "react";
import { cn } from "../lib";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
export type ButtonSize = "sm" | "md" | "lg";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** React 19: `ref` — обычный проп, пробрасываем его на `<button>`. */
  ref?: Ref<HTMLButtonElement>;
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  leading?: ReactNode;
}

const VARIANTS: Record<ButtonVariant, string> = {
  primary: "bg-brand text-on-brand hover:bg-brand-hover",
  secondary: "bg-surface-muted text-ink hover:bg-line",
  ghost: "bg-transparent text-ink hover:bg-surface-muted",
  danger: "bg-danger-bg text-danger-fg hover:opacity-90",
};

const SIZES: Record<ButtonSize, string> = {
  sm: "h-8 px-3 text-sm",
  md: "h-10 px-4 text-sm",
  lg: "h-12 px-6 text-base",
};

/**
 * Базовый примитив. Цвета — только семантические классы, замапленные на токены:
 * ни HEX, ни palette-утилит здесь нет и быть не может (проверяет lint:tokens).
 *
 * У цвета намеренно нет transition: смена темы должна быть мгновенной,
 * а не «перетекать» полсекунды (проверяет tests/ui/theme-switch.test.ts).
 */
export function Button({
  ref,
  variant = "primary",
  size = "md",
  loading = false,
  leading,
  className,
  children,
  disabled,
  type = "button",
  ...rest
}: ButtonProps) {
  return (
    <button
      ref={ref}
      type={type}
      className={cn(
        "inline-flex items-center justify-center gap-2 rounded-pill font-medium",
        "disabled:pointer-events-none disabled:opacity-50",
        VARIANTS[variant],
        SIZES[size],
        className,
      )}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...rest}
    >
      {loading ? (
        <span
          aria-hidden="true"
          className="size-4 animate-spin rounded-pill border-2 border-current border-t-transparent"
        />
      ) : (
        leading
      )}
      {children}
    </button>
  );
}
