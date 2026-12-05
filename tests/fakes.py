"""Подделки внешних систем: каталог продавца (httpx MockTransport), LLM по сценарию, MCP-сервер."""

from __future__ import annotations

import itertools
import json
from collections.abc import Callable
from datetime import UTC, datetime
from decimal import Decimal
from pathlib import Path
from typing import Any

import httpx
import yaml

from kassir_agent.agent.llm import LLMReply, ToolCall

ROOT = Path(__file__).resolve().parents[1]

PRODUCTS = {
    "dinner-for-two": {
        "id": "dinner-for-two",
        "title": "Ужин для двоих",
        "short_description": "Салат, горячее, десерт",
        "category_id": "restaurant",
        "availability_type": "on_demand",
        "pricing_model": "per_item",
        "price_from": {"value": "3200.00", "currency": "RUB"},
        "split_allowed": False,
    },
    "tea-ceremony-plus": {
        "id": "tea-ceremony-plus",
        "title": "Травяной чай и десерт",
        "category_id": "restaurant",
        "availability_type": "stock",
        "pricing_model": "per_item",
        "price_from": {"value": "1800.00", "currency": "RUB"},
        "split_allowed": False,
    },
    "spa-ritual": {
        "id": "spa-ritual",
        "title": "Спа-ритуал",
        "category_id": "spa",
        "availability_type": "slots",
        "pricing_model": "per_person",
        "price_from": {"value": "4500.00", "currency": "RUB"},
        "variants": [
            {"id": "spa-60", "title": "60 минут", "price": {"value": "4500.00", "currency": "RUB"}},
            {"id": "spa-90", "title": "90 минут", "price": {"value": "6200.00", "currency": "RUB"}},
        ],
        "split_allowed": False,
    },
    "gazebo": {
        "id": "gazebo",
        "title": "Беседка с мангалом",
        "category_id": "leisure",
        "availability_type": "rental",
        "pricing_model": "per_item",
        "price_from": {"value": "1000.00", "currency": "RUB"},
        "split_allowed": True,
    },
    "kids-minecraft": {
        "id": "kids-minecraft",
        "title": "Программирование в Minecraft",
        "category_id": "kids",
        "availability_type": "on_demand",
        "pricing_model": "per_item",
        "price_from": {"value": "8000.00", "currency": "RUB"},
        "split_allowed": False,
    },
    "trial-lesson": {
        "id": "trial-lesson",
        "title": "Пробный урок",
        "category_id": "trial",
        "availability_type": "slots",
        "pricing_model": "per_person",
        "price_from": {"value": "0.00", "currency": "RUB"},
        "split_allowed": False,
    },
}


def _price(item: dict) -> Decimal:
    product = PRODUCTS[item["product_id"]]
    for v in product.get("variants", []):
        if v["id"] == item.get("variant_id"):
            return Decimal(v["price"]["value"])
    return Decimal(product["price_from"]["value"])


class FakeCatalog:
    """Ведёт себя как стенд продавца: расчёт, резерв, бронь, условия отмены."""

    def __init__(self):
        self.ids = itertools.count(1)
        self.quotes: dict[str, dict] = {}
        self.holds: dict[str, dict] = {}
        self.bookings: dict[str, dict] = {}
        self.unavailable: set[str] = set()
        self.fail_booking = False
        self.fee_percent = 0
        self.requests: list[tuple[str, str]] = []

    def _id(self, prefix: str) -> str:
        return f"{prefix}_{next(self.ids)}"

    def handler(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path.split("/merchants/", 1)[1]
        parts = path.split("/")
        merchant, rest = parts[0], parts[1:]
        method = request.method
        self.requests.append((method, "/".join(rest)))
        body = json.loads(request.content) if request.content else {}

        def ok(data: Any, status: int = 200) -> httpx.Response:
            return httpx.Response(status, json=data)

        def err(code: str, message: str, status: int = 409, **extra) -> httpx.Response:
            return httpx.Response(status, json={"code": code, "message": message, **extra})

        if not rest:
            return ok(
                {
                    "id": merchant,
                    "name": "Демо",
                    "description": "Тестовый продавец",
                    "categories": [{"id": "restaurant", "title": "Ресторан"}],
                    "rules": ["Заказ в номер с 12:00 до 23:00"],
                    "cancellation_policy": "Бесплатно за 2 часа",
                }
            )
        if rest == ["products"]:
            q = request.url.params.get("q", "")
            items = [p for p in PRODUCTS.values() if not q or q.lower() in p["title"].lower()]
            items = items or list(PRODUCTS.values())
            return ok({"items": items[:3], "next_cursor": None})
        if rest[0] == "products" and len(rest) == 2:
            return ok(PRODUCTS[rest[1]]) if rest[1] in PRODUCTS else err("not_found", "Товар не найден", 404)
        if rest[0] == "products" and rest[2] == "slots":
            return ok(
                {
                    "product_id": rest[1],
                    "variant_id": request.url.params.get("variant_id"),
                    "slots": [
                        {
                            "starts_at": "2026-12-06T18:00:00+03:00",
                            "ends_at": "2026-12-06T19:00:00+03:00",
                            "available_quantity": 2,
                        }
                    ],
                }
            )
        if rest == ["availability"]:
            return ok(
                {
                    "all_available": True,
                    "items": [{"product_id": i["product_id"], "available": True} for i in body["items"]],
                }
            )
        if rest == ["quotes"]:
            bad = [i for i in body["items"] if i["product_id"] in self.unavailable]
            if bad:
                return err(
                    "unavailable",
                    "Часть позиций недоступна",
                    all_available=False,
                    items=[
                        {"product_id": b["product_id"], "available": False, "reason": "Нет свободных мест"} for b in bad
                    ],
                )
            lines = []
            for item in body["items"]:
                qty = int(item.get("quantity", 1))
                unit = _price(item)
                line = {
                    "product_id": item["product_id"],
                    "title": PRODUCTS[item["product_id"]]["title"],
                    "quantity": qty,
                    "unit_price": {"value": f"{unit:.2f}", "currency": "RUB"},
                    "amount": {"value": f"{unit * qty:.2f}", "currency": "RUB"},
                }
                for key in ("variant_id", "starts_at"):
                    if item.get(key):
                        line[key] = item[key]
                lines.append(line)
            total = sum(Decimal(line["amount"]["value"]) for line in lines)
            quote = {
                "id": self._id("qt"),
                "status": "active",
                "lines": lines,
                "total": {"value": f"{total:.2f}", "currency": "RUB"},
                "warnings": [],
                "valid_until": "2099-01-01T00:00:00+03:00",
            }
            self.quotes[quote["id"]] = quote
            return ok(quote, 201)
        if rest == ["holds"]:
            if body["quote_id"] not in self.quotes:
                return err("not_found", "Расчёт не найден", 404)
            hold = {
                "id": self._id("hld"),
                "quote_id": body["quote_id"],
                "status": "active",
                "expires_at": "2099-01-01T00:00:00+03:00",
            }
            self.holds[hold["id"]] = hold
            return ok(hold, 201)
        if rest[0] == "holds" and method == "DELETE":
            if rest[1] in self.holds:
                self.holds[rest[1]]["status"] = "released"
            return httpx.Response(204)
        if rest == ["bookings"]:
            hold = self.holds.get(body["hold_id"])
            if self.fail_booking or not hold or hold["status"] != "active":
                return err("hold_not_active", "Резерв истёк или уже использован")
            hold["status"] = "used"
            quote = self.quotes[hold["quote_id"]]
            booking = {
                "id": self._id("bkg"),
                "status": "confirmed",
                "order_id": body["order_id"],
                "payment_id": body["payment_id"],
                "guest": body["guest"],
                "lines": quote["lines"],
                "total": quote["total"],
            }
            self.bookings[booking["id"]] = booking
            return ok(booking, 201)
        if rest[0] == "bookings" and len(rest) == 3 and rest[2] == "cancellation":
            booking = self.bookings[rest[1]]
            total = Decimal(booking["total"]["value"])
            fee = (total * self.fee_percent / 100).quantize(Decimal("0.01"))
            return ok(
                {
                    "booking_id": rest[1],
                    "cancellable": True,
                    "refund_amount": {"value": f"{total - fee:.2f}", "currency": "RUB"},
                    "fee_amount": {"value": f"{fee:.2f}", "currency": "RUB"},
                    "explanation": "Вернём всю сумму." if not fee else f"Удержим {self.fee_percent}%.",
                }
            )
        if rest[0] == "bookings" and len(rest) == 3 and rest[2] == "cancel":
            booking = self.bookings[rest[1]]
            booking["status"] = "canceled"
            total = Decimal(booking["total"]["value"])
            fee = (total * self.fee_percent / 100).quantize(Decimal("0.01"))
            return ok(booking | {"refund_amount": {"value": f"{total - fee:.2f}", "currency": "RUB"}})
        return err("not_found", f"нет обработчика {method} {path}", 404)


Step = Callable[[list[dict]], LLMReply]


class ScriptedLLM:
    """Отвечает по заранее заданным шагам. Каждый шаг видит текущие сообщения и возвращает ответ модели."""

    def __init__(self):
        self.steps: list[Step] = []
        self.seen: list[list[dict]] = []

    def then_tools(self, *calls: tuple[str, dict]) -> ScriptedLLM:
        def step(_: list[dict]) -> LLMReply:
            return LLMReply(
                content="",
                tool_calls=[
                    ToolCall(id=f"call_{n}_{name}", name=name, arguments=args) for n, (name, args) in enumerate(calls)
                ],
            )

        self.steps.append(step)
        return self

    def then_text(self, text: str) -> ScriptedLLM:
        self.steps.append(lambda _: LLMReply(content=text))
        return self

    def tool_results(self) -> list[dict]:
        last = self.seen[-1]
        return [json.loads(m["content"]) for m in last if m["role"] == "tool"]

    async def chat(self, messages: list[dict], tools: list[dict]) -> LLMReply:
        self.seen.append(messages)
        if not self.steps:
            return LLMReply(content="(сценарий закончился)")
        return self.steps.pop(0)(messages)


class FakeMcpServer:
    """MCP-сервер ЮKassa на Streamable HTTP: initialize, tools/list, tools/call. Отвечает то JSON, то SSE."""

    def __init__(self, amount_as_string: bool = False, sse: bool = True):
        self.amount_as_string = amount_as_string
        self.sse = sse
        self.calls: list[tuple[str, dict]] = []
        self.session = "sess-1"
        self.tokens_seen: set[str] = set()
        # Инструмент выполнился, но ответ потерялся (504): исход для клиента неизвестен.
        self.lose_response: set[str] = set()
        # Сколько раз инструмент отвечает 504, не выполняясь.
        self.unavailable: dict[str, int] = {}
        self.payments: list[dict] = []
        self.refunds: list[dict] = []

    def _tools(self) -> list[dict]:
        money = (
            {"type": "string"}
            if self.amount_as_string
            else {"type": "object", "properties": {"value": {"type": "string"}, "currency": {"type": "string"}}}
        )
        props = {"amount": money, "description": {"type": "string"}, "receipt": {"type": "object"}}
        return [
            {
                "name": "create_payment",
                "inputSchema": {
                    "type": "object",
                    "properties": props
                    | {"save_payment_method": {"type": "string"}, "payment_method_id": {"type": "string"}},
                },
            },
            {
                "name": "create_invoice",
                "inputSchema": {
                    "type": "object",
                    "properties": props
                    | {
                        "expires_at": {"type": "string"},
                        "cart": {
                            "type": "array",
                            "items": {
                                "type": "object",
                                "properties": {
                                    "description": {"type": "string"},
                                    "price": money,
                                    "quantity": {"type": "number"},
                                },
                            },
                        },
                    },
                },
            },
            {"name": "get_payment", "inputSchema": {"type": "object", "properties": {"id": {"type": "string"}}}},
            {
                "name": "create_refund",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "payment_id": {"type": "string"},
                        "amount": money,
                        "description": {"type": "string"},
                        "receipt": {"type": "object"},
                    },
                },
            },
            {
                "name": "get_receipts",
                "inputSchema": {
                    "type": "object",
                    "properties": {"payment_id": {"type": "string"}, "refund_id": {"type": "string"}},
                },
            },
            {
                "name": "get_payments",
                "inputSchema": {
                    "type": "object",
                    "properties": {"created_at_gte": {"type": "string"}, "limit": {"type": "integer"}},
                },
            },
            {
                "name": "get_refunds",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "payment_id": {"type": "string"},
                        "created_at_gte": {"type": "string"},
                        "limit": {"type": "integer"},
                    },
                },
            },
        ]

    @staticmethod
    def _money(raw: Any) -> dict:
        return raw if isinstance(raw, dict) else {"value": str(raw), "currency": "RUB"}

    def _run(self, name: str, args: dict) -> dict:
        created = datetime.now(UTC).isoformat().replace("+00:00", "Z")
        if name == "create_payment":
            payload = {
                "id": f"pay-{len(self.payments) + 1}",
                "status": "succeeded" if args.get("payment_method_id") else "pending",
                "amount": self._money(args.get("amount", "100.00")),
                "description": args.get("description"),
                "payment_method_id": args.get("payment_method_id"),
                "created_at": created,
            }
            if not args.get("payment_method_id"):
                payload["confirmation_url"] = f"https://yoomoney.ru/checkout/{payload['id']}"
            self.payments.append(payload)
            return payload
        if name == "create_refund":
            payload = {
                "id": f"rfd-{len(self.refunds) + 1}",
                "payment_id": args["payment_id"],
                "status": "succeeded",
                "amount": self._money(args["amount"]),
                "created_at": created,
            }
            self.refunds.append(payload)
            return payload
        if name == "get_payments":
            return {"items": self.payments}
        if name == "get_refunds":
            return {"items": [r for r in self.refunds if r["payment_id"] == args.get("payment_id")]}
        return {"id": "x", "status": "succeeded"}

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.tokens_seen.add(request.headers.get("authorization", ""))
        if request.method == "DELETE":
            return httpx.Response(200)
        msg = json.loads(request.content)
        if "id" not in msg:
            return httpx.Response(202)
        method = msg["method"]
        if method != "initialize" and request.headers.get("mcp-session-id") != self.session:
            return httpx.Response(400, text="no session")
        if method == "initialize":
            result = {
                "protocolVersion": "2025-06-18",
                "capabilities": {"tools": {}},
                "serverInfo": {"name": "fake-yookassa", "version": "1"},
            }
        elif method == "tools/list":
            result = {"tools": self._tools()}
        elif method == "tools/call":
            name, args = msg["params"]["name"], msg["params"]["arguments"]
            if self.unavailable.get(name):
                self.unavailable[name] -= 1
                return httpx.Response(504, text="gateway timeout")
            self.calls.append((name, args))
            if name == "create_payment" and args.get("description") == "fail":
                result = {"isError": True, "content": [{"type": "text", "text": "receipt is required"}]}
            else:
                payload = self._run(name, args)
                if name in self.lose_response:
                    self.lose_response.discard(name)
                    return httpx.Response(504, text="gateway timeout")
                result = {"content": [{"type": "text", "text": json.dumps(payload)}]}
        else:
            return httpx.Response(
                200, json={"jsonrpc": "2.0", "id": msg["id"], "error": {"code": -32601, "message": "unknown"}}
            )
        response = {"jsonrpc": "2.0", "id": msg["id"], "result": result}
        headers = {"mcp-session-id": self.session}
        if self.sse:
            body = f"event: message\ndata: {json.dumps(response)}\n\n"
            return httpx.Response(200, text=body, headers=headers | {"content-type": "text/event-stream"})
        return httpx.Response(200, json=response, headers=headers)


# ---------------------------------------------------------------- проверка по OpenAPI


class SchemaError(AssertionError):
    pass


class OpenApi:
    """Небольшой валидатор ответов по backend-api.yaml. Строгий: лишние поля тоже ошибка — ловит утечки."""

    def __init__(self, path: Path = ROOT / "docs/api/backend-api.yaml"):
        self.doc = yaml.safe_load(path.read_text(encoding="utf-8"))

    def schema(self, name: str) -> dict:
        return self.doc["components"]["schemas"][name]

    def _resolve(self, schema: dict) -> dict:
        while "$ref" in schema:
            schema = self.schema(schema["$ref"].rsplit("/", 1)[1])
        return schema

    def validate(self, value: Any, schema: dict | str, where: str = "$") -> None:
        if isinstance(schema, str):
            schema = self.schema(schema)
        schema = self._resolve(schema)
        if value is None:
            if schema.get("nullable"):
                return
            raise SchemaError(f"{where}: null не разрешён")
        if "oneOf" in schema:
            disc = schema.get("discriminator")
            if disc:
                target = disc["mapping"].get(value.get(disc["propertyName"]))
                if not target:
                    raise SchemaError(f"{where}: неизвестный {disc['propertyName']}={value.get(disc['propertyName'])}")
                return self.validate(value, {"$ref": target}, where)
            errors = []
            for option in schema["oneOf"]:
                try:
                    self.validate(value, option, where)
                    return
                except SchemaError as exc:
                    errors.append(str(exc))
            raise SchemaError(f"{where}: не подходит ни под один вариант: {errors}")
        kind = schema.get("type", "object" if "properties" in schema else None)
        if "enum" in schema and value not in schema["enum"]:
            raise SchemaError(f"{where}: {value!r} не из {schema['enum']}")
        if kind == "object":
            if not isinstance(value, dict):
                raise SchemaError(f"{where}: ожидался объект")
            props = schema.get("properties", {})
            for req in schema.get("required", []):
                if req not in value:
                    raise SchemaError(f"{where}: нет обязательного поля {req}")
            if props and schema.get("additionalProperties") is not True:
                extra = set(value) - set(props)
                if extra:
                    raise SchemaError(f"{where}: лишние поля {sorted(extra)}")
            for key, sub in props.items():
                if key in value:
                    self.validate(value[key], sub, f"{where}.{key}")
        elif kind == "array":
            if not isinstance(value, list):
                raise SchemaError(f"{where}: ожидался массив")
            if len(value) < schema.get("minItems", 0) or len(value) > schema.get("maxItems", 10**9):
                raise SchemaError(f"{where}: длина {len(value)} вне границ")
            for index, item in enumerate(value):
                self.validate(item, schema.get("items", {}), f"{where}[{index}]")
        elif kind == "string":
            if not isinstance(value, str):
                raise SchemaError(f"{where}: ожидалась строка, а не {value!r}")
            import re

            if "pattern" in schema and not re.search(schema["pattern"], value):
                raise SchemaError(f"{where}: {value!r} не подходит под {schema['pattern']}")
            if len(value) > schema.get("maxLength", 10**9):
                raise SchemaError(f"{where}: строка длиннее {schema['maxLength']}")
        elif kind == "integer":
            if not isinstance(value, int) or isinstance(value, bool):
                raise SchemaError(f"{where}: ожидалось целое")
        elif kind == "number":
            if not isinstance(value, int | float) or isinstance(value, bool):
                raise SchemaError(f"{where}: ожидалось число")
        elif kind == "boolean" and not isinstance(value, bool):
            raise SchemaError(f"{where}: ожидалось true/false")

    def check(self, response: httpx.Response, method: str, path: str) -> Any:
        """Сверяет код ответа и тело с описанием операции."""
        op = self.doc["paths"][path][method.lower()]
        code = str(response.status_code)
        if code not in op["responses"]:
            raise SchemaError(f"{method} {path}: код {code} не описан, тело {response.text[:300]}")
        spec = op["responses"][code]
        if "$ref" in spec:
            spec = self.doc["components"]["responses"][spec["$ref"].rsplit("/", 1)[1]]
        content = (spec.get("content") or {}).get("application/json")
        body = response.json() if response.content else None
        if content:
            self.validate(body, content["schema"], f"{method} {path} {code}")
        return body
