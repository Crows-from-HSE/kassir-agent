"""Конфиг продавца — один YAML в `merchants/`. Новый клиент подключается файлом, без правки кода."""

from __future__ import annotations

from pathlib import Path
from typing import Literal

import yaml
from pydantic import BaseModel, Field


class WidgetConfig(BaseModel):
    title: str
    greeting: str
    primary_color: str = Field(default="#2e7d32", pattern=r"^#[0-9a-fA-F]{6}$")
    position: Literal["right", "left"] = "right"
    quick_replies: list[str] = Field(default_factory=list)
    allowed_origins: list[str] = Field(default_factory=list)


class CatalogConfig(BaseModel):
    merchant_id: str | None = None  # id в каталоге, если отличается от нашего
    base_url: str | None = None  # по умолчанию CATALOG_BASE_URL
    token_env: str = "CATALOG_SERVICE_TOKEN"


class YooKassaConfig(BaseModel):
    mcp_token_env: str
    # invoice — счёт с корзиной (create_invoice), payment — разовый платёж (create_payment)
    payment_mode: Literal["invoice", "payment"] = "invoice"
    link_ttl_minutes: int = Field(default=30, ge=5, le=60 * 24)


class ReceiptItemOverride(BaseModel):
    vat_code: int | None = Field(default=None, ge=1, le=12)
    payment_subject: str | None = None
    payment_mode: str | None = None


class ReceiptConfig(BaseModel):
    """Данные для чека: каталог их не отдаёт, поэтому они в конфиге продавца."""

    enabled: bool = True
    tax_system_code: int = Field(default=2, ge=1, le=6)
    vat_code: int = Field(default=1, ge=1, le=12)
    payment_subject: str = "service"
    payment_mode: str = "full_payment"
    products: dict[str, ReceiptItemOverride] = Field(default_factory=dict)

    def for_product(self, product_id: str) -> tuple[int, str, str]:
        o = self.products.get(product_id) or ReceiptItemOverride()
        return (
            o.vat_code or self.vat_code,
            o.payment_subject or self.payment_subject,
            o.payment_mode or self.payment_mode,
        )


class RulesConfig(BaseModel):
    """Ограничения, которые проверяет код, а не модель."""

    max_order_total: float = 100_000
    confirmation_ttl_minutes: int = Field(default=15, ge=1, le=60)
    hold_ttl_minutes: int = Field(default=15, ge=5, le=60)
    refund_requires_confirmation: bool = True
    auto_refund_if_booking_failed: bool = True
    require_contact: Literal["email", "phone", "any"] = "any"
    # Напоминание о неоплаченной ссылке через N минут после выставления; 0 — не напоминать.
    payment_reminder_minutes: int = Field(default=10, ge=0, le=24 * 60)
    # Ссылка истекла или оплата не прошла — один раз выставить новую без участия гостя.
    auto_renew_payment_link: bool = True


class AgentConfig(BaseModel):
    persona: str = "Вежливый консьерж продавца"
    instructions: list[str] = Field(default_factory=list)
    escalation_contact: str = "администратор"


class SubscriptionConfig(BaseModel):
    """Абонемент: первый платёж сохраняет карту, дальше списание раз в период после подтверждения гостя."""

    enabled: bool = False
    period_days: int = Field(default=30, ge=1, le=366)
    categories: list[str] = Field(default_factory=list)  # пусто — любые товары


class StaffConfig(BaseModel):
    """Доступ сотрудника продавца: эскалации и журнал операций."""

    token_env: str | None = None  # переменная с токеном сотрудника; нет — раздел для сотрудника выключен
    webhook_url: str | None = None  # куда слать уведомление «позвали человека» (POST JSON)
    # Чат сотрудника в мессенджере: туда приходят обращения, ответ реплаем уходит гостю. id — командой /whoami.
    telegram_chat_id: int | None = None
    max_chat_id: int | None = None


class MerchantConfig(BaseModel):
    id: str = Field(pattern=r"^[a-z0-9-]+$")
    name: str
    short_description: str
    description: str
    logo_url: str | None = None
    timezone: str = "Europe/Moscow"
    order_prefix: str = Field(default="ORD", pattern=r"^[A-Z]{1,5}$")
    catalog: CatalogConfig = Field(default_factory=CatalogConfig)
    yookassa: YooKassaConfig
    receipt: ReceiptConfig = Field(default_factory=ReceiptConfig)
    widget: WidgetConfig
    rules: RulesConfig = Field(default_factory=RulesConfig)
    agent: AgentConfig = Field(default_factory=AgentConfig)
    staff: StaffConfig = Field(default_factory=StaffConfig)
    subscription: SubscriptionConfig = Field(default_factory=SubscriptionConfig)

    @property
    def catalog_merchant_id(self) -> str:
        return self.catalog.merchant_id or self.id

    def ref(self) -> dict[str, str]:
        return {"id": self.id, "name": self.name}

    def summary(self) -> dict:
        data = {"id": self.id, "name": self.name, "short_description": self.short_description}
        if self.logo_url:
            data["logo_url"] = self.logo_url
        return data

    def public(self) -> dict:
        data = self.summary() | {
            "description": self.description,
            "timezone": self.timezone,
            "widget": self.widget.model_dump(exclude={"allowed_origins"}),
        }
        return data


class MerchantRegistry:
    def __init__(self, merchants: dict[str, MerchantConfig]):
        self._merchants = merchants

    @classmethod
    def load(cls, directory: Path) -> MerchantRegistry:
        merchants: dict[str, MerchantConfig] = {}
        for path in sorted(directory.glob("*.yaml")):
            raw = yaml.safe_load(path.read_text(encoding="utf-8"))
            config = MerchantConfig.model_validate(raw)
            if config.id in merchants:
                raise ValueError(f"Продавец {config.id} описан дважды ({path})")
            merchants[config.id] = config
        return cls(merchants)

    def get(self, merchant_id: str) -> MerchantConfig | None:
        return self._merchants.get(merchant_id)

    def all(self) -> list[MerchantConfig]:
        return list(self._merchants.values())
