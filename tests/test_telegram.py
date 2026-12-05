"""Telegram-бот: путь от deep link до ссылки на оплату и уведомления об оплате."""

from __future__ import annotations

import itertools
import json

import httpx
import pytest

from kassir_agent.channels.telegram import TelegramChannel, money, render
from tests.conftest import Env
from tests.test_flow import DELIVERY, DINNER, TEA

USER = {"id": 501, "first_name": "Артём"}
PEER = 501


class FakeBotApi:
    """Bot API: запоминает вызовы, на всё отвечает ok."""

    def __init__(self):
        self.calls: list[tuple[str, dict]] = []
        self._ids = itertools.count(1)

    def handler(self, request: httpx.Request) -> httpx.Response:
        method = request.url.path.rsplit("/", 1)[-1]
        payload = json.loads(request.content or b"{}")
        self.calls.append((method, payload))
        result = {"message_id": next(self._ids)} if method == "sendMessage" else True
        return httpx.Response(200, json={"ok": True, "result": result})

    def sent(self) -> list[dict]:
        return [p for m, p in self.calls if m == "sendMessage"]

    def buttons(self) -> list[dict]:
        markup = self.sent()[-1].get("reply_markup") or {}
        return [b for row in markup.get("inline_keyboard", []) for b in row]


@pytest.fixture
def bot(env: Env):
    api = FakeBotApi()
    channel = TelegramChannel(
        env.concierge,
        "123:SECRET",
        "park-hotel",
        http=httpx.AsyncClient(transport=httpx.MockTransport(api.handler)),
    )
    seq = itertools.count(1)

    def text(value: str) -> None:
        update = {"update_id": next(seq), "message": {"chat": {"id": PEER}, "from": USER, "text": value}}
        env.client.portal.call(channel.handle_update, update)
        env.client.portal.call(channel.flush)

    def press(data: str) -> None:
        update = {
            "update_id": next(seq),
            "callback_query": {
                "id": f"cb{next(seq)}",
                "from": USER,
                "data": data,
                "message": {"message_id": 1, "chat": {"id": PEER}},
            },
        }
        env.client.portal.call(channel.handle_update, update)
        env.client.portal.call(channel.flush)

    return api, channel, text, press


def test_money_format():
    assert money({"value": "3200.00", "currency": "RUB"}) == "3 200 ₽"
    assert money({"value": "1500.50", "currency": "RUB"}) == "1 500,50 ₽"


def test_local_payment_url_goes_to_text():
    text, keyboard = render(
        {
            "text": "Ссылка готова",
            "blocks": [
                {
                    "type": "payment_link",
                    "payment_link": {"payment_url": "http://localhost:8000/dev/pay/x", "amount": {"value": "10.00"}},
                }
            ],
        }
    )
    assert "http://localhost:8000/dev/pay/x" in text and keyboard == []
    _, keyboard = render(
        {
            "blocks": [
                {
                    "type": "payment_link",
                    "payment_link": {"payment_url": "https://yoomoney.ru/checkout/x", "amount": {"value": "10.00"}},
                }
            ]
        }
    )
    assert keyboard == [[{"text": "Оплатить 10 ₽", "url": "https://yoomoney.ru/checkout/x"}]]


def test_start_deep_link_greets_with_quick_replies(env: Env, bot):
    api, _, text, _ = bot
    text("/start park-hotel")
    greeting = api.sent()[-1]
    assert greeting["chat_id"] == PEER
    assert any(b["text"] == "Ужин в номер" for b in api.buttons())
    # повторный /start не плодит чатов
    text("/start park-hotel")
    assert "продолжаем разговор" in api.sent()[-1]["text"]
    assert len(env.concierge.store.find("chats", "merchant_id = ?", ("park-hotel",))) == 1


def test_unknown_merchant_offers_choice(bot):
    api, _, text, press = bot
    text("/start nowhere")
    assert {b["callback_data"] for b in api.buttons()} == {"m:park-hotel", "m:flower-shop", "m:mastersam"}
    press("m:flower-shop")
    assert api.sent()[-1]["chat_id"] == PEER


def test_order_to_payment_link_and_paid_notice(env: Env, bot):
    api, _, text, press = bot
    text("/start park-hotel")
    env.llm.then_tools(
        ("save_guest_info", {"name": "Артём", "email": "guest@example.com", "room": "214"}),
        ("propose_order", {"items": [DINNER, TEA], "delivery": DELIVERY, "title": "Ужин в номер 214 к 20:00"}),
    )
    env.llm.then_text("Проверьте заказ.")
    text("Сет и чай в 214 к восьми, Артём, guest@example.com")
    card = api.sent()[-1]
    assert "Итого:" in card["text"]
    approve = next(b["callback_data"] for b in api.buttons() if b["text"] == "Подтвердить")

    press(approve)
    assert ("editMessageReplyMarkup", {"chat_id": PEER, "message_id": 1, "reply_markup": {"inline_keyboard": []}}) in (
        api.calls
    )
    link_message = next(p for p in reversed(api.sent()) if "Оплатить" in p["text"])
    payment_id = link_message["text"].rsplit("/", 1)[-1]

    assert env.gateway.mark_paid(payment_id)
    env.client.portal.call(env.concierge.poll_payments)
    env.client.portal.call(bot[1].flush)
    assert any("прошла" in p["text"] for p in api.sent()[-3:])


def test_option_button_and_reset(env: Env, bot):
    api, _, text, press = bot
    text("/start")
    env.llm.then_text("Расскажу про ужин.")
    dinner = next(b["callback_data"] for b in api.buttons() if b["text"] == "Ужин в номер")
    press(dinner)
    assert api.sent()[-1]["text"] == "Расскажу про ужин."
    text("/reset")
    assert any(b["text"] == "Ужин в номер" for b in api.buttons())


def test_token_not_in_log(env: Env, bot, caplog):
    _, channel, text, _ = bot
    text("/start park-hotel")
    assert "SECRET" not in caplog.text
