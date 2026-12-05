"""Бот в Max: deep link через bot_started, кнопки и путь до ссылки на оплату."""

from __future__ import annotations

import itertools
import json

import httpx
import pytest

from kassir_agent.channels.max import MaxChannel
from tests.conftest import Env
from tests.test_flow import DELIVERY, DINNER, TEA

USER_ID = 7001
PEER = 9001


class FakeMaxApi:
    """platform-api2.max.ru: запоминает вызовы и заголовок авторизации."""

    def __init__(self):
        self.calls: list[tuple[str, str, dict, dict]] = []
        self.auth: set[str] = set()
        self._mids = itertools.count(1)

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.auth.add(request.headers.get("authorization", ""))
        body = json.loads(request.content) if request.content else {}
        self.calls.append((request.method, request.url.path, dict(request.url.params), body))
        if request.url.path == "/messages":
            return httpx.Response(200, json={"message": {"body": {"mid": f"mid.{next(self._mids)}"}}})
        return httpx.Response(200, json={"success": True})

    def sent(self) -> list[dict]:
        return [(params, body) for verb, path, params, body in self.calls if verb == "POST" and path == "/messages"]

    def buttons(self) -> list[dict]:
        _, body = self.sent()[-1]
        rows = body["attachments"][0]["payload"]["buttons"] if body.get("attachments") else []
        return [b for row in rows for b in row]


@pytest.fixture
def bot(env: Env):
    api = FakeMaxApi()
    channel = MaxChannel(
        env.concierge,
        "max-secret",
        "park-hotel",
        http=httpx.AsyncClient(transport=httpx.MockTransport(api.handler), headers={"Authorization": "max-secret"}),
        api_url="https://max.test",
    )

    def deliver(update: dict) -> None:
        env.client.portal.call(channel.handle_update, update)
        env.client.portal.call(channel.flush)

    def started(payload: str | None) -> None:
        deliver({"update_type": "bot_started", "chat_id": PEER, "user": {"user_id": USER_ID}, "payload": payload})

    def text(value: str) -> None:
        deliver(
            {
                "update_type": "message_created",
                "message": {
                    "sender": {"user_id": USER_ID},
                    "recipient": {"chat_id": PEER, "chat_type": "dialog"},
                    "body": {"mid": "mid.in", "text": value},
                },
            }
        )

    def press(payload: str) -> None:
        deliver(
            {
                "update_type": "message_callback",
                "callback": {"callback_id": "cb-1", "payload": payload, "user": {"user_id": USER_ID}},
                "message": {"recipient": {"chat_id": PEER}, "body": {"mid": "mid.1", "text": "карточка"}},
            }
        )

    return api, channel, started, text, press


def test_deep_link_greets_with_buttons(env: Env, bot):
    api, _, started, _, _ = bot
    started("park-hotel")
    params, _ = api.sent()[-1]
    assert params["chat_id"] == str(PEER)
    assert any(b["type"] == "callback" and b["text"] == "Ужин в номер" for b in api.buttons())
    assert api.auth == {"max-secret"}  # токен только в заголовке
    assert all("max-secret" not in str(params) for _, _, params, _ in api.calls)


def test_unknown_merchant_offers_choice(bot):
    api, _, started, _, press = bot
    started("nowhere")
    assert {b["payload"] for b in api.buttons()} == {"m:park-hotel", "m:flower-shop", "m:mastersam"}
    press("m:mastersam")
    assert api.sent()[-1][0]["chat_id"] == str(PEER)


def test_order_to_payment_link(env: Env, bot):
    api, _, started, text, press = bot
    started(None)
    env.llm.then_tools(
        ("save_guest_info", {"name": "Артём", "email": "guest@example.com", "room": "214"}),
        ("propose_order", {"items": [DINNER, TEA], "delivery": DELIVERY, "title": "Ужин в номер 214 к 20:00"}),
    )
    env.llm.then_text("Проверьте заказ.")
    text("Сет и чай в 214 к восьми, Артём, guest@example.com")
    assert "Итого:" in api.sent()[-1][1]["text"]
    approve = next(b["payload"] for b in api.buttons() if b["text"] == "Подтвердить")

    press(approve)
    answer = next(c for c in api.calls if c[1] == "/answers")
    assert answer[2] == {"callback_id": "cb-1"} and answer[3]["message"]["attachments"] == []
    assert any("Оплатить" in body["text"] for _, body in api.sent())
