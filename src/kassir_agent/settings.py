"""Настройки из окружения и `.env`. Секреты живут только здесь, в конфиги продавцов попадают имена переменных."""

from __future__ import annotations

import os
from functools import lru_cache
from pathlib import Path

from dotenv import dotenv_values
from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    # LLM: любой OpenAI-совместимый API. По умолчанию GLM от Z.ai без режима размышлений.
    llm_api_key: str = ""
    llm_base_url: str = "https://api.z.ai/api/paas/v4"
    llm_model: str = "glm-5.3-flash"
    llm_thinking: bool = False
    llm_temperature: float = 0.3
    llm_timeout_seconds: float = 40.0

    # Каталог продавца (Catalog API по docs/api/catalog-api.yaml).
    catalog_base_url: str = "http://localhost:8030/catalog/v1"
    catalog_service_token: str = ""

    # MCP ЮKassa. Токены — по продавцу, в переменных, имена которых указаны в конфиге продавца.
    mcp_url: str = "https://mcp.yookassa.ru/hackathon"
    mcp_timeout_seconds: float = 30.0
    # Интерфейс для выхода к ЮKassa мимо VPN (en0 на macOS). Пусто — обычный маршрут.
    mcp_bind_interface: str | None = None
    # fake — платежи имитируются локально (разработка без токена и для тестов).
    payments_backend: str = Field(default="mcp", pattern="^(mcp|fake)$")

    merchants_dir: Path = Path("merchants")
    database_path: Path = Path("data/kassir.sqlite3")
    public_base_url: str = "http://localhost:8000"
    frontend_url: str = "http://localhost:5173"
    cors_origins: str = "*"

    payment_poll_seconds: float = 5.0
    guest_token_days: int = 30
    version: str = "dev"
    # Откуда брать секреты продавцов (MCP_TOKEN_*, STAFF_TOKEN_*), если их нет в окружении.
    secrets_env_file: Path | None = Path(".env")

    # Telegram-бот: пусто — бот не запускается. Продавец по умолчанию — для /start без параметра.
    telegram_bot_token: str = ""
    telegram_default_merchant: str = "park-hotel"
    # Бот в Max (platform-api2.max.ru): пусто — бот не запускается.
    max_bot_token: str = ""
    max_default_merchant: str = "park-hotel"

    def secret(self, env_name: str) -> str:
        """Секрет по имени переменной из конфига продавца: сначала окружение, потом `.env`."""
        value = os.environ.get(env_name)
        if value:
            return value
        if self.secrets_env_file and self.secrets_env_file.exists():
            return dotenv_values(self.secrets_env_file).get(env_name) or ""
        return ""


@lru_cache
def get_settings() -> Settings:
    return Settings()
