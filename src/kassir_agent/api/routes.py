"""HTTP API по docs/api/backend-api.yaml (сервер `/api/v1`). Сборы вскладчину — отдельным модулем позже."""

from __future__ import annotations

import csv
import io
import json
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Header, Query, Request, Response
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel, ConfigDict, Field

from kassir_agent.errors import ApiError
from kassir_agent.merchants import MerchantConfig
from kassir_agent.service import Concierge

router = APIRouter()


def concierge(request: Request) -> Concierge:
    return request.app.state.concierge


def current_guest(request: Request, authorization: Annotated[str | None, Header()] = None) -> dict:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise ApiError(401, "unauthorized", "Нужна авторизация")
    guest = concierge(request).guest_by_token(authorization[7:].strip())
    if guest is None:
        raise ApiError(401, "unauthorized", "Сессия истекла")
    return guest


Guest = Annotated[dict, Depends(current_guest)]
Svc = Annotated[Concierge, Depends(concierge)]
Limit = Annotated[int, Query(ge=1, le=50)]


class PreferencesIn(BaseModel):
    allergies: list[str] = Field(default_factory=list)
    notes: str | None = None


class UpdateMeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str | None = Field(default=None, max_length=50)
    phone: str | None = None
    email: str | None = Field(default=None, pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
    room: str | None = None
    preferences: PreferencesIn | None = None


class OpenChatRequest(BaseModel):
    merchant_id: str = Field(pattern=r"^[a-z0-9-]+$")
    page_url: str | None = None


class SendMessageRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    text: str | None = Field(default=None, min_length=1, max_length=2000)
    option_id: str | None = None


class ConfirmationDecision(BaseModel):
    decision: Literal["approve", "reject"]


class CancelOrderRequest(BaseModel):
    reason: str | None = Field(default=None, max_length=500)


class EscalateRequest(BaseModel):
    reason: str | None = Field(default=None, max_length=300)


class AmountIn(BaseModel):
    value: str = Field(pattern=r"^\d+\.\d{2}$")
    currency: Literal["RUB"] = "RUB"


class ParticipantIn(BaseModel):
    name: str | None = Field(default=None, max_length=50)
    amount: AmountIn | None = None


class CreateSplitRequest(BaseModel):
    order_id: str
    mode: Literal["equal", "custom"]
    participants: list[ParticipantIn] = Field(min_length=2, max_length=20)
    deadline: str


class PayShareRequest(BaseModel):
    payer_name: str | None = Field(default=None, max_length=50)
    payer_email: str | None = Field(default=None, max_length=254)


class StaffMessageRequest(BaseModel):
    text: str = Field(min_length=1, max_length=2000)


@router.get("/health")
def health(request: Request) -> dict:
    return {"status": "ok", "version": request.app.state.settings.version}


@router.post("/auth/guest", status_code=201)
def create_guest(svc: Svc) -> dict:
    token, expires_at, guest = svc.create_guest()
    return {"access_token": token, "token_type": "Bearer", "expires_at": expires_at, "guest": svc.me_view(guest)}


@router.get("/me")
def get_me(guest: Guest, svc: Svc) -> dict:
    return svc.me_view(guest)


@router.patch("/me")
def update_me(body: UpdateMeRequest, guest: Guest, svc: Svc) -> dict:
    return svc.me_view(svc.update_guest(guest, body.model_dump(exclude_none=True)))


@router.get("/merchants")
def list_merchants(svc: Svc) -> dict:
    return {"items": [m.summary() for m in svc.merchants.all()]}


@router.get("/merchants/{merchant_id}")
def get_merchant(merchant_id: str, svc: Svc) -> dict:
    return svc.merchant(merchant_id).public()


@router.post("/chats")
def open_chat(body: OpenChatRequest, guest: Guest, svc: Svc, response: Response) -> dict:
    chat, created, messages = svc.open_chat(guest, body.merchant_id, body.page_url)
    response.status_code = 201 if created else 200
    return {"chat": svc.chat_view(chat), "messages": messages}


@router.get("/chats")
def list_chats(
    guest: Guest, svc: Svc, merchant_id: str | None = None, limit: Limit = 20, cursor: str | None = None
) -> dict:
    return svc.list_chats(guest, merchant_id, limit, cursor)


@router.get("/chats/{chat_id}")
def get_chat(chat_id: str, guest: Guest, svc: Svc) -> dict:
    return svc.chat_view(svc.chat_for(guest, chat_id))


@router.get("/chats/{chat_id}/messages")
def list_messages(
    chat_id: str, guest: Guest, svc: Svc, after: str | None = None, limit: Annotated[int, Query(ge=1, le=100)] = 50
) -> dict:
    svc.chat_for(guest, chat_id)
    messages, has_more = svc.store.messages(chat_id, after, limit)
    return {"messages": messages, "has_more": has_more}


@router.post("/chats/{chat_id}/messages")
async def send_message(chat_id: str, body: SendMessageRequest, guest: Guest, svc: Svc) -> dict:
    messages = await svc.send_message(guest, chat_id, body.text, body.option_id)
    return {"messages": messages, "has_more": False}


@router.post("/chats/{chat_id}/reset")
def reset_chat(chat_id: str, guest: Guest, svc: Svc) -> dict:
    return {"messages": svc.reset_chat(guest, chat_id), "has_more": False}


@router.post("/chats/{chat_id}/escalate")
async def escalate_chat(chat_id: str, guest: Guest, svc: Svc, body: EscalateRequest | None = None) -> dict:
    messages = await svc.escalate_from_guest(guest, chat_id, body.reason if body else None)
    return {"messages": messages, "has_more": False}


@router.get("/confirmations/{confirmation_id}")
def get_confirmation(confirmation_id: str, guest: Guest, svc: Svc) -> dict:
    return svc.get_confirmation(guest, confirmation_id)


@router.post("/confirmations/{confirmation_id}")
async def decide_confirmation(confirmation_id: str, body: ConfirmationDecision, guest: Guest, svc: Svc) -> dict:
    return await svc.decide(guest, confirmation_id, body.decision)


@router.get("/orders")
def list_orders(
    guest: Guest,
    svc: Svc,
    merchant_id: str | None = None,
    status: str | None = None,
    limit: Limit = 20,
    cursor: str | None = None,
) -> dict:
    statuses = [s for s in (status or "").split(",") if s]
    return svc.list_orders(guest, merchant_id, statuses, limit, cursor)


@router.get("/orders/{order_id}")
def get_order(order_id: str, guest: Guest, svc: Svc) -> dict:
    return svc.get_order(guest, order_id)


@router.post("/orders/{order_id}/payment-link", status_code=201)
async def renew_payment_link(order_id: str, guest: Guest, svc: Svc) -> dict:
    return await svc.renew_payment_link(guest, order_id)


@router.post("/orders/{order_id}/cancel", status_code=201)
async def cancel_order(order_id: str, guest: Guest, svc: Svc, body: CancelOrderRequest | None = None) -> dict:
    order = svc.store.get("orders", order_id)
    chat = svc.store.get("chats", order["chat_id"]) if order and order.get("chat_id") else None
    conf = await svc.request_cancel(guest, order_id, body.reason if body else None, None)
    if chat and chat["guest_id"] == guest["id"]:
        # Карточку видно и в чате, чтобы история заказа была в одном месте.
        conf["chat_id"] = chat["id"]
        svc.store.put("confirmations", conf)
        svc.add_message(
            chat,
            "agent",
            "Проверьте условия отмены.",
            [{"type": "confirmation", "confirmation": svc.confirmation_view(conf)}],
        )
    return svc.confirmation_view(conf)


def _post_card(svc: Concierge, conf: dict, text: str) -> None:
    """Карточку, созданную кнопкой на фронте, тоже показываем в чате — история заказа в одном месте."""
    chat = svc.store.get("chats", conf.get("chat_id") or "")
    if chat:
        svc.add_message(chat, "agent", text, [{"type": "confirmation", "confirmation": svc.confirmation_view(conf)}])


@router.post("/splits", status_code=201)
async def create_split(body: CreateSplitRequest, guest: Guest, svc: Svc) -> dict:
    participants = [p.model_dump(exclude_none=True) for p in body.participants]
    split, conf = await svc.splits.create(guest, body.order_id, body.mode, participants, body.deadline)
    _post_card(svc, conf, "Проверьте доли и подтвердите сбор.")
    return svc.splits.view(split)


@router.get("/splits/{split_id}")
def get_split(split_id: str, guest: Guest, svc: Svc) -> dict:
    return svc.splits.view(svc.splits.for_organizer(guest, split_id))


@router.post("/splits/{split_id}/cover", status_code=201)
async def cover_split(split_id: str, guest: Guest, svc: Svc) -> dict:
    conf = await svc.splits.request_cover(guest, split_id)
    _post_card(svc, conf, "Подтвердите доплату за свободные доли.")
    return svc.confirmation_view(conf)


@router.post("/splits/{split_id}/cancel", status_code=201)
async def cancel_split(split_id: str, guest: Guest, svc: Svc) -> dict:
    conf = await svc.splits.request_cancel(guest, split_id)
    _post_card(svc, conf, "Подтвердите отмену сбора.")
    return svc.confirmation_view(conf)


@router.get("/public/splits/{public_token}")
def get_public_split(public_token: str, svc: Svc) -> dict:
    return svc.splits.public_view(svc.splits.by_token(public_token))


@router.post("/public/splits/{public_token}/shares/{share_id}/payment", status_code=201)
async def pay_share(
    public_token: str,
    share_id: str,
    svc: Svc,
    idempotence_key: Annotated[str | None, Header(alias="Idempotence-Key")] = None,
    body: PayShareRequest | None = None,
) -> dict:
    body = body or PayShareRequest()
    return await svc.splits.pay_share(public_token, share_id, idempotence_key, body.payer_name, body.payer_email)


@router.get("/subscriptions")
def list_subscriptions(guest: Guest, svc: Svc, merchant_id: str | None = None) -> dict:
    return {"items": [svc.subscription_view(sub) for sub in svc.list_subscriptions(guest, merchant_id)]}


@router.post("/subscriptions/{subscription_id}/cancel")
def cancel_subscription(subscription_id: str, guest: Guest, svc: Svc) -> dict:
    return svc.subscription_view(svc.cancel_subscription(guest, subscription_id))


@router.get("/payments/{payment_id}")
async def get_payment(payment_id: str, guest: Guest, svc: Svc) -> dict:
    return await svc.get_payment(guest, payment_id)


# ------------------------------------------------------------------ сотрудник продавца


def staff_merchant(
    merchant_id: str, request: Request, authorization: Annotated[str | None, Header()] = None
) -> MerchantConfig:
    token = authorization[7:].strip() if authorization and authorization.lower().startswith("bearer ") else None
    return concierge(request).staff_check(merchant_id, token)


Staff = Annotated[MerchantConfig, Depends(staff_merchant)]


@router.get("/staff/merchants/{merchant_id}/operations")
def list_operations(
    merchant: Staff,
    svc: Svc,
    since: str | None = None,
    limit: Annotated[int, Query(ge=1, le=500)] = 100,
    format: Literal["json", "csv"] = "json",
):
    items = svc.operations(merchant, since, limit)
    if format == "json":
        return {"items": items}
    buffer = io.StringIO()
    writer = csv.writer(buffer)
    writer.writerow(["created_at", "tool", "status", "duration_ms", "args", "result", "error"])
    for op in items:
        writer.writerow(
            [
                op["created_at"],
                op["tool"],
                op["status"],
                op["duration_ms"],
                json.dumps(op["args"], ensure_ascii=False),
                json.dumps(op["result"], ensure_ascii=False) if op["result"] is not None else "",
                op["error"] or "",
            ]
        )
    return PlainTextResponse(
        buffer.getvalue(),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="operations-{merchant.id}.csv"'},
    )


@router.get("/staff/merchants/{merchant_id}/report")
async def merchant_report(merchant: Staff, svc: Svc, since: str | None = None, until: str | None = None) -> dict:
    return await svc.merchant_report(merchant, since, until)


@router.get("/staff/merchants/{merchant_id}/escalations")
def list_escalations(merchant: Staff, svc: Svc, status: Literal["open", "resolved", "all"] = "open") -> dict:
    return {"items": svc.list_escalations(merchant, status)}


@router.get("/staff/merchants/{merchant_id}/chats/{chat_id}")
def get_staff_chat(chat_id: str, merchant: Staff, svc: Svc) -> dict:
    chat = svc.staff_chat(merchant, chat_id)
    return {"chat": svc.chat_view(chat), "messages": svc.store.last_messages(chat_id, 50)}


@router.post("/staff/merchants/{merchant_id}/chats/{chat_id}/messages", status_code=201)
def reply_as_staff(chat_id: str, body: StaffMessageRequest, merchant: Staff, svc: Svc) -> dict:
    return svc.staff_reply(merchant, chat_id, body.text)


@router.post("/staff/merchants/{merchant_id}/escalations/{chat_id}/resolve")
def resolve_escalation(chat_id: str, merchant: Staff, svc: Svc) -> dict:
    return svc.resolve_escalation(merchant, chat_id)


@router.get("/staff/merchants/{merchant_id}/subscriptions")
def list_staff_subscriptions(merchant: Staff, svc: Svc) -> dict:
    subs = svc.store.find("subscriptions", "merchant_id = ?", (merchant.id,))
    return {"items": [svc.subscription_view(sub) for sub in subs]}


@router.post("/staff/merchants/{merchant_id}/subscriptions/{subscription_id}/bill", status_code=201)
async def bill_subscription(subscription_id: str, merchant: Staff, svc: Svc) -> dict:
    conf = await svc.bill_subscription(svc.staff_subscription(merchant, subscription_id))
    return svc.confirmation_view(conf)
