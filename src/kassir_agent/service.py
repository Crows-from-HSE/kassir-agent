"""Бизнес-логика консьержа: гости, чаты, заказы, подтверждения, оплата, бронь, отмена и возврат.

Правила, которые держит этот модуль, а не модель:
- суммы берутся только из расчёта каталога (createQuote);
- деньги двигаются только после подтверждения гостя, одна карточка — не больше одной операции;
- резерв, бронь, платёж и возврат вызывает бэкенд, модели эти действия недоступны.
"""

from __future__ import annotations

import asyncio
import contextlib
import hmac
import logging
from collections import defaultdict
from collections.abc import Callable
from datetime import timedelta
from decimal import Decimal
from typing import Any
from zoneinfo import ZoneInfo

import httpx

from kassir_agent.catalog import CatalogError, CatalogFactory
from kassir_agent.errors import ApiError, bad_request, conflict, not_found
from kassir_agent.ids import iso, new_id, new_token, now, parse_dt
from kassir_agent.merchants import MerchantConfig, MerchantRegistry
from kassir_agent.money import amount, human, to_decimal, zero
from kassir_agent.payments.gateway import PaymentGateway, PaymentProviderError, link_expiry
from kassir_agent.payments.receipts import (
    ReceiptError,
    build_receipt,
    build_refund_receipt,
    customer_block,
    receipt_lines,
)
from kassir_agent.settings import Settings
from kassir_agent.splits import SplitManager
from kassir_agent.store import Store

log = logging.getLogger(__name__)

FINAL_PAYMENT = {"succeeded", "canceled"}
PUBLIC_CHAT = ("id", "status", "created_at", "last_message_at", "last_message_preview")


class ToolUserError(Exception):
    """Ошибка, которую агент должен понять и исправить в диалоге (не хватает данных, неверный id)."""


class Concierge:
    def __init__(
        self,
        settings: Settings,
        store: Store,
        merchants: MerchantRegistry,
        catalogs: CatalogFactory,
        gateway: PaymentGateway,
    ):
        self.settings = settings
        self.store = store
        self.merchants = merchants
        self.catalogs = catalogs
        self.gateway = gateway
        self.agent = None  # подставляется в app.py, чтобы не было циклического импорта
        self._chat_locks: dict[str, asyncio.Lock] = defaultdict(asyncio.Lock)
        self._order_locks: dict[str, asyncio.Lock] = defaultdict(asyncio.Lock)
        self._background: set[asyncio.Task] = set()
        self.splits = SplitManager(self)
        # Подписчики на новые сообщения в чатах: каналы-мессенджеры доставляют их гостю.
        self.listeners: list[Callable[[dict, dict], None]] = []
        # Подписчики на новые обращения к сотруднику: каналы шлют их в чат сотрудника.
        self.escalation_listeners: list[Callable[[MerchantConfig, dict, dict], None]] = []
        # Подписчики на заявки сотруднику (возврат сверх правил): каналы шлют карточку с кнопками.
        self.approval_listeners: list[Callable[[MerchantConfig, dict], None]] = []

    # ------------------------------------------------------------------ гости

    def create_guest(self) -> tuple[str, str, dict]:
        guest = {"id": new_id("gst"), "preferences": {"allergies": []}, "created_at": iso(now())}
        self.store.put("guests", guest)
        token = new_token()
        expires_at = iso(now() + timedelta(days=self.settings.guest_token_days))
        self.store.add_token(token, guest["id"], expires_at)
        return token, expires_at, guest

    def guest_by_token(self, token: str) -> dict | None:
        found = self.store.token_guest(token)
        if not found:
            return None
        guest_id, expires_at = found
        if parse_dt(expires_at) < now():
            return None
        return self.store.get("guests", guest_id)

    def update_guest(self, guest: dict, fields: dict[str, Any]) -> dict:
        for key in ("name", "phone", "email", "room"):
            value = fields.get(key)
            if value:
                guest[key] = str(value).strip()[:120]
        prefs = fields.get("preferences")
        if prefs:
            current = guest.setdefault("preferences", {"allergies": []})
            if prefs.get("allergies") is not None:
                current["allergies"] = sorted({a.strip() for a in prefs["allergies"] if a and a.strip()})
            if prefs.get("notes"):
                current["notes"] = str(prefs["notes"])[:500]
        self.store.put("guests", guest)
        return guest

    @staticmethod
    def me_view(guest: dict) -> dict:
        view = {
            "id": guest["id"],
            "preferences": guest.get("preferences") or {"allergies": []},
            "created_at": guest["created_at"],
        }
        for key in ("name", "phone", "email", "room"):
            if guest.get(key):
                view[key] = guest[key]
        return view

    # --------------------------------------------------------------- продавцы

    def merchant(self, merchant_id: str) -> MerchantConfig:
        merchant = self.merchants.get(merchant_id)
        if merchant is None:
            raise not_found("Продавец не найден")
        return merchant

    # ------------------------------------------------------------------- чаты

    def chat_for(self, guest: dict, chat_id: str) -> dict:
        chat = self.store.get("chats", chat_id)
        if not chat or chat["guest_id"] != guest["id"]:
            raise not_found("Чат не найден")
        return chat

    def chat_view(self, chat: dict) -> dict:
        view = {k: chat[k] for k in PUBLIC_CHAT if chat.get(k) is not None}
        view["merchant"] = self.merchant(chat["merchant_id"]).ref()
        return view

    def list_chats(self, guest: dict, merchant_id: str | None, limit: int, cursor: str | None) -> dict:
        where, params = "guest_id = ?", [guest["id"]]
        if merchant_id:
            where += " AND merchant_id = ?"
            params.append(merchant_id)
        if cursor:
            where += " AND last_message_at < ?"
            params.append(cursor)
        chats = self.store.find("chats", where, tuple(params), "last_message_at DESC", limit + 1)
        page = chats[:limit]
        return {
            "items": [self.chat_view(c) for c in page],
            "next_cursor": page[-1]["last_message_at"] if len(chats) > limit else None,
        }

    def open_chat(self, guest: dict, merchant_id: str, page_url: str | None) -> tuple[dict, bool, list[dict]]:
        merchant = self.merchant(merchant_id)
        existing = self.store.find(
            "chats", "guest_id = ? AND merchant_id = ?", (guest["id"], merchant_id), "last_message_at DESC", 1
        )
        if existing and existing[0].get("status") == "active":
            chat = existing[0]
            if page_url:
                chat["page_url"] = page_url
                self.store.put("chats", chat)
            return chat, False, self.store.last_messages(chat["id"], 50)
        ts = iso(now())
        chat = {
            "id": new_id("cht"),
            "guest_id": guest["id"],
            "merchant_id": merchant_id,
            "status": "active",
            "created_at": ts,
            "last_message_at": ts,
            "page_url": page_url,
            "llm_history": [],
        }
        self.store.put("chats", chat)
        greeting = self.greeting(chat, merchant)
        return chat, True, [greeting]

    def greeting(self, chat: dict, merchant: MerchantConfig) -> dict:
        blocks = []
        if merchant.widget.quick_replies:
            blocks.append(self.options_block(chat, [{"label": q} for q in merchant.widget.quick_replies]))
        return self.add_message(chat, "agent", merchant.widget.greeting, blocks)

    def add_message(
        self, chat: dict, role: str, text: str | None, blocks: list[dict] | None = None, author: str | None = None
    ) -> dict:
        message = {
            "id": new_id("msg", 10),
            "chat_id": chat["id"],
            "role": role,
            "created_at": iso(now()),
            "blocks": blocks or [],
        }
        if author:
            message["author"] = author
        if text:
            message["text"] = text
        self.store.add_message(message)
        fresh = self.store.get("chats", chat["id"]) or chat
        fresh["last_message_at"] = message["created_at"]
        if text:
            fresh["last_message_preview"] = text[:80]
        self.store.put("chats", fresh)
        chat.update({k: fresh[k] for k in ("last_message_at", "last_message_preview") if k in fresh})
        for listener in self.listeners:
            try:
                listener(fresh, message)
            except Exception:  # канал не должен ронять сценарий
                log.exception("message listener failed")
        return message

    def options_block(self, chat: dict, options: list[dict]) -> dict:
        """Кнопки. По нажатию гость «говорит» текст `say` (по умолчанию — подпись кнопки)."""
        rendered = []
        for opt in options[:10]:
            option_id = new_id("opt", 6)
            self.store.put(
                "options",
                {"id": option_id, "chat_id": chat["id"], "text": opt.get("say") or opt["label"], "label": opt["label"]},
            )
            item = {"id": option_id, "label": opt["label"][:60]}
            if opt.get("description"):
                item["description"] = opt["description"][:120]
            if opt.get("price") is not None:
                item["price"] = amount(opt["price"])
            rendered.append(item)
        return {"type": "options", "options": rendered}

    def product_option(self, chat: dict, product_id: str, title: str) -> str:
        option_id = new_id("opt", 6)
        self.store.put(
            "options",
            {
                "id": option_id,
                "chat_id": chat["id"],
                "text": f"Хочу «{title}»",
                "label": title,
                "product_id": product_id,
            },
        )
        return option_id

    async def send_message(self, guest: dict, chat_id: str, text: str | None, option_id: str | None) -> list[dict]:
        if bool(text) == bool(option_id):
            raise bad_request("Нужно передать ровно одно поле — text или option_id")
        chat = self.chat_for(guest, chat_id)
        if option_id:
            option = self.store.get("options", option_id)
            if not option or option["chat_id"] != chat_id:
                raise bad_request("Кнопка устарела, напишите текстом")
            text = option["text"]
        lock = self._chat_locks[chat_id]
        if lock.locked():
            raise conflict("agent_busy", "Агент ещё отвечает на предыдущее сообщение")
        async with lock:
            guest_message = self.add_message(chat, "guest", text)
            merchant = self.merchant(chat["merchant_id"])
            replies = await self.agent.respond(chat, guest, merchant, text)
        return [guest_message, *replies]

    def reset_chat(self, guest: dict, chat_id: str) -> list[dict]:
        chat = self.chat_for(guest, chat_id)
        if self._chat_locks[chat_id].locked():
            raise conflict("agent_busy", "Агент ещё отвечает на предыдущее сообщение")
        for conf in self.store.find("confirmations", "guest_id = ? AND status = 'pending'", (guest["id"],)):
            if conf.get("chat_id") == chat_id:
                self._expire_confirmation(conf)
        self.store.clear_messages(chat_id)
        chat = self.store.get("chats", chat_id)
        chat["llm_history"] = []
        chat.pop("last_message_preview", None)
        self.store.put("chats", chat)
        return [self.greeting(chat, self.merchant(chat["merchant_id"]))]

    # ----------------------------------------------------------------- заказы

    def _order_for(self, guest: dict, order_id: str) -> dict:
        order = self.store.get("orders", order_id)
        if not order or order["guest_id"] != guest["id"]:
            raise not_found("Заказ не найден")
        return order

    def order_summary(self, order: dict) -> dict:
        view = {k: order[k] for k in ("id", "number", "status", "title", "total", "created_at")}
        view["merchant"] = self.merchant(order["merchant_id"]).ref()
        if order.get("starts_at"):
            view["starts_at"] = order["starts_at"]
        return view

    def order_view(self, order: dict) -> dict:
        view = self.order_summary(order)
        payments = [self.payment_view(p) for p in self.store.find("payments", "order_id = ?", (order["id"],))]
        refunds = [self.refund_view(r) for r in self.store.find("refunds", "order_id = ?", (order["id"],))]
        view |= {
            "items": order["items"],
            "paid_amount": order["paid_amount"],
            "refunded_amount": order["refunded_amount"],
            "payments": payments,
            "refunds": refunds,
            "can_cancel": order["status"] in ("awaiting_payment", "paid"),
            "can_split": bool(
                order["status"] == "awaiting_payment"
                and order.get("split_allowed")
                and (self.splits.for_order(order) or {}).get("status") not in ("awaiting_confirmation", "collecting")
            ),
            "updated_at": order["updated_at"],
        }
        for key in ("delivery", "split_id", "chat_id", "subscription_id"):
            if order.get(key):
                view[key] = order[key]
        if order.get("receipts"):
            view["receipts"] = [
                {k: r[k] for k in ("id", "type", "status", "fiscal_document_number", "registered_at") if r.get(k)}
                for r in order["receipts"]
            ]
        return view

    def list_orders(
        self, guest: dict, merchant_id: str | None, statuses: list[str], limit: int, cursor: str | None
    ) -> dict:
        where, params = "guest_id = ?", [guest["id"]]
        if merchant_id:
            where += " AND merchant_id = ?"
            params.append(merchant_id)
        if statuses:
            where += f" AND status IN ({', '.join('?' * len(statuses))})"
            params.extend(statuses)
        if cursor:
            where += " AND created_at < ?"
            params.append(cursor)
        orders = self.store.find("orders", where, tuple(params), "created_at DESC", limit + 1)
        page = orders[:limit]
        return {
            "items": [self.order_summary(o) for o in page],
            "next_cursor": page[-1]["created_at"] if len(orders) > limit else None,
        }

    def get_order(self, guest: dict, order_id: str) -> dict:
        return self.order_view(self._order_for(guest, order_id))

    def _touch(self, order: dict, **changes: Any) -> dict:
        order.update(changes)
        order["updated_at"] = iso(now())
        self.store.put("orders", order)
        return order

    @staticmethod
    def payment_view(p: dict) -> dict:
        keys = (
            "id",
            "order_id",
            "kind",
            "status",
            "amount",
            "payment_url",
            "expires_at",
            "method",
            "created_at",
            "paid_at",
        )
        view = {k: p[k] for k in keys if p.get(k) is not None}
        if p["status"] in FINAL_PAYMENT:
            view.pop("payment_url", None)
        return view

    @staticmethod
    def refund_view(r: dict) -> dict:
        return {k: r[k] for k in ("id", "payment_id", "status", "amount", "reason", "created_at") if r.get(k)}

    # ------------------------------------------------------ предложение заказа

    async def propose_order(
        self,
        chat: dict,
        guest: dict,
        merchant: MerchantConfig,
        items: list[dict],
        delivery: dict | None,
        title: str | None,
        comment: str | None,
        subscription: dict | None = None,
    ) -> dict:
        """Расчёт в каталоге → заказ awaiting_confirmation → карточка подтверждения. Вызывает агент.

        `subscription` — план абонемента ({"period_days": 30}): первый платёж сохранит карту для следующих списаний.
        """
        if not guest.get("name"):
            raise ToolUserError("Спросите имя гостя и сохраните его через save_guest_info — оно нужно для брони")
        need = merchant.rules.require_contact
        has_email, has_phone = bool(guest.get("email")), bool(guest.get("phone"))
        if (
            (need == "email" and not has_email)
            or (need == "phone" and not has_phone)
            or (need == "any" and not (has_email or has_phone))
        ):
            raise ToolUserError("Спросите почту или телефон для электронного чека и сохраните через save_guest_info")
        catalog = self.catalogs.for_merchant(merchant)
        try:
            quote = await catalog.create_quote(items, delivery)
        except CatalogError as exc:
            raise ToolUserError(_catalog_problem(exc)) from exc
        total = to_decimal(quote["total"])
        if total > Decimal(str(merchant.rules.max_order_total)):
            raise ToolUserError(
                f"Сумма {human(total)} больше лимита продавца. Предложите позвать "
                f"{merchant.agent.escalation_contact} через call_human"
            )
        lines = [_order_item(line) for line in quote["lines"]]
        starts = sorted(x["starts_at"] for x in lines if x.get("starts_at"))
        if delivery and delivery.get("deliver_at"):
            starts.append(delivery["deliver_at"])
        ts = iso(now())
        number = f"{merchant.order_prefix}-{self.store.next_counter('order:' + merchant.order_prefix, 1001)}"
        title = (title or "").strip()[:80] or _default_title(lines)
        order = {
            "id": new_id("ord"),
            "number": number,
            "guest_id": guest["id"],
            "merchant_id": merchant.id,
            "chat_id": chat["id"],
            "status": "awaiting_confirmation",
            "title": title,
            "items": lines,
            "total": amount(total),
            "paid_amount": zero(),
            "refunded_amount": zero(),
            "quote_id": quote["id"],
            "cart": items,
            "created_at": ts,
            "updated_at": ts,
            "contact": {
                "email": guest.get("email"),
                "phone": guest.get("phone"),
                "name": guest.get("name"),
                "room": guest.get("room"),
            },
        }
        if starts:
            order["starts_at"] = min(starts)
        if delivery:
            order["delivery"] = {k: v for k, v in delivery.items() if v}
        if comment:
            order["comment"] = comment[:300]
        if subscription:
            order["subscription_plan"] = subscription
        elif total > 0:
            order["split_allowed"] = await self.splits.splittable(merchant, lines)
        self.store.put("orders", order)

        warnings = list(quote.get("warnings") or [])
        if total > 0:
            warnings.append(
                f"Ссылка на оплату действует {merchant.yookassa.link_ttl_minutes} мин., "
                f"чек придёт на {guest.get('email') or guest.get('phone')}"
            )
        expires = now() + timedelta(minutes=merchant.rules.confirmation_ttl_minutes)
        valid_until = parse_dt(quote.get("valid_until"))
        if valid_until and valid_until < expires:
            expires = valid_until
        if total == 0:
            action = "create_booking"  # бесплатная запись: платежа не будет
        elif subscription:
            action = "create_payment"  # сохранить карту можно только при платеже, не при счёте
            warnings.insert(
                0,
                f"Это абонемент: карта сохранится, и раз в {subscription['period_days']} дн. мы будем предлагать "
                f"списание {human(total)}. Каждое списание — только после вашего подтверждения в чате, "
                "отключить абонемент можно в любой момент",
            )
        else:
            action = "create_invoice" if merchant.yookassa.payment_mode == "invoice" else "create_payment"
        conf = {
            "id": new_id("cnf"),
            "guest_id": guest["id"],
            "status": "pending",
            "action": action,
            "title": title,
            "merchant": merchant.ref(),
            "items": lines,
            "total": amount(total),
            "order_id": order["id"],
            "chat_id": chat["id"],
            "warnings": warnings,
            "expires_at": iso(expires),
            "created_at": ts,
        }
        self.store.put("confirmations", conf)
        return conf

    @staticmethod
    def confirmation_view(conf: dict) -> dict:
        keys = (
            "id",
            "status",
            "action",
            "title",
            "merchant",
            "items",
            "total",
            "order_id",
            "split_id",
            "chat_id",
            "warnings",
            "expires_at",
        )
        view = {k: conf[k] for k in keys if conf.get(k) is not None}
        if view["status"] == "processing":
            view["status"] = "pending"
        return view

    def get_confirmation(self, guest: dict, confirmation_id: str) -> dict:
        conf = self.store.get("confirmations", confirmation_id)
        if not conf or conf["guest_id"] != guest["id"]:
            raise not_found("Карточка не найдена")
        if conf["status"] == "pending" and parse_dt(conf["expires_at"]) < now():
            conf = self._expire_confirmation(conf)
        return self.confirmation_view(conf)

    def _expire_confirmation(self, conf: dict) -> dict:
        updated = self.store.compare_and_set("confirmations", conf["id"], "status", "pending", "expired") or conf
        order = self.store.get("orders", conf.get("order_id") or "")
        if order and order["status"] == "awaiting_confirmation":
            self._touch(order, status="canceled")
        self._subscription_card_closed(conf)
        self.splits.on_card_closed(conf)
        return updated

    def _subscription_card_closed(self, conf: dict) -> None:
        """Продление отклонили или карточка истекла — следующая попытка через сутки, а не на каждом опросе."""
        if conf.get("action") != "recurring_charge":
            return
        order = self.store.get("orders", conf.get("order_id") or "")
        sub = self.store.get("subscriptions", (order or {}).get("subscription_id") or "")
        if sub and sub.get("pending_confirmation_id") == conf["id"]:
            sub.pop("pending_confirmation_id")
            if sub["status"] == "active":
                sub["next_charge_at"] = iso(now() + timedelta(days=1))
            self.store.put("subscriptions", sub)

    # ------------------------------------------------------------ подтверждение

    async def decide(self, guest: dict, confirmation_id: str, decision: str) -> dict:
        if decision not in ("approve", "reject"):
            raise bad_request("decision: approve или reject")
        conf = self.store.get("confirmations", confirmation_id)
        if not conf or conf["guest_id"] != guest["id"]:
            raise not_found("Карточка не найдена")
        if conf["status"] != "pending":
            raise conflict("confirmation_already_decided", "По этой карточке уже принято решение")
        if parse_dt(conf["expires_at"]) < now():
            self._expire_confirmation(conf)
            raise conflict("confirmation_expired", "Карточка просрочена. Напишите агенту — он подготовит новую")
        chat = self.store.get("chats", conf.get("chat_id") or "")

        if decision == "reject":
            conf = self.store.compare_and_set("confirmations", conf["id"], "status", "pending", "rejected")
            if conf is None:
                raise conflict("confirmation_already_decided", "По этой карточке уже принято решение")
            messages = []
            order = self.store.get("orders", conf["order_id"])
            self._subscription_card_closed(conf)
            self.splits.on_card_closed(conf)
            if conf["action"] in ("create_split", "cover_split", "cancel_split"):
                text = "Хорошо, ничего не меняю."
            elif conf["action"] == "cancel_order":
                text = "Хорошо, заказ остаётся в силе."
            elif conf["action"] == "recurring_charge":
                if order and order["status"] == "awaiting_confirmation":
                    self._touch(order, status="canceled")
                text = "Хорошо, не списываю. Напомню завтра; отключить абонемент можно в любой момент."
            else:
                if order and order["status"] == "awaiting_confirmation":
                    self._touch(order, status="canceled")
                text = "Хорошо, не оформляю. Если хотите что-то поменять — напишите."
            if chat:
                messages.append(self.add_message(chat, "agent", text))
                self._remember(chat, f"[система] Гость отклонил карточку «{conf['title']}».")
            return {"confirmation": self.confirmation_view(conf), "messages": messages}

        # approve: карточка одноразовая — переводим в processing атомарно
        conf = self.store.compare_and_set("confirmations", conf["id"], "status", "pending", "processing")
        if conf is None:
            raise conflict("confirmation_already_decided", "По этой карточке уже принято решение")
        merchant = self.merchant(conf["merchant"]["id"])
        order = self.store.get("orders", conf["order_id"])
        try:
            async with self._order_locks[order["id"]]:
                if conf["action"] in ("create_invoice", "create_payment", "create_booking", "recurring_charge"):
                    result = await self._approve_payment(conf, order, merchant, chat)
                elif conf["action"] == "create_split":
                    result = await self.splits.approve_create(conf, order, merchant, chat)
                elif conf["action"] == "cover_split":
                    result = await self.splits.approve_cover(conf, order, merchant, chat)
                elif conf["action"] == "cancel_split":
                    result = await self.splits.approve_cancel(conf, order, merchant, chat)
                elif conf["action"] == "cancel_order":
                    result = await self._approve_cancel(conf, order, merchant, chat)
                else:
                    raise conflict("not_supported", "Это действие пока не поддерживается")
        except PaymentProviderError as exc:
            self.store.compare_and_set("confirmations", conf["id"], "status", "processing", "pending")
            raise ApiError(502, "payment_provider_error", str(exc)) from exc
        except CatalogError as exc:
            conf = self.store.compare_and_set("confirmations", conf["id"], "status", "processing", "expired") or conf
            if order["status"] == "awaiting_confirmation":
                self._touch(order, status="canceled")
            if chat:
                self.add_message(
                    chat, "agent", f"Не получилось оформить: {_catalog_problem(exc)} Давайте подберу другой вариант?"
                )
                self._remember(chat, f"[система] Оформление «{conf['title']}» не удалось: {exc.message}")
            raise conflict("confirmation_expired", _catalog_problem(exc)) from exc
        except BaseException:
            self.store.compare_and_set("confirmations", conf["id"], "status", "processing", "pending")
            raise
        conf = self.store.compare_and_set("confirmations", conf["id"], "status", "processing", "approved") or conf
        result["confirmation"] = self.confirmation_view(conf)
        return result

    async def _hold(self, merchant: MerchantConfig, order: dict) -> dict:
        """Резерв по расчёту. Если расчёт истёк — пересчитываем; другая сумма — стоп."""
        catalog = self.catalogs.for_merchant(merchant)
        ttl = min(60, max(merchant.rules.hold_ttl_minutes, merchant.yookassa.link_ttl_minutes))
        try:
            return await catalog.create_hold(order["quote_id"], ttl)
        except CatalogError as exc:
            if exc.code == "unavailable":
                raise
            log.info("hold by quote %s failed (%s), requoting", order["quote_id"], exc.code)
        quote = await catalog.create_quote(order["cart"], order.get("delivery"))
        if to_decimal(quote["total"]) != to_decimal(order["total"]):
            raise CatalogError("price_changed", f"цена изменилась: теперь {human(quote['total'])}")
        order["quote_id"] = quote["id"]
        return await catalog.create_hold(quote["id"], ttl)

    def _guest_block(self, order: dict) -> dict:
        contact = order.get("contact") or {}
        guest = {"name": contact.get("name") or "Гость"}
        if contact.get("phone"):
            guest["phone"] = contact["phone"]
        room = (order.get("delivery") or {}).get("room") or contact.get("room")
        if room:
            guest["room"] = room
        return guest

    async def _approve_payment(self, conf: dict, order: dict, merchant: MerchantConfig, chat: dict | None) -> dict:
        if order["status"] != "awaiting_confirmation":
            raise conflict("wrong_order_status", "Заказ уже не ждёт подтверждения")
        hold = await self._hold(merchant, order)
        self._touch(order, hold_id=hold["id"], hold_expires_at=hold.get("expires_at"))
        total = to_decimal(order["total"])
        if total == 0:  # бесплатная запись (пробный урок): бронь без платежа
            catalog = self.catalogs.for_merchant(merchant)
            booking = await catalog.create_booking(
                hold["id"], order["id"], None, self._guest_block(order), order.get("comment")
            )
            self._touch(order, status="paid", booking_id=booking.get("id"))
            messages = []
            if chat:
                text = f"Готово, запись оформлена. Номер заказа {order['number']}."
                messages.append(
                    self.add_message(chat, "agent", text, [{"type": "order", "order": self.order_summary(order)}])
                )
                self._remember(chat, f"[система] Бесплатная запись {order['number']} оформлена.")
            return {"order": self.order_summary(order), "messages": messages}

        try:
            link = await self._create_payment(order, merchant)
        except (PaymentProviderError, ReceiptError):
            await self.catalogs.for_merchant(merchant).release_hold(hold["id"])
            raise
        self._touch(order, status="awaiting_payment")
        if order.get("subscription_id"):
            # Списание с сохранённой карты: ссылки нет, итог придёт после проверки статуса.
            payment = self.store.get("payments", order["payment_ids"][-1])
            self._spawn(self._refresh_quietly(payment))
            messages = []
            if chat and link.get("payment_url"):
                messages.append(
                    self.add_message(
                        chat,
                        "agent",
                        f"Банк просит подтвердить списание {human(total)} с сохранённой карты — откройте по кнопке.",
                        [{"type": "payment_link", "payment_link": link}],
                    )
                )
            elif chat:
                messages.append(
                    self.add_message(
                        chat, "agent", f"Списываю {human(total)} с сохранённой карты — сообщу, как пройдёт."
                    )
                )
            result = {"order": self.order_summary(order), "messages": messages}
            if link.get("payment_url"):
                result["payment_link"] = link
            return result
        messages = []
        if chat:
            word = "Счёт" if merchant.yookassa.payment_mode == "invoice" else "Ссылка на оплату"
            messages.append(
                self.add_message(
                    chat,
                    "agent",
                    f"{word} на {human(total)} готов{'а' if word.startswith('Ссылка') else ''}. "
                    "Оплатите по кнопке — я сам проверю оплату и подтвержу заказ.",
                    [{"type": "payment_link", "payment_link": link}],
                )
            )
            self._remember(
                chat,
                f"[система] Гость подтвердил заказ {order['number']} на {human(total)}, "
                f"выставлена ссылка на оплату. Ждём оплату.",
            )
        return {"payment_link": link, "order": self.order_summary(order), "messages": messages}

    async def _create_payment(self, order: dict, merchant: MerchantConfig) -> dict:
        contact = order.get("contact") or {}
        try:
            customer = customer_block(contact.get("email"), contact.get("phone"))
        except ReceiptError as exc:
            raise PaymentProviderError(str(exc)) from exc
        receipt = build_receipt(merchant, order["items"], customer)
        total = to_decimal(order["total"])
        description = f"Заказ {order['number']}: {order['title']}"
        expires = link_expiry(merchant)
        subscription = (
            self.store.get("subscriptions", order["subscription_id"]) if order.get("subscription_id") else None
        )
        if subscription:
            if subscription["status"] != "active" or not subscription.get("payment_method_id"):
                raise PaymentProviderError("Абонемент отключён или карта не сохранена")
            info = await self.gateway.create_payment(
                merchant,
                total=total,
                description=description,
                receipt=receipt,
                payment_method_id=subscription["payment_method_id"],
            )
            # Статус всегда сверяем отдельно: даже мгновенный succeeded должен пройти через _on_paid (бронь, чек).
            payment = {"id": info.id, "kind": "recurring", "status": "pending"}
            if info.payment_url:  # банк попросил подтвердить списание (3-D Secure) — нужна ссылка
                payment |= {"payment_url": info.payment_url, "expires_at": iso(expires)}
        elif merchant.yookassa.payment_mode == "invoice" and not order.get("subscription_plan"):
            cart = [
                {"description": it["description"], "price": it["amount"], "quantity": it["quantity"]}
                for it in receipt_lines(merchant, order["items"])
            ]
            info = await self.gateway.create_invoice(
                merchant, total=total, description=description, cart=cart, expires_at=expires, receipt=receipt
            )
            payment = {
                "id": info.id,
                "kind": "invoice",
                "status": "pending",
                "payment_url": info.url,
                "expires_at": info.expires_at or iso(expires),
            }
        else:
            info = await self.gateway.create_payment(
                merchant,
                total=total,
                description=description,
                receipt=receipt,
                save_payment_method="required" if order.get("subscription_plan") else None,
            )
            payment = {
                "id": info.id,
                "kind": "payment",
                "status": info.status,
                "payment_url": info.payment_url,
                "expires_at": iso(expires),
            }
        payment |= {
            "order_id": order["id"],
            "amount": amount(total),
            "created_at": iso(now()),
            "merchant_id": merchant.id,
            "guest_id": order["guest_id"],
        }
        self.store.put("payments", payment)
        order.setdefault("payment_ids", []).append(payment["id"])
        self._touch(order)
        if subscription and not payment.get("payment_url"):
            return {"payment_id": payment["id"], "amount": payment["amount"]}
        if not payment.get("payment_url"):
            raise PaymentProviderError("ЮKassa не вернула ссылку на оплату")
        return {
            "payment_id": payment["id"],
            "payment_url": payment["payment_url"],
            "amount": payment["amount"],
            "expires_at": payment["expires_at"],
        }

    async def renew_payment_link(self, guest: dict, order_id: str) -> dict:
        order = self._order_for(guest, order_id)
        merchant = self.merchant(order["merchant_id"])
        async with self._order_locks[order_id]:
            if order["status"] != "awaiting_payment":
                raise conflict("wrong_order_status", "Заказ не ждёт оплаты")
            if order.get("subscription_id"):
                raise conflict(
                    "wrong_order_status", "Списание по абонементу идёт без ссылки — попросите новую карточку"
                )
            for p in self.store.find("payments", "order_id = ? AND status = 'pending'", (order_id,)):
                p = await self.refresh_payment(p)
                order = self.store.get("orders", order_id)
                if order["status"] != "awaiting_payment":
                    raise conflict("wrong_order_status", "Заказ уже оплачен")
                if (
                    p["status"] == "pending"
                    and parse_dt(p.get("expires_at"))
                    and parse_dt(p["expires_at"]) > now() + timedelta(minutes=2)
                ):
                    return self._link_view(p)
            # Пока сверяли, агент мог сам выставить новую ссылку — отдаём её, а не создаём ещё одну.
            for p in self.store.find("payments", "order_id = ? AND status = 'pending'", (order_id,)):
                if parse_dt(p.get("expires_at")) and parse_dt(p["expires_at"]) > now() + timedelta(minutes=2):
                    return self._link_view(p)
            try:
                return await self._fresh_link(order, merchant)
            except CatalogError as exc:
                raise conflict("wrong_order_status", _catalog_problem(exc)) from exc
            except PaymentProviderError as exc:
                raise ApiError(502, "payment_provider_error", str(exc)) from exc

    async def _fresh_link(self, order: dict, merchant: MerchantConfig) -> dict:
        """Новая ссылка на оплату: продлить резерв в каталоге, если он истекает, и выставить платёж."""
        hold_expires = parse_dt(order.get("hold_expires_at"))
        if not hold_expires or hold_expires < now() + timedelta(minutes=5):
            hold = await self._hold(merchant, order)
            self._touch(order, hold_id=hold["id"], hold_expires_at=hold.get("expires_at"))
        return await self._create_payment(order, merchant)

    @staticmethod
    def _link_view(p: dict) -> dict:
        return {
            "payment_id": p["id"],
            "payment_url": p["payment_url"],
            "amount": p["amount"],
            "expires_at": p["expires_at"],
        }

    @staticmethod
    def _local_time(merchant: MerchantConfig, value: str | None) -> str:
        moment = parse_dt(value)
        return moment.astimezone(ZoneInfo(merchant.timezone)).strftime("%H:%M") if moment else ""

    # ------------------------------------------------------------------ оплата

    async def get_payment(self, guest: dict, payment_id: str) -> dict:
        payment = self.store.get("payments", payment_id)
        if not payment or payment.get("guest_id") != guest["id"]:
            raise not_found("Платёж не найден")
        try:
            payment = await self.refresh_payment(payment)
        except PaymentProviderError as exc:
            log.warning("refresh payment %s: %s", payment_id, exc)
        return self.payment_view(payment)

    async def refresh_payment(self, payment: dict) -> dict:
        """Сверяет статус с ЮKassa и запускает последствия: бронь, сообщение в чат."""
        if payment["status"] in FINAL_PAYMENT:
            return payment
        merchant = self.merchant(payment["merchant_id"])
        if payment["kind"] == "invoice":
            inv = await self.gateway.get_invoice(merchant, payment["id"])
            status = {"succeeded": "succeeded", "canceled": "canceled"}.get(inv.status, inv.payment_status or "pending")
            if status not in ("pending", "waiting_for_capture", "succeeded", "canceled"):
                status = "pending"
            if inv.payment_id:
                payment["provider_payment_id"] = inv.payment_id
        else:
            info = await self.gateway.get_payment(merchant, payment["id"])
            status = info.status
            if info.method:
                payment["method"] = info.method
            if info.payment_method_id:
                payment["payment_method_id"] = info.payment_method_id
        if status == payment["status"]:
            return payment
        payment["status"] = status
        if status == "succeeded":
            payment["paid_at"] = payment.get("paid_at") or iso(now())
        self.store.put("payments", payment)
        if payment["kind"] in ("split_share", "split_cover"):
            await self.splits.on_payment(payment, merchant)
        elif status == "succeeded":
            await self._on_paid(payment, merchant)
        elif status == "canceled":
            await self._on_payment_canceled(payment)
        return payment

    async def _on_payment_canceled(self, payment: dict) -> None:
        order = self.store.get("orders", payment["order_id"])
        chat = self.store.get("chats", order.get("chat_id") or "")
        if chat and order["status"] == "awaiting_payment":
            merchant = self.merchant(order["merchant_id"])
            link = await self._auto_renew(order, merchant) if payment["kind"] in ("payment", "invoice") else None
            if link:
                until = self._local_time(merchant, link.get("expires_at"))
                self.add_message(
                    chat,
                    "agent",
                    "Оплата не прошла или ссылка истекла, поэтому я выставил новую."
                    + (f" Она действует до {until}." if until else ""),
                    [{"type": "payment_link", "payment_link": link}],
                )
                return
            text = (
                "Списание с сохранённой карты не прошло. Можно оплатить этот период разово по ссылке "
                "или отключить абонемент."
                if order.get("subscription_id")
                else "Оплата не прошла или ссылка истекла. Могу выставить новую ссылку."
            )
            self.add_message(
                chat,
                "agent",
                text,
                [
                    {
                        "type": "payment_status",
                        "payment_id": payment["id"],
                        "status": "canceled",
                        "amount": payment["amount"],
                    },
                    {"type": "order", "order": self.order_summary(order)},
                ],
            )

    async def _on_paid(self, payment: dict, merchant: MerchantConfig) -> None:
        async with self._order_locks[payment["order_id"]]:
            order = self.store.get("orders", payment["order_id"])
            chat = self.store.get("chats", order.get("chat_id") or "")
            paid = to_decimal(order["paid_amount"]) + to_decimal(payment["amount"])
            self._touch(order, paid_amount=amount(paid))
            status_block = {
                "type": "payment_status",
                "payment_id": payment["id"],
                "status": "succeeded",
                "amount": payment["amount"],
            }
            if order["status"] != "awaiting_payment":
                # Оплатили отменённый или уже оплаченный заказ — деньги возвращаем сами.
                refund = await self._refund(
                    order, merchant, to_decimal(payment["amount"]), "Возврат: заказ уже отменён или оплачен", payment
                )
                if chat:
                    self.add_message(
                        chat,
                        "agent",
                        f"Пришла оплата {human(payment['amount'])} по заказу {order['number']}, "
                        f"но он уже {_status_word(order['status'])}. Деньги возвращены автоматически.",
                        [status_block],
                    )
                log.info("late payment %s refunded with %s", payment["id"], refund and refund["id"])
                return

            provider_payment_id = payment.get("provider_payment_id") or payment["id"]
            booking, problem = await self._book(order, merchant, provider_payment_id)
            if booking is None:
                text = f"Оплата прошла, но {_catalog_problem(problem)}"
                if merchant.rules.auto_refund_if_booking_failed:
                    await self._refund(
                        order,
                        merchant,
                        to_decimal(payment["amount"]),
                        f"Не удалось подтвердить бронь по заказу {order['number']}",
                        payment,
                    )
                    self._touch(order, status="canceled")
                    text += f" Возврат {human(payment['amount'])} уже оформлен — деньги вернутся на карту."
                else:
                    self._touch(order, status="paid")
                    text += f" Заказ передан сотрудникам: {merchant.agent.escalation_contact} свяжется с вами."
                if chat:
                    self.add_message(
                        chat, "agent", text, [status_block, {"type": "order", "order": self.order_summary(order)}]
                    )
                    self._remember(chat, f"[система] {text}")
                return

            self._touch(order, status="paid", booking_id=booking.get("id"))
            receipt_note = await self._receipt_note(merchant, provider_payment_id, order)
            receipt_note += self._after_subscription_payment(order, payment)
            if chat:
                text = f"Оплата {human(payment['amount'])} прошла. Заказ {order['number']} подтверждён.{receipt_note}"
                self.add_message(
                    chat, "agent", text, [status_block, {"type": "order", "order": self.order_summary(order)}]
                )
                self._remember(chat, f"[система] Заказ {order['number']} оплачен и подтверждён.")

    async def _book(
        self, order: dict, merchant: MerchantConfig, payment_ref: str
    ) -> tuple[dict | None, CatalogError | None]:
        """Бронь после оплаты. Резерв истёк — пробуем один раз заново: пересчёт, резерв, бронь."""
        catalog = self.catalogs.for_merchant(merchant)
        problem = None
        for attempt in range(2):
            try:
                if attempt or not order.get("hold_id"):
                    hold = await self._hold(merchant, order)
                    self._touch(order, hold_id=hold["id"], hold_expires_at=hold.get("expires_at"))
                booking = await catalog.create_booking(
                    order["hold_id"], order["id"], payment_ref, self._guest_block(order), order.get("comment")
                )
                return booking, None
            except CatalogError as exc:
                problem = exc
                log.warning("booking for %s failed (attempt %s): %s", order["id"], attempt, exc)
        return None, problem

    async def _receipt_note(self, merchant: MerchantConfig, payment_id: str, order: dict) -> str:
        if not merchant.receipt.enabled:
            return ""
        contact = order.get("contact") or {}
        target = contact.get("email") or contact.get("phone")
        try:
            receipts = await self.gateway.get_receipts(merchant, payment_id=payment_id)
        except PaymentProviderError:
            receipts = []
        self._merge_receipts(order, receipts, announce=False)
        self._watch_receipts(order)
        return f" Чек отправим на {target}." if target else ""

    # ------------------------------------------------------------------ чеки

    RECEIPT_WATCH = timedelta(minutes=30)
    RECEIPT_EVERY = timedelta(seconds=20)
    RECEIPT_FIELDS = ("id", "type", "status", "fiscal_document_number", "registered_at", "payment_id", "refund_id")

    def _watch_receipts(self, order: dict) -> None:
        """Чек в ЮKassa регистрируется не сразу: следим за статусом ещё 30 минут после операции."""
        self._touch(order, receipts_watch_until=iso(now() + self.RECEIPT_WATCH))

    def _merge_receipts(self, order: dict, fetched: list[dict], *, announce: bool = True) -> list[tuple[str, dict]]:
        """Сливает свежие чеки в заказ. Возвращает переходы статуса: ("succeeded" | "canceled", чек)."""
        known = {r["id"]: r for r in order.get("receipts") or []}
        changes = []
        for raw in fetched:
            receipt = {k: raw.get(k) for k in self.RECEIPT_FIELDS if raw.get(k) is not None}
            if not receipt.get("id"):
                continue
            before = known.get(receipt["id"], {}).get("status")
            known[receipt["id"]] = receipt
            if announce and receipt.get("status") in ("succeeded", "canceled") and before != receipt["status"]:
                changes.append((receipt["status"], receipt))
        self._touch(order, receipts=list(known.values()))
        return changes

    async def refresh_receipts(self) -> None:
        moment = now()
        for order in self.store.find("orders", "status IN ('paid', 'canceled', 'completed')"):
            until = parse_dt(order.get("receipts_watch_until"))
            checked = parse_dt(order.get("receipts_checked_at"))
            if not until or until < moment or (checked and moment - checked < self.RECEIPT_EVERY):
                continue
            merchant = self.merchant(order["merchant_id"])
            if not merchant.receipt.enabled:
                continue
            self._touch(order, receipts_checked_at=iso(moment))
            fetched: list[dict] = []
            refunds = self.store.find("refunds", "order_id = ?", (order["id"],))
            payments = self.store.find("payments", "order_id = ? AND status = 'succeeded'", (order["id"],))
            try:
                for payment in payments:
                    pid = payment.get("provider_payment_id") or payment["id"]
                    fetched += await self.gateway.get_receipts(merchant, payment_id=pid)
                for refund in refunds:
                    fetched += await self.gateway.get_receipts(merchant, refund_id=refund["id"])
            except PaymentProviderError as exc:
                log.info("receipts for %s: %s", order["id"], exc)
                continue
            order = self.store.get("orders", order["id"])
            changes = self._merge_receipts(order, fetched)
            chat = self.store.get("chats", order.get("chat_id") or "")
            for status, receipt in changes:
                kind = "возврата" if receipt.get("type") == "refund" else "оплаты"
                if status == "succeeded" and chat:
                    number = receipt.get("fiscal_document_number")
                    self.add_message(
                        chat,
                        "agent",
                        f"Чек {kind} по заказу {order['number']} зарегистрирован"
                        + (f", ФД № {number}." if number else "."),
                    )
                elif status == "canceled" and chat:
                    self.escalate(chat, f"Чек {kind} по заказу {order['number']} не зарегистрирован", "agent")
            receipts = order.get("receipts") or []
            has_payment_receipt = any(r.get("type") == "payment" for r in receipts)
            refunds_with_receipt = {r.get("refund_id") for r in receipts if r.get("refund_id")}
            done = (
                all(r.get("status") in ("succeeded", "canceled") for r in receipts)
                and (has_payment_receipt or not payments)
                and all(refund["id"] in refunds_with_receipt for refund in refunds)
            )
            if done:
                self._touch(order, receipts_watch_until=None)

    async def poll_payments(self) -> None:
        await self.bill_due_subscriptions()
        await self.refresh_receipts()
        await self.splits.tick()
        for payment in self.store.find("payments", "status IN ('pending', 'waiting_for_capture')"):
            try:
                await self.refresh_payment(payment)
            except PaymentProviderError as exc:
                log.info("poll %s: %s", payment["id"], exc)
            except Exception:
                log.exception("poll %s failed", payment["id"])
        self.nudge_unpaid()

    def nudge_unpaid(self) -> None:
        """Напоминает гостю о неоплаченной ссылке, один раз на платёж. Шаблонный текст, без LLM."""
        for payment in self.store.find("payments", "status = 'pending'"):
            if payment.get("kind") not in ("payment", "invoice") or payment.get("reminded_at"):
                continue
            merchant = self.merchant(payment["merchant_id"])
            minutes = merchant.rules.payment_reminder_minutes
            created, expires = parse_dt(payment.get("created_at")), parse_dt(payment.get("expires_at"))
            if not minutes or not created or created > now() - timedelta(minutes=minutes):
                continue
            if not payment.get("payment_url") or (expires and expires < now() + timedelta(minutes=2)):
                continue  # ссылка вот-вот истечёт: дальше сработает автопродление
            payment["reminded_at"] = iso(now())
            self.store.put("payments", payment)
            order = self.store.get("orders", payment["order_id"]) or {}
            chat = self.store.get("chats", order.get("chat_id") or "")
            if not chat or order.get("status") != "awaiting_payment" or order.get("subscription_id"):
                continue
            until = self._local_time(merchant, payment.get("expires_at"))
            text = f"Напоминаю: заказ {order['number']} ждёт оплаты." + (
                f" Ссылка действует до {until}." if until else ""
            )
            self.add_message(chat, "agent", text, [{"type": "payment_link", "payment_link": self._link_view(payment)}])

    async def _auto_renew(self, order: dict, merchant: MerchantConfig) -> dict | None:
        """Ссылка истекла или оплата не прошла: один раз выставляет новую. Деньги без оплаты гостем не двигаются."""
        if (
            order.get("subscription_id")
            or order.get("auto_renewed_at")
            or not merchant.rules.auto_renew_payment_link
            or self.store.find("payments", "order_id = ? AND status = 'pending'", (order["id"],))
        ):
            return None
        # Флаг ставим до первого await: второй вызов на том же заказе уже не пройдёт проверку.
        self._touch(order, auto_renewed_at=iso(now()))
        try:
            return await self._fresh_link(order, merchant)
        except (CatalogError, PaymentProviderError) as exc:
            log.info("auto renew %s: %s", order["id"], exc)
            return None

    async def run_payment_watcher(self, stop: asyncio.Event) -> None:
        while not stop.is_set():
            await self.poll_payments()
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(stop.wait(), timeout=self.settings.payment_poll_seconds)

    # ----------------------------------------------------------- отмена и возврат

    async def request_cancel(self, guest: dict, order_id: str, reason: str | None, chat: dict | None = None) -> dict:
        order = self._order_for(guest, order_id)
        merchant = self.merchant(order["merchant_id"])
        if order["status"] not in ("awaiting_payment", "paid"):
            raise conflict("wrong_order_status", f"Заказ {_status_word(order['status'])}, отменить нельзя")
        warnings: list[str] = []
        refund_total = Decimal(0)
        if order["status"] == "paid":
            refund_total = to_decimal(order["paid_amount"]) - to_decimal(order["refunded_amount"])
            if order.get("booking_id"):
                try:
                    terms = await self.catalogs.for_merchant(merchant).get_cancellation_terms(order["booking_id"])
                except CatalogError as exc:
                    raise ApiError(502, "catalog_error", _catalog_problem(exc)) from exc
                if not terms.get("cancellable", True):
                    raise conflict("not_cancellable", terms.get("explanation") or "Этот заказ уже нельзя отменить")
                refund_total = min(refund_total, to_decimal(terms.get("refund_amount", refund_total)))
                if terms.get("explanation"):
                    warnings.append(terms["explanation"])
                if to_decimal(terms.get("fee_amount", 0)) > 0:
                    warnings.append(f"Удержание по правилам продавца: {human(terms['fee_amount'])}")
            if refund_total > 0:
                warnings.append(
                    f"Вернём {human(refund_total)} на способ оплаты, чек возврата придёт на почту или телефон"
                )
            else:
                warnings.append("Возвращать нечего: заказ был бесплатным или удержание равно сумме")
        else:
            warnings.append("Оплата ещё не поступила — ничего не спишем")
        chat_id = chat["id"] if chat else None
        conf = {
            "id": new_id("cnf"),
            "guest_id": guest["id"],
            "status": "pending",
            "action": "cancel_order",
            "title": f"Отменить заказ {order['number']}",
            "merchant": merchant.ref(),
            "items": order["items"],
            "total": amount(refund_total),
            "order_id": order["id"],
            "warnings": warnings,
            "expires_at": iso(now() + timedelta(minutes=merchant.rules.confirmation_ttl_minutes)),
            "created_at": iso(now()),
            "reason": (reason or "")[:250],
        }
        if chat_id:
            conf["chat_id"] = chat_id
        self.store.put("confirmations", conf)
        return conf

    async def _approve_cancel(self, conf: dict, order: dict, merchant: MerchantConfig, chat: dict | None) -> dict:
        order = self.store.get("orders", order["id"])
        if order["status"] not in ("awaiting_payment", "paid"):
            raise conflict("wrong_order_status", "Заказ уже нельзя отменить")
        catalog = self.catalogs.for_merchant(merchant)
        refund_total = to_decimal(conf["total"])
        reason = conf.get("reason") or "Отмена по просьбе гостя"
        if order.get("booking_id"):
            result = await catalog.cancel_booking(order["booking_id"], reason)
            if result.get("refund_amount") is not None:
                refund_total = min(refund_total, to_decimal(result["refund_amount"]))
        elif order.get("hold_id"):
            await catalog.release_hold(order["hold_id"])
        refund = None
        if order["status"] == "paid" and refund_total > 0:
            refund = await self._refund(order, merchant, refund_total, f"Отмена заказа {order['number']}: {reason}")
        self._touch(order, status="canceled")
        target = chat or self.store.get("chats", order.get("chat_id") or "")
        messages = []
        text = f"Заказ {order['number']} отменён."
        if refund:
            text += f" Возврат {human(refund_total)} оформлен, деньги придут на карту."
        if target:
            messages.append(
                self.add_message(target, "agent", text, [{"type": "order", "order": self.order_summary(order)}])
            )
            self._remember(target, f"[система] {text}")
        return {"order": self.order_summary(order), "messages": messages}

    # ------------------------------------------------- возврат сверх правил

    def request_refund_exception(self, guest: dict, order_id: str, reason: str, chat: dict | None) -> dict:
        """Гость просит вернуть удержание после отмены. Решает сотрудник, модель деньги не двигает."""
        order = self._order_for(guest, order_id)
        merchant = self.merchant(order["merchant_id"])
        if order["status"] != "canceled":
            raise ToolUserError(
                "Сначала отмени заказ по правилам (request_cancellation), потом проси вернуть удержание"
            )
        rest = to_decimal(order["paid_amount"]) - to_decimal(order["refunded_amount"])
        if rest <= 0:
            raise ToolUserError("По этому заказу всё уже возвращено, просить нечего")
        if not (merchant.staff.telegram_chat_id or merchant.staff.max_chat_id):
            raise ToolUserError("У продавца нет чата сотрудника для таких решений — вызови call_human")
        for existing in self.store.find("confirmations", "guest_id = ? AND status = 'pending'", (guest["id"],)):
            if existing.get("action") == "staff_refund" and existing.get("order_id") == order_id:
                return existing
        approval = {
            "id": new_id("apr"),
            "guest_id": guest["id"],
            "status": "pending",
            "action": "staff_refund",
            "title": f"Вернуть удержание по заказу {order['number']}",
            "merchant": merchant.ref(),
            "total": amount(rest),
            "order_id": order_id,
            "reason": (reason or "")[:250],
            "chat_id": (chat or {}).get("id") or order.get("chat_id"),
            "created_at": iso(now()),
            "expires_at": iso(now() + timedelta(days=2)),
        }
        self.store.put("confirmations", approval)
        for listener in self.approval_listeners:
            try:
                listener(merchant, approval)
            except Exception:
                log.exception("approval listener failed")
        return approval

    async def decide_refund_exception(self, merchant: MerchantConfig, approval_id: str, approve: bool) -> dict:
        approval = self.store.get("confirmations", approval_id)
        if not approval or approval.get("action") != "staff_refund" or approval["merchant"]["id"] != merchant.id:
            raise not_found("Заявка не найдена")
        decided = self.store.compare_and_set(
            "confirmations", approval_id, "status", "pending", "approved" if approve else "rejected"
        )
        if decided is None:
            raise conflict("confirmation_already_decided", "По этой заявке уже принято решение")
        order = self.store.get("orders", approval["order_id"])
        chat = self.store.get("chats", approval.get("chat_id") or "")
        if approve:
            rest = to_decimal(order["paid_amount"]) - to_decimal(order["refunded_amount"])
            if rest > 0:
                await self._refund(order, merchant, rest, f"Возврат удержания по заказу {order['number']}")
            text = f"Сотрудник одобрил возврат {human(rest)} по заказу {order['number']}. Деньги придут на карту."
        else:
            text = f"Сотрудник не одобрил дополнительный возврат по заказу {order['number']}."
        if chat:
            self.add_message(chat, "agent", text)
            self._remember(chat, f"[система] {text}")
        return decided

    async def _refund(
        self,
        order: dict,
        merchant: MerchantConfig,
        refund_total: Decimal,
        reason: str,
        payment: dict | None = None,
        *,
        items: list[dict] | None = None,
        customer: dict | None = None,
    ) -> dict | None:
        if payment is None:
            paid = self.store.find("payments", "order_id = ? AND status = 'succeeded'", (order["id"],))
            if not paid:
                return None
            payment = paid[-1]
        if customer is None:
            contact = order.get("contact") or {}
            customer = customer_block(contact.get("email"), contact.get("phone"))
        receipt = build_refund_receipt(merchant, items or order["items"], refund_total, customer)
        provider_id = payment.get("provider_payment_id") or payment["id"]
        info = await self.gateway.create_refund(
            merchant, payment_id=provider_id, total=refund_total, description=reason, receipt=receipt
        )
        refund = {
            "id": info.id,
            "order_id": order["id"],
            "payment_id": payment["id"],
            "status": info.status,
            "amount": info.amount,
            "reason": reason[:250],
            "created_at": info.created_at or iso(now()),
        }
        self.store.put("refunds", refund)
        refunded = to_decimal(order["refunded_amount"]) + to_decimal(info.amount)
        self._touch(order, refunded_amount=amount(refunded))
        if merchant.receipt.enabled:
            self._watch_receipts(order)
        return refund

    # --------------------------------------------------------------- абонементы

    def _spawn(self, coro) -> None:
        task = asyncio.get_running_loop().create_task(coro)
        self._background.add(task)
        task.add_done_callback(self._background.discard)

    async def _refresh_quietly(self, payment: dict) -> None:
        try:
            await self.refresh_payment(payment)
        except Exception:
            log.exception("refresh %s failed", payment["id"])

    async def propose_subscription(
        self, chat: dict, guest: dict, merchant: MerchantConfig, product_id: str, variant_id: str | None, title: str
    ) -> dict:
        plan = merchant.subscription
        if not plan.enabled:
            raise ToolUserError("У этого продавца нет абонементов")
        product = await self.catalogs.for_merchant(merchant).get_product(product_id)
        if plan.categories and product.get("category_id") not in plan.categories:
            raise ToolUserError(
                "Этот товар не продаётся абонементом. Подойдут категории: " + ", ".join(plan.categories)
            )
        active = self.store.find(
            "subscriptions", "guest_id = ? AND merchant_id = ? AND status = 'active'", (guest["id"], merchant.id)
        )
        if any(sub["product_id"] == product_id for sub in active):
            raise ToolUserError("У гостя уже есть активный абонемент на это. Покажи его через my_subscriptions")
        item = {"product_id": product_id, "quantity": 1}
        if variant_id:
            item["variant_id"] = variant_id
        return await self.propose_order(
            chat, guest, merchant, [item], None, title, None, subscription={"period_days": plan.period_days}
        )

    def _after_subscription_payment(self, order: dict, payment: dict) -> str:
        """После оплаты: первый платёж создаёт абонемент, повторный двигает дату следующего списания."""
        if order.get("subscription_id"):
            sub = self.store.get("subscriptions", order["subscription_id"])
            # Оплаченный период продолжается с даты прошлого срока, даже если продлили досрочно.
            base = max(now(), parse_dt(sub["next_charge_at"]))
            sub["next_charge_at"] = iso(base + timedelta(days=sub["period_days"]))
            sub["last_charged_at"] = iso(now())
            sub.pop("pending_confirmation_id", None)
            sub.setdefault("order_ids", []).append(order["id"])
            self.store.put("subscriptions", sub)
            return f" Абонемент продлён, следующее списание — {sub['next_charge_at'][:10]}."
        plan = order.get("subscription_plan")
        if not plan:
            return ""
        method_id = payment.get("payment_method_id")
        if not method_id:
            return " Карту сохранить не удалось — следующий месяц оплатите по ссылке."
        line = order["items"][0]
        sub = {
            "id": new_id("sub"),
            "guest_id": order["guest_id"],
            "merchant_id": order["merchant_id"],
            "chat_id": order.get("chat_id"),
            "status": "active",
            "title": order["title"],
            "product_id": line["product_id"],
            "variant_id": line.get("variant_id"),
            "amount": order["total"],
            "period_days": plan["period_days"],
            "payment_method_id": method_id,
            "created_at": iso(now()),
            "next_charge_at": iso(now() + timedelta(days=plan["period_days"])),
            "order_ids": [order["id"]],
            "contact": order.get("contact"),
        }
        self.store.put("subscriptions", sub)
        self._touch(order, subscription_id=sub["id"])
        return f" Абонемент оформлен, следующее списание — {sub['next_charge_at'][:10]}, после вашего подтверждения."

    def subscription_view(self, sub: dict) -> dict:
        view = {
            "id": sub["id"],
            "merchant": self.merchant(sub["merchant_id"]).ref(),
            "title": sub["title"],
            "status": sub["status"],
            "amount": sub["amount"],
            "period_days": sub["period_days"],
            "created_at": sub["created_at"],
        }
        if sub["status"] == "active":
            view["next_charge_at"] = sub["next_charge_at"]
        for key in ("last_charged_at", "canceled_at"):
            if sub.get(key):
                view[key] = sub[key]
        return view

    def list_subscriptions(self, guest: dict, merchant_id: str | None = None) -> list[dict]:
        where, params = "guest_id = ?", [guest["id"]]
        if merchant_id:
            where += " AND merchant_id = ?"
            params.append(merchant_id)
        return self.store.find("subscriptions", where, tuple(params))

    def cancel_subscription(self, guest: dict, subscription_id: str) -> dict:
        sub = self.store.get("subscriptions", subscription_id)
        if not sub or sub["guest_id"] != guest["id"]:
            raise not_found("Абонемент не найден")
        if sub["status"] == "active":
            sub |= {"status": "canceled", "canceled_at": iso(now())}
            pending = sub.pop("pending_confirmation_id", None)
            self.store.put("subscriptions", sub)
            conf = self.store.get("confirmations", pending) if pending else None
            if conf and conf["status"] == "pending":
                self._expire_confirmation(conf)
            chat = self.store.get("chats", sub.get("chat_id") or "")
            if chat:
                self._remember(chat, f"[система] Абонемент «{sub['title']}» отключён, списаний больше не будет.")
        return sub

    async def bill_subscription(self, sub: dict) -> dict:
        """Карточка «списать за следующий период». Без подтверждения гостя денег не берём."""
        if sub["status"] != "active":
            raise conflict("wrong_subscription_status", "Абонемент отключён")
        pending = self.store.get("confirmations", sub.get("pending_confirmation_id") or "")
        if pending and pending["status"] == "pending" and parse_dt(pending["expires_at"]) < now():
            self._expire_confirmation(pending)
            pending = None
        if pending and pending["status"] in ("pending", "processing"):
            return pending
        merchant = self.merchant(sub["merchant_id"])
        chat = self.store.get("chats", sub.get("chat_id") or "")
        guest = self.store.get("guests", sub["guest_id"])
        if not chat or not guest:
            raise conflict("wrong_subscription_status", "Нет чата, чтобы спросить гостя")
        item = {"product_id": sub["product_id"], "quantity": 1}
        if sub.get("variant_id"):
            item["variant_id"] = sub["variant_id"]
        try:
            conf = await self.propose_order(
                chat, guest, merchant, [item], None, f"{sub['title']}: следующий период", None
            )
        except ToolUserError as exc:
            raise conflict("wrong_subscription_status", str(exc)) from exc
        order = self.store.get("orders", conf["order_id"])
        self._touch(order, subscription_id=sub["id"])
        conf["action"] = "recurring_charge"
        conf["warnings"] = [
            f"Спишем {human(conf['total'])} с сохранённой карты, ничего вводить не нужно",
            "Если не хотите продлевать — нажмите «Отмена» или попросите отключить абонемент",
        ]
        self.store.put("confirmations", conf)
        sub["pending_confirmation_id"] = conf["id"]
        self.store.put("subscriptions", sub)
        self.add_message(
            chat,
            "agent",
            f"Пора продлить «{sub['title']}». Подтвердите списание за следующий период.",
            [{"type": "confirmation", "confirmation": self.confirmation_view(conf)}],
        )
        self._remember(chat, f"[система] Предложено продление абонемента «{sub['title']}» на {human(conf['total'])}.")
        return conf

    async def bill_due_subscriptions(self) -> None:
        moment = iso(now())
        for sub in self.store.find("subscriptions", "status = 'active'"):
            if sub["next_charge_at"] <= moment:
                try:
                    await self.bill_subscription(sub)
                except (ApiError, CatalogError) as exc:
                    log.warning("bill subscription %s: %s", sub["id"], exc)

    def staff_subscription(self, merchant: MerchantConfig, subscription_id: str) -> dict:
        sub = self.store.get("subscriptions", subscription_id)
        if not sub or sub["merchant_id"] != merchant.id:
            raise not_found("Абонемент не найден")
        return sub

    # ------------------------------------------------------- эскалация и сотрудник

    def escalate(self, chat: dict, reason: str, source: str) -> tuple[dict, bool]:
        """Помечает чат для сотрудника. Повторный вызов при открытой эскалации ничего не создаёт."""
        fresh = self.store.get("chats", chat["id"]) or chat
        current = fresh.get("escalation")
        if current and current["status"] == "open":
            return current, False
        escalation = {
            "status": "open",
            "reason": (reason or "Гость попросил позвать человека")[:300],
            "source": source,
            "created_at": iso(now()),
        }
        fresh["escalation"] = escalation
        self.store.put("chats", fresh)
        chat["escalation"] = escalation
        self._remember(fresh, f"[система] Чат передан сотруднику продавца: {escalation['reason']}")
        merchant = self.merchant(fresh["merchant_id"])
        log.warning("escalation chat=%s merchant=%s: %s", fresh["id"], merchant.id, escalation["reason"])
        if merchant.staff.webhook_url:
            task = asyncio.get_running_loop().create_task(self._notify_staff(merchant, fresh))
            self._background.add(task)
            task.add_done_callback(self._background.discard)
        for listener in self.escalation_listeners:
            try:
                listener(merchant, fresh, escalation)
            except Exception:  # канал не должен ронять эскалацию
                log.exception("escalation listener failed")
        return escalation, True

    async def escalate_from_guest(self, guest: dict, chat_id: str, reason: str | None) -> list[dict]:
        chat = self.chat_for(guest, chat_id)
        merchant = self.merchant(chat["merchant_id"])
        _, created = self.escalate(chat, reason or "", "guest")
        text = (
            f"Передаю ваш вопрос: {merchant.agent.escalation_contact}. Ответ появится здесь, в этом чате."
            if created
            else f"Вопрос уже передан: {merchant.agent.escalation_contact}. Ответ появится здесь, в этом чате."
        )
        return [self.add_message(chat, "agent", text)]

    async def _notify_staff(self, merchant: MerchantConfig, chat: dict) -> None:
        payload = self.escalation_view(chat) | {
            "messages": [
                {"role": m["role"], "text": m.get("text", ""), "created_at": m["created_at"]}
                for m in self.store.last_messages(chat["id"], 10)
            ],
            "staff_chat_url": f"{self.settings.public_base_url.rstrip('/')}/api/v1/staff/merchants/"
            f"{merchant.id}/chats/{chat['id']}",
        }
        try:
            async with httpx.AsyncClient(timeout=5.0) as client:
                response = await client.post(merchant.staff.webhook_url, json=payload)
            log.info("escalation webhook %s -> %s", merchant.id, response.status_code)
        except httpx.HTTPError as exc:
            log.warning("escalation webhook %s failed: %r", merchant.id, exc)

    def escalation_view(self, chat: dict) -> dict:
        escalation = chat["escalation"]
        guest = self.store.get("guests", chat["guest_id"]) or {"id": chat["guest_id"]}
        view = {
            "chat_id": chat["id"],
            "merchant_id": chat["merchant_id"],
            "status": escalation["status"],
            "reason": escalation["reason"],
            "created_at": escalation["created_at"],
            "guest": {k: guest[k] for k in ("id", "name", "phone", "email", "room") if guest.get(k)},
        }
        for key in ("source", "resolved_at"):
            if escalation.get(key):
                view[key] = escalation[key]
        if chat.get("last_message_preview"):
            view["last_message_preview"] = chat["last_message_preview"]
        return view

    def staff_check(self, merchant_id: str, token: str | None) -> MerchantConfig:
        merchant = self.merchant(merchant_id)
        expected = self.settings.secret(merchant.staff.token_env) if merchant.staff.token_env else ""
        if not expected or not token or not hmac.compare_digest(expected, token):
            raise ApiError(401, "unauthorized", "Нужен токен сотрудника этого продавца")
        return merchant

    def staff_chat(self, merchant: MerchantConfig, chat_id: str) -> dict:
        chat = self.store.get("chats", chat_id)
        if not chat or chat["merchant_id"] != merchant.id:
            raise not_found("Чат не найден")
        return chat

    def list_escalations(self, merchant: MerchantConfig, status: str) -> list[dict]:
        chats = self.store.find("chats", "merchant_id = ?", (merchant.id,), "last_message_at DESC")
        items = [
            self.escalation_view(c)
            for c in chats
            if c.get("escalation") and (status == "all" or c["escalation"]["status"] == status)
        ]
        return sorted(items, key=lambda e: e["created_at"], reverse=True)

    def staff_reply(self, merchant: MerchantConfig, chat_id: str, text: str) -> dict:
        chat = self.staff_chat(merchant, chat_id)
        message = self.add_message(chat, "agent", text, author="staff")
        self._remember(chat, f"[система] Сотрудник продавца ответил гостю: {text[:500]}")
        return message

    def resolve_escalation(self, merchant: MerchantConfig, chat_id: str) -> dict:
        chat = self.staff_chat(merchant, chat_id)
        if not chat.get("escalation"):
            raise not_found("В этом чате человека не звали")
        if chat["escalation"]["status"] == "open":
            chat["escalation"] |= {"status": "resolved", "resolved_at": iso(now())}
            self.store.put("chats", chat)
            self._remember(chat, "[система] Сотрудник закрыл обращение, дальше гостю помогаешь ты.")
        return self.escalation_view(chat)

    def operations(self, merchant: MerchantConfig, since: str | None, limit: int) -> list[dict]:
        items = []
        for op in self.store.operations(merchant.id, limit=limit, since=since):
            items.append(
                {
                    "created_at": op["created_at"],
                    "tool": op["tool"],
                    "status": "error" if op["error"] else "ok",
                    "duration_ms": op["duration_ms"],
                    "args": mask_pii(op["args"]),
                    "result": mask_pii(op["result"]) if op["result"] is not None else None,
                    "error": op["error"],
                }
            )
        return items

    # ------------------------------------------------------------ для агента

    def _remember(self, chat: dict, note: str) -> None:
        """Записывает событие в историю модели, чтобы агент знал, что произошло вне диалога."""
        fresh = self.store.get("chats", chat["id"]) or chat
        fresh.setdefault("llm_history", []).append({"role": "user", "content": note})
        self.store.put("chats", fresh)

    async def merchant_report(self, merchant: MerchantConfig, since: str | None, until: str | None) -> dict:
        """Отчёт продавцу: деньги — из ЮKassa (get_payments, get_refunds), воронка агента — из нашей базы."""
        start = parse_dt(since) or now() - timedelta(days=1)
        end = parse_dt(until) or now()
        try:
            payments = await self.gateway.list_payments(merchant, since=start, until=end)
            refunds = await self.gateway.list_refunds(merchant, since=start, until=end)
        except PaymentProviderError as exc:
            raise ApiError(502, "payment_provider_error", str(exc)) from exc

        def total(items: list[dict]) -> Decimal:
            return sum((to_decimal(it.get("amount") or 0) for it in items), Decimal(0))

        paid = [p for p in payments if p.get("status") == "succeeded"]
        refunded = [r for r in refunds if r.get("status") == "succeeded"]
        ours = {
            p.get("provider_payment_id") or p["id"]
            for p in self.store.find("payments", "status = 'succeeded'")
            if p.get("merchant_id") == merchant.id
        }
        via_agent = [p for p in paid if str(p.get("id")) in ours]
        orders = [
            o
            for o in self.store.find("orders", "merchant_id = ? AND created_at >= ?", (merchant.id, iso(start)))
            if parse_dt(o["created_at"]) <= end
        ]
        orders_paid = [o for o in orders if to_decimal(o.get("paid_amount") or 0) > 0]

        yookassa = {
            "payments": len(payments),
            "payments_succeeded": len(paid),
            "revenue": amount(total(paid)),
            "refunds": len(refunded),
            "refunded": amount(total(refunded)),
        }
        if paid:
            yookassa["average_check"] = amount(total(paid) / len(paid))
        agent = {
            "orders": len(orders),
            "orders_paid": len(orders_paid),
            "payments": len(via_agent),
            "revenue": amount(total(via_agent)),
        }
        if orders:
            agent["conversion"] = round(len(orders_paid) / len(orders), 3)
        if paid and total(paid):
            agent["revenue_share"] = round(float(total(via_agent) / total(paid)), 3)
        return {
            "merchant": merchant.ref(),
            "since": iso(start),
            "until": iso(end),
            "yookassa": yookassa,
            "agent": agent,
        }

    def spending(self, guest: dict, merchant_id: str) -> dict:
        """Сколько гость потратил у продавца — только по его собственным заказам из нашей базы."""
        orders = self.store.find("orders", "guest_id = ? AND merchant_id = ?", (guest["id"], merchant_id), "created_at")
        rows, total = [], Decimal(0)
        for order in orders:
            net = to_decimal(order["paid_amount"]) - to_decimal(order["refunded_amount"])
            if to_decimal(order["paid_amount"]) <= 0:
                continue
            total += net
            rows.append(
                {
                    "number": order["number"],
                    "title": order["title"],
                    "paid": order["paid_amount"]["value"],
                    "refunded": order["refunded_amount"]["value"],
                    "net": f"{net:.2f}",
                    "status": order["status"],
                    "date": order["created_at"][:10],
                }
            )
        return {"total": f"{total:.2f}", "orders": rows}

    def my_orders_brief(self, guest: dict, merchant_id: str) -> list[dict]:
        orders = self.store.find(
            "orders", "guest_id = ? AND merchant_id = ?", (guest["id"], merchant_id), "created_at DESC", 10
        )
        return [
            {
                "order_id": o["id"],
                "number": o["number"],
                "status": o["status"],
                "title": o["title"],
                "total": o["total"]["value"],
                "paid": o["paid_amount"]["value"],
                "refunded": o["refunded_amount"]["value"],
                "starts_at": o.get("starts_at"),
            }
            for o in orders
        ]


def _order_item(line: dict) -> dict:
    item = {
        "product_id": line["product_id"],
        "title": line["title"],
        "quantity": int(line.get("quantity") or 1),
        "unit_price": amount(line["unit_price"]),
        "amount": amount(line["amount"]),
    }
    for key in ("variant_id", "starts_at", "ends_at"):
        if line.get(key):
            item[key] = line[key]
    return item


def _default_title(lines: list[dict]) -> str:
    if not lines:
        return "Заказ"
    title = lines[0]["title"]
    if len(lines) > 1:
        title += f" и ещё {len(lines) - 1}"
    return title[:80]


def _catalog_problem(exc: CatalogError | None) -> str:
    if exc is None:
        return "продавец не подтвердил заказ."
    if exc.code == "unavailable":
        reasons = [i.get("reason") for i in exc.details.get("items", []) if i.get("reason")]
        return ("это уже недоступно: " + "; ".join(reasons) + ".") if reasons else "это уже недоступно."
    if exc.code == "price_changed":
        return exc.message + "."
    if exc.code == "catalog_unavailable":
        return "система продавца сейчас не отвечает."
    text = exc.message.rstrip(".")
    return (text[:1].lower() + text[1:] + ".") if text else "продавец не подтвердил заказ."


def _status_word(status: str) -> str:
    return {
        "awaiting_confirmation": "ещё не подтверждён",
        "awaiting_payment": "ждёт оплаты",
        "paid": "уже оплачен",
        "completed": "уже выполнен",
        "canceled": "отменён",
        "collecting": "оплачивается вскладчину",
    }.get(status, status)


def _mask_email(value: str) -> str:
    name, _, domain = value.partition("@")
    return (name[:1] + "***@" + domain) if domain else "***"


def _mask_phone(value: str) -> str:
    digits = "".join(ch for ch in value if ch.isdigit())
    return digits[:1] + "***" + digits[-2:] if len(digits) > 4 else "***"


def mask_pii(value: Any) -> Any:
    """Маскирует почту, телефон и ФИО покупателя в журнале операций."""
    if isinstance(value, dict):
        masked = {}
        for key, item in value.items():
            if key == "email" and isinstance(item, str):
                masked[key] = _mask_email(item)
            elif key == "phone" and isinstance(item, str):
                masked[key] = _mask_phone(item)
            elif key == "full_name" and isinstance(item, str):
                masked[key] = item[:1] + "***"
            else:
                masked[key] = mask_pii(item)
        return masked
    if isinstance(value, list):
        return [mask_pii(v) for v in value]
    return value
