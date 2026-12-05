"""Ошибки инструментов приходят модели как инструкция к следующему шагу (#42)."""

from __future__ import annotations

import pytest

from kassir_agent.agent.tools import ToolExecutor
from kassir_agent.catalog import CatalogError
from kassir_agent.errors import conflict
from kassir_agent.payments.gateway import PaymentProviderError
from tests.conftest import Env


def failing(env: Env, exc: Exception) -> dict:
    executor = ToolExecutor(env.concierge)

    async def boom(turn, **_):
        raise exc

    executor._t_boom = boom
    return env.client.portal.call(executor.run, "boom", {}, None)


def test_catalog_down_has_next_step_without_http_code(env: Env):
    result = failing(env, CatalogError("catalog_error", "HTTP 503", 503))
    assert result["error"] == "catalog_error" and "message" not in result
    assert "call_human" in result["next_step"]


def test_unavailable_keeps_alternatives(env: Env):
    exc = CatalogError("unavailable", "Нет мест на 20:00", 409, {"alternatives": [{"starts_at": "21:00"}]})
    result = failing(env, exc)
    assert result["message"] == "Нет мест на 20:00" and result["alternatives"]
    assert "get_slots" in result["next_step"]


@pytest.mark.parametrize(
    "exc, code",
    [
        (PaymentProviderError("Платёжный сервис временно недоступен"), "payment_provider"),
        (conflict("wrong_order_status", "Заказ уже оплачен"), "wrong_order_status"),
    ],
)
def test_every_error_has_next_step(env: Env, exc: Exception, code: str):
    result = failing(env, exc)
    assert result["error"] == code and result["next_step"]
