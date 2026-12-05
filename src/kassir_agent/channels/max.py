"""Бот в Max: транспорт Bot API (platform-api2.max.ru, long polling) для общей логики `MessengerChannel`.

Токен — в заголовке `Authorization` (без Bearer). Deep link `https://max.ru/<бот>?start=<merchant_id>`
приходит событием `bot_started` с полем `payload`.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
from typing import Any

import httpx

from kassir_agent.channels.base import Keyboard, MessengerChannel
from kassir_agent.service import Concierge

log = logging.getLogger(__name__)

API_URL = "https://platform-api2.max.ru"


class MaxError(Exception):
    """Bot API Max ответил ошибкой."""


def _attachments(keyboard: Keyboard) -> list[dict]:
    if not keyboard:
        return []
    rows = [
        [
            {"type": "link", "text": b["text"], "url": b["url"]}
            if "url" in b
            else {"type": "callback", "text": b["text"], "payload": b["data"]}
            for b in row
        ]
        for row in keyboard
    ]
    return [{"type": "inline_keyboard", "payload": {"buttons": rows}}]


class MaxChannel(MessengerChannel):
    name = "max"
    max_text = 4000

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
        self._base = api_url.rstrip("/")
        self._http = http or httpx.AsyncClient(timeout=40, headers={"Authorization": token})

    async def _api(self, verb: str, path: str, *, params: dict | None = None, json: dict | None = None) -> Any:
        response = await self._http.request(verb, f"{self._base}{path}", params=params, json=json)
        try:
            body = response.json()
        except ValueError:
            body = {}
        if response.status_code >= 400 or (isinstance(body, dict) and body.get("success") is False):
            raise MaxError(f"{verb} {path}: {body.get('message') or body.get('code') or response.status_code}")
        return body

    async def _quietly(self, verb: str, path: str, **kwargs: Any) -> None:
        with contextlib.suppress(MaxError, httpx.HTTPError):
            await self._api(verb, path, **kwargs)

    async def send(self, peer: int, text: str, keyboard: Keyboard | None = None) -> str | None:
        body: dict[str, Any] = {"text": text[: self.max_text]}
        if keyboard:
            body["attachments"] = _attachments(keyboard)
        try:
            data = await self._api(
                "POST", "/messages", params={"chat_id": peer, "disable_link_preview": "true"}, json=body
            )
        except (MaxError, httpx.HTTPError) as exc:
            log.warning("max sendMessage: %s", exc if isinstance(exc, MaxError) else type(exc).__name__)
            return None
        return ((data.get("message") or {}).get("body") or {}).get("mid")

    async def typing(self, peer: int) -> None:
        await self._quietly("POST", f"/chats/{peer}/actions", json={"action": "typing_on"})

    async def handle_update(self, update: dict) -> None:
        kind = update.get("update_type")
        if kind == "bot_started":
            peer, user_id = update["chat_id"], update["user"]["user_id"]
            await self.guarded(peer, self.on_start(user_id, peer, update.get("payload") or None))
        elif kind == "message_created":
            message = update.get("message") or {}
            text = (message.get("body") or {}).get("text")
            peer = (message.get("recipient") or {}).get("chat_id")
            link = message.get("link") or {}
            reply_to = (link.get("message") or {}).get("mid") if link.get("type") == "reply" else None
            if text and peer is not None:
                await self.guarded(peer, self.on_text(message["sender"]["user_id"], peer, text, reply_to))
        elif kind == "message_callback":
            callback = update["callback"]
            message = update.get("message") or {}
            peer = (message.get("recipient") or {}).get("chat_id")
            data = callback.get("payload") or ""
            # Ответ на нажатие; заодно снимаем клавиатуру, чтобы не нажать дважды (текст оставляем).
            answer: dict[str, Any] = {}
            if not data.startswith("m:"):
                answer["message"] = {"text": (message.get("body") or {}).get("text"), "attachments": []}
            await self._quietly("POST", "/answers", params={"callback_id": callback["callback_id"]}, json=answer)
            if peer is not None:
                await self.guarded(peer, self.on_button(callback["user"]["user_id"], peer, data))

    async def run(self) -> None:
        """Long polling до отмены задачи."""
        sender = asyncio.create_task(self._sender())
        marker: int | None = None
        try:
            while True:
                # Тип событий фильтруем сами: формат параметра types в документации не уточнён.
                params: dict[str, Any] = {"timeout": 25}
                if marker is not None:
                    params["marker"] = marker
                try:
                    body = await self._api("GET", "/updates", params=params)
                except (MaxError, httpx.HTTPError) as exc:
                    log.warning("max getUpdates: %s", exc if isinstance(exc, MaxError) else type(exc).__name__)
                    await asyncio.sleep(3)
                    continue
                marker = body.get("marker", marker)
                for update in body.get("updates") or []:
                    self._spawn(self.handle_update(update))
        finally:
            sender.cancel()
            for task in [sender, *self._tasks]:
                with contextlib.suppress(asyncio.CancelledError, Exception):
                    await task

    async def aclose(self) -> None:
        await self._http.aclose()
