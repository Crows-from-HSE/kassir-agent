"""MCP-клиент и шлюз ЮKassa против фейкового MCP-сервера, сборка чеков."""

from __future__ import annotations

from datetime import UTC, datetime
from decimal import Decimal
from pathlib import Path

import httpx
import pytest

from kassir_agent.merchants import MerchantRegistry
from kassir_agent.money import to_decimal
from kassir_agent.payments import gateway as gateway_module
from kassir_agent.payments.gateway import PaymentOutcomeUnknown, PaymentProviderError, YooKassaMcpGateway
from kassir_agent.payments.mcp_client import McpClient
from kassir_agent.payments.receipts import ReceiptError, build_receipt, build_refund_receipt, customer_block
from tests.fakes import FakeMcpServer

pytestmark = pytest.mark.anyio

ROOT = Path(__file__).resolve().parents[1]
HOTEL = MerchantRegistry.load(ROOT / "merchants").get("park-hotel")
ITEMS = [
    {"product_id": "dinner-for-two", "title": "Ужин для двоих", "quantity": 1, "amount": {"value": "3200.00"}},
    {"product_id": "tea-ceremony-plus", "title": "Чай и десерт", "quantity": 3, "amount": {"value": "1000.00"}},
]


def gateway_for(server: FakeMcpServer, logs: list | None = None) -> YooKassaMcpGateway:
    async def log_operation(*args):
        if logs is not None:
            logs.append(args)

    gw = YooKassaMcpGateway("https://mcp.test/hackathon", lambda name: f"token-for-{name}", log_operation=log_operation)
    http = httpx.AsyncClient(transport=httpx.MockTransport(server.handler))
    gw._clients[HOTEL.id] = McpClient("https://mcp.test/hackathon", "token-for-MCP_TOKEN_PARK_HOTEL", http=http)
    return gw


@pytest.mark.parametrize("sse", [True, False])
async def test_mcp_create_payment(sse: bool):
    server = FakeMcpServer(sse=sse)
    logs: list = []
    gw = gateway_for(server, logs)
    info = await gw.create_payment(HOTEL, total="100", description="Заказ PH-1001", receipt={"items": []})
    assert info.id == "pay-1" and info.payment_url.endswith("pay-1")
    name, args = server.calls[0]
    assert name == "create_payment"
    assert args["amount"] == {"value": "100.00", "currency": "RUB"}
    assert "save_payment_method" not in args  # None не отправляем
    assert server.tokens_seen == {"Bearer token-for-MCP_TOKEN_PARK_HOTEL"}
    assert logs and logs[0][1] == "create_payment" and logs[0][4] is None


async def test_mcp_shapes_amount_as_string_and_drops_unknown():
    server = FakeMcpServer(amount_as_string=True)
    gw = gateway_for(server)

    await gw.create_invoice(
        HOTEL,
        total=Decimal("5000"),
        description="Счёт",
        cart=[{"description": "Ужин", "price": {"value": "5000.00", "currency": "RUB"}, "quantity": 1, "bogus": 1}],
        expires_at=datetime(2026, 12, 6, tzinfo=UTC),
        receipt=None,
    )
    _, args = server.calls[0]
    assert args["amount"] == "5000.00"
    assert args["cart"] == [{"description": "Ужин", "price": "5000.00", "quantity": 1}]
    assert "receipt" not in args


async def test_mcp_tool_error_becomes_provider_error():
    server = FakeMcpServer()
    logs: list = []
    gw = gateway_for(server, logs)
    with pytest.raises(PaymentProviderError, match="receipt is required"):
        await gw.create_payment(HOTEL, total="100", description="fail", receipt=None)
    assert logs[-1][4] == "receipt is required"


@pytest.fixture
def lossy(monkeypatch):
    """Шлюз против фейкового MCP, который переживает пересоздание клиента после сбоя."""
    server = FakeMcpServer()
    monkeypatch.setattr(
        gateway_module,
        "make_http_client",
        lambda *a, **k: httpx.AsyncClient(transport=httpx.MockTransport(server.handler)),
    )
    gw = gateway_for(server)
    gw.retry_delay = 0
    return server, gw


def _count(server: FakeMcpServer, tool: str) -> int:
    return sum(1 for name, _ in server.calls if name == tool)


async def test_payment_link_retried_once_after_timeout(lossy):
    server, gw = lossy
    server.unavailable["create_payment"] = 1
    info = await gw.create_payment(HOTEL, total="100", description="Заказ PH-1001", receipt={"items": []})
    assert info.id == "pay-1" and _count(server, "create_payment") == 1


async def test_invoice_retried_once_then_gives_up(lossy):
    server, gw = lossy
    server.unavailable["create_invoice"] = 2
    with pytest.raises(PaymentOutcomeUnknown):
        await gw.create_invoice(
            HOTEL, total="100", description="Счёт", cart=[], expires_at=datetime(2026, 12, 6, tzinfo=UTC), receipt=None
        )


async def test_refund_lost_response_found_in_list_not_repeated(lossy):
    server, gw = lossy
    server.lose_response.add("create_refund")
    info = await gw.create_refund(HOTEL, payment_id="pay-9", total="1500", description="Отмена", receipt=None)
    assert info.id == "rfd-1" and info.amount["value"] == "1500.00"
    assert _count(server, "create_refund") == 1  # второго возврата нет
    assert _count(server, "get_refunds") == 1


async def test_refund_not_reached_is_not_retried(lossy):
    server, gw = lossy
    server.unavailable["create_refund"] = 1
    with pytest.raises(PaymentOutcomeUnknown, match="сотрудник проверит"):
        await gw.create_refund(HOTEL, payment_id="pay-9", total="1500", description="Отмена", receipt=None)
    assert _count(server, "create_refund") == 0 and server.refunds == []
    assert _count(server, "get_refunds") == 2  # список мог отстать — смотрим дважды


async def test_refund_of_same_amount_earlier_is_not_mistaken(lossy):
    server, gw = lossy
    server.refunds.append(
        {
            "id": "rfd-old",
            "payment_id": "pay-9",
            "status": "succeeded",
            "amount": {"value": "1500.00", "currency": "RUB"},
            "created_at": "2026-01-01T00:00:00Z",
        }
    )
    server.unavailable["create_refund"] = 1
    with pytest.raises(PaymentOutcomeUnknown):
        await gw.create_refund(HOTEL, payment_id="pay-9", total="1500", description="Отмена", receipt=None)


async def test_autopayment_lost_response_found_in_list_not_repeated(lossy):
    server, gw = lossy
    server.lose_response.add("create_payment")
    info = await gw.create_payment(
        HOTEL, total="2900", description="Абонемент, декабрь", receipt=None, payment_method_id="pm-1"
    )
    assert info.id == "pay-1" and info.status == "succeeded"
    assert _count(server, "create_payment") == 1


async def test_autopayment_not_reached_is_not_retried(lossy):
    server, gw = lossy
    server.unavailable["create_payment"] = 1
    with pytest.raises(PaymentOutcomeUnknown):
        await gw.create_payment(HOTEL, total="2900", description="Абонемент", receipt=None, payment_method_id="pm-1")
    assert _count(server, "create_payment") == 0


async def test_mcp_missing_token():
    gw = YooKassaMcpGateway("https://mcp.test", lambda name: "")
    with pytest.raises(PaymentProviderError, match="MCP_TOKEN_PARK_HOTEL"):
        await gw.get_payment(HOTEL, "x")


def test_receipt_lines_match_total():
    receipt = build_receipt(HOTEL, ITEMS, customer_block("a@b.ru", None))
    assert receipt["tax_system_code"] == 2 and receipt["internet"] is True
    tea = receipt["items"][1]
    # 1000 ₽ не делится на 3 без остатка — одна позиция на всю сумму, чтобы чек сошёлся до копейки
    assert tea["quantity"] == 1 and tea["amount"]["value"] == "1000.00"
    total = sum(to_decimal(i["amount"]) * i["quantity"] for i in receipt["items"])
    assert total == Decimal("4200.00")
    assert tea["payment_subject"] == "commodity" and receipt["items"][0]["payment_subject"] == "service"


@pytest.mark.parametrize("refund", ["4200.00", "1000.00", "0.01", "2940.00"])
def test_refund_receipt_matches_refund(refund: str):
    receipt = build_refund_receipt(HOTEL, ITEMS, Decimal(refund), customer_block(None, "8 (999) 000-00-00"))
    assert receipt["customer"] == {"phone": "79990000000"}
    assert sum(to_decimal(i["amount"]) * i["quantity"] for i in receipt["items"]) == Decimal(refund)


def test_receipt_needs_contact():
    with pytest.raises(ReceiptError):
        customer_block(None, None)
