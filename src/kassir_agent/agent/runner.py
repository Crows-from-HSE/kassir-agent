"""Цикл агента: модель → инструменты → модель, пока не будет ответа гостю."""

from __future__ import annotations

import json
import logging
import time

from kassir_agent.agent.llm import LLM, LLMError
from kassir_agent.agent.prompt import system_prompt
from kassir_agent.agent.tools import TOOLS, ToolExecutor, Turn
from kassir_agent.catalog import CatalogError
from kassir_agent.ids import now
from kassir_agent.merchants import MerchantConfig
from kassir_agent.service import Concierge

log = logging.getLogger(__name__)

MAX_STEPS = 8
HISTORY_LIMIT = 40
PROFILE_TTL = 600.0


def trim_history(history: list[dict], limit: int = HISTORY_LIMIT) -> list[dict]:
    """Последние сообщения, начиная с реплики пользователя, чтобы не оборвать пару вызов-ответ инструмента."""
    if len(history) <= limit:
        return history
    tail = history[-limit:]
    for index, message in enumerate(tail):
        if message.get("role") == "user":
            return tail[index:]
    return tail[-1:]


class AgentRunner:
    def __init__(self, concierge: Concierge, llm: LLM, max_steps: int = MAX_STEPS):
        self.c = concierge
        self.llm = llm
        self.max_steps = max_steps
        self.tools = ToolExecutor(concierge)
        self._profiles: dict[str, tuple[float, dict | None]] = {}

    async def _profile(self, merchant: MerchantConfig) -> dict | None:
        cached = self._profiles.get(merchant.id)
        if cached and time.monotonic() - cached[0] < PROFILE_TTL:
            return cached[1]
        try:
            profile = await self.c.catalogs.for_merchant(merchant).profile()
        except CatalogError as exc:
            log.warning("profile %s: %s", merchant.id, exc)
            profile = cached[1] if cached else None
        self._profiles[merchant.id] = (time.monotonic(), profile)
        return profile

    async def respond(self, chat: dict, guest: dict, merchant: MerchantConfig, text: str) -> list[dict]:
        stored = self.c.store.get("chats", chat["id"]) or chat
        history = list(stored.get("llm_history") or [])
        start_len = len(history)
        history.append({"role": "user", "content": text})
        turn = Turn(chat=stored, guest=guest, merchant=merchant, catalog=self.c.catalogs.for_merchant(merchant))
        system = {
            "role": "system",
            "content": system_prompt(merchant, await self._profile(merchant), guest, stored.get("page_url"), now()),
        }
        answer = ""
        try:
            for _ in range(self.max_steps):
                reply = await self.llm.chat([system, *trim_history(history)], TOOLS)
                history.append(reply.as_message())
                if not reply.tool_calls:
                    answer = reply.content
                    break
                for call in reply.tool_calls:
                    result = await self.tools.run(call.name, call.arguments, turn)
                    log.info(
                        "tool %s(%s) -> %s",
                        call.name,
                        json.dumps(call.arguments, ensure_ascii=False)[:300],
                        json.dumps(result, ensure_ascii=False)[:300],
                    )
                    history.append(
                        {"role": "tool", "tool_call_id": call.id, "content": json.dumps(result, ensure_ascii=False)}
                    )
            else:
                answer = "Мне нужно чуть больше времени. Уточните, пожалуйста, что для вас главное?"
        except LLMError as exc:
            log.error("LLM failed in chat %s: %s", chat["id"], exc)
            answer = "Извините, я сейчас не могу ответить. Попробуйте ещё раз через минуту."
            history = history[: start_len + 1]

        if not answer:
            answer = "Вот что нашёл:" if turn.blocks else "Готово."
        message = self.c.add_message(stored, "agent", answer, turn.blocks)

        fresh = self.c.store.get("chats", chat["id"]) or stored
        appended_meanwhile = (fresh.get("llm_history") or [])[start_len:]
        fresh["llm_history"] = trim_history(history + appended_meanwhile, HISTORY_LIMIT * 2)
        self.c.store.put("chats", fresh)
        chat.update(fresh)
        return [message]
