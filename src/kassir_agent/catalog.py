"""Клиент Catalog API продавца (docs/api/catalog-api.yaml). Цены и суммы считает каталог."""

from __future__ import annotations

import logging
from typing import Any

import httpx

log = logging.getLogger(__name__)


class CatalogError(Exception):
    def __init__(self, code: str, message: str, status: int = 0, details: dict | None = None):
        super().__init__(f"{code}: {message}")
        self.code = code
        self.message = message
        self.status = status
        self.details = details or {}

    def for_model(self) -> dict[str, Any]:
        data = {"error": self.code, "message": self.message}
        for key in ("items", "alternatives", "reason"):
            if key in self.details:
                data[key] = self.details[key]
        return data


class CatalogClient:
    def __init__(self, base_url: str, token: str, merchant_id: str, http: httpx.AsyncClient | None = None):
        self._base = base_url.rstrip("/") + f"/merchants/{merchant_id}"
        self._headers = {"Authorization": f"Bearer {token or 'anonymous'}"}
        self._http = http or httpx.AsyncClient(timeout=10.0)
        self.merchant_id = merchant_id

    async def _request(self, method: str, path: str, **kwargs: Any) -> Any:
        url = self._base + path
        attempts = 2 if method == "GET" else 1  # повторяем только безопасные запросы
        for attempt in range(attempts):
            try:
                response = await self._http.request(method, url, headers=self._headers, **kwargs)
                break
            except httpx.HTTPError as exc:
                log.warning("catalog %s %s failed (attempt %s): %r", method, path, attempt + 1, exc)
                if attempt + 1 == attempts:
                    raise CatalogError("catalog_unavailable", "Каталог продавца сейчас не отвечает") from exc
        if response.status_code == 204:
            return None
        try:
            data = response.json()
        except ValueError:
            data = {}
        if response.is_success:
            return data
        if isinstance(data, dict) and "code" in data:
            raise CatalogError(data["code"], data.get("message", ""), response.status_code, data)
        if isinstance(data, dict) and "detail" in data:  # ошибка валидации FastAPI
            detail = data["detail"]
            message = (
                "; ".join(f"{'.'.join(map(str, d.get('loc', [])))}: {d.get('msg')}" for d in detail)
                if isinstance(detail, list)
                else str(detail)
            )
            raise CatalogError("validation_error", message, response.status_code)
        raise CatalogError("catalog_error", f"HTTP {response.status_code}", response.status_code)

    # --- чтение и расчёт: доступно модели ---

    async def profile(self) -> dict:
        return await self._request("GET", "")

    async def search_products(self, **params: Any) -> dict:
        query = {k: v for k, v in params.items() if v not in (None, "")}
        query["limit"] = min(int(query.get("limit") or 10), 20)
        return await self._request("GET", "/products", params=query)

    async def get_product(self, product_id: str) -> dict:
        return await self._request("GET", f"/products/{product_id}")

    async def get_slots(self, product_id: str, **params: Any) -> dict:
        query = {k: v for k, v in params.items() if v not in (None, "")}
        return await self._request("GET", f"/products/{product_id}/slots", params=query)

    async def check_availability(self, items: list[dict]) -> dict:
        return await self._request("POST", "/availability", json={"items": items})

    async def create_quote(self, items: list[dict], delivery: dict | None = None) -> dict:
        body: dict[str, Any] = {"items": items}
        if delivery:
            body["delivery"] = delivery
        return await self._request("POST", "/quotes", json=body)

    async def get_quote(self, quote_id: str) -> dict:
        return await self._request("GET", f"/quotes/{quote_id}")

    async def get_booking(self, booking_id: str) -> dict:
        return await self._request("GET", f"/bookings/{booking_id}")

    async def get_cancellation_terms(self, booking_id: str) -> dict:
        return await self._request("GET", f"/bookings/{booking_id}/cancellation")

    # --- изменения: только бэкенд после подтверждения гостя ---

    async def create_hold(self, quote_id: str, ttl_minutes: int) -> dict:
        return await self._request("POST", "/holds", json={"quote_id": quote_id, "ttl_minutes": ttl_minutes})

    async def release_hold(self, hold_id: str) -> None:
        try:
            await self._request("DELETE", f"/holds/{hold_id}")
        except CatalogError as exc:
            log.info("release hold %s: %s", hold_id, exc)

    async def create_booking(
        self, hold_id: str, order_id: str, payment_id: str | None, guest: dict, comment: str | None = None
    ) -> dict:
        body: dict[str, Any] = {
            "hold_id": hold_id,
            "order_id": order_id,
            "payment_id": payment_id or "",
            "guest": guest,
        }
        if comment:
            body["comment"] = comment
        return await self._request("POST", "/bookings", json=body)

    async def cancel_booking(self, booking_id: str, reason: str | None = None) -> dict:
        return await self._request("POST", f"/bookings/{booking_id}/cancel", json={"reason": reason} if reason else {})


class CatalogFactory:
    """Один httpx-клиент на всё приложение, клиент каталога — на продавца."""

    def __init__(self, default_base_url: str, token_lookup, http: httpx.AsyncClient | None = None):
        self._default = default_base_url
        self._token_lookup = token_lookup
        self._http = http or httpx.AsyncClient(timeout=10.0)

    def for_merchant(self, merchant) -> CatalogClient:
        return CatalogClient(
            merchant.catalog.base_url or self._default,
            self._token_lookup(merchant.catalog.token_env),
            merchant.catalog_merchant_id,
            self._http,
        )

    async def aclose(self) -> None:
        await self._http.aclose()
