# kassir-agent · frontend

Тонкий клиент контракта [`../docs/api/backend-api.yaml`](../docs/api/backend-api.yaml).
Архитектура и правила — в [`ARCHITECTURE.md`](ARCHITECTURE.md), палитра и токены — в [`DESIGN.md`](DESIGN.md).

## Стек

| Часть              | Выбор                                                           |
| ------------------ | --------------------------------------------------------------- |
| Runtime, PM, тесты | **Bun 1.4** (`bun install`, `bun test`, `bun fmt`, `bun check`) |
| Сборка             | **Vite 8** (SPA + отдельный IIFE-билд `dist/widget.js`)         |
| UI                 | **React 19**, TypeScript strict                                 |
| Роутинг            | **React Router** (declarative)                                  |
| Данные             | **TanStack Query 5**                                            |
| API                | **openapi-typescript** + **openapi-fetch** (типы из контракта)  |
| Стили              | **Tailwind 4** поверх семантических токенов                     |
| Линт               | **oxlint** (`--deny-warnings`) + FSD + токены + `bun fmt`       |

## Запуск всего стека локально (бэкенд + каталог + фронт)

1. В корне `kassir-agent` заполните `.env` (по шаблону `.env.example`):
   - `LLM_API_KEY` — ключ OpenAI-совместимого провайдера;
   - `CATALOG_BASE_URL=http://127.0.0.1:8030/catalog/v1`, `CATALOG_SERVICE_TOKEN=demo-token`;
   - `PAYMENTS_BACKEND=mcp` (или `fake` для отладки без ЮKassa) и `MCP_TOKEN_*`.

2. **Терминал 1 — стенд Catalog API (`:8030`):**

```powershell
cd kassir-demo-api
uv run --no-project --with "fastapi>=0.115,<0.130" --with "uvicorn>=0.29" --with tzdata uvicorn app.main:app --port 8030
```

3. **Терминал 2 — Бэкенд `kassir-agent` (`:8000`):**

```powershell
uv sync
uv run --with tzdata kassir-agent    # Swagger: http://127.0.0.1:8000/api/docs
```

_(На Linux/macOS `--with tzdata` не обязателен; на Windows он нужен для `ZoneInfo("Europe/Moscow")`. Для тестов бэкенда на Windows: `uv run --with tzdata pytest -q`.)_

4. **Терминал 3 — Фронтенд (`:5173`):**

```powershell
cd frontend
bun install
cp .env.example .env   # VITE_API_PROXY_TARGET=http://127.0.0.1:8000
bun run dev            # http://127.0.0.1:5173
```

### Работа только по контракту (без Python-бэкенда)

```powershell
# терминал 1: Prism-мок по ../docs/api/backend-api.yaml
bun run mock

# терминал 2: укажите VITE_API_PROXY_TARGET=http://127.0.0.1:4010 в frontend/.env
bun run dev
```

## Демо-сайт продавца (виджет одной строкой)

Статическая страница-витрина без React и сборки: `public/demo-hotel.html`.
В dev — `http://127.0.0.1:5173/demo-hotel.html`, в проде — `dist/demo-hotel.html`
рядом с `dist/widget.js`.

Подключение консьержа — ровно одна строка, никакого бандлера у продавца:

```html
<script src="/widget.js" data-merchant="park-hotel" async></script>
```

В сборке виджета шрифт инлайнится в CSS как data-URI, поэтому на сайте
продавца виджет не делает ни одного запроса за пределы своего origin.

Дополнительно поддерживаются `data-api` (база API, если она на другом домене) и
`data-position="left|right"`. Виджет монтируется в Shadow DOM, поэтому CSS сайта
продавца не протекает внутрь (и наоборот).

## Кабинет продавца (`/staff/:merchantId`)

Закрыт токеном сотрудника (`STAFF_TOKEN_*` в окружении бэкенда). Токен вводится
на странице и живёт **только в `sessionStorage`** этой вкладки — в `localStorage`
он не попадает, с публичных экранов ссылок на кабинет нет, плюс ставится
`noindex,nofollow`.

Разделы: эскалации (переписка + ответ гостю + закрытие), журнал вызовов MCP
(с выгрузкой CSV) и абонементы гостей с кнопкой «Предложить продление».

- Список эскалаций обновляется раз в 10 с, открытая переписка — раз в 5 с,
  чтобы ответ гостя появился без перезагрузки.
- CSV выгружается как есть с сервера (CRLF, без пересборки на клиенте) плюс
  BOM, иначе Excel на Windows показывает кириллицу «кракозябрами».
- Весь путь проверен на живом бэкенде: гость → «Позвать человека» →
  сотрудник видит обращение → отвечает → ответ приходит в чат гостя,
  журнал отдаёт CSV с заголовком, закрытие убирает эскалацию из открытых.

## Шрифты и лицензии

Чужих бренд-ассетов и проприетарных шрифтов в репозитории нет: типографика —
**Inter (SIL OFL 1.1)**, файлы и текст лицензии лежат в `src/shared/ui/fonts/`,
подключение — `src/shared/ui/styles/fonts.css` (локально, без CDN), палитра —
собственная (`tokens.css`). Новый шрифт допускается только с файлом лицензии
рядом и локальным источником — это проверяет
`tests/architecture/check-branding.test.ts`.

## Проверки и ревью фронтенда

Перед открытием PR обязательно прогнать:

```powershell
bun run ci
```

Скрипт последовательно проверяет:

1. `bun run check` — строгий TypeScript по всему `src/` и `tests/`.
2. `bun run lint` — `oxlint --deny-warnings` + `lint:arch` (границы FSD, запрет кросс-импортов и глубоких импортов) + `lint:tokens` (запрет HEX/RGB/HSL вне `src/shared/ui/styles/tokens.css`).
3. `bun run fmt:check` — форматирование `bun fmt`.
4. `bun run test` — unit, component, widget smoke и `test:a11y` (WCAG 2.0 AA контраст в light/dark и `::selection`).
5. `bun run build:all` — сборка SPA (`dist/`) и встраиваемого виджета (`dist/widget.js`).

### Визуальный и продуктовый чеклист для ручного ревью

- Десктоп (`1440px`) и мобильный (`390px`) без горизонтального скролла.
- Светлая и тёмная темы переключаются мгновенно (`data-theme`), все статусы и кнопки читаемы.
- На `/` работают переключение демо-продавца (`park-hotel`, `flower-shop`, `mastersam`), встроенный чат и виджет в углу (Shadow DOM).
- Проходят экраны `/chat/:merchantId`, `/orders`, `/s/:publicToken` (без авторизации гостя) и `/payment/return`.

## Команды

| Команда                | Назначение                                               |
| ---------------------- | -------------------------------------------------------- |
| `bun run gen:api`      | Перегенерировать `src/shared/api/schema.d.ts` из OpenAPI |
| `bun run build`        | Сборка SPA в `dist/`                                     |
| `bun run build:widget` | Сборка IIFE-виджета `dist/widget.js`                     |
| `bun run test:a11y`    | Проверка контраста WCAG 2.0 AA и выделения текста        |
| `bun run lint:arch`    | Проверка границ FSD                                      |
| `bun run lint:tokens`  | Проверка запрета сырых цветов вне `tokens.css`           |
