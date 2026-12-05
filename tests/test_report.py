"""Отчёт продавцу по данным ЮKassa (#39)."""

from __future__ import annotations

from tests.conftest import Env
from tests.test_flow import open_chat, pay, propose
from tests.test_staff import staff, staff_call  # noqa: F401 — фикстура

PATH, TEMPLATE = "/staff/merchants/park-hotel/report", "/staff/merchants/{merchant_id}/report"


def test_report_counts_yookassa_and_agent(env: Env, staff: dict):  # noqa: F811
    env.guest()
    chat = open_chat(env)["chat"]
    paid_conf = propose(env, chat["id"])
    _, result = env.call(
        "POST", f"/confirmations/{paid_conf['id']}", "/confirmations/{confirmation_id}", json={"decision": "approve"}
    )
    pay(env, result["payment_link"]["payment_id"])
    propose(env, chat["id"])  # вторая карточка без оплаты

    response, report = staff_call(env, staff, "GET", PATH, TEMPLATE)
    assert response.status_code == 200, report
    assert report["yookassa"]["payments_succeeded"] == 1
    assert report["yookassa"]["revenue"]["value"] == "5000.00"
    assert report["yookassa"]["average_check"]["value"] == "5000.00"
    assert report["agent"] == {
        "orders": 2,
        "orders_paid": 1,
        "payments": 1,
        "revenue": {"value": "5000.00", "currency": "RUB"},
        "conversion": 0.5,
        "revenue_share": 1.0,
    }
    assert {"list_payments", "list_refunds"} <= {c[0] for c in env.gateway.calls}


def test_report_requires_staff_token(env: Env, staff: dict):  # noqa: F811
    response, _ = staff_call(env, {"Authorization": "Bearer wrong"}, "GET", PATH, TEMPLATE)
    assert response.status_code == 401
