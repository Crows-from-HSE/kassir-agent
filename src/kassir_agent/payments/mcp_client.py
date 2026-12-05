"""Минимальный MCP-клиент по транспорту Streamable HTTP (JSON-RPC 2.0 поверх POST).

Свой, а не SDK: нам нужны только initialize, tools/list и tools/call, а так проще
контролировать таймауты, повторы и журнал операций.
"""

from __future__ import annotations

import asyncio
import contextlib
import itertools
import json
import logging
from typing import Any

import httpx

log = logging.getLogger(__name__)

PROTOCOL_VERSION = "2025-06-18"
CLIENT_INFO = {"name": "kassir-agent", "version": "0.1.0"}


class McpError(Exception):
    """Ошибка транспорта или протокола: до сервера не достучались или он ответил не по протоколу."""


class McpToolError(Exception):
    """Инструмент выполнился с ошибкой (isError: true) — например, ЮKassa отклонила параметры."""

    def __init__(self, tool: str, message: str):
        super().__init__(f"{tool}: {message}")
        self.tool = tool
        self.message = message


def _parse_sse(text: str) -> list[dict]:
    messages, data_lines = [], []
    for line in text.splitlines() + [""]:
        if line.startswith("data:"):
            data_lines.append(line[5:].lstrip())
        elif line == "" and data_lines:
            try:
                messages.append(json.loads("\n".join(data_lines)))
            except json.JSONDecodeError:
                log.debug("skip non-json SSE event")
            data_lines = []
    return messages


class McpClient:
    def __init__(self, url: str, token: str, *, timeout: float = 30.0, http: httpx.AsyncClient | None = None):
        if not token:
            raise McpError("Не задан токен MCP ЮKassa для продавца")
        self._url = url
        self._token = token
        self._http = http or httpx.AsyncClient(timeout=timeout)
        self._ids = itertools.count(1)
        self._session_id: str | None = None
        self._initialized = False
        self._lock = asyncio.Lock()
        self._tools: dict[str, dict] | None = None

    def _headers(self) -> dict[str, str]:
        headers = {
            "Authorization": f"Bearer {self._token}",
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
        }
        if self._initialized:
            headers["MCP-Protocol-Version"] = PROTOCOL_VERSION
        if self._session_id:
            headers["Mcp-Session-Id"] = self._session_id
        return headers

    async def _post(self, payload: dict) -> httpx.Response:
        try:
            return await self._http.post(self._url, json=payload, headers=self._headers())
        except httpx.HTTPError as exc:
            raise McpError(f"MCP ЮKassa недоступен: {exc.__class__.__name__}") from exc

    async def _rpc(self, method: str, params: dict | None = None) -> dict:
        request_id = next(self._ids)
        payload = {"jsonrpc": "2.0", "id": request_id, "method": method}
        if params is not None:
            payload["params"] = params
        response = await self._post(payload)
        if response.status_code in (401, 403):
            raise McpError("MCP ЮKassa отклонил токен (401/403)")
        if response.status_code == 404 and self._session_id:
            raise _SessionExpired()
        if response.status_code >= 400:
            raise McpError(f"MCP ЮKassa ответил HTTP {response.status_code}: {response.text[:200]}")
        if sid := response.headers.get("mcp-session-id"):
            self._session_id = sid
        ctype = response.headers.get("content-type", "")
        messages = _parse_sse(response.text) if "text/event-stream" in ctype else [response.json()]
        for message in messages:
            if isinstance(message, dict) and message.get("id") == request_id:
                if "error" in message:
                    err = message["error"]
                    raise McpError(f"{method}: {err.get('message')} ({err.get('code')})")
                return message.get("result") or {}
        raise McpError(f"{method}: в ответе нет результата")

    async def _ensure_initialized(self) -> None:
        if self._initialized:
            return
        self._session_id = None
        await self._rpc(
            "initialize",
            {
                "protocolVersion": PROTOCOL_VERSION,
                "capabilities": {},
                "clientInfo": CLIENT_INFO,
            },
        )
        self._initialized = True
        response = await self._post({"jsonrpc": "2.0", "method": "notifications/initialized"})
        if response.status_code >= 400:
            log.warning("notifications/initialized -> HTTP %s", response.status_code)

    async def _call(self, method: str, params: dict | None = None) -> dict:
        async with self._lock:
            for attempt in range(2):
                await self._ensure_initialized()
                try:
                    return await self._rpc(method, params)
                except _SessionExpired:
                    self._initialized = False
                    if attempt:
                        raise McpError("MCP-сессия истекла повторно") from None
            raise McpError("unreachable")

    async def list_tools(self) -> dict[str, dict]:
        if self._tools is None:
            tools: dict[str, dict] = {}
            cursor = None
            while True:
                result = await self._call("tools/list", {"cursor": cursor} if cursor else {})
                for tool in result.get("tools", []):
                    tools[tool["name"]] = tool
                cursor = result.get("nextCursor")
                if not cursor:
                    break
            self._tools = tools
        return self._tools

    async def call_tool(self, name: str, arguments: dict[str, Any]) -> Any:
        result = await self._call("tools/call", {"name": name, "arguments": arguments})
        if result.get("structuredContent") is not None and not result.get("isError"):
            return result["structuredContent"]
        texts = [c.get("text", "") for c in result.get("content", []) if c.get("type") == "text"]
        text = "\n".join(texts).strip()
        if result.get("isError"):
            raise McpToolError(name, text or "ошибка без описания")
        try:
            return json.loads(text)
        except json.JSONDecodeError:
            return {"text": text}

    async def aclose(self) -> None:
        if self._session_id:
            with contextlib.suppress(httpx.HTTPError):
                await self._http.delete(self._url, headers=self._headers())


class _SessionExpired(Exception):
    pass
