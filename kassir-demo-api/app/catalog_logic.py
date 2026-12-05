# Логика Catalog API: свободное время, проверка наличия, расчёты, резервы, брони.
# Всё в памяти; занятость = «чужие брони» из seed.BUSY_HOURS + брони, созданные в демо.
from datetime import datetime, timedelta, time
from decimal import Decimal

from app import seed
from app.store import (
    BOOKINGS,
    HOLDS,
    QUOTES,
    ApiError,
    amt,
    gen_id,
    iso,
    now,
    parse_dt,
    plus_minutes,
    MSK,
)


# --- базовые помощники ------------------------------------------------------


def product_price(product: dict, variant: dict | None) -> str:
    return seed.variant_price(product, variant)


def busy_hours(merchant_id: str, product_id: str, variant_id: str | None) -> dict:
    return seed.BUSY_HOURS.get((merchant_id, product_id, variant_id), {})


def bookings_occupancy(merchant_id: str, product_id: str, variant_id: str | None, start: datetime) -> int:
    """Сколько мест занято нашими бронями на это время начала."""
    taken = 0
    for booking in BOOKINGS.values():
        if booking["merchant_id"] != merchant_id or booking["status"] != "confirmed":
            continue
        for line in booking["lines"]:
            if line.get("product_id") != product_id or line.get("variant_id") != variant_id:
                continue
            line_start = line.get("starts_at")
            if line_start and parse_dt(line_start) == start:
                taken += line.get("quantity", 1)
    return taken


def session_starts(product: dict, variant: dict, day: datetime) -> list[datetime]:
    """Начала сеансов для slots/rental на конкретный день, по возрастанию."""
    hours = product.get("constraints", {}).get("available_hours", "10:00-22:00")
    from_s, to_s = hours.split("-")
    h1, m1 = map(int, from_s.split(":"))
    h2, m2 = map(int, to_s.split(":"))
    open_at = day.replace(hour=h1, minute=m1, second=0, microsecond=0)
    close_at = day.replace(hour=h2, minute=m2, second=0, microsecond=0)

    duration = variant.get("duration_minutes") or 60
    step = max(duration, product.get("constraints", {}).get("duration_step_minutes") or 60)
    starts = []
    cur = open_at
    while cur + timedelta(minutes=duration) <= close_at:
        starts.append(cur)
        cur = cur + timedelta(minutes=step)
    return starts


def free_quantity_at(merchant: dict, product: dict, variant: dict | None, start: datetime) -> int:
    """Сколько мест/единиц свободно на начало start."""
    merchant_id = merchant["id"]
    variant_id = variant["id"] if variant else None
    if product["availability_type"] == "slots":
        capacity = (variant or {}).get("capacity", 1)
        taken = busy_hours(merchant_id, product["id"], variant_id).get(start.hour, 0)
        taken += bookings_occupancy(merchant_id, product["id"], variant_id, start)
        return max(0, capacity - taken)
    if product["availability_type"] == "rental":
        units = product.get("units", 1)
        taken = busy_hours(merchant_id, product["id"], variant_id).get(start.hour, 0)
        taken += bookings_occupancy(merchant_id, product["id"], variant_id, start)
        return max(0, units - taken)
    if product["availability_type"] == "stock":
        return product.get("stock_quantity", 0)
    return 99  # on_demand


# --- свободное время --------------------------------------------------------


def get_slots(merchant_id: str, product_id: str, date: str, variant_id: str | None,
              quantity: int = 1, duration_minutes: int | None = None) -> dict:
    merchant = seed.get_merchant(merchant_id)
    product = seed.get_product(merchant_id, product_id)
    if product["availability_type"] not in ("slots", "rental"):
        raise ApiError(422, "not_scheduled",
                       f"У «{product['title']}» нет расписания, проверь наличие через checkAvailability")
    if product["availability_type"] == "rental" and not duration_minutes:
        raise ApiError(400, "validation_error", "Для аренды нужно указать duration_minutes")

    variant = seed.get_variant(product, variant_id)
    if product.get("variants") and variant is None:
        raise ApiError(400, "validation_error", "Укажи вариант: у позиции несколько вариантов")

    day = datetime.strptime(date, "%Y-%m-%d")
    day = day.replace(tzinfo=MSK)
    duration = duration_minutes or (variant or {}).get("duration_minutes") or 60

    slots = []
    for start in session_starts(product, variant or {}, day):
        free = free_quantity_at(merchant, product, variant, start)
        if free >= quantity:
            slots.append({
                "starts_at": iso(start),
                "ends_at": iso(start + timedelta(minutes=duration)),
                "available_quantity": free,
            })
    return {
        "product_id": product["id"],
        "variant_id": variant["id"] if variant else None,
        "date": date,
        "timezone": merchant["timezone"],
        "slots": slots,
    }


# --- проверка наличия -------------------------------------------------------


def check_availability(merchant_id: str, items: list[dict]) -> dict:
    merchant = seed.get_merchant(merchant_id)
    results = []
    for item in items:
        results.append(check_item_availability(merchant, item))
    return {
        "all_available": all(r["available"] for r in results),
        "items": results,
    }


def effective_quantity(product: dict, item: dict) -> int:
    """Для цены «за человека» количество — это число гостей: guests=2 без quantity значит двое."""
    quantity = item.get("quantity") or 1
    if product.get("pricing_model") == "per_person" and item.get("guests"):
        return max(quantity, int(item["guests"]))
    return quantity


def check_item_availability(merchant: dict, item: dict) -> dict:
    product_id = item["product_id"]
    variant_id = item.get("variant_id")
    quantity = item.get("quantity") or 1
    starts_at = item.get("starts_at")
    duration_minutes = item.get("duration_minutes")
    result = {"product_id": product_id, "available": False, "alternatives": []}

    try:
        product = seed.get_product(merchant["id"], product_id)
    except ApiError:
        result["reason_code"] = "product_inactive"
        result["reason"] = f"Позиция {product_id} не найдена"
        return result

    quantity = effective_quantity(product, item)
    if variant_id:
        result["variant_id"] = variant_id

    variant = seed.get_variant(product, variant_id)
    if product.get("variants") and variant is None:
        result["reason_code"] = "variant_required"
        result["reason"] = f"У «{product['title']}» несколько вариантов, укажи variant_id"
        return result

    constraints = product.get("constraints", {})
    if quantity < constraints.get("min_quantity", 1) or quantity > constraints.get("max_quantity", 99):
        result["reason_code"] = "quantity_out_of_range"
        result["reason"] = f"Можно заказать от {constraints.get('min_quantity', 1)} до {constraints.get('max_quantity', 99)}"
        return result

    kind = product["availability_type"]
    if kind in ("slots", "rental"):
        if not starts_at:
            result["reason_code"] = "starts_at_required"
            result["reason"] = "Укажи время начала"
            return result
        start = parse_dt(starts_at)
        result["starts_at"] = iso(start)
        if kind == "rental":
            min_dur = constraints.get("min_duration_minutes", 60)
            max_dur = constraints.get("max_duration_minutes", 480)
            if not duration_minutes or duration_minutes < min_dur or duration_minutes > max_dur:
                result["reason_code"] = "duration_out_of_range"
                result["reason"] = f"Длительность аренды от {min_dur // 60} до {max_dur // 60} часов"
                return result
            result["ends_at"] = iso(start + timedelta(minutes=duration_minutes))
        else:
            result["ends_at"] = iso(start + timedelta(minutes=(variant or {}).get("duration_minutes", 60)))
        if constraints.get("lead_time_minutes") and start < now() + timedelta(minutes=constraints["lead_time_minutes"]):
            result["reason_code"] = "lead_time_too_short"
            result["reason"] = f"Заказать можно минимум за {constraints['lead_time_minutes'] // 60} ч до начала"
            return result
        free = free_quantity_at(merchant, product, variant, start)
        result["available_quantity"] = free
        if free < quantity:
            result["reason_code"] = "slot_unavailable"
            result["reason"] = (
                f"На {start.strftime('%H:%M')} свободных мест нет"
                if kind == "slots" else f"На {start.strftime('%H:%M')} свободных единиц нет"
            )
            result["alternatives"] = build_time_alternatives(merchant, product, variant, start, quantity)
            return result
        result["available"] = True
        return result

    if kind == "stock":
        free = product.get("stock_quantity", 0)
        result["available_quantity"] = free
        if free < quantity:
            result["reason_code"] = "out_of_stock"
            result["reason"] = "Не осталось в нужном количестве"
            return result
        result["available"] = True
        return result

    # on_demand: проверяем часы работы
    if starts_at:
        start = parse_dt(starts_at)
        result["starts_at"] = iso(start)
    else:
        start = now()
    hours = constraints.get("available_hours")
    if hours:
        from_s, to_s = hours.split("-")
        h1, m1 = map(int, from_s.split(":"))
        h2, m2 = map(int, to_s.split(":"))
        t = start.time()
        if not (time(h1, m1) <= t <= time(h2, m2)):
            result["reason_code"] = "outside_working_hours"
            result["reason"] = f"Доступно с {from_s} до {to_s}"
            return result
    result["available_quantity"] = 99
    result["available"] = True
    return result


def build_time_alternatives(merchant: dict, product: dict, variant: dict | None,
                            start: datetime, quantity: int) -> list[dict]:
    """Ближайшие свободные времена на тот же день."""
    alternatives = []
    day = start.replace(hour=0, minute=0, second=0, microsecond=0)
    duration = (variant or {}).get("duration_minutes") or 60
    for candidate in session_starts(product, variant or {}, day):
        if candidate <= start:
            continue
        free = free_quantity_at(merchant, product, variant, candidate)
        if free >= quantity:
            alternatives.append({
                "starts_at": iso(candidate),
                "ends_at": iso(candidate + timedelta(minutes=duration)),
                "available_quantity": free,
            })
        if len(alternatives) >= 2:
            break
    return alternatives


# --- расчёт стоимости -------------------------------------------------------


def create_quote(merchant_id: str, items: list[dict], delivery: dict | None) -> dict:
    merchant = seed.get_merchant(merchant_id)
    availability = check_availability(merchant_id, items)
    if not availability["all_available"]:
        raise ApiError(409, "unavailable", "Часть позиций недоступна", availability)

    lines = []
    total = Decimal("0")
    warnings: list[str] = []
    for item in items:
        product = seed.get_product(merchant_id, item["product_id"])
        variant = seed.get_variant(product, item.get("variant_id"))
        quantity = effective_quantity(product, item)
        unit_price = Decimal(product_price(product, variant))
        duration = item.get("duration_minutes") or (variant or {}).get("duration_minutes")

        if product["pricing_model"] == "per_hour" and duration:
            unit_price = unit_price * Decimal(duration) / Decimal(60)

        line = {
            "product_id": product["id"],
            "title": product["title"],
            "quantity": quantity,
            "pricing_model": product["pricing_model"],
            "unit_price": amt(unit_price),
            "amount": amt(unit_price * quantity),
        }
        if variant:
            line["variant_id"] = variant["id"]
            line["title"] = f"{product['title']}, {variant['title']}"
        if duration:
            line["duration_minutes"] = duration
        if item.get("starts_at"):
            start = parse_dt(item["starts_at"])
            line["starts_at"] = iso(start)
            line["ends_at"] = iso(start + timedelta(minutes=duration or 60))
        if product.get("recurring"):
            warnings.append(product["recurring"]["description"])
        lines.append(line)
        total += Decimal(line["amount"]["value"])

    quote_id = gen_id("qt")
    quote = {
        "id": quote_id,
        "merchant_id": merchant_id,
        "status": "active",
        "lines": lines,
        "total": amt(total),
        "warnings": warnings,
        "created_at": iso(now()),
        "valid_until": iso(plus_minutes(30)),
        "items": items,  # исходная корзина — нужна для резерва и брони
        "delivery": delivery or None,
    }
    QUOTES[quote_id] = quote
    return quote


def get_quote(merchant_id: str, quote_id: str) -> dict:
    quote = QUOTES.get(quote_id)
    if not quote or quote["merchant_id"] != merchant_id:
        raise ApiError(404, "not_found", "Расчёт не найден")
    return quote


def quote_public(quote: dict) -> dict:
    view = {k: quote[k] for k in ("id", "merchant_id", "status", "lines", "total", "warnings",
                                  "created_at", "valid_until")}
    if quote.get("delivery"):
        view["delivery"] = quote["delivery"]
    return view


# --- резервы и брони --------------------------------------------------------


def create_hold(merchant_id: str, quote_id: str, ttl_minutes: int = 15) -> dict:
    quote = get_quote(merchant_id, quote_id)
    if quote["status"] == "expired" or parse_dt(quote["valid_until"]) < now():
        raise ApiError(410, "quote_expired", "Расчёт устарел, пересчитай стоимость")
    if quote["status"] == "used":
        raise ApiError(409, "hold_not_active", "По этому расчёту уже создан резерв")
    quote["status"] = "used"
    hold_id = gen_id("hld")
    hold = {
        "id": hold_id,
        "quote_id": quote_id,
        "merchant_id": merchant_id,
        "status": "active",
        "created_at": iso(now()),
        "expires_at": iso(plus_minutes(ttl_minutes)),
    }
    HOLDS[hold_id] = hold
    return hold


def release_hold(merchant_id: str, hold_id: str) -> None:
    hold = HOLDS.get(hold_id)
    if not hold or hold["merchant_id"] != merchant_id:
        raise ApiError(404, "not_found", "Резерв не найден")
    hold["status"] = "released"


def create_booking(merchant_id: str, hold_id: str, order_id: str, payment_id: str,
                   guest: dict, comment: str | None) -> dict:
    seed.get_merchant(merchant_id)
    # идемпотентность по заказу
    for booking in BOOKINGS.values():
        if booking["order_id"] == order_id and booking["merchant_id"] == merchant_id:
            return booking
    hold = HOLDS.get(hold_id)
    if not hold or hold["merchant_id"] != merchant_id:
        raise ApiError(404, "not_found", "Резерв не найден")
    if hold["status"] != "active" or parse_dt(hold["expires_at"]) < now():
        raise ApiError(409, "hold_not_active", "Резерв истёк или уже использован")
    quote = get_quote(merchant_id, hold["quote_id"])
    hold["status"] = "converted"

    booking_id = gen_id("bkg")
    booking = {
        "id": booking_id,
        "merchant_id": merchant_id,
        "status": "confirmed",
        "order_id": order_id,
        "payment_id": payment_id,
        "lines": quote["lines"],
        "total": quote["total"],
        "guest": guest,
        "comment": comment,
        "created_at": iso(now()),
        "starts_at": next((l.get("starts_at") for l in quote["lines"] if l.get("starts_at")), None),
    }
    if quote.get("delivery"):
        booking["delivery"] = quote["delivery"]
    BOOKINGS[booking_id] = booking
    return booking


def booking_public(booking: dict) -> dict:
    view = {
        "id": booking["id"],
        "status": booking["status"],
        "order_id": booking["order_id"],
        "lines": booking["lines"],
        "total": booking["total"],
        "guest": booking["guest"],
        "created_at": booking["created_at"],
    }
    for key in ("delivery", "comment", "canceled_at", "refund_amount"):
        if booking.get(key):
            view[key] = booking[key]
    return view


def get_booking(merchant_id: str, booking_id: str) -> dict:
    booking = BOOKINGS.get(booking_id)
    if not booking or booking["merchant_id"] != merchant_id:
        raise ApiError(404, "not_found", "Бронь не найдена")
    return booking


def _refund_split(booking: dict) -> tuple[dict, dict, datetime | None]:
    """Сколько вернём и сколько удержим по правилам отмены."""
    start = None
    if booking.get("starts_at"):
        start = parse_dt(booking["starts_at"])
    elif booking["lines"] and booking["lines"][0].get("starts_at"):
        start = parse_dt(booking["lines"][0]["starts_at"])
    free_minutes = 120
    fee_percent = 50
    # правила берём из первой позиции каталога
    for line in booking["lines"]:
        try:
            product = seed.get_product(booking["merchant_id"], line["product_id"])
            rule = product.get("cancellation") or {}
            if rule.get("free_until_minutes_before") is not None:
                free_minutes = rule["free_until_minutes_before"]
            if rule.get("fee_percent_after") is not None:
                fee_percent = rule["fee_percent_after"]
            break
        except ApiError:
            continue

    total = Decimal(booking["total"]["value"])
    if start is None or now() + timedelta(minutes=free_minutes) >= start:
        fee = Decimal("0")
    else:
        fee = (total * Decimal(fee_percent) / Decimal(100)).quantize(Decimal("0.01"))
    refund = total - fee
    free_until = start - timedelta(minutes=free_minutes) if start else None
    return amt(refund), amt(fee), free_until


def cancellation_terms(merchant_id: str, booking_id: str) -> dict:
    booking = get_booking(merchant_id, booking_id)
    if booking["status"] != "confirmed":
        return {
            "booking_id": booking_id,
            "cancellable": False,
            "refund_amount": amt("0"),
            "fee_amount": amt("0"),
            "explanation": "Бронь уже не действует",
        }
    refund, fee, free_until = _refund_split(booking)
    explanation = "Вернём всю сумму." if Decimal(fee["value"]) == 0 else f"Удержим {fee['value']} ₽ по правилам отмены."
    terms = {
        "booking_id": booking_id,
        "cancellable": True,
        "refund_amount": refund,
        "fee_amount": fee,
        "explanation": explanation,
    }
    if free_until:
        terms["free_cancellation_until"] = iso(free_until)
    return terms


def cancel_booking(merchant_id: str, booking_id: str, reason: str | None) -> dict:
    booking = get_booking(merchant_id, booking_id)
    if booking["status"] == "canceled":
        return booking
    if booking["status"] != "confirmed":
        raise ApiError(409, "not_cancellable", "Эту бронь уже нельзя отменить")
    refund, _fee, _free_until = _refund_split(booking)
    booking["status"] = "canceled"
    booking["canceled_at"] = iso(now())
    booking["refund_amount"] = refund
    if reason:
        booking["cancel_reason"] = reason
    return booking
