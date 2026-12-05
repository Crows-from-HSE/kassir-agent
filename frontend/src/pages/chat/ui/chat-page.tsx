import { ArrowLeft } from "lucide-react";
import { useEffect } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { applyBrandTheme, useMerchantQuery } from "@/entities/merchant";
import { ThemeToggle } from "@/features/toggle-theme";
import { routes } from "@/shared/config";
import { Page, PageHeader } from "@/shared/ui";
import { AgentChat } from "@/widgets/agent-chat";

export function ChatPage() {
  const { merchantId = "" } = useParams<{ merchantId: string }>();
  const navigate = useNavigate();
  const merchantQuery = useMerchantQuery(merchantId);
  const merchant = merchantQuery.data;

  useEffect(() => {
    applyBrandTheme(document.documentElement, merchant?.widget.primary_color ?? null);
    return () => applyBrandTheme(document.documentElement, null);
  }, [merchant?.widget.primary_color]);

  return (
    <Page width="reading">
      <nav
        aria-label="Навигация чата"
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
            to={routes.orders}
            className="inline-flex min-h-11 items-center rounded-pill px-3 text-sm font-medium text-secondary hover:bg-surface-muted hover:text-ink"
          >
            Мои заказы
          </Link>
        </div>
        <ThemeToggle />
      </nav>

      <PageHeader
        title={merchant?.widget.title ?? "Чат с консьержем"}
        subtitle={merchant?.name ?? `Продавец: ${merchantId}`}
      />

      <AgentChat
        merchantId={merchantId}
        pageUrl={typeof window === "undefined" ? undefined : window.location.href}
        className="h-[36rem]"
        onOpenOrder={() => navigate(routes.orders)}
      />
    </Page>
  );
}
