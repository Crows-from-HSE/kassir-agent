import { ArrowLeft } from "lucide-react";
import { Link } from "react-router";
import { ThemeToggle } from "@/features/toggle-theme";
import { routes } from "@/shared/config";
import { env } from "@/shared/lib";
import { Page, PageHeader } from "@/shared/ui";
import { OrdersBoard } from "@/widgets/orders-board";

export function OrdersPage() {
  return (
    <Page>
      <nav
        aria-label="Навигация заказов"
        className="mb-4 flex flex-wrap items-center justify-between gap-2"
      >
        <div className="flex items-center gap-2">
          <Link
            to={routes.landing}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-pill px-3 text-sm font-medium text-ink hover:bg-surface-muted"
          >
            <ArrowLeft aria-hidden="true" className="size-4" />
            <span>На главную</span>
          </Link>
          <Link
            to={routes.chat(env.defaultMerchantId)}
            className="inline-flex min-h-11 items-center rounded-pill px-3 text-sm font-medium text-secondary hover:bg-surface-muted hover:text-ink"
          >
            Открыть чат
          </Link>
        </div>
        <ThemeToggle />
      </nav>

      <PageHeader title="Мои заказы" subtitle="Оплаченные, отменённые и сборы вскладчину" />

      <OrdersBoard />
    </Page>
  );
}
