"""Telegram-бот: транспорт Bot API (long polling через httpx) для общей логики `MessengerChannel`."""

from __future__ import annotations

import asyncio
import contextlib
import logging
from typing import Any

import httpx

from kassir_agent.channels.base import Keyboard, MessengerChannel, money, render
from kassir_agent.service import Concierge

__all__ = ["TelegramChannel", "TelegramError", "money", "render"]

log = logging.getLogger(__name__)

API_URL = "https://api.telegram.org"


class TelegramError(Exception):
    """Bot API ответил ошибкой."""


def _markup(keyboard: Keyboard) -> dict:
    rows = [
        [
            {"text": b["text"], "url": b["url"]} if "url" in b else {"text": b["text"], "callback_data": b["data"]}
            for b in row
        ]
        for row in keyboard
    ]
    return {"inline_keyboard": rows}


class TelegramChannel(MessengerChannel):
    name = "telegram"
    max_text = 4096

    def __init__(
        self,
        concierge: Concierge,
        token: str,
        default_merchant: str,
        *,
        http: httpx.AsyncClient | None = None,
        api_url: str = API_URL,
    ):
        super().__init__(concierge, default_merchant)
        self._base = f"{api_url}/bot{token}"
        self._http = http or httpx.AsyncClient(timeout=40)

    async def _api(self, method: str, payload: dict) -> Any:
        response = await self._http.post(f"{self._base}/{method}", json=payload)
        try:
            body = response.json()
        except ValueError:
            body = {}
        if not body.get("ok"):
            raise TelegramError(f"{method}: {body.get('description') or response.status_code}")
        return body.get("result")

    async def _quietly(self, method: str, payload: dict) -> None:
        with contextlib.suppress(TelegramError, httpx.HTTPError):
            await self._api(method, payload)

    async def send(self, peer: int, text: str, keyboard: Keyboard | None = None) -> int | None:
        payload: dict[str, Any] = {
            "chat_id": peer,
            "text": text[: self.max_text],
            "link_preview_options": {"is_disabled": True},
        }
        if keyboard:
            payload["reply_markup"] = _markup(keyboard)
        try:
            result = await self._api("sendMessage", payload)
        except (TelegramError, httpx.HTTPError) as exc:
            log.warning("telegram sendMessage: %s", exc if isinstance(exc, TelegramError) else type(exc).__name__)
            return None
        return result.get("message_id") if isinstance(result, dict) else None

    async def typing(self, peer: int) -> None:
        await self._quietly("sendChatAction", {"chat_id": peer, "action": "typing"})

    async def handle_update(self, update: dict) -> None:
        if callback := update.get("callback_query"):
            message = callback.get("message") or {}
            peer = (message.get("chat") or {}).get("id") or callback["from"]["id"]
            await self._quietly("answerCallbackQuery", {"callback_query_id": callback["id"]})
            data = callback.get("data") or ""
            # Нажатую клавиатуру убираем, чтобы не нажать дважды.
            if not data.startswith("m:") and message.get("message_id"):
                await self._quietly(
                    "editMessageReplyMarkup",
                    {"chat_id": peer, "message_id": message["message_id"], "reply_markup": {"inline_keyboard": []}},
                )
            await self.guarded(peer, self.on_button(callback["from"]["id"], peer, data))
        elif (message := update.get("message")) and message.get("text"):
            peer = message["chat"]["id"]
            reply_to = (message.get("reply_to_message") or {}).get("message_id")
            await self.guarded(peer, self.on_text(message["from"]["id"], peer, message["text"], reply_to))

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
                    self._spawn(self.handle_update(update))
        finally:
            sender.cancel()
            for task in [sender, *self._tasks]:
                with contextlib.suppress(asyncio.CancelledError, Exception):
                    await task

    async def aclose(self) -> None:
        await self._http.aclose()
