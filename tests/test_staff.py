"""Эскалация к сотруднику и журнал операций ЮKassa."""

from __future__ import annotations

import pytest

from tests.conftest import Env
from tests.test_flow import open_chat, pay, propose, say

STAFF = "staff-secret"


@pytest.fixture
def staff(env: Env, monkeypatch: pytest.MonkeyPatch) -> dict:
    monkeypatch.setenv("STAFF_TOKEN_PARK_HOTEL", STAFF)
    return {"Authorization": f"Bearer {STAFF}"}


def staff_call(env: Env, staff: dict, method: str, path: str, template: str, **kwargs):
    guest_auth = env.client.headers.pop("Authorization", None)
    try:
        return env.call(method, path, template, headers=staff, **kwargs)
    finally:
        if guest_auth:
            env.client.headers["Authorization"] = guest_auth


def test_staff_token_required(env: Env, staff: dict):
    path, template = "/staff/merchants/park-hotel/operations", "/staff/merchants/{merchant_id}/operations"
    response, body = staff_call(env, {}, "GET", path, template)
    assert response.status_code == 401
    response, _ = staff_call(env, {"Authorization": "Bearer wrong"}, "GET", path, template)
    assert response.status_code == 401
    # токен отеля не открывает данные другого продавца (у него токен не задан)
    response, _ = staff_call(
        env, staff, "GET", "/staff/merchants/flower-shop/operations", "/staff/merchants/{merchant_id}/operations"
    )
    assert response.status_code == 401


def test_operations_log_masks_contacts(env: Env, staff: dict):
    env.guest()
    chat = open_chat(env)["chat"]
    conf = propose(env, chat["id"])
    _, result = env.call(
        "POST", f"/confirmations/{conf['id']}", "/confirmations/{confirmation_id}", json={"decision": "approve"}
    )
    pay(env, result["payment_link"]["payment_id"])

    _, log = staff_call(
        env, staff, "GET", "/staff/merchants/park-hotel/operations", "/staff/merchants/{merchant_id}/operations"
    )
    tools = [op["tool"] for op in log["items"]]
    assert tools[-1] == "create_invoice" and "get_invoice" in tools and "get_receipts" in tools
    invoice = log["items"][-1]
    assert invoice["status"] == "ok"
    assert invoice["args"]["receipt"]["customer"]["email"] == "g***@example.com"
    assert "guest@example.com" not in str(log)

    response = env.client.get("/api/v1/staff/merchants/park-hotel/operations", params={"format": "csv"}, headers=staff)
    assert response.status_code == 200 and response.headers["content-type"].startswith("text/csv")
    assert response.text.splitlines()[0].startswith("created_at,tool,status")


def test_operations_log_records_errors(env: Env, staff: dict):
    env.guest()
    chat = open_chat(env)["chat"]
    conf = propose(env, chat["id"])
    env.gateway.fail_next = "create_invoice"
    env.call("POST", f"/confirmations/{conf['id']}", "/confirmations/{confirmation_id}", json={"decision": "approve"})
    _, log = staff_call(
        env, staff, "GET", "/staff/merchants/park-hotel/operations", "/staff/merchants/{merchant_id}/operations"
    )
    assert log["items"][0]["status"] == "error" and log["items"][0]["error"]


def test_guest_button_staff_reply_and_resolve(env: Env, staff: dict):
    env.guest()
    env.call("PATCH", "/me", json={"name": "Артём", "phone": "+79990000000"})
    chat = open_chat(env)["chat"]
    _, body = env.call(
        "POST", f"/chats/{chat['id']}/escalate", "/chats/{chat_id}/escalate", json={"reason": "Праздничный ужин"}
    )
    assert "ресепшен" in body["messages"][0]["text"]
    _, again = env.call("POST", f"/chats/{chat['id']}/escalate", "/chats/{chat_id}/escalate")
    assert "уже передан" in again["messages"][0]["text"]

    esc_path, esc_template = "/staff/merchants/park-hotel/escalations", "/staff/merchants/{merchant_id}/escalations"
    _, listing = staff_call(env, staff, "GET", esc_path, esc_template)
    assert len(listing["items"]) == 1
    item = listing["items"][0]
    assert item["source"] == "guest" and item["guest"]["phone"] == "+79990000000"

    _, staff_chat = staff_call(
        env,
        staff,
        "GET",
        f"/staff/merchants/park-hotel/chats/{chat['id']}",
        "/staff/merchants/{merchant_id}/chats/{chat_id}",
    )
    assert staff_chat["chat"]["id"] == chat["id"]

    response, message = staff_call(
        env,
        staff,
        "POST",
        f"/staff/merchants/park-hotel/chats/{chat['id']}/messages",
        "/staff/merchants/{merchant_id}/chats/{chat_id}/messages",
        json={"text": "Добрый вечер! Подготовим стол на террасе."},
    )
    assert response.status_code == 201 and message["author"] == "staff"
    _, history = env.call("GET", f"/chats/{chat['id']}/messages", "/chats/{chat_id}/messages")
    assert history["messages"][-1]["author"] == "staff"
    notes = [m["content"] for m in env.concierge.store.get("chats", chat["id"])["llm_history"]]
    assert any("Сотрудник продавца ответил" in n for n in notes)

    _, resolved = staff_call(
        env,
        staff,
        "POST",
        f"/staff/merchants/park-hotel/escalations/{chat['id']}/resolve",
        "/staff/merchants/{merchant_id}/escalations/{chat_id}/resolve",
    )
    assert resolved["status"] == "resolved" and resolved["resolved_at"]
    _, listing = staff_call(env, staff, "GET", esc_path, esc_template)
    assert listing["items"] == []


def test_agent_calls_human_and_webhook(env: Env, staff: dict, monkeypatch: pytest.MonkeyPatch):
    sent = []

    async def fake_notify(merchant, chat):
        sent.append((merchant.id, chat["id"]))

    monkeypatch.setattr(env.concierge, "_notify_staff", fake_notify)
    hotel = env.concierge.merchants.get("park-hotel")
    monkeypatch.setattr(hotel.staff, "webhook_url", "https://hooks.example/escalation")

    env.guest()
    chat = open_chat(env)["chat"]
    env.llm.then_tools(("call_human", {"reason": "Жалоба на шум"}))
    env.llm.then_text("Передал вопрос администратору.")
    say(env, chat["id"], "У соседей шумно, хочу поговорить с человеком")
    assert env.llm.tool_results()[0]["escalated"] is True
    assert sent == [("park-hotel", chat["id"])]
    _, listing = staff_call(
        env, staff, "GET", "/staff/merchants/park-hotel/escalations", "/staff/merchants/{merchant_id}/escalations"
    )
    assert listing["items"][0]["source"] == "agent"
