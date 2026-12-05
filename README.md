# kassir-agent

ИИ-консьерж для продавцов на ЮKassa: подбирает услуги в чате, считает заказ по каталогу продавца,
после подтверждения гостя выставляет счёт или платёж с чеком через MCP ЮKassa, сам проверяет оплату,
оформляет бронь, а при отмене делает возврат.

## Запуск

```bash
uv sync
cp .env.example .env   # заполните LLM_API_KEY, CATALOG_*, MCP_TOKEN_*
uv run kassir-agent    # API на http://localhost:8000/api/v1, Swagger — /api/docs
```

Без токена MCP поставьте `PAYMENTS_BACKEND=fake`: ссылка на оплату откроет тестовую страницу, которая отмечает платёж оплаченным.

Проверки, как в CI:

```bash
uv run ruff check . && uv run ruff format --check . && uv run pytest
```

## Что умеет

- Подбор услуг в чате, расчёт по каталогу продавца, карточка подтверждения, счёт или платёж с чеком через MCP ЮKassa
- Сам проверяет оплату, оформляет бронь, при отмене делает возврат с чеком по правилам продавца
- Оплата вскладчину: общая ссылка, каждый платит свою долю, доплата остатка или отмена с возвратами
- Абонемент: первый платёж сохраняет карту, каждое следующее списание — после подтверждения гостя
- «Позвать человека»: уведомление сотруднику, его ответ приходит в тот же чат
- Журнал всех операций ЮKassa для продавца (`/api/v1/staff/...`, токен `STAFF_TOKEN_*`), выгрузка в CSV

## Как устроено

- `src/kassir_agent/agent/` — цикл LLM, промпт и инструменты модели (только чтение, расчёт и предложения)
- `src/kassir_agent/service.py` — заказы, карточки подтверждения, оплата, бронь, отмена, возврат, абонементы, эскалации
- `src/kassir_agent/splits.py` — оплата вскладчину
- `src/kassir_agent/payments/` — клиент MCP ЮKassa, шлюз платежей, сборка чеков
- `src/kassir_agent/catalog.py` — клиент Catalog API продавца
- `src/kassir_agent/api/` — HTTP API по [docs/api/backend-api.yaml](docs/api/backend-api.yaml)
- `merchants/*.yaml` — конфиг продавца: виджет, налоги для чеков, правила, имя переменной с токеном MCP

## Фронтенд

`frontend/` — SPA на Vite + React + TanStack Query (FSD), виджет-консьерж и
кабинет продавца. Требуется [Bun](https://bun.sh).

```bash
cd frontend
bun install
bun run dev          # http://127.0.0.1:5173
bun run ci           # типы, линт, формат, тесты, сборка SPA и виджета
```

Виджет встраивается на сайт продавца одной строкой — без сборки у него:

```html
<script src="https://<ваш-хост>/widget.js" data-merchant="<merchant-id>" async></script>
```

Демо-витрина «как у продавца» — `frontend/public/demo-hotel.html`
(статический HTML, ноль внешних запросов). Кабинет продавца — `/staff/:merchantId`,
вход по `STAFF_TOKEN_*`, токен живёт только в `sessionStorage` вкладки.
Подробности — [frontend/README.md](frontend/README.md).

Подробнее — [docs/architecture.md](docs/architecture.md).
