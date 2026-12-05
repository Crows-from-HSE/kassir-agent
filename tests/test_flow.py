"""Сквозной сценарий через HTTP API: каждый ответ сверяется со схемой backend-api.yaml."""

from __future__ import annotations

import pytest

from kassir_agent.money import to_decimal
from tests.conftest import Env

DINNER = {"product_id": "dinner-for-two", "quantity": 1}
TEA = {"product_id": "tea-ceremony-plus", "quantity": 1}
DELIVERY = {"room": "214", "deliver_at": "2026-12-06T20:00:00+03:00"}


def open_chat(env: Env, merchant: str = "park-hotel") -> dict:
    _, body = env.call("POST", "/chats", json={"merchant_id": merchant, "page_url": "https://hotel.example/spa"})
    return body


def say(env: Env, chat_id: str, text: str | None = None, option_id: str | None = None) -> list[dict]:
    payload = {"text": text} if text else {"option_id": option_id}
    response, body = env.call("POST", f"/chats/{chat_id}/messages", "/chats/{chat_id}/messages", json=payload)
    assert response.status_code == 200, body
    return body["messages"]


def block(messages: list[dict], kind: str) -> dict:
    for message in reversed(messages):
        for b in message["blocks"]:
            if b["type"] == kind:
                return b
    raise AssertionError(f"нет блока {kind} в {messages}")


def propose(env: Env, chat_id: str, items=(DINNER, TEA), delivery=DELIVERY) -> dict:
    env.llm.then_tools(
        ("save_guest_info", {"name": "Артём", "email": "guest@example.com", "room": "214"}),
        ("propose_order", {"items": list(items), "delivery": delivery, "title": "Ужин в номер 214 к 20:00"}),
    )
    env.llm.then_text("Проверьте заказ.")
    messages = say(env, chat_id, "Сет и чай в 214 к восьми, Артём, guest@example.com")
    return block(messages, "confirmation")["confirmation"]


def pay(env: Env, payment_id: str) -> None:
    assert env.gateway.mark_paid(payment_id)
    env.client.portal.call(env.concierge.poll_payments)


def test_health_and_merchants(env: Env):
    env.call("GET", "/health")
    _, merchants = env.call("GET", "/merchants")
    assert {m["id"] for m in merchants["items"]} == {"park-hotel", "flower-shop", "mastersam"}
    _, merchant = env.call("GET", "/merchants/park-hotel", "/merchants/{merchant_id}")
    assert merchant["widget"]["quick_replies"]
    response, _ = env.call("GET", "/merchants/unknown", "/merchants/{merchant_id}")
    assert response.status_code == 404


def test_auth_required(env: Env):
    response, body = env.call("GET", "/me")
    assert response.status_code == 401 and body["code"] == "unauthorized"


def test_profile(env: Env):
    env.guest()
    _, me = env.call(
        "PATCH", "/me", json={"name": "Артём", "email": "a@example.com", "preferences": {"allergies": ["орехи"]}}
    )
    assert me["name"] == "Артём" and me["preferences"]["allergies"] == ["орехи"]
    response, _ = env.call("PATCH", "/me", json={"email": "not-an-email"})
    assert response.status_code == 400


def test_open_chat_greets_and_reuses(env: Env):
    env.guest()
    response = env.client.post("/api/v1/chats", json={"merchant_id": "park-hotel"})
    assert response.status_code == 201
    first = env.api.check(response, "POST", "/chats")
    assert block(first["messages"], "options")
    response = env.client.post("/api/v1/chats", json={"merchant_id": "park-hotel"})
    assert response.status_code == 200
    assert env.api.check(response, "POST", "/chats")["chat"]["id"] == first["chat"]["id"]
    _, chats = env.call("GET", "/chats")
    assert len(chats["items"]) == 1


def test_products_and_option_click(env: Env):
    env.guest()
    chat = open_chat(env)["chat"]
    env.llm.then_tools(("search_products", {"q": "ужин"}))
    env.llm.then_tools(
        ("show_products", {"items": [{"product_id": "dinner-for-two"}, {"product_id": "spa-ritual"}]}),
        ("show_options", {"options": [{"label": "Сет и чай"}, {"label": "Собрать из меню"}]}),
    )
    env.llm.then_text("Есть готовый сет на двоих.")
    messages = say(env, chat["id"], "Хотим поужинать в номере")
    cards = block(messages, "products")["products"]
    assert cards[0]["price"] == {"value": "3200.00", "currency": "RUB"}
    assert cards[1]["price_note"] == "от, за человека"

    env.llm.then_text("Отличный выбор.")
    messages = say(env, chat["id"], option_id=cards[0]["option_id"])
    assert messages[0]["role"] == "guest" and messages[0]["text"] == "Хочу «Ужин для двоих»"

    response, body = env.call(
        "POST", f"/chats/{chat['id']}/messages", "/chats/{chat_id}/messages", json={"text": "a", "option_id": "b"}
    )
    assert response.status_code == 400


def test_propose_needs_contact(env: Env):
    env.guest()
    chat = open_chat(env)["chat"]
    env.llm.then_tools(("propose_order", {"items": [DINNER], "title": "Ужин"}))
    env.llm.then_text("Как вас зовут?")
    messages = say(env, chat["id"], "Оформи ужин")
    assert not any(b["type"] == "confirmation" for m in messages for b in m["blocks"])
    assert "имя" in env.llm.tool_results()[0]["error"]


def test_full_payment_flow(env: Env):
    env.guest()
    chat = open_chat(env)["chat"]
    conf = propose(env, chat["id"])
    assert conf["action"] == "create_invoice" and conf["total"]["value"] == "5000.00"
    assert conf["status"] == "pending"
    _, order = env.call("GET", f"/orders/{conf['order_id']}", "/orders/{order_id}")
    assert order["status"] == "awaiting_confirmation"

    response, result = env.call(
        "POST", f"/confirmations/{conf['id']}", "/confirmations/{confirmation_id}", json={"decision": "approve"}
    )
    assert response.status_code == 200, result
    assert result["confirmation"]["status"] == "approved"
    link = result["payment_link"]
    assert link["amount"]["value"] == "5000.00"

    # повторное подтверждение не создаёт второй платёж
    response, again = env.call(
        "POST", f"/confirmations/{conf['id']}", "/confirmations/{confirmation_id}", json={"decision": "approve"}
    )
    assert response.status_code == 409 and again["code"] == "confirmation_already_decided"
    assert [c[0] for c in env.gateway.calls].count("create_invoice") == 1

    invoice_call = next(args for name, args in env.gateway.calls if name == "create_invoice")
    receipt = invoice_call["receipt"]
    assert receipt["customer"] == {"email": "guest@example.com"}
    assert sum(to_decimal(i["amount"]) * i["quantity"] for i in receipt["items"]) == to_decimal("5000.00")
    assert {i["payment_subject"] for i in receipt["items"]} == {"service", "commodity"}

    _, payment = env.call("GET", f"/payments/{link['payment_id']}", "/payments/{payment_id}")
    assert payment["status"] == "pending" and payment["kind"] == "invoice"

    pay(env, link["payment_id"])
    _, order = env.call("GET", f"/orders/{conf['order_id']}", "/orders/{order_id}")
    assert order["status"] == "paid" and order["paid_amount"]["value"] == "5000.00"
    assert order["can_cancel"] is True
    assert len(env.catalog.bookings) == 1
    booking = next(iter(env.catalog.bookings.values()))
    assert booking["guest"] == {"name": "Артём", "room": "214"}

    _, history = env.call("GET", f"/chats/{chat['id']}/messages", "/chats/{chat_id}/messages")
    status = block(history["messages"], "payment_status")
    assert status["status"] == "succeeded"
    assert "Оплата 5" in history["messages"][-1]["text"]

    _, orders = env.call("GET", "/orders", params={"status": "paid,completed"})
    assert [o["id"] for o in orders["items"]] == [conf["order_id"]]

    # отмена с возвратом по правилам продавца
    env.catalog.fee_percent = 30
    response, cancel = env.call(
        "POST", f"/orders/{conf['order_id']}/cancel", "/orders/{order_id}/cancel", json={"reason": "Планы поменялись"}
    )
    assert response.status_code == 201
    assert cancel["action"] == "cancel_order" and cancel["total"]["value"] == "3500.00"
    response, result = env.call(
        "POST", f"/confirmations/{cancel['id']}", "/confirmations/{confirmation_id}", json={"decision": "approve"}
    )
    assert response.status_code == 200, result
    refund_call = next(args for name, args in env.gateway.calls if name == "create_refund")
    assert refund_call["total"] == "3500.00"
    refund_receipt = refund_call["receipt"]
    assert sum(to_decimal(i["amount"]) * i["quantity"] for i in refund_receipt["items"]) == to_decimal("3500.00")
    _, order = env.call("GET", f"/orders/{conf['order_id']}", "/orders/{order_id}")
    assert order["status"] == "canceled" and order["refunded_amount"]["value"] == "3500.00"
    assert order["refunds"][0]["amount"]["value"] == "3500.00"


def test_guests_become_quantity_for_per_person(env: Env):
    env.guest()
    chat = open_chat(env)["chat"]
    conf = propose(
        env,
        chat["id"],
        items=[
            {"product_id": "spa-ritual", "variant_id": "spa-60", "guests": 2, "starts_at": "2026-12-06T18:00:00+03:00"}
        ],
        delivery=None,
    )
    assert conf["items"][0]["quantity"] == 2 and conf["total"]["value"] == "9000.00"


def test_reject(env: Env):
    env.guest()
    chat = open_chat(env)["chat"]
    conf = propose(env, chat["id"])
    _, result = env.call(
        "POST", f"/confirmations/{conf['id']}", "/confirmations/{confirmation_id}", json={"decision": "reject"}
    )
    assert result["confirmation"]["status"] == "rejected"
    _, order = env.call("GET", f"/orders/{conf['order_id']}", "/orders/{order_id}")
    assert order["status"] == "canceled"
    assert not env.gateway.calls


def test_expired_confirmation(env: Env):
    env.guest()
    chat = open_chat(env)["chat"]
    conf = propose(env, chat["id"])
    stored = env.concierge.store.get("confirmations", conf["id"])
    stored["expires_at"] = "2000-01-01T00:00:00Z"
    env.concierge.store.put("confirmations", stored)
    response, body = env.call(
        "POST", f"/confirmations/{conf['id']}", "/confirmations/{confirmation_id}", json={"decision": "approve"}
    )
    assert response.status_code == 409 and body["code"] == "confirmation_expired"
    _, view = env.call("GET", f"/confirmations/{conf['id']}", "/confirmations/{confirmation_id}")
    assert view["status"] == "expired"


def test_provider_error_keeps_card_and_releases_hold(env: Env):
    env.guest()
    chat = open_chat(env)["chat"]
    conf = propose(env, chat["id"])
    env.gateway.fail_next = "create_invoice"
    response, body = env.call(
        "POST", f"/confirmations/{conf['id']}", "/confirmations/{confirmation_id}", json={"decision": "approve"}
    )
    assert response.status_code == 502 and body["code"] == "payment_provider_error"
    assert all(h["status"] == "released" for h in env.catalog.holds.values())
    _, view = env.call("GET", f"/confirmations/{conf['id']}", "/confirmations/{confirmation_id}")
    assert view["status"] == "pending"
    response, result = env.call(
        "POST", f"/confirmations/{conf['id']}", "/confirmations/{confirmation_id}", json={"decision": "approve"}
    )
    assert response.status_code == 200 and result["payment_link"]


def test_item_gone_before_approve(env: Env):
    env.guest()
    chat = open_chat(env)["chat"]
    conf = propose(env, chat["id"])
    env.catalog.quotes.clear()  # расчёт истёк, пересчёт упирается в недоступность
    env.catalog.unavailable.add("dinner-for-two")
    response, body = env.call(
        "POST", f"/confirmations/{conf['id']}", "/confirmations/{confirmation_id}", json={"decision": "approve"}
    )
    assert response.status_code == 409
    assert "Нет свободных мест" in body["message"]
    assert not env.gateway.calls


def test_booking_failure_auto_refund(env: Env):
    env.guest()
    chat = open_chat(env)["chat"]
    conf = propose(env, chat["id"])
    _, result = env.call(
        "POST", f"/confirmations/{conf['id']}", "/confirmations/{confirmation_id}", json={"decision": "approve"}
    )
    env.catalog.fail_booking = True
    pay(env, result["payment_link"]["payment_id"])
    _, order = env.call("GET", f"/orders/{conf['order_id']}", "/orders/{order_id}")
    assert order["status"] == "canceled"
    assert order["refunded_amount"]["value"] == "5000.00"
    _, history = env.call("GET", f"/chats/{chat['id']}/messages", "/chats/{chat_id}/messages")
    assert "возврат" in history["messages"][-1]["text"].lower()


def test_payment_after_cancel_is_refunded(env: Env):
    env.guest()
    chat = open_chat(env)["chat"]
    conf = propose(env, chat["id"])
    _, result = env.call(
        "POST", f"/confirmations/{conf['id']}", "/confirmations/{confirmation_id}", json={"decision": "approve"}
    )
    _, cancel = env.call("POST", f"/orders/{conf['order_id']}/cancel", "/orders/{order_id}/cancel", json={})
    assert cancel["total"]["value"] == "0.00"
    env.call("POST", f"/confirmations/{cancel['id']}", "/confirmations/{confirmation_id}", json={"decision": "approve"})
    pay(env, result["payment_link"]["payment_id"])
    _, order = env.call("GET", f"/orders/{conf['order_id']}", "/orders/{order_id}")
    assert order["status"] == "canceled" and order["refunded_amount"]["value"] == "5000.00"


def test_renew_payment_link(env: Env):
    env.guest()
    chat = open_chat(env)["chat"]
    conf = propose(env, chat["id"])
    _, result = env.call(
        "POST", f"/confirmations/{conf['id']}", "/confirmations/{confirmation_id}", json={"decision": "approve"}
    )
    response, link = env.call("POST", f"/orders/{conf['order_id']}/payment-link", "/orders/{order_id}/payment-link")
    assert response.status_code == 201 and link["payment_id"] == result["payment_link"]["payment_id"]
    pay(env, link["payment_id"])
    response, body = env.call("POST", f"/orders/{conf['order_id']}/payment-link", "/orders/{order_id}/payment-link")
    assert response.status_code == 409 and body["code"] == "wrong_order_status"


def test_free_booking_without_payment(env: Env):
    env.guest()
    chat = open_chat(env, "mastersam")["chat"]
    conf = propose(
        env,
        chat["id"],
        items=[{"product_id": "trial-lesson", "quantity": 1, "starts_at": "2026-12-06T18:00:00+03:00"}],
        delivery=None,
    )
    assert conf["total"]["value"] == "0.00" and conf["action"] == "create_booking"
    _, result = env.call(
        "POST", f"/confirmations/{conf['id']}", "/confirmations/{confirmation_id}", json={"decision": "approve"}
    )
    assert "payment_link" not in result and result["order"]["status"] == "paid"
    assert not env.gateway.calls and len(env.catalog.bookings) == 1


def test_other_guest_sees_nothing(env: Env):
    env.guest()
    chat = open_chat(env)["chat"]
    conf = propose(env, chat["id"])
    env.guest()  # новый гость
    for method, path, template in [
        ("GET", f"/orders/{conf['order_id']}", "/orders/{order_id}"),
        ("GET", f"/confirmations/{conf['id']}", "/confirmations/{confirmation_id}"),
        ("GET", f"/chats/{chat['id']}", "/chats/{chat_id}"),
        ("POST", f"/orders/{conf['order_id']}/cancel", "/orders/{order_id}/cancel"),
    ]:
        response, _ = env.call(method, path, template)
        assert response.status_code == 404, path


def test_reset_chat(env: Env):
    env.guest()
    chat = open_chat(env)["chat"]
    conf = propose(env, chat["id"])
    _, body = env.call("POST", f"/chats/{chat['id']}/reset", "/chats/{chat_id}/reset")
    assert len(body["messages"]) == 1
    _, view = env.call("GET", f"/confirmations/{conf['id']}", "/confirmations/{confirmation_id}")
    assert view["status"] == "expired"
    assert env.concierge.store.get("chats", chat["id"])["llm_history"] == []


@pytest.mark.parametrize("merchant", ["park-hotel", "flower-shop", "mastersam"])
def test_widget_config_valid(env: Env, merchant: str):
    env.call("GET", f"/merchants/{merchant}", "/merchants/{merchant_id}")
