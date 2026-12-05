"""Telegram-бот на том же консьерже, что и виджет.

Bot API напрямую через httpx, long polling, без отдельной библиотеки. Сообщение гостя идёт
в `Concierge.send_message`, а ответы и всё, что приходит позже (оплата, чек, ответ сотрудника),
доставляются через подписку на новые сообщения чата. Блоки превращаются в текст и inline-кнопки.

Команды: `/start <merchant_id>` (deep link, например QR в номере), `/reset`, `/human`.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
from decimal import Decimal
from typing import Any
from urllib.parse import urlparse

import httpx

from kassir_agent.errors import ApiError
from kassir_agent.service import Concierge

log = logging.getLogger(__name__)

API_URL = "https://api.telegram.org"
MAX_TEXT = 4096
MAX_BUTTON = 64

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


class TelegramError(Exception):
    """Bot API ответил ошибкой."""


def money(value: dict | None) -> str:
    if not value:
        return ""
    text = f"{Decimal(str(value.get('value', '0'))):,.2f}".replace(",", " ")
    text = text[:-3] if text.endswith(".00") else text.replace(".", ",")
    currency = value.get("currency", "RUB")
    return f"{text} ₽" if currency == "RUB" else f"{text} {currency}"


def _button_url(url: str) -> bool:
    """Telegram не принимает в кнопках локальные адреса — такие ссылки показываем текстом."""
    parsed = urlparse(url)
    return parsed.scheme in ("http", "https") and parsed.hostname not in LOCAL_HOSTS and "." in (parsed.hostname or "")


def render(message: dict) -> tuple[str, list[list[dict]]]:
    """Сообщение чата → текст и inline-клавиатура."""
    lines: list[str] = [message["text"]] if message.get("text") else []
    keyboard: list[list[dict]] = []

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
                keyboard.append([{"text": label[:MAX_BUTTON], "callback_data": f"o:{opt['id']}"}])
        elif kind == "products":
            for p in block["products"]:
                note = f" {p['price_note']}" if p.get("price_note") else ""
                lines.append(f"• {p['title']} — {money(p['price'])}{note}")
                for extra in (p.get("subtitle"), p.get("availability_note")):
                    if extra:
                        lines.append(f"  {extra}")
                keyboard.append(
                    [{"text": f"Выбрать: {p['title']}"[:MAX_BUTTON], "callback_data": f"o:{p['option_id']}"}]
                )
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
                        {"text": approve, "callback_data": f"c:{c['id']}:a"},
                        {"text": "Отмена", "callback_data": f"c:{c['id']}:r"},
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
    return text[:MAX_TEXT], keyboard


class TelegramChannel:
    def __init__(
        self,
        concierge: Concierge,
        token: str,
        default_merchant: str,
        *,
        http: httpx.AsyncClient | None = None,
        api_url: str = API_URL,
    ):
        self.c = concierge
        self.default_merchant = default_merchant
        self._base = f"{api_url}/bot{token}"
        self._http = http or httpx.AsyncClient(timeout=40)
        self._outbox: asyncio.Queue[tuple[int, dict]] = asyncio.Queue()
        self._tasks: set[asyncio.Task] = set()
        concierge.listeners.append(self._on_message)

    # ------------------------------------------------------------ Bot API

    async def _api(self, method: str, payload: dict) -> Any:
        response = await self._http.post(f"{self._base}/{method}", json=payload)
        try:
            body = response.json()
        except ValueError:
            body = {}
        if not body.get("ok"):
            raise TelegramError(f"{method}: {body.get('description') or response.status_code}")
        return body.get("result")

    async def send(self, peer: int, text: str, keyboard: list[list[dict]] | None = None) -> None:
        payload: dict[str, Any] = {
            "chat_id": peer,
            "text": text[:MAX_TEXT],
            "link_preview_options": {"is_disabled": True},
        }
        if keyboard:
            payload["reply_markup"] = {"inline_keyboard": keyboard}
        try:
            await self._api("sendMessage", payload)
        except (TelegramError, httpx.HTTPError) as exc:
            log.warning("telegram sendMessage: %s", exc if isinstance(exc, TelegramError) else type(exc).__name__)

    async def _quietly(self, method: str, payload: dict) -> None:
        with contextlib.suppress(TelegramError, httpx.HTTPError):
            await self._api(method, payload)

    # ---------------------------------------------------------- доставка

    def _on_message(self, chat: dict, message: dict) -> None:
        if message.get("role") == "guest":
            return
        guest = self.c.store.get("guests", chat["guest_id"]) or {}
        peer = guest.get("telegram_chat_id")
        if peer is not None:
            self._outbox.put_nowait((peer, message))

    async def flush(self) -> None:
        """Отправляет накопленные сообщения по порядку."""
        while not self._outbox.empty():
            peer, message = self._outbox.get_nowait()
            await self.send(peer, *render(message))

    async def _sender(self) -> None:
        while True:
            peer, message = await self._outbox.get()
            await self.send(peer, *render(message))

    # ------------------------------------------------------------ гости

    def _link(self, user: dict, peer: int) -> tuple[dict, dict]:
        """Пользователь Telegram → гость консьержа (один на все продавцов)."""
        key = f"tg:{user['id']}"
        doc = self.c.store.get("channel_users", key)
        guest = self.c.store.get("guests", doc["guest_id"]) if doc else None
        if guest is None:
            _, _, guest = self.c.create_guest()
            doc = {"id": key, "guest_id": guest["id"]}
            self.c.store.put("channel_users", doc)
        if guest.get("telegram_chat_id") != peer:
            guest["telegram_chat_id"] = peer
            self.c.store.put("guests", guest)
        return guest, doc

    # ------------------------------------------------------------ входящие

    async def handle_update(self, update: dict) -> None:
        if callback := update.get("callback_query"):
            message = callback.get("message") or {}
            peer = (message.get("chat") or {}).get("id") or callback["from"]["id"]
            await self._quietly("answerCallbackQuery", {"callback_query_id": callback["id"]})
            await self._guarded(peer, self._on_callback(callback, peer))
        elif (message := update.get("message")) and message.get("text"):
            peer = message["chat"]["id"]
            await self._guarded(peer, self._on_text(message, peer))

    async def _guarded(self, peer: int, work) -> None:
        try:
            await work
        except ApiError as exc:
            await self.send(peer, exc.message)
        except Exception:
            log.exception("telegram update failed")
            await self.send(peer, "Что-то пошло не так. Попробуйте ещё раз или напишите /human.")

    async def _on_text(self, message: dict, peer: int) -> None:
        text = message["text"].strip()
        guest, doc = self._link(message["from"], peer)
        command, _, arg = text.partition(" ")
        command = command.split("@")[0].lower()
        if command == "/start":
            await self._start(guest, doc, peer, arg.strip() or None)
            return
        if not doc.get("chat_id"):
            await self._start(guest, doc, peer, None)
        if command == "/reset":
            self.c.reset_chat(guest, doc["chat_id"])
        elif command == "/human":
            await self.c.escalate_from_guest(guest, doc["chat_id"], None)
        else:
            await self._quietly("sendChatAction", {"chat_id": peer, "action": "typing"})
            await self.c.send_message(guest, doc["chat_id"], text, None)

    async def _on_callback(self, callback: dict, peer: int) -> None:
        guest, doc = self._link(callback["from"], peer)
        data = callback.get("data") or ""
        kind, _, rest = data.partition(":")
        if kind == "m":
            await self._start(guest, doc, peer, rest)
            return
        # Нажатую клавиатуру убираем, чтобы не нажать дважды.
        message = callback.get("message") or {}
        if message.get("message_id"):
            await self._quietly(
                "editMessageReplyMarkup",
                {"chat_id": peer, "message_id": message["message_id"], "reply_markup": {"inline_keyboard": []}},
            )
        if kind == "o":
            option = self.c.store.get("options", rest)
            chat_id = option["chat_id"] if option else doc.get("chat_id")
            if not chat_id:
                await self._start(guest, doc, peer, None)
                return
            await self._quietly("sendChatAction", {"chat_id": peer, "action": "typing"})
            await self.c.send_message(guest, chat_id, None, rest)
        elif kind == "c":
            confirmation_id, _, decision = rest.rpartition(":")
            await self.c.decide(guest, confirmation_id, "approve" if decision == "a" else "reject")

    async def _start(self, guest: dict, doc: dict, peer: int, merchant_id: str | None) -> None:
        merchant_id = merchant_id or self.default_merchant
        merchant = self.c.merchants.get(merchant_id)
        if merchant is None:
            keyboard = [[{"text": m.name[:MAX_BUTTON], "callback_data": f"m:{m.id}"}] for m in self.c.merchants.all()]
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

    # ------------------------------------------------------------ цикл

    async def run(self) -> None:
        """Long polling до отмены задачи."""
        # В адресе Bot API токен: запросы httpx в лог не пишем.
        logging.getLogger("httpx").setLevel(logging.WARNING)
        await self._quietly("deleteWebhook", {})
        sender = asyncio.create_task(self._sender())
        offset: int | None = None
        try:
            while True:
                try:
                    updates = await self._api(
                        "getUpdates",
                        {"timeout": 25, "offset": offset, "allowed_updates": ["message", "callback_query"]},
                    )
                except (TelegramError, httpx.HTTPError) as exc:
                    log.warning(
                        "telegram getUpdates: %s", exc if isinstance(exc, TelegramError) else type(exc).__name__
                    )
                    await asyncio.sleep(3)
                    continue
                for update in updates or []:
                    offset = update["update_id"] + 1
                    task = asyncio.create_task(self.handle_update(update))
                    self._tasks.add(task)
                    task.add_done_callback(self._tasks.discard)
        finally:
            sender.cancel()
            for task in [sender, *self._tasks]:
                with contextlib.suppress(asyncio.CancelledError, Exception):
                    await task

    async def aclose(self) -> None:
        await self._http.aclose()
