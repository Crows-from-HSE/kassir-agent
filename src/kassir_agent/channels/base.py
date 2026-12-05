"""Общая часть ботов-мессенджеров: рендер блоков, связка с гостем, команды.

Сообщение гостя идёт в `Concierge.send_message`, а ответы и всё, что приходит позже (оплата, чек,
ответ сотрудника), доставляются через подписку на новые сообщения чата. Транспорт (Telegram, Max)
реализует отправку, индикатор набора, снятие клавиатуры и цикл получения обновлений.

Кнопки описываются нейтрально: `{"text", "data"}` — колбэк, `{"text", "url"}` — ссылка.
Команды: `/start <merchant_id>` (deep link, например QR в номере), `/reset`, `/human`.
"""

from __future__ import annotations

import asyncio
import logging
from decimal import Decimal
from urllib.parse import urlparse

from kassir_agent.errors import ApiError
from kassir_agent.service import Concierge

log = logging.getLogger(__name__)

PAYMENT_STATUS = {
    "pending": "ждёт оплаты",
    "waiting_for_capture": "ждёт подтверждения",
    "succeeded": "оплачен",
    "canceled": "отменён",
}
ORDER_STATUS = {
    "awaiting_confirmation": "ждёт подтверждения",
    "awaiting_payment": "ждёт оплаты",
    "collecting": "идёт сбор",
    "paid": "оплачен",
    "completed": "выполнен",
    "canceled": "отменён",
}
APPROVE_LABEL = {"create_booking": "Записаться", "cancel_order": "Отменить заказ"}
LOCAL_HOSTS = {"localhost", "127.0.0.1", "0.0.0.0", "testserver"}
MAX_BUTTON = 64

Keyboard = list[list[dict]]


def money(value: dict | None) -> str:
    if not value:
        return ""
    text = f"{Decimal(str(value.get('value', '0'))):,.2f}".replace(",", " ")
    text = text[:-3] if text.endswith(".00") else text.replace(".", ",")
    currency = value.get("currency", "RUB")
    return f"{text} ₽" if currency == "RUB" else f"{text} {currency}"


def _button_url(url: str) -> bool:
    """Мессенджеры не принимают в кнопках локальные адреса — такие ссылки показываем текстом."""
    parsed = urlparse(url)
    return parsed.scheme in ("http", "https") and parsed.hostname not in LOCAL_HOSTS and "." in (parsed.hostname or "")


def render(message: dict, max_text: int = 4000) -> tuple[str, Keyboard]:
    """Сообщение чата → текст и клавиатура."""
    lines: list[str] = [message["text"]] if message.get("text") else []
    keyboard: Keyboard = []

    def link(label: str, url: str) -> None:
        if _button_url(url):
            keyboard.append([{"text": label[:MAX_BUTTON], "url": url}])
        else:
            lines.append(f"{label}: {url}")

    for block in message.get("blocks") or []:
        kind = block.get("type")
        if kind == "options":
            for opt in block["options"]:
                label = opt["label"] + (f" · {money(opt['price'])}" if opt.get("price") else "")
                keyboard.append([{"text": label[:MAX_BUTTON], "data": f"o:{opt['id']}"}])
        elif kind == "products":
            for p in block["products"]:
                note = f" {p['price_note']}" if p.get("price_note") else ""
                lines.append(f"• {p['title']} — {money(p['price'])}{note}")
                for extra in (p.get("subtitle"), p.get("availability_note")):
                    if extra:
                        lines.append(f"  {extra}")
                keyboard.append([{"text": f"Выбрать: {p['title']}"[:MAX_BUTTON], "data": f"o:{p['option_id']}"}])
        elif kind == "confirmation":
            c = block["confirmation"]
            lines += ["", c["title"]]
            for item in c.get("items") or []:
                price = item.get("total") or item.get("amount")
                tail = f" — {money(price)}" if isinstance(price, dict) else ""
                lines.append(f"• {item.get('title', '')} × {item.get('quantity', 1)}{tail}")
            lines.append(f"Итого: {money(c['total'])}")
            for warning in c.get("warnings") or []:
                lines.append(f"Важно: {warning}")
            if c.get("status") == "pending":
                approve = APPROVE_LABEL.get(c.get("action", ""), "Подтвердить")
                keyboard.append(
                    [
                        {"text": approve, "data": f"c:{c['id']}:a"},
                        {"text": "Отмена", "data": f"c:{c['id']}:r"},
                    ]
                )
        elif kind == "payment_link":
            pl = block["payment_link"]
            link(f"Оплатить {money(pl['amount'])}", pl["payment_url"])
        elif kind == "payment_status":
            status = PAYMENT_STATUS.get(block["status"], block["status"])
            lines.append(f"Платёж {money(block['amount'])}: {status}")
        elif kind == "order":
            o = block["order"]
            status = ORDER_STATUS.get(o["status"], o["status"])
            lines.append(f"Заказ {o['number']}: {o['title']} — {money(o['total'])}, {status}")
        elif kind == "split":
            s = block["split"]
            lines.append(
                f"{s['title']}: собрано {money(s['collected'])} из {money(s['total'])}, "
                f"оплачено долей {s['shares_paid']} из {s['shares_total']}"
            )
            if s.get("public_url"):
                link("Ссылка для компании", s["public_url"])
    text = "\n".join(lines).strip() or "…"
    return text[:max_text], keyboard


class MessengerChannel:
    """Логика бота поверх консьержа. Наследник задаёт `name`, `max_text` и транспорт."""

    name = "messenger"  # префикс связки пользователя и поле гостя `<name>_chat_id`
    max_text = 4000

    def __init__(self, concierge: Concierge, default_merchant: str):
        self.c = concierge
        self.default_merchant = default_merchant
        self._outbox: asyncio.Queue[tuple[int, dict]] = asyncio.Queue()
        self._tasks: set[asyncio.Task] = set()
        concierge.listeners.append(self._on_message)
        concierge.escalation_listeners.append(self._on_escalation)
        concierge.approval_listeners.append(self._on_approval)

    # --------------------------------------------------------- транспорт

    async def send(self, peer: int, text: str, keyboard: Keyboard | None = None) -> int | str | None:
        """Отправляет сообщение, возвращает его id в мессенджере (для реплаев сотрудника)."""
        raise NotImplementedError

    async def typing(self, peer: int) -> None:
        """Индикатор «печатает», без ошибок наружу."""

    async def run(self) -> None:
        """Цикл получения обновлений до отмены задачи."""
        raise NotImplementedError

    async def aclose(self) -> None:
        return None

    # ---------------------------------------------------------- доставка

    @property
    def _peer_field(self) -> str:
        return f"{self.name}_chat_id"

    def _on_message(self, chat: dict, message: dict) -> None:
        if message.get("role") == "guest":
            return
        guest = self.c.store.get("guests", chat["guest_id"]) or {}
        peer = guest.get(self._peer_field)
        if peer is not None:
            self._outbox.put_nowait((peer, message))

    async def flush(self) -> None:
        """Отправляет накопленные сообщения по порядку."""
        while not self._outbox.empty():
            await self._deliver(*self._outbox.get_nowait())

    async def _sender(self) -> None:
        while True:
            await self._deliver(*await self._outbox.get())

    async def _deliver(self, peer: int, message: dict) -> None:
        if "_keyboard" in message:  # служебное сообщение сотруднику: свой текст и кнопки
            sent = await self.send(peer, message["text"][: self.max_text], message["_keyboard"])
        else:
            sent = await self.send(peer, *render(message, self.max_text))
        if sent is not None and message.get("_reply_chat"):
            # Реплай сотрудника на это сообщение уйдёт гостю в этот чат.
            self.c.store.put("channel_users", {"id": self._reply_key(peer, sent), "chat_id": message["_reply_chat"]})

    # ---------------------------------------------------------- сотрудник

    def _reply_key(self, peer: int, message_id: int | str) -> str:
        return f"{self.name}:reply:{peer}:{message_id}"

    def _staff_peer(self, merchant) -> int | None:
        return getattr(merchant.staff, f"{self.name}_chat_id", None)

    def _staff_merchant(self, peer: int):
        return next((m for m in self.c.merchants.all() if self._staff_peer(m) == peer), None)

    def _on_escalation(self, merchant, chat: dict, escalation: dict) -> None:
        peer = self._staff_peer(merchant)
        if peer is None:
            return
        lines = [f"{merchant.name}: гость просит человека.", f"Причина: {escalation['reason']}", "", "Переписка:"]
        for m in self.c.store.last_messages(chat["id"], 6):
            if m.get("text"):
                who = "Сотрудник" if m.get("author") == "staff" else {"guest": "Гость"}.get(m["role"], "Агент")
                lines.append(f"{who}: {m['text'][:200]}")
        lines += ["", "Ответьте реплаем на это сообщение, и ответ уйдёт гостю в его чат."]
        keyboard = [[{"text": "Закрыть обращение", "data": f"r:{chat['id']}"}]]
        self._outbox.put_nowait((peer, {"text": "\n".join(lines), "_keyboard": keyboard, "_reply_chat": chat["id"]}))

    def _on_approval(self, merchant, approval: dict) -> None:
        peer = self._staff_peer(merchant)
        if peer is None:
            return
        lines = [
            f"{merchant.name}: гость просит вернуть {money(approval['total'])} сверх правил отмены.",
            f"{approval['title']}.",
        ]
        if approval.get("reason"):
            lines.append(f"Причина: {approval['reason']}")
        lines += ["", "Деньги уйдут гостю только после одобрения."]
        keyboard = [
            [
                {"text": "Одобрить возврат", "data": f"a:{approval['id']}:y"},
                {"text": "Отклонить", "data": f"a:{approval['id']}:n"},
            ]
        ]
        self._outbox.put_nowait((peer, {"text": "\n".join(lines), "_keyboard": keyboard}))

    async def _on_staff_text(self, merchant, peer: int, text: str, reply_to: int | str | None) -> None:
        link = self.c.store.get("channel_users", self._reply_key(peer, reply_to)) if reply_to is not None else None
        if not link:
            await self.send(peer, "Чтобы ответить гостю, ответьте реплаем на уведомление об обращении.")
            return
        self.c.staff_reply(merchant, link["chat_id"], text.strip())
        await self.send(peer, "Отправлено гостю.")

    def _spawn(self, coro) -> None:
        task = asyncio.create_task(coro)
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    # ------------------------------------------------------------ гости

    def _link(self, user_id: int | str, peer: int) -> tuple[dict, dict]:
        """Пользователь мессенджера → гость консьержа (один на всех продавцов)."""
        key = f"{self.name}:{user_id}"
        doc = self.c.store.get("channel_users", key)
        guest = self.c.store.get("guests", doc["guest_id"]) if doc else None
        if guest is None:
            _, _, guest = self.c.create_guest()
            doc = {"id": key, "guest_id": guest["id"]}
            self.c.store.put("channel_users", doc)
        if guest.get(self._peer_field) != peer:
            guest[self._peer_field] = peer
            self.c.store.put("guests", guest)
        return guest, doc

    # ------------------------------------------------------------ входящие

    async def guarded(self, peer: int, work) -> None:
        try:
            await work
        except ApiError as exc:
            await self.send(peer, exc.message)
        except Exception:
            log.exception("%s update failed", self.name)
            await self.send(peer, "Что-то пошло не так. Попробуйте ещё раз или напишите /human.")

    async def on_text(self, user_id: int | str, peer: int, text: str, reply_to: int | str | None = None) -> None:
        text = text.strip()
        command, _, arg = text.partition(" ")
        command = command.split("@")[0].lower()
        if command == "/whoami":  # id чата для staff.<канал>_chat_id в конфиге продавца
            await self.send(peer, f"id этого чата: {peer}")
            return
        if staff_of := self._staff_merchant(peer):
            await self._on_staff_text(staff_of, peer, text, reply_to)
            return
        guest, doc = self._link(user_id, peer)
        if command == "/start":
            await self.start(guest, doc, peer, arg.strip() or None)
            return
        if not doc.get("chat_id"):
            await self.start(guest, doc, peer, None)
        if command == "/reset":
            self.c.reset_chat(guest, doc["chat_id"])
        elif command == "/human":
            await self.c.escalate_from_guest(guest, doc["chat_id"], None)
        else:
            await self.typing(peer)
            await self.c.send_message(guest, doc["chat_id"], text, None)

    async def on_start(self, user_id: int | str, peer: int, merchant_id: str | None) -> None:
        guest, doc = self._link(user_id, peer)
        await self.start(guest, doc, peer, merchant_id)

    async def on_button(self, user_id: int | str, peer: int, data: str) -> None:
        """Нажатие колбэк-кнопки. Клавиатуру снимает транспорт до вызова."""
        kind, _, rest = data.partition(":")
        if kind == "r":  # «Закрыть обращение» — только из чата сотрудника этого продавца
            if staff_of := self._staff_merchant(peer):
                self.c.resolve_escalation(staff_of, rest)
                await self.send(peer, "Обращение закрыто, дальше гостю помогает агент.")
            return
        if kind == "a":  # решение по возврату сверх правил — только сотрудник этого продавца
            if staff_of := self._staff_merchant(peer):
                approval_id, _, answer = rest.rpartition(":")
                await self.c.decide_refund_exception(staff_of, approval_id, answer == "y")
                await self.send(peer, "Возврат одобрен и отправлен." if answer == "y" else "Возврат отклонён.")
            return
        guest, doc = self._link(user_id, peer)
        if kind == "m":
            await self.start(guest, doc, peer, rest)
        elif kind == "o":
            option = self.c.store.get("options", rest)
            chat_id = option["chat_id"] if option else doc.get("chat_id")
            if not chat_id:
                await self.start(guest, doc, peer, None)
                return
            await self.typing(peer)
            await self.c.send_message(guest, chat_id, None, rest)
        elif kind == "c":
            confirmation_id, _, decision = rest.rpartition(":")
            await self.c.decide(guest, confirmation_id, "approve" if decision == "a" else "reject")

    async def start(self, guest: dict, doc: dict, peer: int, merchant_id: str | None) -> None:
        merchant_id = merchant_id or self.default_merchant
        merchant = self.c.merchants.get(merchant_id)
        if merchant is None:
            keyboard = [[{"text": m.name[:MAX_BUTTON], "data": f"m:{m.id}"}] for m in self.c.merchants.all()]
            await self.send(peer, "Выберите, с кем поговорить:", keyboard)
            return
        chat, created, _ = self.c.open_chat(guest, merchant.id, None)
        doc |= {"chat_id": chat["id"], "merchant_id": merchant.id}
        self.c.store.put("channel_users", doc)
        if not created:
            # Приветствие нового чата уже ушло через подписку; в старом напоминаем, где мы.
            await self.send(
                peer, f"{merchant.name}: продолжаем разговор. /reset — начать заново, /human — позвать человека."
            )
