"""Агент сам дожимает неоплаченные заказы: напоминание и новая ссылка (#38)."""

from __future__ import annotations

from datetime import timedelta

from kassir_agent.ids import iso, now
from tests.conftest import Env
from tests.test_flow import open_chat, pay, propose


def approved(env: Env) -> tuple[dict, dict, dict]:
    env.guest()
    chat = open_chat(env)["chat"]
    conf = propose(env, chat["id"])
    _, result = env.call(
        "POST", f"/confirmations/{conf['id']}", "/confirmations/{confirmation_id}", json={"decision": "approve"}
    )
    return chat, conf, result["payment_link"]


def agent_texts(env: Env, chat_id: str) -> list[str]:
    _, body = env.call("GET", f"/chats/{chat_id}/messages", "/chats/{chat_id}/messages")
    return [m.get("text") or "" for m in body["messages"] if m["role"] == "agent"]


def age(env: Env, payment_id: str, minutes: int) -> None:
    payment = env.concierge.store.get("payments", payment_id)
    payment["created_at"] = iso(now() - timedelta(minutes=minutes))
    env.concierge.store.put("payments", payment)


def test_reminder_once_after_delay(env: Env):
    chat, _, link = approved(env)
    env.client.portal.call(env.concierge.poll_payments)
    assert not any(t.startswith("Напоминаю") for t in agent_texts(env, chat["id"]))  # рано

    age(env, link["payment_id"], 11)
    env.client.portal.call(env.concierge.poll_payments)
    env.client.portal.call(env.concierge.poll_payments)
    reminders = [t for t in agent_texts(env, chat["id"]) if t.startswith("Напоминаю")]
    assert len(reminders) == 1 and "ждёт оплаты" in reminders[0]


def test_no_reminder_after_payment(env: Env):
    chat, _, link = approved(env)
    pay(env, link["payment_id"])
    age(env, link["payment_id"], 30)
    env.client.portal.call(env.concierge.poll_payments)
    assert not any(t.startswith("Напоминаю") for t in agent_texts(env, chat["id"]))


def test_expired_link_renewed_once(env: Env):
    chat, conf, link = approved(env)
    env.gateway.invoices[link["payment_id"]].status = "canceled"  # ссылка истекла
    env.client.portal.call(env.concierge.poll_payments)

    texts = agent_texts(env, chat["id"])
    assert any("выставил новую" in t for t in texts)
    assert [c[0] for c in env.gateway.calls].count("create_invoice") == 2
    _, order = env.call("GET", f"/orders/{conf['order_id']}", "/orders/{order_id}")
    fresh = next(p for p in order["payments"] if p["status"] == "pending")
    assert fresh["id"] != link["payment_id"]

    # вторая неудача — больше не продлеваем, предлагаем гостю
    env.gateway.invoices[fresh["id"]].status = "canceled"
    env.client.portal.call(env.concierge.poll_payments)
    assert [c[0] for c in env.gateway.calls].count("create_invoice") == 2
    assert "Могу выставить новую ссылку" in agent_texts(env, chat["id"])[-1]


def test_manual_renew_reuses_auto_renewed_link(env: Env):
    _, conf, link = approved(env)
    env.gateway.invoices[link["payment_id"]].status = "canceled"
    response, renewed = env.call("POST", f"/orders/{conf['order_id']}/payment-link", "/orders/{order_id}/payment-link")
    assert response.status_code == 201 and renewed["payment_id"] != link["payment_id"]
    assert [c[0] for c in env.gateway.calls].count("create_invoice") == 2  # не три


def test_reminder_can_be_disabled(env: Env):
    env.concierge.merchant("park-hotel").rules.payment_reminder_minutes = 0
    chat, _, link = approved(env)
    age(env, link["payment_id"], 60)
    env.client.portal.call(env.concierge.poll_payments)
    assert not any(t.startswith("Напоминаю") for t in agent_texts(env, chat["id"]))
