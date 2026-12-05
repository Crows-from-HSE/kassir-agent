# Точка входа демо Catalog API для kassir-agent.
# Свагер: /docs — ручки и модели повторяют docs/api/catalog-api.yaml из репо.
import os
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles

from app.catalog_api import router
from app.store import ApiError

VERSION = "0.1.0-demo"

CONTRACTS_DIR = Path(__file__).resolve().parent / "contracts"

app = FastAPI(
    title="kassir-agent — Catalog API (демо)",
    version=VERSION,
    description=(
        "Демо-стенд контракта `docs/api/catalog-api.yaml`: каталог продавца, проверка наличия,\n"
        "свободное время, расчёт стоимости, резерв и брони. Это API агента (LLM): операции с\n"
        "«инструмент агента» в свагере — инструменты модели, «только бэкенд» — вызовы после\n"
        "подтверждения и оплаты гостя.\n\n"
        "**Авторизация:** `Authorization: Bearer <сервисный токен>` — на демо подойдёт любой непустой токен.\n\n"
        "Продавцы на стенде: `park-hotel` (парк-отель «Европа», hotel31.ru), `flower-shop` (Flor2U),\n"
        "`mastersam` (Мастерсам, ИТ-курсы). Ошибки — JSON `{'code': '...', 'message': '...'}`, message на русском."
    ),
    docs_url="/docs",
    openapi_url="/openapi.json",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(router)

# Оригинальный контракт из репо — для сравнения прямо со стенда.
app.mount("/contracts", StaticFiles(directory=str(CONTRACTS_DIR), html=False), name="contracts")


@app.get("/", include_in_schema=False)
def index() -> RedirectResponse:
    return RedirectResponse("/docs")


@app.get("/health", tags=["Служебное"], operation_id="getHealth", summary="Проверка, что сервис жив")
def health() -> dict:
    return {"status": "ok", "version": VERSION}


# --- ошибки в формате контракта ---------------------------------------------


@app.exception_handler(ApiError)
def api_error_handler(_request: Request, exc: ApiError) -> JSONResponse:
    payload = {"code": exc.code, "message": exc.message}
    payload.update(exc.extra)
    return JSONResponse(status_code=exc.status, content=payload)


@app.exception_handler(Exception)
def unhandled_handler(_request: Request, exc: Exception) -> JSONResponse:
    return JSONResponse(status_code=500, content={"code": "internal", "message": "Внутренняя ошибка демо-стенда"})


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="0.0.0.0", port=int(os.environ.get("PORT", "8000")))
