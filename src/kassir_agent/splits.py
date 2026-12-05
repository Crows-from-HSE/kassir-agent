"""Оплата вскладчину: организатор открывает сбор, каждый платит свою долю по общей ссылке.

Правила (docs/architecture.md):
- доли считает код; при равном делении остаток копеек достаётся организатору;
- платёж за долю создаётся, только когда участник нажал «Оплатить», повтор с тем же ключом — тот же платёж;
- пока платёж доли ждёт оплаты, доля занята; не оплатили — снова свободна;
- по сроку решает организатор: доплатить свободные доли одним платежом или отменить сбор с возвратами.
"""

from __future__ import annotations

import asyncio
import logging
import re
import secrets
from collections import defaultdict
from datetime import timedelta
from decimal import Decimal
from typing import TYPE_CHECKING, Any
from zoneinfo import ZoneInfo

from kassir_agent.catalog import CatalogError
from kassir_agent.errors import ApiError, conflict, not_found
from kassir_agent.ids import iso, new_id, now, parse_dt
from kassir_agent.merchants import MerchantConfig
from kassir_agent.money import amount, human, to_decimal
from kassir_agent.payments.gateway import PaymentProviderError, link_expiry
from kassir_agent.payments.receipts import ReceiptError, build_receipt, customer_block

if TYPE_CHECKING:
    from kassir_agent.service import Concierge

log = logging.getLogger(__name__)

DONE_SHARE = ("paid", "covered")
OPEN_SPLIT = ("collecting", "expired")


def unprocessable(message: str) -> ApiError:
    return ApiError(422, "validation_error", message)


def forbidden(message: str = "Управлять сбором может только организатор") -> ApiError:
    return ApiError(403, "forbidden", message)


class SplitManager:
    def __init__(self, concierge: Concierge):
        self.c = concierge
        self._locks: dict[str, asyncio.Lock] = defaultdict(asyncio.Lock)

    # ------------------------------------------------------------------ виды

    def _public_url(self, split: dict) -> str | None:
        if not split.get("public_token"):
            return None
        return f"{self.c.settings.frontend_url.rstrip('/')}/s/{split['public_token']}"

    @staticmethod
    def _collected(split: dict) -> Decimal:
        return sum((to_decimal(s["amount"]) for s in split["shares"] if s["status"] in DONE_SHARE), Decimal(0))

    def summary(self, split: dict) -> dict:
        view = {
            "id": split["id"],
            "status": split["status"],
            "title": split["title"],
            "total": split["total"],
            "collected": amount(self._collected(split)),
            "shares_total": len(split["shares"]),
            "shares_paid": sum(1 for s in split["shares"] if s["status"] in DONE_SHARE),
            "deadline": split["deadline"],
        }
        if url := self._public_url(split):
            view["public_url"] = url
        return view

    def view(self, split: dict) -> dict:
        collected = self._collected(split)
        view = {
            "id": split["id"],
            "order_id": split["order_id"],
            "status": split["status"],
            "title": split["title"],
            "merchant": self.c.merchant(split["merchant_id"]).ref(),
            "total": split["total"],
            "collected": amount(collected),
            "remaining": amount(max(to_decimal(split["total"]) - collected, Decimal(0))),
            "mode": split["mode"],
            "deadline": split["deadline"],
            "created_at": split["created_at"],
            "shares": [self._share_view(s) for s in split["shares"]],
        }
        if url := self._public_url(split):
            view["public_url"] = url
        if split["status"] == "awaiting_confirmation" and split.get("confirmation_id"):
            view["confirmation_id"] = split["confirmation_id"]
        return view

    @staticmethod
    def _share_view(share: dict) -> dict:
        view = {
            "id": share["id"],
            "amount": share["amount"],
            "status": share["status"],
            "is_organizer": share["is_organizer"],
        }
        if share.get("name"):
            view["name"] = share["name"]
        if share.get("paid_at"):
            view["paid_at"] = share["paid_at"]
        return view

    def public_view(self, split: dict) -> dict:
        order = self.c.store.get("orders", split["order_id"])
        organizer = split["shares"][0]
        return {
            "title": split["title"],
            "merchant": self.c.merchant(split["merchant_id"]).ref(),
            "status": split["status"],
            "items": order["items"],
            "total": split["total"],
            "collected": amount(self._collected(split)),
            "organizer_name": organizer.get("name") or "Организатор",
            "deadline": split["deadline"],
            "shares": [
                {k: v for k, v in self._share_view(s).items() if k in ("id", "name", "amount", "status")}
                for s in split["shares"]
            ],
        }

    # -------------------------------------------------------------- доступ

    def _save(self, split: dict) -> dict:
        split["updated_at"] = iso(now())
        self.c.store.put("splits", split)
        return split

    def for_organizer(self, guest: dict, split_id: str) -> dict:
        split = self.c.store.get("splits", split_id)
        if not split:
            raise not_found("Сбор не найден")
        if split["guest_id"] != guest["id"]:
            raise forbidden()
        return self._check_deadline(split)

    def by_token(self, token: str) -> dict:
        found = self.c.store.find("splits", "public_token = ?", (token,), limit=1)
        if not found:
            raise not_found("Сбор не найден или ссылка устарела")
        return self._check_deadline(found[0])

    def for_order(self, order: dict) -> dict | None:
        return self.c.store.get("splits", order["split_id"]) if order.get("split_id") else None

    def _check_deadline(self, split: dict) -> dict:
        if split["status"] == "collecting" and parse_dt(split["deadline"]) <= now():
            split["status"] = "expired"
            self._save(split)
            self._notify_expired(split)
        return split

    # ---------------------------------------------------------- создание

    async def splittable(self, merchant: MerchantConfig, items: list[dict]) -> bool:
        catalog = self.c.catalogs.for_merchant(merchant)
        for item in items:
            try:
                product = await catalog.get_product(item["product_id"])
            except CatalogError:
                return False
            if not product.get("split_allowed"):
                return False
        return True

    async def create(
        self,
        guest: dict,
        order_id: str,
        mode: str,
        participants: list[dict],
        deadline: str,
        chat: dict | None = None,
    ) -> tuple[dict, dict]:
        order = self.c._order_for(guest, order_id)
        merchant = self.c.merchant(order["merchant_id"])
        if order["status"] != "awaiting_payment":
            raise conflict("wrong_order_status", "Разделить можно только заказ, который ждёт оплаты")
        active = self.for_order(order)
        if active and active["status"] in ("awaiting_confirmation", *OPEN_SPLIT, "completed"):
            raise conflict("wrong_split_status", "По этому заказу сбор уже идёт")
        if not (order.get("split_allowed") or await self.splittable(merchant, order["items"])):
            raise conflict("split_not_allowed", "Эти позиции продавец не разрешает оплачивать вскладчину")
        if not 2 <= len(participants) <= 20:
            raise unprocessable("Участников должно быть от 2 до 20")

        moment = parse_dt(deadline)
        if moment is None or moment.tzinfo is None:
            raise unprocessable("deadline: нужна дата и время с часовым поясом")
        if moment < now() + timedelta(minutes=15):
            raise unprocessable("Срок сбора — не раньше чем через 15 минут")
        if order.get("starts_at") and moment > parse_dt(order["starts_at"]):
            raise unprocessable("Срок сбора должен быть не позже начала услуги")

        total = to_decimal(order["total"])
        if mode == "equal":
            kopecks = int(total * 100)
            base, rest = divmod(kopecks, len(participants))
            amounts = [Decimal(base) / 100 for _ in participants]
            amounts[0] += Decimal(rest) / 100  # остаток копеек — организатору
        elif mode == "custom":
            if any(not p.get("amount") for p in participants):
                raise unprocessable("В режиме custom у каждого участника должна быть сумма")
            amounts = [to_decimal(p["amount"]) for p in participants]
            if sum(amounts) != total or any(a <= 0 for a in amounts):
                raise unprocessable(f"Сумма долей должна быть ровно {human(total)}")
        else:
            raise unprocessable("mode: equal или custom")
        if any(a < Decimal("1.00") for a in amounts):
            raise unprocessable("Доля не может быть меньше 1 ₽")

        organizer_name = participants[0].get("name") or (order.get("contact") or {}).get("name")
        shares = []
        for index, (person, share_amount) in enumerate(zip(participants, amounts, strict=True)):
            share = {
                "id": f"shr_{index + 1}",
                "amount": amount(share_amount),
                "status": "free",
                "is_organizer": index == 0,
            }
            name = organizer_name if index == 0 else person.get("name")
            if name:
                share["name"] = name[:50]
                share["preset_name"] = True
            shares.append(share)

        split = {
            "id": new_id("spl"),
            "order_id": order["id"],
            "guest_id": guest["id"],
            "merchant_id": merchant.id,
            "chat_id": (chat or {}).get("id") or order.get("chat_id"),
            "status": "awaiting_confirmation",
            "public_token": None,
            "title": order["title"],
            "mode": mode,
            "total": order["total"],
            "deadline": iso(moment),
            "created_at": iso(now()),
            "shares": shares,
            "idempotency": {},
        }
        local = moment.astimezone(ZoneInfo(merchant.timezone))
        if mode == "equal":
            first = f"{len(shares)} × {human(shares[1]['amount'])}"
            if shares[0]["amount"] != shares[1]["amount"]:
                first += f" (у организатора {human(shares[0]['amount'])})"
        else:
            first = ", ".join(human(s["amount"]) for s in shares)
        warnings = [
            f"Доли: {first}",
            f"Собираем до {local:%d.%m %H:%M}; потом можно доплатить свободные доли или отменить сбор с возвратом",
            "Ссылку на оплату всего заказа больше не используйте: если по ней заплатят, деньги вернём автоматически",
        ]
        conf = {
            "id": new_id("cnf"),
            "guest_id": guest["id"],
            "status": "pending",
            "action": "create_split",
            "title": f"Собрать {len(shares)} долей: {order['title']}"[:80],
            "merchant": merchant.ref(),
            "items": order["items"],
            "total": order["total"],
            "order_id": order["id"],
            "split_id": split["id"],
            "warnings": warnings,
            "expires_at": iso(now() + timedelta(minutes=merchant.rules.confirmation_ttl_minutes)),
            "created_at": iso(now()),
        }
        if split["chat_id"]:
            conf["chat_id"] = split["chat_id"]
        split["confirmation_id"] = conf["id"]
        self._save(split)
        self.c.store.put("confirmations", conf)
        return split, conf

    async def approve_create(self, conf: dict, order: dict, merchant: MerchantConfig, chat: dict | None) -> dict:
        async with self._locks[conf["split_id"]]:
            split = self.c.store.get("splits", conf["split_id"])
            order = self.c.store.get("orders", order["id"])
            if split["status"] != "awaiting_confirmation" or order["status"] != "awaiting_payment":
                raise conflict("wrong_split_status", "Сбор уже нельзя запустить")
            split["status"] = "collecting"
            split["public_token"] = secrets.token_urlsafe(12)
            self._save(split)
            self.c._touch(order, status="collecting", split_id=split["id"])
        messages = []
        if chat:
            messages.append(
                self.c.add_message(
                    chat,
                    "agent",
                    "Сбор открыт. Отправьте ссылку компании — каждый выберет свою долю и оплатит. "
                    "Я пришлю, когда всё соберётся.",
                    [{"type": "split", "split": self.summary(split)}],
                )
            )
            self.c._remember(chat, f"[система] Открыт сбор {split['id']} по заказу {order['number']}.")
        return {"order": self.c.order_summary(order), "messages": messages}

    def on_card_closed(self, conf: dict) -> None:
        """Карточку создания сбора отклонили или она истекла — сбор не начинается."""
        if conf.get("action") != "create_split":
            return
        split = self.c.store.get("splits", conf.get("split_id") or "")
        if split and split["status"] == "awaiting_confirmation":
            split["status"] = "canceled"
            for share in split["shares"]:
                share["status"] = "canceled"
            self._save(split)

    # ------------------------------------------------------------ оплата доли

    async def pay_share(
        self, token: str, share_id: str, idempotence_key: str, payer_name: str | None, payer_email: str | None
    ) -> dict:
        if not idempotence_key or len(idempotence_key) < 8:
            raise unprocessable("Нужен заголовок Idempotence-Key")
        if payer_email and not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", payer_email):
            raise unprocessable("Почта для чека выглядит неверно")
        split = self.by_token(token)
        async with self._locks[split["id"]]:
            split = self.c.store.get("splits", split["id"])
            known = split["idempotency"].get(idempotence_key)
            if known:
                payment = self.c.store.get("payments", known)
                return self._link(payment)
            if split["status"] != "collecting":
                raise conflict("wrong_split_status", "Сбор сейчас не принимает оплату")
            share = next((s for s in split["shares"] if s["id"] == share_id), None)
            if share is None:
                raise not_found("Доля не найдена")
            if share["status"] in DONE_SHARE:
                raise conflict("share_paid", "Эта доля уже оплачена")
            if share["status"] == "pending":
                if parse_dt(share.get("pending_until")) and parse_dt(share["pending_until"]) > now():
                    raise conflict("share_busy", "Эту долю уже оплачивают, выберите другую")
                share["status"] = "free"
            if share["status"] != "free":
                raise conflict("wrong_split_status", "Доля недоступна")
            name = share.get("name") if share.get("preset_name") else None
            name = name or (payer_name or "").strip()[:50]
            if not name:
                raise unprocessable("Укажите имя плательщика")

            order = self.c.store.get("orders", split["order_id"])
            merchant = self.c.merchant(split["merchant_id"])
            customer = self._customer(order, payer_email)
            line = self._share_line(order, share, f"Доля: {order['title']}")
            receipt = build_receipt(merchant, [line], customer)
            expires = link_expiry(merchant)
            info = await self._create_payment(
                merchant, share["amount"], f"Доля в заказе {order['number']} ({name})", receipt
            )
            payment = self._store_payment(info, "split_share", order, split, [share["id"]], share["amount"], expires)
            payment["payer"] = {"name": name, "customer": customer}
            self.c.store.put("payments", payment)
            share |= {"status": "pending", "payment_id": payment["id"], "pending_until": iso(expires), "name": name}
            if payer_email:
                share["payer_email"] = payer_email
            split["idempotency"][idempotence_key] = payment["id"]
            self._save(split)
            return self._link(payment)

    def _customer(self, order: dict, payer_email: str | None) -> dict:
        try:
            if payer_email:
                return customer_block(payer_email, None)
            contact = order.get("contact") or {}
            return customer_block(contact.get("email"), contact.get("phone"))
        except ReceiptError as exc:
            raise unprocessable(str(exc)) from exc

    @staticmethod
    def _share_line(order: dict, share_or_total: dict | Any, title: str) -> dict:
        value = share_or_total["amount"] if isinstance(share_or_total, dict) else share_or_total
        return {
            "product_id": order["items"][0]["product_id"],
            "title": title[:128],
            "quantity": 1,
            "amount": amount(value),
        }

    async def _create_payment(self, merchant: MerchantConfig, total: Any, description: str, receipt: dict | None):
        try:
            return await self.c.gateway.create_payment(
                merchant, total=to_decimal(total), description=description, receipt=receipt
            )
        except PaymentProviderError as exc:
            raise ApiError(502, "payment_provider_error", str(exc)) from exc

    def _store_payment(
        self, info, kind: str, order: dict, split: dict, share_ids: list[str], total: Any, expires
    ) -> dict:
        if not info.payment_url:
            raise ApiError(502, "payment_provider_error", "ЮKassa не вернула ссылку на оплату")
        payment = {
            "id": info.id,
            "kind": kind,
            "status": "pending",
            "payment_url": info.payment_url,
            "expires_at": iso(expires),
            "order_id": order["id"],
            "split_id": split["id"],
            "share_ids": share_ids,
            "amount": amount(total),
            "created_at": iso(now()),
            "merchant_id": order["merchant_id"],
            "guest_id": order["guest_id"],
        }
        self.c.store.put("payments", payment)
        order.setdefault("payment_ids", []).append(payment["id"])
        self.c._touch(order)
        return payment

    @staticmethod
    def _link(payment: dict) -> dict:
        return {
            "payment_id": payment["id"],
            "payment_url": payment["payment_url"],
            "amount": payment["amount"],
            "expires_at": payment["expires_at"],
        }

    # ------------------------------------------------------------ доплата

    async def request_cover(self, guest: dict, split_id: str, chat: dict | None = None) -> dict:
        split = self.for_organizer(guest, split_id)
        if split["status"] not in OPEN_SPLIT:
            raise conflict("wrong_split_status", "Доплатить можно, пока идёт сбор или когда вышел срок")
        free = [s for s in split["shares"] if self._is_free(s)]
        if not free:
            raise conflict("wrong_split_status", "Свободных долей нет — ждём оплаты участников")
        total = sum((to_decimal(s["amount"]) for s in free), Decimal(0))
        merchant = self.c.merchant(split["merchant_id"])
        order = self.c.store.get("orders", split["order_id"])
        busy = sum(1 for s in split["shares"] if s["status"] == "pending" and not self._is_free(s))
        warnings = [f"Оплатите {len(free)} свободн. долей одним платежом"]
        if busy:
            warnings.append(f"Доли, которые сейчас оплачивают участники ({busy}), не входят")
        conf = {
            "id": new_id("cnf"),
            "guest_id": guest["id"],
            "status": "pending",
            "action": "cover_split",
            "title": f"Доплатить за {len(free)} долей: {split['title']}"[:80],
            "merchant": merchant.ref(),
            "items": order["items"],
            "total": amount(total),
            "order_id": order["id"],
            "split_id": split["id"],
            "warnings": warnings,
            "expires_at": iso(now() + timedelta(minutes=merchant.rules.confirmation_ttl_minutes)),
            "created_at": iso(now()),
            "share_ids": [s["id"] for s in free],
        }
        chat_id = (chat or {}).get("id") or split.get("chat_id")
        if chat_id:
            conf["chat_id"] = chat_id
        self.c.store.put("confirmations", conf)
        return conf

    @staticmethod
    def _is_free(share: dict) -> bool:
        if share["status"] == "free":
            return True
        until = parse_dt(share.get("pending_until"))
        return share["status"] == "pending" and until is not None and until <= now()

    async def approve_cover(self, conf: dict, order: dict, merchant: MerchantConfig, chat: dict | None) -> dict:
        async with self._locks[conf["split_id"]]:
            split = self.c.store.get("splits", conf["split_id"])
            if split["status"] not in OPEN_SPLIT:
                raise conflict("wrong_split_status", "Сбор уже не принимает доплату")
            shares = [s for s in split["shares"] if s["id"] in conf["share_ids"] and self._is_free(s)]
            if not shares:
                raise conflict("wrong_split_status", "Пока вы подтверждали, все доли оплатили")
            total = sum((to_decimal(s["amount"]) for s in shares), Decimal(0))  # не больше, чем на карточке
            order = self.c.store.get("orders", split["order_id"])
            customer = self._customer(order, None)
            receipt = build_receipt(merchant, [self._share_line(order, total, f"Доплата: {order['title']}")], customer)
            expires = link_expiry(merchant)
            try:
                info = await self.c.gateway.create_payment(
                    merchant, total=total, description=f"Доплата по заказу {order['number']}", receipt=receipt
                )
            except PaymentProviderError:
                raise
            payment = self._store_payment(info, "split_cover", order, split, [s["id"] for s in shares], total, expires)
        link = self._link(payment)
        messages = []
        if chat:
            messages.append(
                self.c.add_message(
                    chat,
                    "agent",
                    f"Ссылка на доплату {human(total)} готова. После оплаты подтвержу заказ.",
                    [{"type": "payment_link", "payment_link": link}],
                )
            )
        return {"payment_link": link, "order": self.c.order_summary(order), "messages": messages}

    # ------------------------------------------------------------- отмена

    async def request_cancel(self, guest: dict, split_id: str, chat: dict | None = None) -> dict:
        split = self.for_organizer(guest, split_id)
        if split["status"] not in OPEN_SPLIT:
            raise conflict("wrong_split_status", "Этот сбор уже нельзя отменить")
        refund = self._collected(split)
        merchant = self.c.merchant(split["merchant_id"])
        order = self.c.store.get("orders", split["order_id"])
        paid = sum(1 for s in split["shares"] if s["status"] in DONE_SHARE)
        warnings = ["Заказ будет отменён, место освободится"]
        warnings.append(
            f"Вернём {human(refund)} — каждому на карту, с которой он платил ({paid} дол.)"
            if refund > 0
            else "Никто ещё не платил — возвращать нечего"
        )
        conf = {
            "id": new_id("cnf"),
            "guest_id": guest["id"],
            "status": "pending",
            "action": "cancel_split",
            "title": f"Отменить сбор: {split['title']}"[:80],
            "merchant": merchant.ref(),
            "items": order["items"],
            "total": amount(refund),
            "order_id": order["id"],
            "split_id": split["id"],
            "warnings": warnings,
            "expires_at": iso(now() + timedelta(minutes=merchant.rules.confirmation_ttl_minutes)),
            "created_at": iso(now()),
        }
        chat_id = (chat or {}).get("id") or split.get("chat_id")
        if chat_id:
            conf["chat_id"] = chat_id
        self.c.store.put("confirmations", conf)
        return conf

    async def approve_cancel(self, conf: dict, order: dict, merchant: MerchantConfig, chat: dict | None) -> dict:
        async with self._locks[conf["split_id"]]:
            split = self.c.store.get("splits", conf["split_id"])
            if split["status"] not in OPEN_SPLIT:
                raise conflict("wrong_split_status", "Этот сбор уже нельзя отменить")
            split["status"] = "canceling"
            self._save(split)
            refunded = await self._refund_all(split, merchant, "Сбор отменён организатором")
            order = self.c.store.get("orders", split["order_id"])
            if order.get("hold_id"):
                await self.c.catalogs.for_merchant(merchant).release_hold(order["hold_id"])
            self.c._touch(order, status="canceled")
            split["status"] = "canceled"
            self._save(split)
        messages = []
        text = f"Сбор отменён, заказ {order['number']} тоже."
        if refunded > 0:
            text += f" Возвраты на {human(refunded)} оформлены, деньги придут участникам на карты."
        if chat:
            messages.append(self.c.add_message(chat, "agent", text, [{"type": "split", "split": self.summary(split)}]))
            self.c._remember(chat, f"[система] {text}")
        return {"order": self.c.order_summary(order), "messages": messages}

    async def _refund_all(self, split: dict, merchant: MerchantConfig, reason: str) -> Decimal:
        """Возвращает все оплаченные доли и доплаты. Свободные и ожидающие доли закрывает."""
        order = self.c.store.get("orders", split["order_id"])
        total = Decimal(0)
        payments = self.c.store.find("payments", "order_id = ? AND status = 'succeeded'", (order["id"],))
        for payment in payments:
            if payment.get("split_id") != split["id"] or payment.get("refunded"):
                continue
            value = to_decimal(payment["amount"]) - to_decimal(payment.get("refunded_part", "0"))
            if value <= 0:
                continue
            await self._refund_payment(order, merchant, payment, value, reason)
            total += value
        for share in split["shares"]:
            if share["status"] in DONE_SHARE:
                share["status"] = "refunded"
            elif share["status"] in ("free", "pending"):
                share["status"] = "canceled"
        self._save(split)
        return total

    async def _refund_payment(
        self, order: dict, merchant: MerchantConfig, payment: dict, value: Decimal, reason: str
    ) -> None:
        customer = (payment.get("payer") or {}).get("customer") or self._customer(order, None)
        line = self._share_line(order, value, f"Возврат: {order['title']}")
        await self.c._refund(order, merchant, value, reason, payment, items=[line], customer=customer)
        payment["refunded_part"] = str(to_decimal(payment.get("refunded_part", "0")) + value)
        if to_decimal(payment["refunded_part"]) >= to_decimal(payment["amount"]):
            payment["refunded"] = True
        self.c.store.put("payments", payment)

    # -------------------------------------------------------- события оплаты

    async def on_payment(self, payment: dict, merchant: MerchantConfig) -> None:
        async with self._locks[payment["split_id"]]:
            split = self.c.store.get("splits", payment["split_id"])
            order = self.c.store.get("orders", payment["order_id"])
            shares = [s for s in split["shares"] if s["id"] in payment["share_ids"]]
            if payment["status"] == "canceled":
                for share in shares:
                    if share["status"] == "pending" and share.get("payment_id") == payment["id"]:
                        share["status"] = "free"
                        share.pop("pending_until", None)
                        if not share.get("preset_name"):
                            share.pop("name", None)
                self._save(split)
                return
            if payment["status"] != "succeeded":
                return

            if split["status"] not in OPEN_SPLIT:
                # Сбор уже отменён или завершён — эти деньги не нужны, возвращаем.
                await self._refund_payment(
                    order, merchant, payment, to_decimal(payment["amount"]), "Возврат: сбор уже закрыт"
                )
                return

            extra = Decimal(0)
            for share in shares:
                taken = share["status"] in DONE_SHARE and share.get("payment_id") != payment["id"]
                if taken:
                    extra += to_decimal(share["amount"])  # долю уже оплатил кто-то другой
                    continue
                share["status"] = "paid" if payment["kind"] == "split_share" else "covered"
                share["paid_at"] = iso(now())
                share["payment_id"] = payment["id"]
                share.pop("pending_until", None)
            if extra > 0:
                await self._refund_payment(order, merchant, payment, extra, "Возврат: доля уже оплачена")
            paid_now = to_decimal(payment["amount"]) - extra
            self.c._touch(order, paid_amount=amount(to_decimal(order["paid_amount"]) + paid_now))
            self._save(split)
            chat = self.c.store.get("chats", split.get("chat_id") or "")
            done = all(s["status"] in DONE_SHARE for s in split["shares"])
            if not done:
                if chat and paid_now > 0:
                    who = (payment.get("payer") or {}).get("name") or "Организатор"
                    self.c.add_message(
                        chat,
                        "agent",
                        f"{who}: оплачено {human(paid_now)}. Собрано {human(self._collected(split))} "
                        f"из {human(split['total'])}.",
                        [{"type": "split", "split": self.summary(split)}],
                    )
                return
            await self._complete(split, order, merchant, chat)

    async def _complete(self, split: dict, order: dict, merchant: MerchantConfig, chat: dict | None) -> None:
        booking, problem = await self.c._book(order, merchant, split["id"])
        if booking is None:
            split["status"] = "canceling"
            self._save(split)
            refunded = await self._refund_all(split, merchant, f"Не удалось подтвердить бронь по {order['number']}")
            split["status"] = "canceled"
            self._save(split)
            self.c._touch(order, status="canceled")
            text = (
                f"Все доли собраны, но продавец не подтвердил бронь ({problem.message if problem else 'ошибка'}). "
                f"Вернули {human(refunded)} всем участникам."
            )
        else:
            split["status"] = "completed"
            self._save(split)
            self.c._touch(order, status="paid", booking_id=booking.get("id"))
            text = f"Все доли собраны: {human(split['total'])}. Заказ {order['number']} подтверждён."
        if chat:
            self.c.add_message(
                chat,
                "agent",
                text,
                [
                    {"type": "split", "split": self.summary(split)},
                    {"type": "order", "order": self.c.order_summary(order)},
                ],
            )
            self.c._remember(chat, f"[система] {text}")

    # ------------------------------------------------------------- таймеры

    def _notify_expired(self, split: dict) -> None:
        chat = self.c.store.get("chats", split.get("chat_id") or "")
        if not chat:
            return
        remaining = to_decimal(split["total"]) - self._collected(split)
        self.c.add_message(
            chat,
            "agent",
            f"Срок сбора вышел: не хватает {human(remaining)}. Доплатить остаток или отменить сбор с возвратом?",
            [
                {"type": "split", "split": self.summary(split)},
                self.c.options_block(chat, [{"label": "Доплатить остаток"}, {"label": "Отменить сбор"}]),
            ],
        )
        self.c._remember(chat, f"[система] Срок сбора {split['id']} вышел, не хватает {human(remaining)}.")

    async def tick(self) -> None:
        for split in self.c.store.find("splits", "status = 'collecting'"):
            self._check_deadline(split)
