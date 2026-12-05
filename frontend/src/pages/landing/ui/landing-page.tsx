import { ArrowRight, Check, Copy, ExternalLink, ShieldCheck, Store } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router";
import { applyBrandTheme, useMerchantQuery, useMerchantsQuery } from "@/entities/merchant";
import { ThemeToggle } from "@/features/toggle-theme";
import { routes } from "@/shared/config";
import { env } from "@/shared/lib";
import { Button, Card, Page, StatusBadge } from "@/shared/ui";
import { AgentChat } from "@/widgets/agent-chat";
import { DemoActions } from "@/widgets/demo-actions";
import { WidgetShell } from "@/widgets/widget-launcher";

const FALLBACK_MERCHANTS = [
  {
    id: "park-hotel",
    name: "Парк-отель (демо)",
    short_description: "Ресторан, спа, прокат и беседки",
  },
  { id: "flower-shop", name: "Цветочный магазин", short_description: "Букеты, доставка, подписка" },
  {
    id: "mastersam",
    name: "Школа ИТ-курсов (демо)",
    short_description: "Курсы и регулярные занятия",
  },
] as const;

export function LandingPage() {
  const navigate = useNavigate();
  const [selectedMerchantId, setSelectedMerchantId] = useState(env.defaultMerchantId);
  const [snippetCopied, setSnippetCopied] = useState(false);

  const merchantsQuery = useMerchantsQuery();
  const merchantQuery = useMerchantQuery(selectedMerchantId);

  const merchants = merchantsQuery.data?.items?.length
    ? merchantsQuery.data.items
    : FALLBACK_MERCHANTS;
  const activeMerchant = merchantQuery.data;

  useEffect(() => {
    applyBrandTheme(document.documentElement, activeMerchant?.widget.primary_color ?? null);
    return () => applyBrandTheme(document.documentElement, null);
  }, [activeMerchant?.widget.primary_color]);

  const widgetOrigin =
    typeof window === "undefined" ? "https://demo.example.com" : window.location.origin;
  const widgetSnippet = `<script src="${widgetOrigin}/widget.js" data-merchant="${selectedMerchantId}" async></script>`;

  const handleCopySnippet = async () => {
    try {
      await navigator.clipboard.writeText(widgetSnippet);
      setSnippetCopied(true);
      setTimeout(() => setSnippetCopied(false), 2000);
    } catch {
      setSnippetCopied(false);
    }
  };

  return (
    <Page>
      <header className="mb-8 flex flex-wrap items-center justify-between gap-4 border-b border-line pb-4">
        <div className="flex items-center gap-3">
          <span className="inline-flex size-9 items-center justify-center rounded-lg bg-brand font-display text-base font-bold text-on-brand">
            K
          </span>
          <div>
            <p className="font-display text-base font-semibold text-ink">kassir-agent</p>
            <p className="text-xs text-muted">ИИ-консьерж для продавцов на ЮKassa</p>
          </div>
        </div>

        <nav aria-label="Основная навигация" className="flex flex-wrap items-center gap-2">
          <Link
            to={routes.chat(selectedMerchantId)}
            className="inline-flex min-h-11 items-center rounded-pill px-3.5 text-sm font-medium text-ink hover:bg-surface-muted"
          >
            Чат
          </Link>
          <Link
            to={routes.orders}
            className="inline-flex min-h-11 items-center rounded-pill px-3.5 text-sm font-medium text-ink hover:bg-surface-muted"
          >
            Мои заказы
          </Link>
          <ThemeToggle />
        </nav>
      </header>

      <section aria-labelledby="hero-title" className="grid gap-6 lg:grid-cols-12 lg:items-start">
        <div className="space-y-5 lg:col-span-6">
          <StatusBadge tone="info">Трек 2 · Подключение конфигом за 2 минуты</StatusBadge>

          <h1
            id="hero-title"
            className="font-display text-2xl leading-tight font-semibold text-ink sm:text-3xl"
          >
            Консьерж в чате, который доводит гостя до оплаты и чека
          </h1>

          <p className="text-base leading-relaxed text-secondary">
            Любой продавец на ЮKassa подключает агента YAML-конфигом: без разработки с нуля. Агент
            подбирает услуги по каталогу, проверяет слоты, запрашивает подтверждение перед списанием
            и проводит оплату или возврат через MCP ЮKassa.
          </p>

          <fieldset className="space-y-2 border-0 p-0">
            <legend className="text-xs font-medium tracking-wide text-muted uppercase">
              Выберите демо-продавца
            </legend>
            <div className="flex flex-wrap gap-2">
              {merchants.map((merchant) => {
                const active = merchant.id === selectedMerchantId;
                return (
                  <Button
                    key={merchant.id}
                    size="sm"
                    variant={active ? "primary" : "secondary"}
                    className="min-h-11 px-4"
                    aria-pressed={active}
                    onClick={() => setSelectedMerchantId(merchant.id)}
                  >
                    {merchant.name}
                  </Button>
                );
              })}
            </div>
            {activeMerchant?.description ? (
              <p className="text-xs text-secondary">{activeMerchant.description}</p>
            ) : null}
          </fieldset>

          <div className="flex flex-wrap gap-3 pt-1">
            <Button
              size="lg"
              leading={<ArrowRight aria-hidden="true" className="size-4" />}
              onClick={() => navigate(routes.chat(selectedMerchantId))}
            >
              Открыть полный чат
            </Button>
            <Button size="lg" variant="secondary" onClick={() => navigate(routes.orders)}>
              Мои заказы
            </Button>
          </div>
        </div>

        <div className="lg:col-span-6">
          <AgentChat
            merchantId={selectedMerchantId}
            pageUrl={typeof window === "undefined" ? undefined : window.location.href}
            height="landing"
            className="shadow-card"
            onOpenOrder={() => navigate(routes.orders)}
          />
        </div>
      </section>

      <section aria-labelledby="how-title" className="mt-10 space-y-4">
        <h2 id="how-title" className="font-display text-xl font-semibold text-ink">
          Как продавец подключается без разработки
        </h2>

        <div className="grid gap-4 sm:grid-cols-3">
          <Card className="space-y-2 p-5">
            <Store aria-hidden="true" className="size-5 text-ink" />
            <h3 className="text-base font-semibold text-ink">1. Каталог в YAML</h3>
            <p className="text-sm text-secondary">
              Позиции, расписание, правила отмены и имя переменной токена MCP хранятся в{" "}
              <code className="font-mono text-xs">merchants/{selectedMerchantId}.yaml</code>.
            </p>
          </Card>

          <Card className="space-y-2 p-5">
            <ShieldCheck aria-hidden="true" className="size-5 text-ink" />
            <h3 className="text-base font-semibold text-ink">2. Гейт подтверждения</h3>
            <p className="text-sm text-secondary">
              Суммы считает код, а не модель. Платёж, счёт, сбор долей и возврат идут в MCP только
              после явного «Подтвердить» гостя.
            </p>
          </Card>

          <Card className="space-y-2 p-5">
            <ExternalLink aria-hidden="true" className="size-5 text-ink" />
            <h3 className="text-base font-semibold text-ink">3. Встраивание в сайт</h3>
            <p className="text-sm text-secondary">
              Одна строка подключает изолированный виджет в Shadow DOM с темой продавца и эскалацией
              на живого сотрудника.
            </p>
          </Card>
        </div>
      </section>

      <section aria-labelledby="embed-title" className="mt-8">
        <Card className="space-y-3 p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 id="embed-title" className="text-base font-semibold text-ink">
                Код виджета для сайта продавца
              </h2>
              <p className="text-xs text-muted">
                Тот же виджет уже работает в правом нижнем углу этой страницы.
              </p>
            </div>
            <Button
              size="sm"
              variant="secondary"
              className="min-h-11"
              leading={
                snippetCopied ? (
                  <Check aria-hidden="true" className="size-4" />
                ) : (
                  <Copy aria-hidden="true" className="size-4" />
                )
              }
              onClick={() => void handleCopySnippet()}
            >
              {snippetCopied ? "Скопировано" : "Скопировать строку"}
            </Button>
          </div>
          <pre
            aria-label="HTML-код встраивания виджета"
            className="overflow-x-auto rounded-lg border border-line bg-surface-muted p-3 font-mono text-xs text-ink"
          >
            <code>{widgetSnippet}</code>
          </pre>
        </Card>
      </section>

      <details className="mt-8 rounded-card border border-line bg-surface p-4">
        <summary className="cursor-pointer text-sm font-medium text-ink">
          Инструменты проверки и диагностики (песочница API и палитры)
        </summary>
        <div className="mt-4">
          <DemoActions />
        </div>
      </details>

      <div className="fixed right-0 bottom-0 z-chat">
        <WidgetShell
          merchantId={selectedMerchantId}
          apiBaseUrl={env.apiBaseUrl}
          position="right"
          renderChat={(open: boolean) => (
            <AgentChat
              merchantId={selectedMerchantId}
              pageUrl={typeof window === "undefined" ? undefined : window.location.href}
              pollEnabled={open}
              height="full"
              className="rounded-none border-0 sm:rounded-card sm:border"
              onOpenOrder={() => navigate(routes.orders)}
            />
          )}
        />
      </div>
    </Page>
  );
}
