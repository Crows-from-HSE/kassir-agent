"""Деньги — только Decimal и только в коде. Модель сумм не считает."""

from __future__ import annotations

from decimal import ROUND_HALF_UP, Decimal
from typing import Any

KOPECK = Decimal("0.01")


def to_decimal(value: Any) -> Decimal:
    if isinstance(value, dict):
        value = value["value"]
    return Decimal(str(value)).quantize(KOPECK, rounding=ROUND_HALF_UP)


def amount(value: Any, currency: str = "RUB") -> dict[str, str]:
    """Сумма в формате ЮKassa: {"value": "3200.00", "currency": "RUB"}."""
    return {"value": f"{to_decimal(value):.2f}", "currency": currency}


def zero() -> dict[str, str]:
    return amount(0)


def human(value: Any) -> str:
    """3200.00 -> «3 200 ₽», 99.50 -> «99,50 ₽»."""
    d = to_decimal(value)
    whole = int(d)
    frac = int((d - whole) * 100)
    text = f"{whole:,}".replace(",", " ")
    if frac:
        text += f",{frac:02d}"
    return f"{text} ₽"
