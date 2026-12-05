"""Подключение продавца командой: `kassir-agent new-merchant` и `kassir-agent check-merchant`.

new-merchant пишет `merchants/<id>.yaml` из шаблона. check-merchant проверяет то, без чего агент
не продаст: конфиг читается, токен MCP задан и подходит, в MCP ЮKassa есть нужные инструменты,
каталог продавца отвечает.
"""

from __future__ import annotations

import argparse
import asyncio
from pathlib import Path

import httpx
import yaml

from kassir_agent.catalog import CatalogError, CatalogFactory
from kassir_agent.merchants import MerchantConfig, MerchantRegistry
from kassir_agent.payments.mcp_client import McpClient, McpError
from kassir_agent.settings import Settings

TEMPLATE = """\
# {name}: конфиг создан командой `kassir-agent new-merchant`, поправьте тексты под продавца.
id: {id}
name: {name}
short_description: {short}
description: {short}
timezone: Europe/Moscow
order_prefix: {prefix}

catalog:
  merchant_id: {id}

yookassa:
  mcp_token_env: {mcp_env}
  # invoice — счёт с корзиной, payment — разовая ссылка на оплату
  payment_mode: {payment_mode}
  link_ttl_minutes: 30

receipt:
  # 1 — ОСН, 2 — УСН «доходы», 3 — УСН «доходы минус расходы»; vat_code: 1 — без НДС
  tax_system_code: 2
  vat_code: 1
  payment_subject: service
  payment_mode: full_payment

widget:
  title: {name}
  greeting: Здравствуйте! Помогу выбрать и оплатить прямо здесь.
  primary_color: "#1e6bd6"
  position: right
  quick_replies: []

rules:
  max_order_total: 50000
  payment_reminder_minutes: 10
  auto_renew_payment_link: true

agent:
  persona: Вежливый консультант продавца
  instructions: []
  escalation_contact: менеджер

staff:
  token_env: {staff_env}
"""

# Без этих инструментов MCP ЮKassa агент не проведёт оплату, возврат и сверку.
REQUIRED_TOOLS = ("create_payment", "get_payment", "create_refund", "get_receipts", "get_payments", "get_refunds")


def env_name(prefix: str, merchant_id: str) -> str:
    return f"{prefix}_{merchant_id.upper().replace('-', '_')}"


def new_merchant(
    directory: Path, merchant_id: str, name: str, short: str, prefix: str, payment_mode: str = "invoice"
) -> Path:
    path = directory / f"{merchant_id}.yaml"
    if path.exists():
        raise FileExistsError(f"{path} уже есть — не перезаписываю")
    text = TEMPLATE.format(
        id=merchant_id,
        name=name,
        short=short,
        prefix=prefix,
        payment_mode=payment_mode,
        mcp_env=env_name("MCP_TOKEN", merchant_id),
        staff_env=env_name("STAFF_TOKEN", merchant_id),
    )
    MerchantConfig.model_validate(yaml.safe_load(text))  # шаблон обязан проходить схему
    path.write_text(text, encoding="utf-8")
    return path


async def check_merchant(
    settings: Settings,
    merchant_id: str,
    *,
    mcp_http: httpx.AsyncClient | None = None,
    catalog_http: httpx.AsyncClient | None = None,
) -> list[tuple[str, bool, str]]:
    """Список проверок: (что проверяли, прошло ли, пояснение)."""
    checks: list[tuple[str, bool, str]] = []
    try:
        merchant = MerchantRegistry.load(settings.merchants_dir).get(merchant_id)
    except Exception as exc:  # битый YAML у любого продавца — тоже ответ
        return [("конфиг продавцов читается", False, str(exc)[:200])]
    if merchant is None:
        return [("конфиг продавца найден", False, f"нет {settings.merchants_dir}/{merchant_id}.yaml")]
    checks.append(("конфиг продавца найден", True, f"{merchant.name}, режим оплаты {merchant.yookassa.payment_mode}"))

    token = settings.secret(merchant.yookassa.mcp_token_env)
    checks.append(("токен MCP задан", bool(token), merchant.yookassa.mcp_token_env))
    if token:
        client = McpClient(settings.mcp_url, token, timeout=settings.mcp_timeout_seconds, http=mcp_http)
        try:
            tools = await client.list_tools()
            needed = list(REQUIRED_TOOLS)
            if merchant.yookassa.payment_mode == "invoice":
                needed += ["create_invoice", "get_invoice"]
            missing = [t for t in needed if t not in tools]
            note = "все на месте" if not missing else f"нет: {', '.join(missing)}"
            checks.append(("инструменты MCP ЮKassa", not missing, note))
        except McpError as exc:
            checks.append(("MCP ЮKassa отвечает", False, str(exc)[:200]))
        finally:
            await client.aclose()

    catalogs = CatalogFactory(settings.catalog_base_url, settings.secret, catalog_http)
    try:
        found = await catalogs.for_merchant(merchant).search_products(limit=1)
        count = len(found.get("items", []))
        checks.append(("каталог отвечает", True, f"{settings.catalog_base_url}, товаров в выдаче: {count}"))
    except (CatalogError, httpx.HTTPError) as exc:
        checks.append(("каталог отвечает", False, str(exc)[:200]))
    finally:
        await catalogs.aclose()

    staff = merchant.staff.token_env
    checks.append(("токен сотрудника (необязательно)", True, staff if staff and settings.secret(staff) else "не задан"))
    return checks


def cli(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(prog="kassir-agent")
    sub = parser.add_subparsers(dest="command", required=True)
    new = sub.add_parser("new-merchant", help="создать конфиг продавца из шаблона")
    new.add_argument("merchant_id")
    new.add_argument("--name", required=True)
    new.add_argument("--short", default="Товары и услуги с оплатой в чате")
    new.add_argument("--prefix", default="ORD", help="префикс номера заказа, 1–5 латинских заглавных")
    new.add_argument("--payment-mode", choices=["invoice", "payment"], default="invoice")
    check = sub.add_parser("check-merchant", help="проверить токен MCP, инструменты и каталог продавца")
    check.add_argument("merchant_id")
    args = parser.parse_args(argv)

    settings = Settings()
    if args.command == "new-merchant":
        path = new_merchant(
            settings.merchants_dir, args.merchant_id, args.name, args.short, args.prefix, args.payment_mode
        )
        print(f"Создан {path}")
        print(f"Дальше: токен MCP в .env как {env_name('MCP_TOKEN', args.merchant_id)}, каталог за контрактом,")
        print(f"затем `kassir-agent check-merchant {args.merchant_id}` и строка виджета на сайте:")
        print(f'  <script src="https://<домен>/widget.js" data-merchant="{args.merchant_id}" async></script>')
        return 0

    checks = asyncio.run(check_merchant(settings, args.merchant_id))
    for title, ok, note in checks:
        print(f"[{'OK' if ok else 'FAIL'}] {title}: {note}")
    return 0 if all(ok for _, ok, _ in checks) else 1
