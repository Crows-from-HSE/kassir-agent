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

    def secret(self, env_name: str) -> str:
        """Секрет по имени переменной из конфига продавца: сначала окружение, потом `.env`."""
        value = os.environ.get(env_name)
        if value:
            return value
        env_file = self.model_config.get("env_file")
        if env_file and Path(str(env_file)).exists():
            return dotenv_values(str(env_file)).get(env_name) or ""
        return ""


@lru_cache
def get_settings() -> Settings:
    return Settings()
