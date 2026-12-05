# Общее состояние и помощники для демо Catalog API.
# Всё в памяти: расчёты, резервы и брони живут до перезапуска процесса.
import random
import string
import uuid
from datetime import datetime, timedelta, timezone
from decimal import Decimal

MSK = timezone(timedelta(hours=3))

QUOTES: dict[str, dict] = {}   # quote_id -> расчёт стоимости
HOLDS: dict[str, dict] = {}    # hold_id -> резерв
BOOKINGS: dict[str, dict] = {} # booking_id -> бронь


# --- время ------------------------------------------------------------------


def now() -> datetime:
    return datetime.now(MSK)


def iso(dt: datetime) -> str:
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=MSK)
    return dt.astimezone(MSK).isoformat()


def plus_minutes(minutes: int) -> datetime:
    return now() + timedelta(minutes=minutes)


def parse_dt(value: str | datetime) -> datetime:
    """Строку или datetime приводим к tz-aware (МСК, если наивное)."""
    if isinstance(value, datetime):
        dt = value
    else:
        dt = datetime.fromisoformat(value)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=MSK)
    return dt


# --- деньги: суммы как в API ЮKassa -----------------------------------------


def money(x) -> str:
    return str(Decimal(str(x)).quantize(Decimal("0.01")))


def amt(value) -> dict:
    return {"value": money(value), "currency": "RUB"}


# --- идентификаторы ---------------------------------------------------------


def gen_id(prefix: str, size: int = 6) -> str:
    alphabet = string.ascii_letters + string.digits
    return f"{prefix}_" + "".join(random.choices(alphabet, k=size))


def gen_payment_id() -> str:
    return str(uuid.uuid4())


# --- ошибки (формат контракта: {"code", "message"}) -------------------------


class ApiError(Exception):
    def __init__(self, status: int, code: str, message: str, extra: dict | None = None):
        self.status = status
        self.code = code
        self.message = message
        self.extra = extra or {}
        super().__init__(message)
