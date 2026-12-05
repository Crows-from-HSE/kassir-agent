"""Оплата вскладчину: сбор, доли по ссылке, доплата, отмена с возвратами."""

from __future__ import annotations

from datetime import timedelta

from kassir_agent.ids import iso, now
from kassir_agent.money import to_decimal
from tests.conftest import Env
from tests.test_flow import block, open_chat, pay, propose, say


def gazebo_order(env: Env) -> tuple[dict, dict]:
    """Заказ на беседку за 1000 ₽, подтверждён, ждёт оплаты."""
    env.guest()
    chat = open_chat(env)["chat"]
    starts = iso(now() + timedelta(days=2))
    conf = propose(env, chat["id"], items=[{"product_id": "gazebo", "quantity": 1, "starts_at": starts}], delivery=None)
    env.call("POST", f"/confirmations/{conf['id']}", "/confirmations/{confirmation_id}", json={"decision": "approve"})
    _, order = env.call("GET", f"/orders/{conf['order_id']}", "/orders/{order_id}")
    return chat, order


def start_split(env: Env, order: dict, participants: list[dict] | None = None, mode: str = "equal") -> dict:
    participants = participants or [{"name": "Артём"}, {"name": "Олег"}, {}]
    response, split = env.call(
        "POST",
        "/splits",
        json={
            "order_id": order["id"],
            "mode": mode,
            "participants": participants,
            "deadline": iso(now() + timedelta(hours=2)),
        },
    )
    assert response.status_code == 201, split
    _, result = env.call(
        "POST",
        f"/confirmations/{split['confirmation_id']}",
        "/confirmations/{confirmation_id}",
        json={"decision": "approve"},
    )
    _, split = env.call("GET", f"/splits/{split['id']}", "/splits/{split_id}")
    assert split["status"] == "collecting"
    return split


def token_of(split: dict) -> str:
    return split["public_url"].rsplit("/", 1)[1]


def pay_share(env: Env, token: str, share_id: str, key: str, **body):
    auth = env.client.headers.pop("Authorization")
    try:
        return env.call(
            "POST",
            f"/public/splits/{token}/shares/{share_id}/payment",
            "/public/splits/{public_token}/shares/{share_id}/payment",
            headers={"Idempotence-Key": key},
            json=body,
        )
    finally:
        env.client.headers["Authorization"] = auth


def test_equal_split_full_cycle(env: Env):
    chat, order = gazebo_order(env)
    assert order["can_split"] is True
    split = start_split(env, order)
    assert [s["amount"]["value"] for s in split["shares"]] == ["333.34", "333.33", "333.33"]
    _, order_now = env.call("GET", f"/orders/{order['id']}", "/orders/{order_id}")
    assert order_now["status"] == "collecting" and order_now["split_id"] == split["id"]

    token = token_of(split)
    auth = env.client.headers.pop("Authorization")
    _, public = env.call("GET", f"/public/splits/{token}", "/public/splits/{public_token}")
    env.client.headers["Authorization"] = auth
    assert public["organizer_name"] == "Артём" and len(public["shares"]) == 3

    response, link = pay_share(env, token, "shr_2", "key-oleg-0001")
    assert response.status_code == 201 and link["amount"]["value"] == "333.33"
    _, same = pay_share(env, token, "shr_2", "key-oleg-0001")
    assert same["payment_id"] == link["payment_id"]
    response, busy = pay_share(env, token, "shr_2", "key-other-0002")
    assert response.status_code == 409 and busy["code"] == "share_busy"
    response, _ = pay_share(env, token, "shr_3", "key-anon-0003")
    assert response.status_code == 422
    _, link3 = pay_share(env, token, "shr_3", "key-anon-0004", payer_name="Ира", payer_email="ira@example.com")
    share_call = [args for name, args in env.gateway.calls if name == "create_payment"][-1]
    assert share_call["receipt"]["customer"] == {"email": "ira@example.com"}

    pay(env, link["payment_id"])
    pay(env, link3["payment_id"])
    _, split = env.call("GET", f"/splits/{split['id']}", "/splits/{split_id}")
    assert [s["status"] for s in split["shares"]] == ["free", "paid", "paid"]
    assert split["remaining"]["value"] == "333.34"
    response, _ = pay_share(env, token, "shr_2", "key-again-0005")
    assert response.status_code == 409

    response, cover = env.call("POST", f"/splits/{split['id']}/cover", "/splits/{split_id}/cover")
    assert response.status_code == 201 and cover["action"] == "cover_split" and cover["total"]["value"] == "333.34"
    _, result = env.call(
        "POST", f"/confirmations/{cover['id']}", "/confirmations/{confirmation_id}", json={"decision": "approve"}
    )
    pay(env, result["payment_link"]["payment_id"])

    _, split = env.call("GET", f"/splits/{split['id']}", "/splits/{split_id}")
    assert split["status"] == "completed" and split["remaining"]["value"] == "0.00"
    _, order_now = env.call("GET", f"/orders/{order['id']}", "/orders/{order_id}")
    assert order_now["status"] == "paid" and order_now["paid_amount"]["value"] == "1000.00"
    assert len(env.catalog.bookings) == 1
    _, history = env.call("GET", f"/chats/{chat['id']}/messages", "/chats/{chat_id}/messages")
    assert "Все доли собраны" in history["messages"][-1]["text"]


def test_cancel_split_refunds_payers(env: Env):
    _, order = gazebo_order(env)
    split = start_split(env, order)
    _, link = pay_share(env, token_of(split), "shr_2", "key-oleg-0001", payer_email="oleg@example.com")
    pay(env, link["payment_id"])
    _, cancel = env.call("POST", f"/splits/{split['id']}/cancel", "/splits/{split_id}/cancel")
    assert cancel["action"] == "cancel_split" and cancel["total"]["value"] == "333.33"
    env.call("POST", f"/confirmations/{cancel['id']}", "/confirmations/{confirmation_id}", json={"decision": "approve"})
    refund = next(args for name, args in env.gateway.calls if name == "create_refund")
    assert refund["total"] == "333.33" and refund["receipt"]["customer"] == {"email": "oleg@example.com"}
    assert sum(to_decimal(i["amount"]) for i in refund["receipt"]["items"]) == to_decimal("333.33")
    _, split = env.call("GET", f"/splits/{split['id']}", "/splits/{split_id}")
    assert split["status"] == "canceled"
    assert [s["status"] for s in split["shares"]] == ["canceled", "refunded", "canceled"]
    _, order_now = env.call("GET", f"/orders/{order['id']}", "/orders/{order_id}")
    assert order_now["status"] == "canceled" and order_now["refunded_amount"]["value"] == "333.33"


def test_late_share_payment_after_cancel_is_refunded(env: Env):
    _, order = gazebo_order(env)
    split = start_split(env, order)
    _, link = pay_share(env, token_of(split), "shr_2", "key-oleg-0001")
    _, cancel = env.call("POST", f"/splits/{split['id']}/cancel", "/splits/{split_id}/cancel")
    env.call("POST", f"/confirmations/{cancel['id']}", "/confirmations/{confirmation_id}", json={"decision": "approve"})
    pay(env, link["payment_id"])
    assert any(name == "create_refund" and args["total"] == "333.33" for name, args in env.gateway.calls)


def test_full_invoice_paid_during_split_is_refunded(env: Env):
    _, order = gazebo_order(env)
    start_split(env, order)
    invoice_id = order["payments"][0]["id"]
    pay(env, invoice_id)
    assert any(name == "create_refund" and args["total"] == "1000.00" for name, args in env.gateway.calls)


def test_deadline_expiry_offers_choice(env: Env):
    chat, order = gazebo_order(env)
    split = start_split(env, order)
    stored = env.concierge.store.get("splits", split["id"])
    stored["deadline"] = "2000-01-01T00:00:00Z"
    env.concierge.store.put("splits", stored)
    env.client.portal.call(env.concierge.poll_payments)
    _, split = env.call("GET", f"/splits/{split['id']}", "/splits/{split_id}")
    assert split["status"] == "expired"
    _, history = env.call("GET", f"/chats/{chat['id']}/messages", "/chats/{chat_id}/messages")
    assert {o["label"] for o in block(history["messages"], "options")["options"]} == {
        "Доплатить остаток",
        "Отменить сбор",
    }
    response, _ = pay_share(env, token_of(split), "shr_2", "key-late-0001")
    assert response.status_code == 409
    response, _ = env.call("POST", f"/splits/{split['id']}/cover", "/splits/{split_id}/cover")
    assert response.status_code == 201


def test_split_validation(env: Env):
    _, order = gazebo_order(env)
    response, body = env.call(
        "POST",
        "/splits",
        json={
            "order_id": order["id"],
            "mode": "custom",
            "participants": [
                {"amount": {"value": "500.00", "currency": "RUB"}},
                {"amount": {"value": "400.00", "currency": "RUB"}},
            ],
            "deadline": iso(now() + timedelta(hours=2)),
        },
    )
    assert response.status_code == 422
    response, _ = env.call(
        "POST",
        "/splits",
        json={
            "order_id": order["id"],
            "mode": "equal",
            "participants": [{}, {}],
            "deadline": iso(now() + timedelta(minutes=5)),
        },
    )
    assert response.status_code == 422
    split = start_split(
        env,
        order,
        [{"amount": {"value": "700.00", "currency": "RUB"}}, {"amount": {"value": "300.00", "currency": "RUB"}}],
        mode="custom",
    )
    assert [s["amount"]["value"] for s in split["shares"]] == ["700.00", "300.00"]
    env.guest()  # чужой гость
    response, _ = env.call("GET", f"/splits/{split['id']}", "/splits/{split_id}")
    assert response.status_code == 403


def test_split_not_allowed_for_dinner(env: Env):
    env.guest()
    chat = open_chat(env)["chat"]
    conf = propose(env, chat["id"])
    env.call("POST", f"/confirmations/{conf['id']}", "/confirmations/{confirmation_id}", json={"decision": "approve"})
    _, order = env.call("GET", f"/orders/{conf['order_id']}", "/orders/{order_id}")
    assert order["can_split"] is False
    response, body = env.call(
        "POST",
        "/splits",
        json={
            "order_id": order["id"],
            "mode": "equal",
            "participants": [{}, {}],
            "deadline": iso(now() + timedelta(hours=2)),
        },
    )
    assert response.status_code == 409 and body["code"] == "split_not_allowed"


def test_agent_proposes_split(env: Env):
    chat, order = gazebo_order(env)
    env.llm.then_tools(("propose_split", {"order_id": order["id"], "people": 4, "names": ["Артём"]}))
    env.llm.then_text("Проверьте сбор.")
    card = block(say(env, chat["id"], "Нас четверо, скинемся поровну"), "confirmation")["confirmation"]
    assert card["action"] == "create_split" and card["split_id"]
    env.call("POST", f"/confirmations/{card['id']}", "/confirmations/{confirmation_id}", json={"decision": "approve"})
    env.llm.then_tools(("split_status", {"order_id": order["id"]}))
    env.llm.then_text("Пока никто не оплатил.")
    messages = say(env, chat["id"], "Как идёт сбор?")
    assert block(messages, "split")["split"]["shares_total"] == 4
