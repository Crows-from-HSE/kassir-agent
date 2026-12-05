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

## Как устроено
- `src/kassir_agent/agent/` — цикл LLM, промпт и инструменты модели (только чтение, расчёт и предложения)
- `src/kassir_agent/service.py` — заказы, карточки подтверждения, оплата, бронь, отмена и возврат
- `src/kassir_agent/payments/` — клиент MCP ЮKassa, шлюз платежей, сборка чеков
- `src/kassir_agent/catalog.py` — клиент Catalog API продавца
- `src/kassir_agent/api/` — HTTP API по [docs/api/backend-api.yaml](docs/api/backend-api.yaml)
- `merchants/*.yaml` — конфиг продавца: виджет, налоги для чеков, правила, имя переменной с токеном MCP

Подробнее — [docs/architecture.md](docs/architecture.md).
