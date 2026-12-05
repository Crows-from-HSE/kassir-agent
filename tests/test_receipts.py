"""Статус чеков после оплаты и возврата, «сколько я потратил»."""

from __future__ import annotations

import pytest

from tests.conftest import Env
from tests.test_flow import open_chat, pay, propose, say


@pytest.fixture(autouse=True)
def no_receipt_throttle(env: Env, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(type(env.concierge), "RECEIPT_EVERY", type(env.concierge).RECEIPT_EVERY * 0)


def paid_order(env: Env) -> tuple[dict, dict]:
    env.guest()
    chat = open_chat(env)["chat"]
    conf = propose(env, chat["id"])
    _, result = env.call(
        "POST", f"/confirmations/{conf['id']}", "/confirmations/{confirmation_id}", json={"decision": "approve"}
    )
    pay(env, result["payment_link"]["payment_id"])
    return chat, conf


def poll(env: Env) -> None:
    env.client.portal.call(env.concierge.poll_payments)


def last_text(env: Env, chat_id: str) -> str:
    _, history = env.call("GET", f"/chats/{chat_id}/messages", "/chats/{chat_id}/messages")
    return history["messages"][-1].get("text", "")


def test_receipt_registered_later_is_announced(env: Env):
    env.gateway.receipts_delayed = True
    chat, conf = paid_order(env)
    _, order = env.call("GET", f"/orders/{conf['order_id']}", "/orders/{order_id}")
    assert order["receipts"][0]["status"] == "pending"

    poll(env)
    assert "зарегистрирован" not in last_text(env, chat["id"])

    env.gateway.register_receipts()
    poll(env)
    assert last_text(env, chat["id"]) == "Чек оплаты по заказу PH-1001 зарегистрирован, ФД № 2002."
    _, order = env.call("GET", f"/orders/{conf['order_id']}", "/orders/{order_id}")
    assert order["receipts"][0] == {
        "id": order["receipts"][0]["id"],
        "type": "payment",
        "status": "succeeded",
        "fiscal_document_number": "2002",
    }
    calls = len(env.gateway.calls)
    poll(env)
    assert len(env.gateway.calls) == calls  # всё зарегистрировано — больше не опрашиваем


def test_refund_receipt_is_tracked(env: Env):
    chat, conf = paid_order(env)
    poll(env)
    _, cancel = env.call("POST", f"/orders/{conf['order_id']}/cancel", "/orders/{order_id}/cancel", json={})
    env.call("POST", f"/confirmations/{cancel['id']}", "/confirmations/{confirmation_id}", json={"decision": "approve"})
    poll(env)
    assert last_text(env, chat["id"]).startswith("Чек возврата по заказу PH-1001 зарегистрирован")
    _, order = env.call("GET", f"/orders/{conf['order_id']}", "/orders/{order_id}")
    assert {r["type"] for r in order["receipts"]} == {"payment", "refund"}


def test_rejected_receipt_goes_to_staff(env: Env):
    env.gateway.receipts_delayed = True
    chat, _ = paid_order(env)
    env.gateway.register_receipts("canceled")
    poll(env)
    escalation = env.concierge.store.get("chats", chat["id"])["escalation"]
    assert escalation["status"] == "open" and "не зарегистрирован" in escalation["reason"]


def test_my_spending_counts_only_own_orders(env: Env):
    chat, conf = paid_order(env)
    env.catalog.fee_percent = 30
    _, cancel = env.call("POST", f"/orders/{conf['order_id']}/cancel", "/orders/{order_id}/cancel", json={})
    env.call("POST", f"/confirmations/{cancel['id']}", "/confirmations/{confirmation_id}", json={"decision": "approve"})

    other = dict(env.client.headers)
    paid_order(env)  # другой гость тоже что-то купил
    env.client.headers.clear()
    env.client.headers.update(other)

    env.llm.then_tools(("my_spending", {}))
    env.llm.then_text("Итого 1 500 ₽.")
    say(env, chat["id"], "Сколько я потратил?")
    result = env.llm.tool_results()[-1]
    assert result["total"] == "1500.00"
    assert [(o["number"], o["paid"], o["refunded"]) for o in result["orders"]] == [("PH-1001", "5000.00", "3500.00")]
