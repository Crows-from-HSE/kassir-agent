"""Операции с деньгами через MCP ЮKassa.

Модель сюда не ходит: шлюз вызывает бэкенд только после подтверждения гостя.

Если ЮKassa не ответила (таймаут, обрыв), исход операции неизвестен:
- платёж по ссылке и счёт повторяем один раз: без оплаты гостем деньги не двигаются;
- возврат и автоплатёж вслепую не повторяем: ищем операцию в `get_refunds` / `get_payments`
  (имена инструментов — из `tools/list` MCP хакатона).
"""

from __future__ import annotations

import asyncio
import json
import logging
import time
from collections.abc import Awaitable, Callable
from dataclasses import asdict, dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any, Protocol

from kassir_agent.ids import iso, new_id, now
from kassir_agent.merchants import MerchantConfig
from kassir_agent.money import amount
from kassir_agent.payments.mcp_client import McpClient, McpError, McpToolError
from kassir_agent.payments.network import InterfaceError, make_http_client

log = logging.getLogger(__name__)


class PaymentProviderError(Exception):
    """ЮKassa недоступна или отклонила операцию. Текст безопасно показывать гостю."""


class PaymentOutcomeUnknown(PaymentProviderError):
    """Запрос ушёл, ответа нет: операция могла пройти. Вслепую не повторять."""


# Запас на расхождение часов при поиске операции по created_at.
CLOCK_SKEW = timedelta(minutes=2)


@dataclass
class PaymentInfo:
    id: str
    status: str  # pending | waiting_for_capture | succeeded | canceled
    amount: dict
    payment_url: str | None = None
    method: str | None = None
    payment_method_id: str | None = None
    paid_at: str | None = None
    raw: dict = field(default_factory=dict)


@dataclass
class InvoiceInfo:
    id: str
    status: str  # pending | succeeded | canceled
    amount: dict
    url: str | None = None
    payment_id: str | None = None
    payment_status: str | None = None
    expires_at: str | None = None
    raw: dict = field(default_factory=dict)


@dataclass
class RefundInfo:
    id: str
    payment_id: str
    status: str
    amount: dict
    created_at: str | None = None
    raw: dict = field(default_factory=dict)


OperationLogger = Callable[[str, str, dict, dict | None, str | None, int], Awaitable[None]]


class PaymentGateway(Protocol):
    async def create_payment(
        self,
        merchant: MerchantConfig,
        *,
        total: Any,
        description: str,
        receipt: dict | None,
        save_payment_method: str | None = None,
        payment_method_id: str | None = None,
    ) -> PaymentInfo: ...

    async def create_invoice(
        self,
        merchant: MerchantConfig,
        *,
        total: Any,
        description: str,
        cart: list[dict],
        expires_at: datetime,
        receipt: dict | None,
    ) -> InvoiceInfo: ...

    async def get_payment(self, merchant: MerchantConfig, payment_id: str) -> PaymentInfo: ...

    async def get_invoice(self, merchant: MerchantConfig, invoice_id: str) -> InvoiceInfo: ...

    async def create_refund(
        self, merchant: MerchantConfig, *, payment_id: str, total: Any, description: str, receipt: dict | None
    ) -> RefundInfo: ...

    async def get_receipts(
        self, merchant: MerchantConfig, *, payment_id: str | None = None, refund_id: str | None = None
    ) -> list[dict]: ...

    async def list_payments(
        self, merchant: MerchantConfig, *, since: datetime, until: datetime | None = None
    ) -> list[dict]: ...

    async def list_refunds(
        self, merchant: MerchantConfig, *, since: datetime, until: datetime | None = None
    ) -> list[dict]: ...


def _money_value(schema: dict | None, value: dict) -> Any:
    """Сумма в том виде, который ждёт инструмент: объект {value, currency} или строка."""
    if schema and schema.get("type") in ("string", "number"):
        return value["value"]
    return value


def _get(data: dict, *paths: str) -> Any:
    for path in paths:
        cur: Any = data
        for part in path.split("."):
            if not isinstance(cur, dict) or part not in cur:
                cur = None
                break
            cur = cur[part]
        if cur not in (None, ""):
            return cur
    return None


def _amount_of(data: dict) -> dict:
    raw = data.get("amount")
    if isinstance(raw, dict):
        return amount(raw.get("value", "0"), raw.get("currency", "RUB"))
    if raw is not None:
        return amount(raw)
    return amount(0)


def _created_since(data: dict, since: datetime) -> bool:
    raw = data.get("created_at")
    if not raw:
        return True
    try:
        created = datetime.fromisoformat(str(raw).replace("Z", "+00:00"))
    except ValueError:
        return True
    if created.tzinfo is None:
        created = created.replace(tzinfo=UTC)
    return created >= since - CLOCK_SKEW


def _items(data: dict) -> list[dict]:
    items = data.get("items") or data.get("data") or []
    return [it for it in items if isinstance(it, dict)]


class YooKassaMcpGateway:
    # Пауза перед повтором и перед второй сверкой (список в ЮKassa может обновиться не сразу).
    retry_delay = 1.0

    def __init__(
        self,
        url: str,
        token_lookup: Callable[[str], str],
        *,
        timeout: float = 30.0,
        log_operation: OperationLogger | None = None,
        bind_interface: str | None = None,
    ):
        self._url = url
        self._token_lookup = token_lookup
        self._timeout = timeout
        self._clients: dict[str, McpClient] = {}
        self._log_operation = log_operation
        self._bind_interface = bind_interface

    def _client(self, merchant: MerchantConfig) -> McpClient:
        client = self._clients.get(merchant.id)
        if client is None:
            token = self._token_lookup(merchant.yookassa.mcp_token_env)
            if not token:
                raise PaymentProviderError(
                    f"Для продавца {merchant.id} не задан токен MCP ЮKassa ({merchant.yookassa.mcp_token_env})"
                )
            try:
                http = make_http_client(self._timeout, self._bind_interface)
            except InterfaceError as exc:
                raise PaymentProviderError(f"Нет сети для выхода к ЮKassa: {exc}") from exc
            client = McpClient(self._url, token, timeout=self._timeout, http=http)
            self._clients[merchant.id] = client
        return client

    async def _shape(self, client: McpClient, tool: str, args: dict) -> dict:
        """Подгоняет аргументы под схему инструмента из tools/list и отбрасывает лишнее."""
        try:
            tools = await client.list_tools()
        except McpError:
            raise
        spec = tools.get(tool)
        if spec is None:
            raise PaymentProviderError(f"В MCP ЮKassa нет инструмента {tool}")
        props: dict = (spec.get("inputSchema") or {}).get("properties") or {}
        if not props:
            return args
        shaped: dict = {}
        for key, value in args.items():
            if value is None:
                continue
            if key not in props:
                log.warning("MCP %s: параметр %s не поддерживается сервером, пропускаю", tool, key)
                continue
            if key == "amount" and isinstance(value, dict):
                value = _money_value(props[key], value)
            if key == "cart" and isinstance(value, list):
                item_props = (props[key].get("items") or {}).get("properties") or {}
                value = [
                    {
                        k: (_money_value(item_props.get(k), v) if isinstance(v, dict) and "value" in v else v)
                        for k, v in it.items()
                        if not item_props or k in item_props
                    }
                    for it in value
                ]
            shaped[key] = value
        if "currency" in props and "currency" not in shaped and isinstance(args.get("amount"), dict):
            shaped["currency"] = args["amount"]["currency"]
        return shaped

    async def _call(self, merchant: MerchantConfig, tool: str, args: dict) -> dict:
        started = time.monotonic()
        client = self._client(merchant)
        result: dict | None = None
        error: str | None = None
        try:
            shaped = await self._shape(client, tool, args)
            raw = await client.call_tool(tool, shaped)
            result = raw if isinstance(raw, dict) else {"items": raw}
            return result
        except McpToolError as exc:
            error = exc.message
            raise PaymentProviderError(f"ЮKassa отклонила операцию: {exc.message[:200]}") from exc
        except McpError as exc:
            error = str(exc)
            # Сеть могла смениться (другой IP у интерфейса) — следующий вызов создаст клиента заново.
            self._clients.pop(merchant.id, None)
            raise PaymentOutcomeUnknown("Платёжный сервис временно недоступен, попробуйте позже") from exc
        finally:
            if self._log_operation:
                ms = int((time.monotonic() - started) * 1000)
                try:
                    await self._log_operation(merchant.id, tool, args, result, error, ms)
                except Exception:  # журнал не должен ронять платёж
                    log.exception("operation log failed")

    @staticmethod
    def _payment(data: dict) -> PaymentInfo:
        return PaymentInfo(
            id=str(data.get("id")),
            status=str(data.get("status", "pending")),
            amount=_amount_of(data),
            payment_url=_get(data, "confirmation_url", "confirmation.confirmation_url", "url"),
            method=_get(data, "payment_method.type", "payment_method"),
            payment_method_id=_get(data, "payment_method_id")
            or (_get(data, "payment_method.id") if _get(data, "payment_method.saved") else None),
            paid_at=_get(data, "captured_at", "paid_at"),
            raw=data,
        )

    @staticmethod
    def _invoice(data: dict) -> InvoiceInfo:
        return InvoiceInfo(
            id=str(data.get("id")),
            status=str(data.get("status", "pending")),
            amount=_amount_of(data),
            url=_get(data, "url", "delivery_method.url", "confirmation_url"),
            payment_id=_get(data, "payment_details.id"),
            payment_status=_get(data, "payment_details.status"),
            expires_at=_get(data, "expires_at"),
            raw=data,
        )

    async def _call_with_retry(self, merchant: MerchantConfig, tool: str, args: dict) -> dict:
        """Один повтор при неизвестном исходе. Только для операций, где деньги двигает сам гость."""
        try:
            return await self._call(merchant, tool, args)
        except PaymentOutcomeUnknown:
            log.warning("MCP %s: нет ответа, повторяю один раз", tool)
            await asyncio.sleep(self.retry_delay)
            return await self._call(merchant, tool, args)

    async def _find(self, merchant: MerchantConfig, tool: str, filters: dict, match: Callable[[dict], bool]):
        """Ищет операцию с неизвестным исходом в списке ЮKassa. Две попытки: список обновляется не сразу."""
        for attempt in range(2):
            if attempt:
                await asyncio.sleep(self.retry_delay)
            try:
                data = await self._call(merchant, tool, filters)
            except PaymentProviderError:
                log.exception("MCP %s: сверка не удалась", tool)
                continue
            found = [it for it in _items(data) if match(it)]
            if found:
                return found[-1]
        return None

    async def create_payment(
        self, merchant, *, total, description, receipt, save_payment_method=None, payment_method_id=None
    ) -> PaymentInfo:
        args = {
            "amount": amount(total),
            "description": description[:128],
            "receipt": receipt,
            "save_payment_method": save_payment_method,
            "payment_method_id": payment_method_id,
        }
        if not payment_method_id:
            return self._payment(await self._call_with_retry(merchant, "create_payment", args))
        # Автоплатёж списывает деньги без участия гостя: повтор мог бы списать дважды.
        started = now()
        try:
            return self._payment(await self._call(merchant, "create_payment", args))
        except PaymentOutcomeUnknown:
            want = args["amount"]["value"]

            def match(it: dict) -> bool:
                return (
                    _amount_of(it)["value"] == want
                    and _created_since(it, started)
                    and (
                        _get(it, "payment_method_id", "payment_method.id") == payment_method_id
                        or it.get("description") == args["description"]
                    )
                )

            found = await self._find(
                merchant,
                "get_payments",
                {
                    "created_at_gte": iso(started - CLOCK_SKEW),
                    "limit": 100,
                },
                match,
            )
            if found is None:
                raise PaymentOutcomeUnknown(
                    "ЮKassa не ответила вовремя, списание не подтверждено. Повторно не списываем, сотрудник проверит"
                ) from None
            log.warning("MCP create_payment: ответа не было, автоплатёж найден в списке: %s", found.get("id"))
            return self._payment(found)

    async def create_invoice(self, merchant, *, total, description, cart, expires_at, receipt) -> InvoiceInfo:
        data = await self._call_with_retry(
            merchant,
            "create_invoice",
            {
                "amount": amount(total),
                "description": description[:128],
                "cart": cart,
                "expires_at": iso(expires_at),
                "receipt": receipt,
            },
        )
        return self._invoice(data)

    async def get_payment(self, merchant, payment_id) -> PaymentInfo:
        return self._payment(await self._call(merchant, "get_payment", {"id": payment_id}))

    async def get_invoice(self, merchant, invoice_id) -> InvoiceInfo:
        return self._invoice(await self._call(merchant, "get_invoice", {"id": invoice_id}))

    async def create_refund(self, merchant, *, payment_id, total, description, receipt) -> RefundInfo:
        args = {
            "payment_id": payment_id,
            "amount": amount(total),
            "description": description[:250],
            "receipt": receipt,
        }
        started = now()
        try:
            return self._refund(await self._call(merchant, "create_refund", args), payment_id)
        except PaymentOutcomeUnknown:
            want = args["amount"]["value"]

            def match(it: dict) -> bool:
                return (
                    str(it.get("payment_id")) == payment_id
                    and _amount_of(it)["value"] == want
                    and _created_since(it, started)
                )

            found = await self._find(
                merchant,
                "get_refunds",
                {
                    "payment_id": payment_id,
                    "created_at_gte": iso(started - CLOCK_SKEW),
                    "limit": 100,
                },
                match,
            )
            if found is None:
                raise PaymentOutcomeUnknown(
                    "ЮKassa не ответила вовремя, возврат не подтверждён. Повторно не возвращаем, сотрудник проверит"
                ) from None
            log.warning("MCP create_refund: ответа не было, возврат найден в списке: %s", found.get("id"))
            return self._refund(found, payment_id)

    @staticmethod
    def _refund(data: dict, payment_id: str) -> RefundInfo:
        return RefundInfo(
            id=str(data.get("id")),
            payment_id=str(data.get("payment_id", payment_id)),
            status=str(data.get("status", "pending")),
            amount=_amount_of(data),
            created_at=data.get("created_at"),
            raw=data,
        )

    async def get_receipts(self, merchant, *, payment_id=None, refund_id=None) -> list[dict]:
        args = {"payment_id": payment_id} if payment_id else {"refund_id": refund_id}
        data = await self._call(merchant, "get_receipts", args)
        return list(data.get("items") or [])

    async def _list(self, merchant: MerchantConfig, tool: str, filters: dict, pages: int = 5) -> list[dict]:
        """Операции магазина за период: get_payments / get_refunds с фильтрами и курсором."""
        items: list[dict] = []
        cursor = None
        for _ in range(pages):
            data = await self._call(merchant, tool, filters | {"limit": 100, "cursor": cursor})
            items += _items(data)
            cursor = data.get("next_cursor")
            if not cursor:
                break
        return items

    async def list_payments(self, merchant, *, since, until=None) -> list[dict]:
        return await self._list(merchant, "get_payments", {"created_at_gte": iso(since), "created_at_lte": iso(until)})

    async def list_refunds(self, merchant, *, since, until=None) -> list[dict]:
        return await self._list(merchant, "get_refunds", {"created_at_gte": iso(since), "created_at_lte": iso(until)})

    async def aclose(self) -> None:
        for client in self._clients.values():
            await client.aclose()


class FakeGateway:
    """Платежи в памяти для разработки без токена и для тестов.

    Ссылка на оплату ведёт на `/dev/pay/{id}` нашего бэкенда: открыл — оплачено.
    """

    def __init__(self, public_base_url: str = "http://localhost:8000"):
        self._base = public_base_url.rstrip("/")
        self.payments: dict[str, PaymentInfo] = {}
        self.invoices: dict[str, InvoiceInfo] = {}
        self.refunds: dict[str, RefundInfo] = {}
        self.receipts: list[dict] = []
        self.calls: list[tuple[str, dict]] = []
        self.fail_next: str | None = None
        self.save_method: set[str] = set()
        self.recurring_needs_3ds = False  # как в тестовом магазине: банк просит подтвердить автосписание
        self.receipts_delayed = False  # как в ЮKassa: чек сначала pending, регистрируется позже

    def _maybe_fail(self, tool: str) -> None:
        if self.fail_next == tool:
            self.fail_next = None
            raise PaymentProviderError("Платёжный сервис временно недоступен, попробуйте позже")

    async def create_payment(
        self, merchant, *, total, description, receipt, save_payment_method=None, payment_method_id=None
    ) -> PaymentInfo:
        self.calls.append(
            (
                "create_payment",
                {
                    "total": str(total),
                    "description": description,
                    "receipt": receipt,
                    "payment_method_id": payment_method_id,
                    "save_payment_method": save_payment_method,
                },
            )
        )
        self._maybe_fail("create_payment")
        pid = "fake-" + new_id("pay", 12)
        if save_payment_method == "required":
            self.save_method.add(pid)
        instant = bool(payment_method_id) and not self.recurring_needs_3ds
        info = PaymentInfo(
            id=pid,
            status="succeeded" if instant else "pending",
            amount=amount(total),
            payment_url=None if instant else f"{self._base}/dev/pay/{pid}",
            paid_at=iso(now()) if instant else None,
        )
        self.payments[pid] = info
        if receipt:
            self.receipts.append(
                {
                    "id": new_id("rct"),
                    "type": "payment",
                    "payment_id": pid,
                    "status": "pending",
                    "items": receipt["items"],
                }
            )
        return info

    async def create_invoice(self, merchant, *, total, description, cart, expires_at, receipt) -> InvoiceInfo:
        self.calls.append(
            ("create_invoice", {"total": str(total), "description": description, "cart": cart, "receipt": receipt})
        )
        self._maybe_fail("create_invoice")
        iid = "fake-" + new_id("inv", 12)
        info = InvoiceInfo(
            id=iid,
            status="pending",
            amount=amount(total),
            url=f"{self._base}/dev/pay/{iid}",
            expires_at=iso(expires_at),
        )
        self.invoices[iid] = info
        self._receipt_for = receipt
        return info

    def mark_paid(self, object_id: str) -> bool:
        if object_id in self.payments:
            p = self.payments[object_id]
            if p.status == "pending":
                p.status, p.method, p.paid_at = "succeeded", "bank_card", iso(now())
                if object_id in self.save_method:
                    p.payment_method_id = "fake-pm-" + new_id("card", 10)
                self._succeed_receipts(object_id)
            return True
        if object_id in self.invoices:
            inv = self.invoices[object_id]
            if inv.status == "pending":
                pid = "fake-" + new_id("pay", 12)
                self.payments[pid] = PaymentInfo(
                    id=pid, status="succeeded", amount=inv.amount, method="bank_card", paid_at=iso(now())
                )
                inv.status, inv.payment_id, inv.payment_status = "succeeded", pid, "succeeded"
                self.receipts.append(
                    {
                        "id": new_id("rct"),
                        "type": "payment",
                        "payment_id": pid,
                        "status": "pending" if self.receipts_delayed else "succeeded",
                        "fiscal_document_number": None if self.receipts_delayed else "1001",
                        "items": (getattr(self, "_receipt_for", None) or {}).get("items", []),
                    }
                )
            return True
        return False

    def register_receipts(self, status: str = "succeeded") -> None:
        """Имитация онлайн-кассы: все ожидающие чеки получают итоговый статус."""
        for receipt in self.receipts:
            if receipt["status"] == "pending":
                receipt["status"] = status
                if status == "succeeded":
                    receipt["fiscal_document_number"] = "2002"

    def _succeed_receipts(self, payment_id: str) -> None:
        if self.receipts_delayed:
            return
        for r in self.receipts:
            if r.get("payment_id") == payment_id:
                r["status"], r["fiscal_document_number"] = "succeeded", "1001"

    async def get_payment(self, merchant, payment_id) -> PaymentInfo:
        self.calls.append(("get_payment", {"id": payment_id}))
        if payment_id not in self.payments:
            raise PaymentProviderError("Платёж не найден")
        return self.payments[payment_id]

    async def get_invoice(self, merchant, invoice_id) -> InvoiceInfo:
        self.calls.append(("get_invoice", {"id": invoice_id}))
        if invoice_id not in self.invoices:
            raise PaymentProviderError("Счёт не найден")
        return self.invoices[invoice_id]

    async def create_refund(self, merchant, *, payment_id, total, description, receipt) -> RefundInfo:
        self.calls.append(("create_refund", {"payment_id": payment_id, "total": str(total), "receipt": receipt}))
        self._maybe_fail("create_refund")
        rid = "fake-" + new_id("rfd", 12)
        info = RefundInfo(
            id=rid, payment_id=payment_id, status="succeeded", amount=amount(total), created_at=iso(now())
        )
        self.refunds[rid] = info
        if receipt:
            self.receipts.append(
                {
                    "id": new_id("rct"),
                    "type": "refund",
                    "payment_id": payment_id,
                    "refund_id": rid,
                    "status": "succeeded",
                    "items": receipt["items"],
                }
            )
        return info

    async def get_receipts(self, merchant, *, payment_id=None, refund_id=None) -> list[dict]:
        self.calls.append(("get_receipts", {"payment_id": payment_id, "refund_id": refund_id}))
        return [
            r
            for r in self.receipts
            if (payment_id and r.get("payment_id") == payment_id and r["type"] == "payment")
            or (refund_id and r.get("refund_id") == refund_id)
        ]

    async def list_payments(self, merchant, *, since, until=None) -> list[dict]:
        self.calls.append(("list_payments", {"since": iso(since)}))
        return [
            {"id": p.id, "status": p.status, "amount": p.amount, "paid_at": p.paid_at} for p in self.payments.values()
        ]

    async def list_refunds(self, merchant, *, since, until=None) -> list[dict]:
        self.calls.append(("list_refunds", {"since": iso(since)}))
        return [
            {"id": r.id, "payment_id": r.payment_id, "status": r.status, "amount": r.amount, "created_at": r.created_at}
            for r in self.refunds.values()
        ]

    async def aclose(self) -> None:
        return None


def link_expiry(merchant: MerchantConfig) -> datetime:
    return now() + timedelta(minutes=merchant.yookassa.link_ttl_minutes)


_LOGGED_METHODS = (
    "create_payment",
    "create_invoice",
    "get_payment",
    "get_invoice",
    "create_refund",
    "get_receipts",
    "list_payments",
    "list_refunds",
)


def _plain(value: Any) -> Any:
    """Делает значение пригодным для JSON: dataclass → dict, Decimal и даты → строка."""
    if hasattr(value, "__dataclass_fields__"):
        value = {k: v for k, v in asdict(value).items() if k != "raw"}
    return json.loads(json.dumps(value, ensure_ascii=False, default=str))


class LoggingGateway:
    """Пишет каждый вызов шлюза в журнал операций. Для шлюзов без своего журнала (FakeGateway)."""

    def __init__(self, inner: Any, log_operation: OperationLogger):
        self._inner = inner
        self._log_operation = log_operation

    def __getattr__(self, name: str) -> Any:
        target = getattr(self._inner, name)
        if name not in _LOGGED_METHODS:
            return target

        async def wrapper(merchant: MerchantConfig, *args: Any, **kwargs: Any) -> Any:
            started = time.monotonic()
            call_args = _plain({"args": list(args), **kwargs} if args else kwargs)
            try:
                result = await target(merchant, *args, **kwargs)
            except PaymentProviderError as exc:
                await self._log_operation(merchant.id, name, call_args, None, str(exc), _ms(started))
                raise
            plain = _plain(result)
            await self._log_operation(
                merchant.id, name, call_args, plain if isinstance(plain, dict) else {"items": plain}, None, _ms(started)
            )
            return result

        return wrapper


def _ms(started: float) -> int:
    return int((time.monotonic() - started) * 1000)
