"""Хранилище на SQLite: документы в JSON плюс несколько индексируемых колонок.

Операции короткие и локальные, поэтому синхронный sqlite3 под одной блокировкой.
"""

from __future__ import annotations

import json
import sqlite3
import threading
from pathlib import Path
from typing import Any

SCHEMA = """
CREATE TABLE IF NOT EXISTS guests (id TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS tokens (token TEXT PRIMARY KEY, guest_id TEXT NOT NULL, expires_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS chats (
    id TEXT PRIMARY KEY, guest_id TEXT NOT NULL, merchant_id TEXT NOT NULL,
    last_message_at TEXT NOT NULL, data TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS chats_guest ON chats (guest_id, merchant_id);
CREATE TABLE IF NOT EXISTS messages (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, chat_id TEXT NOT NULL, data TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS messages_chat ON messages (chat_id, seq);
CREATE TABLE IF NOT EXISTS options (id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS confirmations (
    id TEXT PRIMARY KEY, guest_id TEXT NOT NULL, status TEXT NOT NULL, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS orders (
    id TEXT PRIMARY KEY, guest_id TEXT NOT NULL, merchant_id TEXT NOT NULL, status TEXT NOT NULL,
    created_at TEXT NOT NULL, data TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS orders_guest ON orders (guest_id, created_at);
CREATE TABLE IF NOT EXISTS payments (
    id TEXT PRIMARY KEY, order_id TEXT NOT NULL, status TEXT NOT NULL, data TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS payments_status ON payments (status);
CREATE TABLE IF NOT EXISTS refunds (id TEXT PRIMARY KEY, order_id TEXT NOT NULL, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS subscriptions (
    id TEXT PRIMARY KEY, guest_id TEXT NOT NULL, merchant_id TEXT NOT NULL, status TEXT NOT NULL, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS splits (
    id TEXT PRIMARY KEY, guest_id TEXT NOT NULL, status TEXT NOT NULL, public_token TEXT, data TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS splits_token ON splits (public_token);
CREATE TABLE IF NOT EXISTS channel_users (id TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS counters (name TEXT PRIMARY KEY, value INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS operations (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, created_at TEXT NOT NULL, merchant_id TEXT NOT NULL,
    tool TEXT NOT NULL, args TEXT NOT NULL, result TEXT, error TEXT, duration_ms INTEGER NOT NULL);
"""

# Колонки, которые дублируют поля документа ради выборок.
_INDEXED = {
    "guests": (),
    "channel_users": (),
    "chats": ("guest_id", "merchant_id", "last_message_at"),
    "messages": ("chat_id",),
    "options": ("chat_id",),
    "confirmations": ("guest_id", "status"),
    "orders": ("guest_id", "merchant_id", "status", "created_at"),
    "payments": ("order_id", "status"),
    "refunds": ("order_id",),
    "subscriptions": ("guest_id", "merchant_id", "status"),
    "splits": ("guest_id", "status", "public_token"),
}


def _dumps(data: Any) -> str:
    return json.dumps(data, ensure_ascii=False, separators=(",", ":"))


class Store:
    def __init__(self, path: Path | str):
        if str(path) != ":memory:":
            Path(path).parent.mkdir(parents=True, exist_ok=True)
        self._db = sqlite3.connect(str(path), check_same_thread=False, isolation_level=None)
        self._db.execute("PRAGMA journal_mode=WAL")
        self._db.executescript(SCHEMA)
        self._lock = threading.RLock()

    def close(self) -> None:
        self._db.close()

    # --- документы ---

    def get(self, table: str, doc_id: str) -> dict | None:
        with self._lock:
            row = self._db.execute(f"SELECT data FROM {table} WHERE id = ?", (doc_id,)).fetchone()
        return json.loads(row[0]) if row else None

    def put(self, table: str, doc: dict) -> dict:
        cols = ("id", *_INDEXED[table], "data")
        values = [doc["id"], *(doc[c] for c in _INDEXED[table]), _dumps(doc)]
        updates = ", ".join(f"{c} = excluded.{c}" for c in cols[1:])
        sql = (
            f"INSERT INTO {table} ({', '.join(cols)}) VALUES ({', '.join('?' * len(cols))}) "
            f"ON CONFLICT(id) DO UPDATE SET {updates}"
        )
        with self._lock:
            self._db.execute(sql, values)
        return doc

    def find(
        self, table: str, where: str = "1=1", params: tuple = (), order: str = "", limit: int | None = None
    ) -> list[dict]:
        sql = f"SELECT data FROM {table} WHERE {where}"
        if order:
            sql += f" ORDER BY {order}"
        if limit:
            sql += f" LIMIT {int(limit)}"
        with self._lock:
            rows = self._db.execute(sql, params).fetchall()
        return [json.loads(r[0]) for r in rows]

    def delete_where(self, table: str, where: str, params: tuple) -> None:
        with self._lock:
            self._db.execute(f"DELETE FROM {table} WHERE {where}", params)

    def compare_and_set(self, table: str, doc_id: str, field: str, expected: str, new: str) -> dict | None:
        """Атомарно меняет статус, только если он равен `expected`. Основа одноразовых подтверждений."""
        with self._lock:
            row = self._db.execute(f"SELECT data FROM {table} WHERE id = ?", (doc_id,)).fetchone()
            if not row:
                return None
            doc = json.loads(row[0])
            if doc.get(field) != expected:
                return None
            doc[field] = new
            self.put(table, doc)
            return doc

    # --- служебное ---

    def next_counter(self, name: str, start: int = 1000) -> int:
        with self._lock:
            self._db.execute(
                "INSERT INTO counters (name, value) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET value = value + 1",
                (name, start),
            )
            return self._db.execute("SELECT value FROM counters WHERE name = ?", (name,)).fetchone()[0]

    def add_token(self, token: str, guest_id: str, expires_at: str) -> None:
        with self._lock:
            self._db.execute(
                "INSERT INTO tokens (token, guest_id, expires_at) VALUES (?, ?, ?)", (token, guest_id, expires_at)
            )

    def token_guest(self, token: str) -> tuple[str, str] | None:
        with self._lock:
            row = self._db.execute("SELECT guest_id, expires_at FROM tokens WHERE token = ?", (token,)).fetchone()
        return (row[0], row[1]) if row else None

    def add_message(self, message: dict) -> dict:
        with self._lock:
            self._db.execute(
                "INSERT INTO messages (id, chat_id, data) VALUES (?, ?, ?)",
                (message["id"], message["chat_id"], _dumps(message)),
            )
        return message

    def update_message(self, message: dict) -> None:
        with self._lock:
            self._db.execute("UPDATE messages SET data = ? WHERE id = ?", (_dumps(message), message["id"]))

    def messages(self, chat_id: str, after: str | None = None, limit: int = 50) -> tuple[list[dict], bool]:
        with self._lock:
            after_seq = 0
            if after:
                row = self._db.execute("SELECT seq FROM messages WHERE id = ?", (after,)).fetchone()
                after_seq = row[0] if row else 0
            rows = self._db.execute(
                "SELECT data FROM messages WHERE chat_id = ? AND seq > ? ORDER BY seq LIMIT ?",
                (chat_id, after_seq, limit + 1),
            ).fetchall()
        items = [json.loads(r[0]) for r in rows]
        return items[:limit], len(items) > limit

    def last_messages(self, chat_id: str, limit: int = 50) -> list[dict]:
        with self._lock:
            rows = self._db.execute(
                "SELECT data FROM messages WHERE chat_id = ? ORDER BY seq DESC LIMIT ?", (chat_id, limit)
            ).fetchall()
        return [json.loads(r[0]) for r in reversed(rows)]

    def clear_messages(self, chat_id: str) -> None:
        with self._lock:
            self._db.execute("DELETE FROM messages WHERE chat_id = ?", (chat_id,))
            self._db.execute("DELETE FROM options WHERE chat_id = ?", (chat_id,))

    def log_operation(
        self,
        created_at: str,
        merchant_id: str,
        tool: str,
        args: dict,
        result: dict | None,
        error: str | None,
        duration_ms: int,
    ) -> None:
        with self._lock:
            self._db.execute(
                "INSERT INTO operations (created_at, merchant_id, tool, args, result, error, duration_ms) "
                "VALUES (?, ?, ?, ?, ?, ?, ?)",
                (
                    created_at,
                    merchant_id,
                    tool,
                    _dumps(args),
                    _dumps(result) if result is not None else None,
                    error,
                    duration_ms,
                ),
            )

    def operations(self, merchant_id: str | None = None, limit: int = 100, since: str | None = None) -> list[dict]:
        sql = "SELECT created_at, merchant_id, tool, args, result, error, duration_ms FROM operations WHERE 1=1"
        params: list = []
        if merchant_id:
            sql += " AND merchant_id = ?"
            params.append(merchant_id)
        if since:
            sql += " AND created_at >= ?"
            params.append(since)
        sql += " ORDER BY seq DESC LIMIT ?"
        with self._lock:
            rows = self._db.execute(sql, (*params, limit)).fetchall()
        return [
            {
                "created_at": r[0],
                "merchant_id": r[1],
                "tool": r[2],
                "args": json.loads(r[3]),
                "result": json.loads(r[4]) if r[4] else None,
                "error": r[5],
                "duration_ms": r[6],
            }
            for r in rows
        ]
