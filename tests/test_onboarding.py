"""Подключение продавца командой (#40)."""

from __future__ import annotations

from pathlib import Path

import httpx
import pytest

from kassir_agent.merchants import MerchantRegistry
from kassir_agent.onboarding import check_merchant, new_merchant
from kassir_agent.settings import Settings
from tests.fakes import ROOT, FakeCatalog, FakeMcpServer

pytestmark = pytest.mark.anyio


def test_new_merchant_creates_valid_config(tmp_path: Path):
    path = new_merchant(tmp_path, "bakery-42", "Пекарня у дома", "Торты на заказ", "BK")
    merchant = MerchantRegistry.load(tmp_path).get("bakery-42")
    assert merchant.yookassa.mcp_token_env == "MCP_TOKEN_BAKERY_42"
    assert merchant.staff.token_env == "STAFF_TOKEN_BAKERY_42"
    assert merchant.order_prefix == "BK" and merchant.rules.payment_reminder_minutes == 10
    with pytest.raises(FileExistsError):
        new_merchant(tmp_path, "bakery-42", "Другая", "x", "BK")
    assert path.read_text(encoding="utf-8").startswith("# Пекарня у дома")


def settings(**env) -> Settings:
    return Settings(
        _env_file=None,
        merchants_dir=ROOT / "merchants",
        catalog_base_url="http://catalog.test/catalog/v1",
        catalog_service_token="test-token",
        mcp_url="https://mcp.test/hackathon",
        secrets_env_file=None,
    )


async def test_check_merchant_all_green(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("MCP_TOKEN_FLOWER_SHOP", "token")
    checks = await check_merchant(
        settings(),
        "flower-shop",
        mcp_http=httpx.AsyncClient(transport=httpx.MockTransport(FakeMcpServer().handler)),
        catalog_http=httpx.AsyncClient(transport=httpx.MockTransport(FakeCatalog().handler)),
    )
    failed = [c for c in checks if not c[1]]
    assert not failed, failed


async def test_check_merchant_without_token(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.delenv("MCP_TOKEN_FLOWER_SHOP", raising=False)
    checks = await check_merchant(
        settings(),
        "flower-shop",
        catalog_http=httpx.AsyncClient(transport=httpx.MockTransport(FakeCatalog().handler)),
    )
    assert ("токен MCP задан", False, "MCP_TOKEN_FLOWER_SHOP") in checks


async def test_check_unknown_merchant():
    checks = await check_merchant(settings(), "nowhere")
    assert checks[0][1] is False
