import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "../lib/cn";

export interface PageProps extends HTMLAttributes<HTMLElement> {
  width?: "reading" | "app" | "full";
}

const WIDTHS = {
  reading: "max-w-2xl",
  app: "max-w-4xl",
  full: "max-w-none",
} as const;

/** Общая обёртка экрана: отступы и ширина — из токенов, не из магии в страницах. */
export function Page({ width = "app", className, children, ...rest }: PageProps) {
  return (
    <main className={cn("mx-auto w-full px-4 py-6 sm:px-6", WIDTHS[width], className)} {...rest}>
      {children}
    </main>
  );
}

export interface PageHeaderProps {
  title: string;
  subtitle?: ReactNode;
  actions?: ReactNode;
}

export function PageHeader({ title, subtitle, actions }: PageHeaderProps) {
  return (
    <header className="mb-6 flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <h1 className="text-xl leading-tight font-semibold break-words text-ink">{title}</h1>
        {subtitle ? <p className="mt-1 text-sm break-words text-secondary">{subtitle}</p> : null}
      </div>
      {actions ? <div className="flex items-center gap-2">{actions}</div> : null}
    </header>
  );
}
