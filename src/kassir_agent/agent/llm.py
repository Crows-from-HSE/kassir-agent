"""Клиент OpenAI-совместимого Chat Completions API (GLM от Z.ai и любые другие)."""

from __future__ import annotations

import asyncio
import json
import logging
from dataclasses import dataclass, field
from typing import Any, Protocol

import httpx

log = logging.getLogger(__name__)


class LLMError(Exception):
    pass


@dataclass
class ToolCall:
    id: str
    name: str
    arguments: dict[str, Any]
    raw_arguments: str = ""


@dataclass
class LLMReply:
    content: str
    tool_calls: list[ToolCall] = field(default_factory=list)

    def as_message(self) -> dict[str, Any]:
        msg: dict[str, Any] = {"role": "assistant", "content": self.content or ""}
        if self.tool_calls:
            msg["tool_calls"] = [
                {
                    "id": c.id,
                    "type": "function",
                    "function": {
                        "name": c.name,
                        "arguments": c.raw_arguments or json.dumps(c.arguments, ensure_ascii=False),
                    },
                }
                for c in self.tool_calls
            ]
        return msg


class LLM(Protocol):
    async def chat(self, messages: list[dict], tools: list[dict]) -> LLMReply: ...


class OpenAICompatibleLLM:
    def __init__(
        self,
        base_url: str,
        api_key: str,
        model: str,
        *,
        thinking: bool = False,
        temperature: float = 0.3,
        timeout: float = 60.0,
        http: httpx.AsyncClient | None = None,
    ):
        self._url = base_url.rstrip("/") + "/chat/completions"
        self._headers = {"Authorization": f"Bearer {api_key}"}
        self._model = model
        self._thinking = thinking
        self._temperature = temperature
        self._http = http or httpx.AsyncClient(timeout=timeout)

    async def chat(self, messages: list[dict], tools: list[dict]) -> LLMReply:
        body: dict[str, Any] = {
            "model": self._model,
            "messages": messages,
            "temperature": self._temperature,
            "thinking": {"type": "enabled" if self._thinking else "disabled"},
        }
        if tools:
            body["tools"] = tools
            body["tool_choice"] = "auto"
        data = await self._post(body)
        try:
            message = data["choices"][0]["message"]
        except (KeyError, IndexError, TypeError) as exc:
            raise LLMError(f"Неожиданный ответ модели: {str(data)[:300]}") from exc
        calls = []
        for raw in message.get("tool_calls") or []:
            fn = raw.get("function") or {}
            args_text = fn.get("arguments") or "{}"
            try:
                args = json.loads(args_text) if isinstance(args_text, str) else dict(args_text)
            except json.JSONDecodeError:
                args = {"__invalid_json__": args_text}
            calls.append(
                ToolCall(
                    id=raw.get("id") or f"call_{len(calls)}",
                    name=fn.get("name", ""),
                    arguments=args if isinstance(args, dict) else {},
                    raw_arguments=args_text if isinstance(args_text, str) else "",
                )
            )
        return LLMReply(content=(message.get("content") or "").strip(), tool_calls=calls)

    async def _post(self, body: dict) -> dict:
        last: Exception | None = None
        for attempt in range(2):
            try:
                response = await self._http.post(self._url, json=body, headers=self._headers)
            except httpx.HTTPError as exc:
                last = exc
            else:
                if response.status_code < 400:
                    return response.json()
                last = LLMError(f"HTTP {response.status_code}: {response.text[:300]}")
                if response.status_code not in (408, 409, 429) and response.status_code < 500:
                    break
            if attempt == 0:
                await asyncio.sleep(1.0)
        log.error("LLM request failed: %r", last)
        raise LLMError(repr(last))

    async def aclose(self) -> None:
        await self._http.aclose()
