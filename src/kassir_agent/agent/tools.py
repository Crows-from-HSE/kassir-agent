"""Инструменты модели. Только чтение, расчёт и предложения — деньги двигает бэкенд после подтверждения.

Модели намеренно не даны: резерв, бронь, отмена брони, любые вызовы MCP ЮKassa и списки чужих платежей.
"""

from __future__ import annotations

import logging
import re
from dataclasses import dataclass, field
from datetime import timedelta
from typing import Any

from kassir_agent.catalog import CatalogClient, CatalogError
from kassir_agent.errors import ApiError
from kassir_agent.ids import iso, now, parse_dt
from kassir_agent.merchants import MerchantConfig
from kassir_agent.money import amount
from kassir_agent.payments.gateway import PaymentProviderError
from kassir_agent.service import Concierge, ToolUserError

log = logging.getLogger(__name__)

_CART_ITEM = {
    "type": "object",
    "properties": {
        "product_id": {"type": "string"},
        "variant_id": {"type": "string", "description": "Обязателен, если у товара несколько вариантов"},
        "quantity": {
            "type": "integer",
            "minimum": 1,
            "description": "Сколько штук; для цены «за человека» (per_person) — сколько человек",
        },
        "starts_at": {"type": "string", "description": "Начало, ISO 8601 с поясом. Для слотов и аренды"},
        "duration_minutes": {"type": "integer", "minimum": 15, "description": "Для аренды"},
        "guests": {"type": "integer", "minimum": 1},
    },
    "required": ["product_id"],
}


def _fn(name: str, description: str, properties: dict, required: list[str] | None = None) -> dict:
    return {
        "type": "function",
        "function": {
            "name": name,
            "description": description,
            "parameters": {"type": "object", "properties": properties, "required": required or []},
        },
    }


TOOLS: list[dict] = [
    _fn(
        "search_products",
        "Поиск товаров и услуг продавца. Возвращает id, цену «от», тип доступности.",
        {
            "q": {"type": "string", "description": "Запрос гостя своими словами"},
            "category_id": {"type": "string"},
            "max_price": {"type": "number", "description": "Максимальная цена за единицу, ₽"},
            "guests": {"type": "integer", "minimum": 1},
            "date": {"type": "string", "description": "YYYY-MM-DD, чтобы учесть доступность в этот день"},
            "limit": {"type": "integer", "minimum": 1, "maximum": 20},
        },
    ),
    _fn(
        "get_product",
        "Подробности товара: варианты (variant_id), ограничения, допродажи, условия отмены.",
        {"product_id": {"type": "string"}},
        ["product_id"],
    ),
    _fn(
        "get_slots",
        "Свободное время услуги на дату.",
        {
            "product_id": {"type": "string"},
            "date": {"type": "string", "description": "YYYY-MM-DD"},
            "variant_id": {"type": "string"},
            "quantity": {"type": "integer", "minimum": 1},
            "duration_minutes": {"type": "integer", "minimum": 15},
        },
        ["product_id", "date"],
    ),
    _fn(
        "check_availability",
        "Проверить, доступны ли позиции. Если нет — придут причины и альтернативы.",
        {"items": {"type": "array", "items": _CART_ITEM, "minItems": 1}},
        ["items"],
    ),
    _fn(
        "show_products",
        "Показать гостю карточки товаров с кнопкой выбора.",
        {
            "items": {
                "type": "array",
                "minItems": 1,
                "maxItems": 6,
                "items": {
                    "type": "object",
                    "properties": {
                        "product_id": {"type": "string"},
                        "note": {"type": "string", "description": "Короткая подсказка, например «свободно в 19:00»"},
                    },
                    "required": ["product_id"],
                },
            },
        },
        ["items"],
    ),
    _fn(
        "show_options",
        "Показать кнопки быстрого ответа: время, варианты, да/нет.",
        {
            "options": {
                "type": "array",
                "minItems": 1,
                "maxItems": 8,
                "items": {
                    "type": "object",
                    "properties": {
                        "label": {"type": "string", "description": "Текст кнопки, до 40 символов"},
                        "description": {"type": "string"},
                    },
                    "required": ["label"],
                },
            },
        },
        ["options"],
    ),
    _fn(
        "save_guest_info",
        "Сохранить данные гостя из диалога, чтобы не переспрашивать.",
        {
            "name": {"type": "string"},
            "phone": {"type": "string", "description": "В формате +79990000000"},
            "email": {"type": "string"},
            "room": {"type": "string"},
            "allergies": {"type": "array", "items": {"type": "string"}},
            "notes": {"type": "string"},
        },
    ),
    _fn(
        "propose_order",
        "Рассчитать заказ у продавца и показать гостю карточку подтверждения с суммой. "
        "Деньги не списываются, пока гость не нажмёт «Подтвердить».",
        {
            "items": {"type": "array", "items": _CART_ITEM, "minItems": 1},
            "delivery": {
                "type": "object",
                "properties": {
                    "room": {"type": "string"},
                    "deliver_at": {"type": "string", "description": "ISO 8601 с поясом"},
                    "address": {"type": "string"},
                },
            },
            "title": {"type": "string", "description": "Заголовок карточки, например «Ужин в номер 214 к 20:00»"},
            "comment": {"type": "string", "description": "Пожелания для продавца"},
        },
        ["items", "title"],
    ),
    _fn(
        "propose_subscription",
        "Оформить абонемент (ежемесячная оплата курса): карточка первого платежа с согласием сохранить карту. "
        "Следующие списания — только после подтверждения гостя.",
        {
            "product_id": {"type": "string"},
            "variant_id": {"type": "string"},
            "title": {"type": "string", "description": "Например «Абонемент: Программирование в Minecraft»"},
        },
        ["product_id", "title"],
    ),
    _fn("my_subscriptions", "Абонементы гостя: статус, сумма, дата следующего списания.", {}),
    _fn(
        "cancel_subscription",
        "Отключить абонемент гостя. Вызывай, только когда гость прямо попросил отключить.",
        {"subscription_id": {"type": "string"}},
        ["subscription_id"],
    ),
    _fn(
        "propose_split",
        "Разделить оплату заказа на компанию: каждый платит свою долю по общей ссылке. "
        "Заказ должен ждать оплаты. Покажет гостю карточку сбора.",
        {
            "order_id": {"type": "string"},
            "people": {"type": "integer", "minimum": 2, "maximum": 20, "description": "Сколько человек, с гостем"},
            "names": {"type": "array", "items": {"type": "string"}, "description": "Имена, первым — гость"},
            "amounts": {
                "type": "array",
                "items": {"type": "number"},
                "description": "Только если доли разные: суммы в рублях по порядку, первая — гостя",
            },
            "deadline": {"type": "string", "description": "До когда собрать, ISO 8601 с поясом"},
        },
        ["order_id", "people"],
    ),
    _fn(
        "split_status",
        "Как идёт сбор по заказу: кто оплатил, сколько осталось.",
        {"order_id": {"type": "string"}},
        ["order_id"],
    ),
    _fn(
        "cover_split",
        "Карточка: организатор доплачивает свободные доли одним платежом.",
        {"order_id": {"type": "string"}},
        ["order_id"],
    ),
    _fn(
        "cancel_split",
        "Карточка: отменить сбор и вернуть оплаченные доли.",
        {"order_id": {"type": "string"}},
        ["order_id"],
    ),
    _fn("my_orders", "Заказы этого гостя у продавца: номер, статус, суммы.", {}),
    _fn(
        "my_spending",
        "Сколько гость потратил у этого продавца: итог и разбивка по заказам (оплачено минус возвраты).",
        {},
    ),
    _fn(
        "check_payment",
        "Проверить оплату заказа гостя в ЮKassa прямо сейчас.",
        {"order_id": {"type": "string"}},
        ["order_id"],
    ),
    _fn(
        "request_cancellation",
        "Подготовить отмену заказа: система посчитает возврат по правилам продавца и покажет карточку.",
        {"order_id": {"type": "string"}, "reason": {"type": "string"}},
        ["order_id"],
    ),
    _fn(
        "request_refund_exception",
        "Гость просит вернуть удержание после отмены (сверх правил продавца). Решает сотрудник кнопкой, "
        "деньги вернутся только после его одобрения.",
        {"order_id": {"type": "string"}, "reason": {"type": "string"}},
        ["order_id", "reason"],
    ),
    _fn(
        "call_human",
        "Позвать сотрудника продавца, когда агент не может помочь сам.",
        {"reason": {"type": "string"}},
        ["reason"],
    ),
]

_PRICE_NOTES = {"per_person": "за человека", "per_hour": "за час", "per_day": "за день"}


@dataclass
class Turn:
    chat: dict
    guest: dict
    merchant: MerchantConfig
    catalog: CatalogClient
    blocks: list[dict] = field(default_factory=list)
    products: dict[str, dict] = field(default_factory=dict)


def _compact_product(p: dict) -> dict:
    keys = (
        "id",
        "title",
        "short_description",
        "category_id",
        "availability_type",
        "pricing_model",
        "split_allowed",
        "available_on_date",
    )
    data = {k: p[k] for k in keys if p.get(k) is not None}
    if p.get("price_from"):
        data["price_from"] = p["price_from"]["value"]
    return data


# Ошибка для модели — инструкция к следующему шагу, а не машинный код (доклад организаторов про MCP).
CATALOG_NEXT_STEP = {
    "catalog_unavailable": "Система продавца сейчас не отвечает. Не называй цены и наличие по памяти: извинись, "
    "предложи повторить через минуту или позвать сотрудника (call_human).",
    "unavailable": "Этого уже нет на выбранное время. Предложи варианты из alternatives или другое время (get_slots).",
    "price_changed": "Цена изменилась. Назови гостю новую цену и оформи заказ заново (propose_order).",
    "validation_error": "Каталог не принял параметры. Возьми id из search_products, время — ISO 8601 с поясом, "
    "и повтори вызов.",
    "not_found": "Такого нет в каталоге. Найди позицию через search_products и используй её id.",
}
CATALOG_NEXT_STEP["catalog_error"] = CATALOG_NEXT_STEP["catalog_unavailable"]
CATALOG_DEFAULT_STEP = (
    "Коротко объясни гостю без технических деталей и предложи выход: повторить, выбрать другое или позвать сотрудника."
)
PAYMENT_NEXT_STEP = (
    "ЮKassa не ответила или отклонила запрос. Не говори, что оплата прошла, и не оформляй заказ повторно: "
    "предложи гостю проверить ещё раз через минуту (check_payment) или позвать сотрудника (call_human)."
)
API_NEXT_STEP = "Объясни гостю причину своими словами и не повторяй то же действие без изменений."


def _model_error(code: str, message: str, next_step: str, **extra: Any) -> dict:
    data: dict[str, Any] = {"error": code, "next_step": next_step}
    # HTTP-коды и пустые тексты модели не помогают — оставляем только понятное человеку.
    if message and not re.fullmatch(r"(HTTP )?\d{3}.*", message.strip()):
        data["message"] = message
    return data | extra


class ToolExecutor:
    def __init__(self, concierge: Concierge):
        self.c = concierge

    async def run(self, name: str, args: dict[str, Any], turn: Turn) -> dict:
        handler = getattr(self, f"_t_{name}", None)
        if handler is None:
            return {"error": f"Нет инструмента {name}"}
        if "__invalid_json__" in args:
            return {"error": "Аргументы не разобрать как JSON, повтори вызов"}
        try:
            return await handler(turn, **args)
        except TypeError as exc:
            return _model_error("bad_arguments", str(exc), "Сверь аргументы со схемой инструмента и повтори вызов.")
        except ToolUserError as exc:
            return {"error": str(exc)}
        except CatalogError as exc:
            extra = {k: exc.details[k] for k in ("items", "alternatives", "reason") if k in exc.details}
            step = CATALOG_NEXT_STEP.get(exc.code, CATALOG_DEFAULT_STEP)
            return _model_error(exc.code, exc.message, step, **extra)
        except ApiError as exc:
            return _model_error(exc.code, exc.message, API_NEXT_STEP)
        except PaymentProviderError as exc:
            return _model_error("payment_provider", str(exc), PAYMENT_NEXT_STEP)

    async def _t_search_products(self, turn: Turn, **params: Any) -> dict:
        data = await turn.catalog.search_products(**params)
        items = data.get("items", [])
        for p in items:
            turn.products[p["id"]] = p
        return {"items": [_compact_product(p) for p in items], "has_more": bool(data.get("next_cursor"))}

    async def _t_get_product(self, turn: Turn, product_id: str) -> dict:
        product = await turn.catalog.get_product(product_id)
        turn.products[product_id] = product
        return product

    async def _t_get_slots(self, turn: Turn, product_id: str, date: str, **params: Any) -> dict:
        data = await turn.catalog.get_slots(product_id, date=date, **params)
        slots = [
            {"starts_at": s["starts_at"], "ends_at": s.get("ends_at"), "free": s.get("available_quantity")}
            for s in data.get("slots", [])
            if s.get("available_quantity", 1) > 0
        ]
        return {"product_id": product_id, "variant_id": data.get("variant_id"), "date": date, "slots": slots}

    async def _normalize_items(self, turn: Turn, items: list[dict]) -> list[dict]:
        """Цена «за человека» считается по quantity. Если модель указала только guests — переносим."""
        result = []
        for item in items:
            item = dict(item)
            if not item.get("quantity") and item.get("guests"):
                product = turn.products.get(item["product_id"]) or await turn.catalog.get_product(item["product_id"])
                turn.products[item["product_id"]] = product
                if product.get("pricing_model") == "per_person":
                    item["quantity"] = item["guests"]
            result.append(item)
        return result

    async def _t_check_availability(self, turn: Turn, items: list[dict]) -> dict:
        return await turn.catalog.check_availability(await self._normalize_items(turn, items))

    async def _t_show_products(self, turn: Turn, items: list[dict]) -> dict:
        cards = []
        for entry in items[:6]:
            pid = entry["product_id"]
            product = turn.products.get(pid) or await turn.catalog.get_product(pid)
            turn.products[pid] = product
            price = product.get("price_from") or {"value": "0.00"}
            card = {
                "product_id": pid,
                "title": product["title"],
                "price": amount(price),
                "option_id": self.c.product_option(turn.chat, pid, product["title"]),
            }
            subtitle = product.get("short_description") or product.get("description")
            if subtitle:
                card["subtitle"] = subtitle[:120]
            if product.get("image_url"):
                card["image_url"] = product["image_url"]
            note = _PRICE_NOTES.get(product.get("pricing_model", ""))
            if product.get("variants") and len(product["variants"]) > 1:
                note = ("от, " + note) if note else "от"
            if note:
                card["price_note"] = note
            if entry.get("note"):
                card["availability_note"] = entry["note"][:80]
            cards.append(card)
        turn.blocks.append({"type": "products", "products": cards})
        return {"shown": [c["product_id"] for c in cards]}

    async def _t_show_options(self, turn: Turn, options: list[dict]) -> dict:
        turn.blocks.append(self.c.options_block(turn.chat, options))
        return {"shown": [o["label"] for o in options]}

    async def _t_save_guest_info(self, turn: Turn, **fields: Any) -> dict:
        prefs = {}
        if fields.get("allergies") is not None:
            prefs["allergies"] = list(
                set((turn.guest.get("preferences") or {}).get("allergies", [])) | set(fields.pop("allergies"))
            )
        if fields.get("notes"):
            prefs["notes"] = fields.pop("notes")
        email = fields.get("email")
        if email and ("@" not in email or "." not in email.split("@")[-1]):
            return {"error": "Почта выглядит неверно, переспроси"}
        phone = fields.get("phone")
        if phone and not (10 <= sum(ch.isdigit() for ch in phone) <= 15):
            return {"error": "Телефон выглядит неверно, переспроси"}
        updated = self.c.update_guest(turn.guest, fields | ({"preferences": prefs} if prefs else {}))
        turn.guest.update(updated)
        return {"saved": True, "guest": self.c.me_view(updated)}

    async def _t_propose_order(
        self, turn: Turn, items: list[dict], title: str, delivery: dict | None = None, comment: str | None = None
    ) -> dict:
        items = await self._normalize_items(turn, items)
        conf = await self.c.propose_order(turn.chat, turn.guest, turn.merchant, items, delivery, title, comment)
        turn.blocks.append({"type": "confirmation", "confirmation": self.c.confirmation_view(conf)})
        return {
            "confirmation_shown": True,
            "total": conf["total"]["value"],
            "order_id": conf["order_id"],
            "items": [
                {"title": i["title"], "quantity": i["quantity"], "amount": i["amount"]["value"]} for i in conf["items"]
            ],
            "warnings": conf["warnings"],
            "note": "Гость сам нажмёт «Подтвердить» на карточке. Сумму в тексте не дублируй.",
        }

    async def _t_my_orders(self, turn: Turn) -> dict:
        return {"orders": self.c.my_orders_brief(turn.guest, turn.merchant.id)}

    async def _t_check_payment(self, turn: Turn, order_id: str) -> dict:
        order = self.c.store.get("orders", order_id)
        if not order or order["guest_id"] != turn.guest["id"] or order["merchant_id"] != turn.merchant.id:
            return {"error": "Заказ не найден у этого гостя"}
        payments = self.c.store.find("payments", "order_id = ?", (order_id,))
        result = []
        for p in payments:
            try:
                p = await self.c.refresh_payment(p)
            except PaymentProviderError as exc:
                result.append({"payment_id": p["id"], "status": p["status"], "note": str(exc)})
                continue
            result.append({"payment_id": p["id"], "status": p["status"], "amount": p["amount"]["value"]})
        order = self.c.store.get("orders", order_id)
        return {"order": {"number": order["number"], "status": order["status"]}, "payments": result}

    async def _t_request_cancellation(self, turn: Turn, order_id: str, reason: str | None = None) -> dict:
        order = self.c.store.get("orders", order_id)
        if not order or order["merchant_id"] != turn.merchant.id:
            return {"error": "Заказ не найден у этого гостя"}
        conf = await self.c.request_cancel(turn.guest, order_id, reason, turn.chat)
        turn.blocks.append({"type": "confirmation", "confirmation": self.c.confirmation_view(conf)})
        return {"confirmation_shown": True, "refund": conf["total"]["value"], "warnings": conf["warnings"]}

    async def _t_request_refund_exception(self, turn: Turn, order_id: str, reason: str) -> dict:
        order = self.c.store.get("orders", order_id)
        if not order or order["merchant_id"] != turn.merchant.id:
            return {"error": "Заказ не найден у этого гостя"}
        approval = self.c.request_refund_exception(turn.guest, order_id, reason, turn.chat)
        return {
            "sent_to_staff": True,
            "amount": approval["total"]["value"],
            "note": "Скажи гостю, что просьбу передали сотруднику, решение придёт в этот чат. Ничего не обещай.",
        }

    async def _t_call_human(self, turn: Turn, reason: str) -> dict:
        _, created = self.c.escalate(turn.chat, reason, "agent")
        return {
            "escalated": True,
            "already_open": not created,
            "contact": turn.merchant.agent.escalation_contact,
            "note": "Скажи гостю, что вопрос передан сотруднику и ответ появится в этом чате.",
        }

    async def _t_propose_subscription(
        self, turn: Turn, product_id: str, title: str, variant_id: str | None = None
    ) -> dict:
        conf = await self.c.propose_subscription(turn.chat, turn.guest, turn.merchant, product_id, variant_id, title)
        turn.blocks.append({"type": "confirmation", "confirmation": self.c.confirmation_view(conf)})
        return {
            "confirmation_shown": True,
            "total": conf["total"]["value"],
            "warnings": conf["warnings"],
            "note": "Гость сам подтвердит первый платёж на карточке. Сумму в тексте не дублируй.",
        }

    async def _t_my_subscriptions(self, turn: Turn) -> dict:
        subs = self.c.list_subscriptions(turn.guest, turn.merchant.id)
        return {"subscriptions": [self.c.subscription_view(sub) for sub in subs]}

    async def _t_cancel_subscription(self, turn: Turn, subscription_id: str) -> dict:
        sub = self.c.store.get("subscriptions", subscription_id)
        if not sub or sub["merchant_id"] != turn.merchant.id:
            return {"error": "Абонемент не найден у этого гостя"}
        sub = self.c.cancel_subscription(turn.guest, subscription_id)
        return {"canceled": True, "subscription": self.c.subscription_view(sub)}

    def _own_order(self, turn: Turn, order_id: str) -> dict | None:
        order = self.c.store.get("orders", order_id)
        if not order or order["guest_id"] != turn.guest["id"] or order["merchant_id"] != turn.merchant.id:
            return None
        return order

    async def _t_propose_split(
        self,
        turn: Turn,
        order_id: str,
        people: int,
        names: list[str] | None = None,
        amounts: list[float] | None = None,
        deadline: str | None = None,
    ) -> dict:
        order = self._own_order(turn, order_id)
        if order is None:
            return {"error": "Заказ не найден у этого гостя"}
        names = names or []
        participants = [{"name": names[i]} if i < len(names) and names[i] else {} for i in range(people)]
        mode = "equal"
        if amounts:
            if len(amounts) != people:
                return {"error": "Сумм должно быть столько же, сколько людей"}
            mode = "custom"
            for person, value in zip(participants, amounts, strict=True):
                person["amount"] = {"value": f"{value:.2f}", "currency": "RUB"}
        if not deadline:
            moment = now() + timedelta(hours=24)
            if order.get("starts_at"):
                moment = min(moment, parse_dt(order["starts_at"]) - timedelta(minutes=30))
            deadline = iso(max(moment, now() + timedelta(minutes=20)))
        _, conf = await self.c.splits.create(turn.guest, order_id, mode, participants, deadline, turn.chat)
        turn.blocks.append({"type": "confirmation", "confirmation": self.c.confirmation_view(conf)})
        return {
            "confirmation_shown": True,
            "warnings": conf["warnings"],
            "note": "Гость подтвердит сбор на карточке, после этого появится ссылка для компании.",
        }

    async def _t_split_status(self, turn: Turn, order_id: str) -> dict:
        order = self._own_order(turn, order_id)
        split = self.c.splits.for_order(order) if order else None
        if not split:
            return {"error": "По этому заказу нет сбора"}
        split = self.c.splits.for_organizer(turn.guest, split["id"])
        turn.blocks.append({"type": "split", "split": self.c.splits.summary(split)})
        view = self.c.splits.view(split)
        return {k: view[k] for k in ("status", "total", "collected", "remaining", "deadline", "shares")}

    async def _t_cover_split(self, turn: Turn, order_id: str) -> dict:
        order = self._own_order(turn, order_id)
        split = self.c.splits.for_order(order) if order else None
        if not split:
            return {"error": "По этому заказу нет сбора"}
        conf = await self.c.splits.request_cover(turn.guest, split["id"], turn.chat)
        turn.blocks.append({"type": "confirmation", "confirmation": self.c.confirmation_view(conf)})
        return {"confirmation_shown": True, "total": conf["total"]["value"]}

    async def _t_cancel_split(self, turn: Turn, order_id: str) -> dict:
        order = self._own_order(turn, order_id)
        split = self.c.splits.for_order(order) if order else None
        if not split:
            return {"error": "По этому заказу нет сбора"}
        conf = await self.c.splits.request_cancel(turn.guest, split["id"], turn.chat)
        turn.blocks.append({"type": "confirmation", "confirmation": self.c.confirmation_view(conf)})
        return {"confirmation_shown": True, "refund": conf["total"]["value"], "warnings": conf["warnings"]}

    async def _t_my_spending(self, turn: Turn) -> dict:
        return self.c.spending(turn.guest, turn.merchant.id)
