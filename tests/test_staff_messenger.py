"""Сотрудник продавца в мессенджере: обращения, ответ реплаем, закрытие (#41)."""

from __future__ import annotations

import itertools
import json

import httpx
import pytest

from kassir_agent.channels.telegram import TelegramChannel
from tests.conftest import Env

GUEST, STAFF = 501, -100777  # чат сотрудника — обычно группа, id отрицательный


class Api:
    def __init__(self):
        self.sent: list[dict] = []
        self._ids = itertools.count(100)

    def handler(self, request: httpx.Request) -> httpx.Response:
        method = request.url.path.rsplit("/", 1)[-1]
        payload = json.loads(request.content or b"{}")
        result: object = True
        if method == "sendMessage":
            payload["_id"] = next(self._ids)
            self.sent.append(payload)
            result = {"message_id": payload["_id"]}
        return httpx.Response(200, json={"ok": True, "result": result})

    def to(self, peer: int) -> list[dict]:
        return [p for p in self.sent if p["chat_id"] == peer]


@pytest.fixture
def tg(env: Env):
    env.concierge.merchant("park-hotel").staff.telegram_chat_id = STAFF
    api = Api()
    channel = TelegramChannel(
        env.concierge, "1:X", "park-hotel", http=httpx.AsyncClient(transport=httpx.MockTransport(api.handler))
    )
    seq = itertools.count(1)

    def deliver(update: dict) -> None:
        env.client.portal.call(channel.handle_update, update | {"update_id": next(seq)})
        env.client.portal.call(channel.flush)

    def text(peer: int, value: str, reply_to: int | None = None) -> None:
        message = {"chat": {"id": peer}, "from": {"id": abs(peer)}, "text": value}
        if reply_to is not None:
            message["reply_to_message"] = {"message_id": reply_to}
        deliver({"message": message})

    def press(peer: int, data: str) -> None:
        deliver(
            {"callback_query": {"id": "cb", "from": {"id": abs(peer)}, "data": data, "message": {"chat": {"id": peer}}}}
        )

    env.tg_channel = channel
    return api, text, press


def test_escalation_reply_and_resolve(env: Env, tg):
    api, text, press = tg
    text(GUEST, "/start park-hotel")
    text(GUEST, "/human")

    notice = api.to(STAFF)[-1]
    assert "гость просит человека" in notice["text"]
    chat_id = notice["reply_markup"]["inline_keyboard"][0][0]["callback_data"].split(":", 1)[1]

    text(STAFF, "Добрый вечер! Ужин принесём к 20:00.", reply_to=notice["_id"])
    assert api.to(STAFF)[-1]["text"] == "Отправлено гостю."
    assert api.to(GUEST)[-1]["text"] == "Добрый вечер! Ужин принесём к 20:00."

    press(STAFF, f"r:{chat_id}")
    assert env.concierge.store.get("chats", chat_id)["escalation"]["status"] == "resolved"


def test_staff_text_without_reply_gets_hint(env: Env, tg):
    api, text, _ = tg
    text(STAFF, "Привет")
    assert "реплаем" in api.to(STAFF)[-1]["text"]


def test_guest_cannot_resolve(env: Env, tg):
    api, text, press = tg
    text(GUEST, "/start park-hotel")
    text(GUEST, "/human")
    chat_id = api.to(STAFF)[-1]["reply_markup"]["inline_keyboard"][0][0]["callback_data"].split(":", 1)[1]
    press(GUEST, f"r:{chat_id}")
    assert env.concierge.store.get("chats", chat_id)["escalation"]["status"] == "open"


def tg_flush(env: Env):
    return env.tg_channel.flush


def test_whoami(env: Env, tg):
    api, text, _ = tg
    text(STAFF, "/whoami")
    assert str(STAFF) in api.to(STAFF)[-1]["text"]


def canceled_with_fee(env: Env) -> tuple[dict, dict]:
    """Оплаченный заказ, отменённый по правилам с удержанием 20%."""
    from tests.test_flow import open_chat, pay, propose

    env.catalog.fee_percent = 20
    auth = env.guest()
    chat = open_chat(env)["chat"]
    conf = propose(env, chat["id"])
    _, result = env.call(
        "POST", f"/confirmations/{conf['id']}", "/confirmations/{confirmation_id}", json={"decision": "approve"}
    )
    pay(env, result["payment_link"]["payment_id"])
    _, cancel = env.call("POST", f"/orders/{conf['order_id']}/cancel", "/orders/{order_id}/cancel")
    env.call("POST", f"/confirmations/{cancel['id']}", "/confirmations/{confirmation_id}", json={"decision": "approve"})
    guest = env.concierge.guest_by_token(auth["access_token"])
    return guest, env.concierge.store.get("orders", conf["order_id"])


def test_refund_exception_approved_by_staff(env: Env, tg):
    api, _, press = tg
    guest, order = canceled_with_fee(env)
    assert order["refunded_amount"]["value"] == "4000.00"

    approval = env.concierge.request_refund_exception(guest, order["id"], "Заболел ребёнок", None)
    assert approval["total"]["value"] == "1000.00"
    env.client.portal.call(tg_flush(env))
    card = api.to(STAFF)[-1]
    assert "сверх правил" in card["text"] and "Заболел ребёнок" in card["text"]
    approve = card["reply_markup"]["inline_keyboard"][0][0]["callback_data"]

    press(GUEST, approve)  # гость не может одобрить сам
    assert env.concierge.store.get("orders", order["id"])["refunded_amount"]["value"] == "4000.00"

    press(STAFF, approve)
    assert env.concierge.store.get("orders", order["id"])["refunded_amount"]["value"] == "5000.00"
    press(STAFF, approve)  # повторное нажатие не вернёт деньги дважды
    assert env.concierge.store.get("orders", order["id"])["refunded_amount"]["value"] == "5000.00"


def test_refund_exception_rejected(env: Env, tg):
    api, _, press = tg
    guest, order = canceled_with_fee(env)
    env.concierge.request_refund_exception(guest, order["id"], "Передумал", None)
    env.client.portal.call(tg_flush(env))
    reject = api.to(STAFF)[-1]["reply_markup"]["inline_keyboard"][0][1]["callback_data"]
    press(STAFF, reject)
    assert env.concierge.store.get("orders", order["id"])["refunded_amount"]["value"] == "4000.00"
