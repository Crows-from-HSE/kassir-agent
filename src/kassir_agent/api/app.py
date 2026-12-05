"""Сборка приложения: настройки → хранилище → каталог, ЮKassa, LLM → консьерж и агент → FastAPI."""

from __future__ import annotations

import asyncio
import contextlib
import logging
from contextlib import asynccontextmanager

import httpx
from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse, JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from kassir_agent.agent.llm import LLM, OpenAICompatibleLLM
from kassir_agent.agent.runner import AgentRunner
from kassir_agent.api.routes import router
from kassir_agent.catalog import CatalogFactory
from kassir_agent.channels.base import MessengerChannel
from kassir_agent.channels.max import MaxChannel
from kassir_agent.channels.telegram import TelegramChannel
from kassir_agent.errors import ApiError
from kassir_agent.ids import iso, now
from kassir_agent.merchants import MerchantRegistry
from kassir_agent.payments.gateway import FakeGateway, LoggingGateway, PaymentGateway, YooKassaMcpGateway
from kassir_agent.service import Concierge
from kassir_agent.settings import Settings, get_settings
from kassir_agent.store import Store

log = logging.getLogger(__name__)


def build_concierge(
    settings: Settings,
    *,
    llm: LLM | None = None,
    gateway: PaymentGateway | None = None,
    catalog_http: httpx.AsyncClient | None = None,
    store: Store | None = None,
) -> Concierge:
    store = store or Store(settings.database_path)
    merchants = MerchantRegistry.load(settings.merchants_dir)
    catalogs = CatalogFactory(settings.catalog_base_url, settings.secret, catalog_http)

    async def log_operation(merchant_id, tool, args, result, error, ms):
        store.log_operation(iso(now()), merchant_id, tool, args, result, error, ms)

    if gateway is None:
        if settings.payments_backend == "fake":
            gateway = FakeGateway(settings.public_base_url)
        else:
            gateway = YooKassaMcpGateway(
                settings.mcp_url,
                settings.secret,
                timeout=settings.mcp_timeout_seconds,
                log_operation=log_operation,
                bind_interface=settings.mcp_bind_interface,
            )
    if not isinstance(gateway, YooKassaMcpGateway):
        gateway = LoggingGateway(gateway, log_operation)
    concierge = Concierge(settings, store, merchants, catalogs, gateway)
    if llm is None:
        llm = OpenAICompatibleLLM(
            settings.llm_base_url,
            settings.llm_api_key,
            settings.llm_model,
            thinking=settings.llm_thinking,
            temperature=settings.llm_temperature,
            timeout=settings.llm_timeout_seconds,
        )
    concierge.agent = AgentRunner(concierge, llm)
    return concierge


def create_app(
    settings: Settings | None = None, *, concierge: Concierge | None = None, watch_payments: bool = True
) -> FastAPI:
    settings = settings or get_settings()
    concierge = concierge or build_concierge(settings)
    bots: list[MessengerChannel] = []
    if settings.telegram_bot_token:
        bots.append(TelegramChannel(concierge, settings.telegram_bot_token, settings.telegram_default_merchant))
    if settings.max_bot_token:
        bots.append(MaxChannel(concierge, settings.max_bot_token, settings.max_default_merchant))

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        stop = asyncio.Event()
        task = asyncio.create_task(concierge.run_payment_watcher(stop)) if watch_payments else None
        runs = [asyncio.create_task(bot.run()) for bot in bots]
        try:
            yield
        finally:
            stop.set()
            if task:
                await task
            for run, bot in zip(runs, bots, strict=True):
                run.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await run
                await bot.aclose()
            for closable in (concierge.gateway, concierge.catalogs, getattr(concierge.agent, "llm", None)):
                close = getattr(closable, "aclose", None)
                if close:
                    await close()

    # Встроенная телеметрия FastAPI не нужна и конфликтует с текущим opentelemetry-api.
    app = FastAPI(
        title="kassir-agent",
        version=settings.version,
        lifespan=lifespan,
        telemetry={"tracing": False, "metrics": False, "logs": False},
        docs_url="/api/docs",
        openapi_url="/api/openapi.json",
    )
    app.state.settings = settings
    app.state.concierge = concierge
    app.state.bots = bots

    origins = [o.strip() for o in settings.cors_origins.split(",") if o.strip()]
    for merchant in concierge.merchants.all():
        origins.extend(merchant.widget.allowed_origins)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"] if "*" in origins else sorted(set(origins)),
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @app.exception_handler(ApiError)
    async def api_error(_: Request, exc: ApiError):
        return JSONResponse({"code": exc.code, "message": exc.message}, status_code=exc.status)

    @app.exception_handler(RequestValidationError)
    async def validation_error(_: Request, exc: RequestValidationError):
        first = exc.errors()[0] if exc.errors() else {}
        field = ".".join(str(x) for x in first.get("loc", [])[1:])
        message = f"{field}: {first.get('msg')}" if field else "Запрос не прошёл проверку"
        return JSONResponse({"code": "validation_error", "message": message}, status_code=400)

    @app.exception_handler(StarletteHTTPException)
    async def http_error(_: Request, exc: StarletteHTTPException):
        code = {404: "not_found", 405: "method_not_allowed"}.get(exc.status_code, "error")
        return JSONResponse({"code": code, "message": str(exc.detail)}, status_code=exc.status_code)

    app.include_router(router, prefix="/api/v1")

    fake = getattr(concierge.gateway, "_inner", concierge.gateway)
    if isinstance(fake, FakeGateway):

        @app.get("/dev/pay/{object_id}", include_in_schema=False)
        async def fake_pay(object_id: str):
            """Имитация страницы оплаты ЮKassa в режиме PAYMENTS_BACKEND=fake."""
            if not fake.mark_paid(object_id):
                return HTMLResponse("<h1>Платёж не найден</h1>", status_code=404)
            payment = concierge.store.get("payments", object_id)
            if payment:
                await concierge.refresh_payment(payment)
            return HTMLResponse("<h1>Оплачено (тестовый режим)</h1><p>Вернитесь в чат.</p>")

    return app
