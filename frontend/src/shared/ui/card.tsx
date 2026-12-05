import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "../lib";

export interface CardProps extends HTMLAttributes<HTMLDivElement> {
  padded?: boolean;
  interactive?: boolean;
  children?: ReactNode;
}

/** Поверхность с границей и тенью. Только токены. */
export function Card({
  padded = true,
  interactive = false,
  className,
  children,
  ...rest
}: CardProps) {
  return (
    <div
      className={cn(
        "rounded-card border border-line bg-surface shadow-card",
        padded && "p-4",
        // Никаких transition-colors: смена темы обязана быть мгновенной.
        interactive && "hover:bg-surface-muted",
        className,
      )}
      {...rest}
    >
      {children}
    </div>
  );
}
