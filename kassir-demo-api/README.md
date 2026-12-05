# kassir-demo-api — Catalog API для агента (демо)

Демо-стенд контракта [`docs/api/catalog-api.yaml`](app/contracts/catalog-api.yaml) из репо
`kassir-agent`: API каталога продавца, через который агент (LLM) ищет товары и услуги,
проверяет наличие и время, считает стоимость, ставит резерв и оформляет брони.

FastAPI: живой Swagger на `/docs`, всё состояние в памяти — настоящей оплаты и внешних
систем нет, это апи для демонстрации.

## Продавцы на стенде (вымышленные, для демонстрации)

| `merchant_id` | Кто это | Сайт |
| --- | --- | --- |
| `park-hotel` | Загородный парк-отель — ресторан, спа, прокат, беседки (беседку можно оплатить вскладчину) | — |
| `flower-shop` | Цветочная лавка — букеты с доставкой, подписка | — |
| `mastersam` | Школа ИТ-курсов для детей и взрослых | — |
| `car-wash` | Автомойка «ЧистоБлеск» — мойка, детейлинг, подписка (синтетический клиент для демонстрации конфигураций) | — |

## Ручки (как в контракте)

- `GET /catalog/v1/merchants/{merchant_id}` — профиль продавца *(инструмент агента)*
- `GET /catalog/v1/merchants/{merchant_id}/products` — поиск (`q`, категория, цена, дата → `available_on_date`)
- `GET /catalog/v1/merchants/{merchant_id}/products/{product_id}` — карточка с вариантами, ограничениями, отменой и допродажами
- `GET /catalog/v1/merchants/{merchant_id}/products/{product_id}/slots` — свободное время на день
- `POST /catalog/v1/merchants/{merchant_id}/availability` — проверка корзины с причинами и альтернативами
- `POST /catalog/v1/merchants/{merchant_id}/quotes` — расчёт стоимости (единственный источник сумм)
- `GET /catalog/v1/merchants/{merchant_id}/quotes/{quote_id}` — прочитать расчёт
- `POST /catalog/v1/merchants/{merchant_id}/holds` — резерв на время оплаты
- `DELETE /catalog/v1/merchants/{merchant_id}/holds/{hold_id}` — снять резерв
- `POST /catalog/v1/merchants/{merchant_id}/bookings` — бронь после оплаты (идемпотентно по `order_id`)
- `GET /catalog/v1/merchants/{merchant_id}/bookings/{booking_id}` — бронь
- `GET /catalog/v1/merchants/{merchant_id}/bookings/{booking_id}/cancellation` — условия отмены
- `POST /catalog/v1/merchants/{merchant_id}/bookings/{booking_id}/cancel` — отменить бронь

Служебные: `GET /health`, Swagger `/docs`, OpenAPI `/openapi.json`, оригинальный контракт
`/contracts/catalog-api.yaml`.

## Авторизация

`Authorization: Bearer <сервисный токен>` — на демо подойдёт любой непустой токен,
например `demo-token`.

## Запуск локально

```bash
python3.10+ -m venv .venv
.venv/bin/pip install -r requirements.txt
.venv/bin/uvicorn app.main:app --port 8000
```

Swagger: http://127.0.0.1:8000/docs

Быстрая проверка цикла «расчёт → резерв → бронь → отмена»: `bash scripts/smoke.sh`
(ожидает сервер на порту 8010).

## Особенности демо-данных

- Занятость «других гостей» детерминированная: например, спа `spa-60` сегодня в 14:00
  занят полностью — `checkAvailability` вернёт причину и альтернативы, как в примере контракта.
- Правила отмены применяются по-настоящему: бесплатно за 2 часа (спа), позже — удержание 50%.
- Брони уменьшают свободные места: создали бронь — слоты пересчитались.

## Деплой

На сервере `89.125.192.77` живёт как systemd-сервис `kassir-demo` (uvicorn на порту **8030**,
файлы в `/opt/kassir-demo`):
- Swagger: http://89.125.192.77:8030/docs
- Контракт: http://89.125.192.77:8030/contracts/catalog-api.yaml

Управление: `systemctl status|restart|stop kassir-demo`, логи: `journalctl -u kassir-demo -f`.
Чужие процессы и сервисы сервера не затрагиваются — юнит один, только свой.
- Цена «за человека» (`per_person`) считается по числу гостей: `guests=2` без `quantity` — это двое.
- Алкоголя в каталоге нет: дистанционная продажа алкоголя в РФ запрещена.
