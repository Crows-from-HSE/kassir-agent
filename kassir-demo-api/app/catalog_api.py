# Catalog API (/catalog/v1) — ручки в точности по docs/api/catalog-api.yaml из репо kassir-agent.
# Это API, через которое агент видит каталог продавца: поиск, карточки, наличие, расчёт,
# резерв и брони. Демо-версия: всё в памяти, никаких внешних систем.
from datetime import datetime
from decimal import Decimal
from typing import Any, Literal, Optional

from fastapi import APIRouter, Depends, Query
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, Field

from app import catalog_logic, seed
from app.store import ApiError

router = APIRouter(prefix="/catalog/v1")

# Схема авторизации: чтобы в /docs была кнопка Authorize и поле под токен.
security = HTTPBearer(
    auto_error=False,
    scheme_name="serviceToken",
    description="Сервисный токен. На демо подойдёт любой непустой — например demo-token",
    bearerFormat="JWT",
)


# --- авторизация: сервисный токен -------------------------------------------


def require_service_token(
    credentials: HTTPAuthorizationCredentials | None = Depends(security),
) -> None:
    if credentials is None or not credentials.credentials.strip():
        raise ApiError(401, "unauthorized", "Нужен сервисный токен")


# --- модели запроса ---------------------------------------------------------


class CartItem(BaseModel):
    product_id: str
    variant_id: Optional[str] = None
    quantity: int = Field(default=1, ge=1)
    starts_at: Optional[datetime] = None
    duration_minutes: Optional[int] = Field(default=None, ge=15)
    guests: Optional[int] = Field(default=None, ge=1)


class Delivery(BaseModel):
    room: Optional[str] = None
    deliver_at: Optional[datetime] = None
    address: Optional[str] = None


class AvailabilityRequest(BaseModel):
    items: list[CartItem] = Field(min_length=1, max_length=20)


class QuoteRequest(BaseModel):
    items: list[CartItem] = Field(min_length=1, max_length=20)
    delivery: Optional[Delivery] = None


class CreateHoldRequest(BaseModel):
    quote_id: str
    ttl_minutes: int = Field(default=15, ge=5, le=60)


class Guest(BaseModel):
    name: str
    phone: Optional[str] = None
    room: Optional[str] = None


class CreateBookingRequest(BaseModel):
    hold_id: str
    order_id: str
    payment_id: str
    guest: Guest
    comment: Optional[str] = None


class CancelBookingRequest(BaseModel):
    reason: Optional[str] = None


# --- helpers ----------------------------------------------------------------


def request_items(items: list[CartItem]) -> list[dict]:
    return [item.model_dump(exclude_none=True) for item in items]


def delivery_dict(delivery: Delivery | None) -> dict | None:
    if not delivery:
        return None
    data = delivery.model_dump(exclude_none=True)
    return data or None


# --- Продавец ---------------------------------------------------------------


@router.get(
    "/merchants/{merchant_id}",
    operation_id="getMerchantProfile",
    summary="Профиль продавца (инструмент агента)",
    description="Профиль продавца: чем занимается, часы работы, правила, политика отмены и категории каталога. Вызвать в начале диалога.",
    tags=["Продавец"],
)
def get_merchant_profile(merchant_id: str, _token: None = Depends(require_service_token)) -> dict:
    return seed.merchant_profile(seed.get_merchant(merchant_id))


# --- Товары и услуги --------------------------------------------------------


@router.get(
    "/merchants/{merchant_id}/products",
    operation_id="searchProducts",
    summary="Найти товары и услуги (инструмент агента)",
    description="Ищет позиции по запросу своими словами, категории, типу наличия, цене и числу гостей. Возвращает краткие карточки, самые подходящие первыми.",
    tags=["Товары и услуги"],
)
def search_products(
    merchant_id: str,
    _token: None = Depends(require_service_token),
    q: Optional[str] = Query(default=None, max_length=200, description="Запрос гостя своими словами"),
    category_id: Optional[str] = Query(default=None, description="Категория из профиля продавца"),
    availability_type: Optional[Literal["stock", "slots", "rental", "on_demand"]] = Query(default=None),
    max_price: Optional[float] = Query(default=None, ge=0, description="Максимальная цена за единицу, ₽"),
    guests: Optional[int] = Query(default=None, ge=1, description="Сколько человек"),
    date: Optional[str] = Query(default=None, description="День, формат YYYY-MM-DD — включает available_on_date"),
    split_allowed: Optional[bool] = Query(default=None),
    limit: int = Query(default=10, ge=1, le=20),
    cursor: Optional[str] = Query(default=None, description="Смещение из next_cursor"),
) -> dict:
    merchant = seed.get_merchant(merchant_id)
    if date:
        datetime.strptime(date, "%Y-%m-%d")

    offset = int(cursor) if cursor else 0
    query = (q or "").strip().lower()

    items = []
    for product in merchant["products"]:
        if category_id and product["category_id"] != category_id:
            continue
        if availability_type and product["availability_type"] != availability_type:
            continue
        if split_allowed is not None and bool(product.get("split_allowed", False)) != split_allowed:
            continue
        price = Decimal(seed.variant_price(product, None))
        if max_price is not None and price > Decimal(str(max_price)):
            continue
        if guests is not None:
            capacities = [v.get("capacity") for v in product.get("variants", []) if v.get("capacity")]
            if capacities and all(cap < guests for cap in capacities):
                continue
        if query:
            haystack = " ".join(
                [product["title"], product.get("short_description", ""), product.get("description", "")]
                + product.get("tags", [])
            ).lower()
            if not any(word in haystack for word in query.split()):
                continue
        items.append(product)

    page = items[offset:offset + limit]
    next_cursor = str(offset + limit) if offset + limit < len(items) else None

    summaries = []
    for product in page:
        summary = product_summary(product)
        if date:
            summary["available_on_date"] = product_available_on_date(merchant, product, date)
        summaries.append(summary)
    return {"items": summaries, "next_cursor": next_cursor}


def product_summary(product: dict) -> dict:
    summary = {
        "id": product["id"],
        "title": product["title"],
        "short_description": product.get("short_description", ""),
        "category_id": product["category_id"],
        "availability_type": product["availability_type"],
        "price_from": {"value": seed.variant_price(product, None), "currency": "RUB"},
        "pricing_model": product["pricing_model"],
        "tags": product.get("tags", []),
        "split_allowed": bool(product.get("split_allowed", False)),
    }
    return summary


def product_available_on_date(merchant: dict, product: dict, date: str) -> bool:
    """Есть ли позиция в этот день хоть в каком-то количестве, в любом из вариантов."""
    kind = product["availability_type"]
    variants = product.get("variants") or [None]
    try:
        if kind in ("slots", "rental"):
            for variant in variants:
                try:
                    slots = catalog_logic.get_slots(
                        merchant["id"], product["id"], date,
                        variant["id"] if variant else None,
                        quantity=1,
                        duration_minutes=60 if kind == "rental" else None,
                    )
                except ApiError:
                    continue
                if slots["slots"]:
                    return True
            return False
        if kind == "stock":
            return product.get("stock_quantity", 0) > 0
        return True  # on_demand
    except ApiError:
        return False


@router.get(
    "/merchants/{merchant_id}/products/{product_id}",
    operation_id="getProduct",
    summary="Карточка товара или услуги (инструмент агента)",
    description="Полная карточка: описание, варианты с ценами, ограничения, условия отмены и допродажи.",
    tags=["Товары и услуги"],
)
def get_product(merchant_id: str, product_id: str, _token: None = Depends(require_service_token)) -> dict:
    product = seed.get_product(merchant_id, product_id)
    return product_card(product)


def product_card(product: dict) -> dict:
    variants = []
    for variant in product.get("variants", []):
        entry = {
            "id": variant["id"],
            "title": variant["title"],
            "price": {"value": variant["price"], "currency": "RUB"},
        }
        if variant.get("duration_minutes"):
            entry["duration_minutes"] = variant["duration_minutes"]
        if variant.get("capacity"):
            entry["capacity"] = variant["capacity"]
        variants.append(entry)

    card = {
        "id": product["id"],
        "title": product["title"],
        "description": product.get("description", product.get("short_description", "")),
        "category_id": product["category_id"],
        "availability_type": product["availability_type"],
        "pricing_model": product["pricing_model"],
        "price_from": {"value": seed.variant_price(product, None), "currency": "RUB"},
        "variants": variants,
        "constraints": product.get("constraints", {}),
        "tags": product.get("tags", []),
        "split_allowed": bool(product.get("split_allowed", False)),
        "upsell": [],
    }
    if product.get("images"):
        card["images"] = product["images"]
    if product.get("cancellation"):
        rule = product["cancellation"]
        card["cancellation"] = {
            "free_until_minutes_before": rule.get("free_until_minutes_before"),
            "fee_percent_after": rule.get("fee_percent_after"),
            "description": rule.get("description"),
        }
    if product.get("attributes"):
        card["attributes"] = product["attributes"]
    for item in product.get("upsell", []):
        card["upsell"].append({
            "product_id": item["product_id"],
            "title": item["title"],
            "price_from": {"value": item["price_from"], "currency": "RUB"},
            "reason": item["reason"],
        })
    return card


# --- Наличие ----------------------------------------------------------------


@router.get(
    "/merchants/{merchant_id}/products/{product_id}/slots",
    operation_id="getSlots",
    summary="Свободное время на день (инструмент агента)",
    description="Свободное время на день для slots и rental. Для stock и on_demand вернёт 422 not_scheduled.",
    tags=["Наличие"],
)
def get_slots(
    merchant_id: str,
    product_id: str,
    date: str = Query(description="День в часовом поясе продавца, YYYY-MM-DD"),
    _token: None = Depends(require_service_token),
    variant_id: Optional[str] = Query(default=None, description="Вариант, если их несколько"),
    quantity: int = Query(default=1, ge=1, description="Сколько мест или единиц нужно"),
    duration_minutes: Optional[int] = Query(default=None, ge=15, description="Для rental — длительность в минутах"),
) -> dict:
    datetime.strptime(date, "%Y-%m-%d")
    return catalog_logic.get_slots(merchant_id, product_id, date, variant_id, quantity, duration_minutes)


@router.post(
    "/merchants/{merchant_id}/availability",
    operation_id="checkAvailability",
    summary="Проверить наличие (инструмент агента)",
    description="Проверяет корзину: остатки, расписание, вместимость и ограничения. Ничего не резервирует. Для недоступных позиций возвращает причину и альтернативы.",
    tags=["Наличие"],
)
def check_availability(
    merchant_id: str,
    body: AvailabilityRequest,
    _token: None = Depends(require_service_token),
) -> dict:
    seed.get_merchant(merchant_id)
    return catalog_logic.check_availability(merchant_id, request_items(body.items))


# --- Расчёт стоимости -------------------------------------------------------


@router.post(
    "/merchants/{merchant_id}/quotes",
    operation_id="createQuote",
    summary="Рассчитать стоимость (инструмент агента)",
    description="Считает точную стоимость корзины по ценам продавца и заново проверяет наличие. Единственный источник сумм для карточки подтверждения. Если что-то недоступно — 409 с причинами и альтернативами.",
    tags=["Расчёт стоимости"],
    status_code=201,
)
def create_quote(
    merchant_id: str,
    body: QuoteRequest,
    _token: None = Depends(require_service_token),
) -> dict:
    quote = catalog_logic.create_quote(merchant_id, request_items(body.items), delivery_dict(body.delivery))
    return catalog_logic.quote_public(quote)


@router.get(
    "/merchants/{merchant_id}/quotes/{quote_id}",
    operation_id="getQuote",
    summary="Получить расчёт (только бэкенд)",
    description="Читает расчёт, чтобы построить карточку подтверждения для гостя.",
    tags=["Расчёт стоимости"],
)
def get_quote(merchant_id: str, quote_id: str, _token: None = Depends(require_service_token)) -> dict:
    return catalog_logic.quote_public(catalog_logic.get_quote(merchant_id, quote_id))


# --- Резервы и брони --------------------------------------------------------


@router.post(
    "/merchants/{merchant_id}/holds",
    operation_id="createHold",
    summary="Зарезервировать на время оплаты (только бэкенд)",
    description="Удерживает всё из расчёта, пока гость платит. Резерв снимается сам в expires_at. Просроченный расчёт — 410.",
    tags=["Резервы и брони"],
    status_code=201,
)
def create_hold(
    merchant_id: str,
    body: CreateHoldRequest,
    _token: None = Depends(require_service_token),
) -> dict:
    seed.get_merchant(merchant_id)
    hold = catalog_logic.create_hold(merchant_id, body.quote_id, body.ttl_minutes)
    return {
        "id": hold["id"],
        "quote_id": hold["quote_id"],
        "status": hold["status"],
        "created_at": hold["created_at"],
        "expires_at": hold["expires_at"],
    }


@router.delete(
    "/merchants/{merchant_id}/holds/{hold_id}",
    operation_id="releaseHold",
    summary="Снять резерв (только бэкенд)",
    description="Досрочно освобождает резерв. Повторный вызов безопасен.",
    tags=["Резервы и брони"],
    status_code=204,
)
def release_hold(merchant_id: str, hold_id: str, _token: None = Depends(require_service_token)) -> None:
    catalog_logic.release_hold(merchant_id, hold_id)


@router.post(
    "/merchants/{merchant_id}/bookings",
    operation_id="createBooking",
    summary="Оформить бронь после оплаты (только бэкенд)",
    description="Превращает резерв в бронь, когда платёж перешёл в succeeded. Идемпотентно по order_id: повторный вызов вернёт ту же бронь.",
    tags=["Резервы и брони"],
    status_code=201,
)
def create_booking(
    merchant_id: str,
    body: CreateBookingRequest,
    _token: None = Depends(require_service_token),
) -> dict:
    seed.get_merchant(merchant_id)
    booking = catalog_logic.create_booking(
        merchant_id,
        body.hold_id,
        body.order_id,
        body.payment_id,
        body.guest.model_dump(exclude_none=True),
        body.comment,
    )
    return catalog_logic.booking_public(booking)


@router.get(
    "/merchants/{merchant_id}/bookings/{booking_id}",
    operation_id="getBooking",
    summary="Бронь (инструмент агента)",
    description="Что и на какое время забронировано. Использовать, когда гость спрашивает о своей брони.",
    tags=["Резервы и брони"],
)
def get_booking(merchant_id: str, booking_id: str, _token: None = Depends(require_service_token)) -> dict:
    return catalog_logic.booking_public(catalog_logic.get_booking(merchant_id, booking_id))


@router.get(
    "/merchants/{merchant_id}/bookings/{booking_id}/cancellation",
    operation_id="getCancellationTerms",
    summary="Условия отмены брони (инструмент агента)",
    description="Можно ли отменить бронь сейчас, сколько вернём гостю и сколько удержим по правилам продавца. Показать гостю перед отменой.",
    tags=["Резервы и брони"],
)
def get_cancellation_terms(merchant_id: str, booking_id: str, _token: None = Depends(require_service_token)) -> dict:
    return catalog_logic.cancellation_terms(merchant_id, booking_id)


@router.post(
    "/merchants/{merchant_id}/bookings/{booking_id}/cancel",
    operation_id="cancelBooking",
    summary="Отменить бронь (только бэкенд)",
    description="Отменяет бронь и освобождает место. Повторный вызов вернёт уже отменённую бронь. Нельзя отменить — 409 not_cancellable.",
    tags=["Резервы и брони"],
)
def cancel_booking(
    merchant_id: str,
    booking_id: str,
    body: CancelBookingRequest | None = None,
    _token: None = Depends(require_service_token),
) -> dict:
    reason = body.reason if body else None
    booking = catalog_logic.cancel_booking(merchant_id, booking_id, reason)
    return catalog_logic.booking_public(booking)
