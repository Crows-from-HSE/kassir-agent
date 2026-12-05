"""Данные чека по 54-ФЗ из позиций заказа и налоговых настроек продавца."""

from __future__ import annotations

from decimal import Decimal

from kassir_agent.merchants import MerchantConfig
from kassir_agent.money import amount, to_decimal


class ReceiptError(ValueError):
    pass


def customer_block(email: str | None, phone: str | None, full_name: str | None = None) -> dict:
    if email:
        customer: dict = {"email": email}
    elif phone:
        digits = "".join(ch for ch in phone if ch.isdigit())
        if digits.startswith("8") and len(digits) == 11:
            digits = "7" + digits[1:]
        customer = {"phone": digits}
    else:
        raise ReceiptError("Для чека нужна почта или телефон покупателя")
    if full_name:
        customer["full_name"] = full_name[:256]
    return customer


def _receipt_item(merchant: MerchantConfig, item: dict, line_amount: Decimal) -> dict:
    vat_code, subject, mode = merchant.receipt.for_product(item["product_id"])
    quantity = int(item.get("quantity") or 1)
    unit = (line_amount / quantity).quantize(Decimal("0.01"))
    if unit * quantity != line_amount:  # цена не делится на копейки — одна позиция на всю сумму
        quantity, unit = 1, line_amount
    return {
        "description": item["title"][:128],
        "amount": amount(unit),
        "vat_code": vat_code,
        "quantity": quantity,
        "measure": "piece",
        "payment_subject": subject,
        "payment_mode": mode,
    }


def receipt_lines(merchant: MerchantConfig, items: list[dict]) -> list[dict]:
    """Позиции чека (они же корзина счёта): цена × количество ровно равно сумме строки."""
    return [_receipt_item(merchant, it, to_decimal(it["amount"])) for it in items]


def build_receipt(merchant: MerchantConfig, items: list[dict], customer: dict) -> dict | None:
    """Чек на всю сумму заказа. Сумма позиций равна сумме платежа."""
    if not merchant.receipt.enabled:
        return None
    return {
        "customer": customer,
        "items": receipt_lines(merchant, items),
        "internet": True,
        "tax_system_code": merchant.receipt.tax_system_code,
    }


def build_refund_receipt(
    merchant: MerchantConfig, items: list[dict], refund_total: Decimal, customer: dict
) -> dict | None:
    """Чек возврата: позиции пропорционально сумме возврата, итог ровно равен сумме возврата."""
    if not merchant.receipt.enabled:
        return None
    order_total = sum((to_decimal(it["amount"]) for it in items), Decimal(0))
    if order_total <= 0 or refund_total <= 0:
        raise ReceiptError("Нечего возвращать")
    if refund_total == order_total:
        return build_receipt(merchant, items, customer)
    parts: list[tuple[dict, Decimal]] = []
    left = refund_total
    for index, it in enumerate(items):
        if index == len(items) - 1:
            share = left
        else:
            share = (to_decimal(it["amount"]) * refund_total / order_total).quantize(Decimal("0.01"))
            left -= share
        if share > 0:
            parts.append((it, share))
    result_items = []
    for it, share in parts:
        line = _receipt_item(merchant, it | {"quantity": 1}, share)
        result_items.append(line)
    return {
        "customer": customer,
        "items": result_items,
        "internet": True,
        "tax_system_code": merchant.receipt.tax_system_code,
    }
