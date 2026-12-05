"""Абонемент: первый платёж сохраняет карту, продление — только по карточке recurring_charge."""

from __future__ import annotations

from datetime import timedelta

import pytest

from kassir_agent.ids import iso, parse_dt
from tests.conftest import Env
from tests.test_flow import block, open_chat, pay, say

STAFF = {"Authorization": "Bearer staff-ms"}


@pytest.fixture(autouse=True)
def staff_token(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("STAFF_TOKEN_MASTERSAM", "staff-ms")


def subscribe(env: Env) -> tuple[dict, dict]:
    env.guest()
    chat = open_chat(env, "mastersam")["chat"]
    env.llm.then_tools(
        ("save_guest_info", {"name": "Ольга", "email": "olga@example.com"}),
        ("propose_subscription", {"product_id": "kids-minecraft", "title": "Абонемент: Minecraft"}),
    )
    env.llm.then_text("Проверьте карточку абонемента.")
    conf = block(say(env, chat["id"], "Хочу абонемент на Minecraft"), "confirmation")["confirmation"]
    return chat, conf


def approve(env: Env, conf_id: str) -> dict:
    response, body = env.call(
        "POST", f"/confirmations/{conf_id}", "/confirmations/{confirmation_id}", json={"decision": "approve"}
    )
    assert response.status_code == 200, body
    return body


def staff_bill(env: Env, sub_id: str):
    auth = env.client.headers.pop("Authorization")
    try:
        return env.call(
            "POST",
            f"/staff/merchants/mastersam/subscriptions/{sub_id}/bill",
            "/staff/merchants/{merchant_id}/subscriptions/{subscription_id}/bill",
            headers=STAFF,
        )
    finally:
        env.client.headers["Authorization"] = auth


def test_first_payment_saves_card_and_creates_subscription(env: Env):
    chat, conf = subscribe(env)
    assert conf["action"] == "create_payment" and conf["total"]["value"] == "8000.00"
    assert "карта сохранится" in conf["warnings"][0]
    result = approve(env, conf["id"])
    first_call = next(args for name, args in env.gateway.calls if name == "create_payment")
    assert first_call["save_payment_method"] == "required" and first_call["receipt"]

    pay(env, result["payment_link"]["payment_id"])
    _, subs = env.call("GET", "/subscriptions")
    sub = subs["items"][0]
    assert sub["status"] == "active" and sub["amount"]["value"] == "8000.00" and sub["next_charge_at"]
    _, order = env.call("GET", f"/orders/{conf['order_id']}", "/orders/{order_id}")
    assert order["subscription_id"] == sub["id"]
    _, history = env.call("GET", f"/chats/{chat['id']}/messages", "/chats/{chat_id}/messages")
    assert "Абонемент оформлен" in history["messages"][-1]["text"]


def test_recurring_charge_only_after_confirmation(env: Env):
    chat, conf = subscribe(env)
    pay(env, approve(env, conf["id"])["payment_link"]["payment_id"])
    sub_id = env.call("GET", "/subscriptions")[1]["items"][0]["id"]
    calls_before = len(env.gateway.calls)

    response, card = staff_bill(env, sub_id)
    assert response.status_code == 201 and card["action"] == "recurring_charge"
    assert [c[0] for c in env.gateway.calls[calls_before:]] == []  # денег ещё не взяли
    _, again = staff_bill(env, sub_id)
    assert again["id"] == card["id"]  # повторный запрос не плодит карточки

    first_due = env.concierge.store.get("subscriptions", sub_id)["next_charge_at"]
    approve(env, card["id"])
    env.client.portal.call(env.concierge.poll_payments)
    renewed = env.concierge.store.get("subscriptions", sub_id)["next_charge_at"]
    assert renewed[:10] == iso(parse_dt(first_due) + timedelta(days=30))[:10]  # досрочно — месяц не теряется
    charge = [args for name, args in env.gateway.calls if name == "create_payment"][-1]
    assert charge["payment_method_id"].startswith("fake-pm-") and charge["receipt"]
    _, order = env.call("GET", f"/orders/{card['order_id']}", "/orders/{order_id}")
    assert order["status"] == "paid" and order["payments"][0]["kind"] == "recurring"
    _, history = env.call("GET", f"/chats/{chat['id']}/messages", "/chats/{chat_id}/messages")
    assert "Абонемент продлён" in history["messages"][-1]["text"]
    response, _ = env.call("POST", f"/orders/{card['order_id']}/payment-link", "/orders/{order_id}/payment-link")
    assert response.status_code == 409


def test_due_subscription_is_offered_once_and_postponed_on_reject(env: Env):
    _, conf = subscribe(env)
    pay(env, approve(env, conf["id"])["payment_link"]["payment_id"])
    sub = env.concierge.store.find("subscriptions")[0]
    sub["next_charge_at"] = "2000-01-01T00:00:00Z"
    env.concierge.store.put("subscriptions", sub)

    env.client.portal.call(env.concierge.poll_payments)
    env.client.portal.call(env.concierge.poll_payments)
    cards = [c for c in env.concierge.store.find("confirmations") if c["action"] == "recurring_charge"]
    assert len(cards) == 1

    env.call(
        "POST", f"/confirmations/{cards[0]['id']}", "/confirmations/{confirmation_id}", json={"decision": "reject"}
    )
    sub = env.concierge.store.get("subscriptions", sub["id"])
    assert sub["next_charge_at"] > "2001" and "pending_confirmation_id" not in sub
    env.client.portal.call(env.concierge.poll_payments)
    assert len([c for c in env.concierge.store.find("confirmations") if c["action"] == "recurring_charge"]) == 1


def test_cancel_subscription_closes_pending_card(env: Env):
    _, conf = subscribe(env)
    pay(env, approve(env, conf["id"])["payment_link"]["payment_id"])
    sub_id = env.call("GET", "/subscriptions")[1]["items"][0]["id"]
    _, card = staff_bill(env, sub_id)
    _, canceled = env.call("POST", f"/subscriptions/{sub_id}/cancel", "/subscriptions/{subscription_id}/cancel")
    assert canceled["status"] == "canceled" and "next_charge_at" not in canceled
    response, body = env.call(
        "POST", f"/confirmations/{card['id']}", "/confirmations/{confirmation_id}", json={"decision": "approve"}
    )
    assert response.status_code == 409
    response, _ = staff_bill(env, sub_id)
    assert response.status_code == 409


def test_subscription_rules(env: Env):
    env.guest()
    chat = open_chat(env, "mastersam")["chat"]
    env.llm.then_tools(
        ("save_guest_info", {"name": "Ольга", "email": "olga@example.com"}),
        ("propose_subscription", {"product_id": "trial-lesson", "title": "Абонемент"}),
    )
    env.llm.then_text("Пробный урок абонементом не продаётся.")
    say(env, chat["id"], "Абонемент на пробные уроки")
    assert "категории" in env.llm.tool_results()[-1]["error"]

    hotel_chat = open_chat(env, "park-hotel")["chat"]
    env.llm.then_tools(("propose_subscription", {"product_id": "dinner-for-two", "title": "Ужины"}))
    env.llm.then_text("Нет абонементов.")
    say(env, hotel_chat["id"], "Абонемент на ужины")
    assert "нет абонементов" in env.llm.tool_results()[-1]["error"]


def test_recurring_charge_with_bank_confirmation(env: Env):
    chat, conf = subscribe(env)
    pay(env, approve(env, conf["id"])["payment_link"]["payment_id"])
    sub_id = env.call("GET", "/subscriptions")[1]["items"][0]["id"]
    env.gateway.recurring_needs_3ds = True
    _, card = staff_bill(env, sub_id)
    result = approve(env, card["id"])
    link = result["payment_link"]
    assert link["payment_url"] and "подтвердить списание" in result["messages"][0]["text"]
    pay(env, link["payment_id"])
    _, order = env.call("GET", f"/orders/{card['order_id']}", "/orders/{order_id}")
    assert order["status"] == "paid"
