"""HTTP API по docs/api/backend-api.yaml (сервер `/api/v1`). Сборы вскладчину — отдельным модулем позже."""

from __future__ import annotations

from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Header, Query, Request, Response
from pydantic import BaseModel, ConfigDict, Field

from kassir_agent.errors import ApiError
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


@router.get("/payments/{payment_id}")
async def get_payment(payment_id: str, guest: Guest, svc: Svc) -> dict:
    return await svc.get_payment(guest, payment_id)
