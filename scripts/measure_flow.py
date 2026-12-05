"""Замер пути «запрос → ссылка на оплату → оплата → чек → возврат» через API бэкенда.

Запуск (бэкенд поднят, PAYMENTS_BACKEND=mcp):
    python scripts/measure_flow.py --runs 3 --cancel

Скрипт пишет агенту по сценарию, подтверждает карточку, открывает ссылку на оплату в браузере
и ждёт, пока вы оплатите тестовой картой 5555 5555 5555 4444. Время каждого шага — по часам
клиента; момент оплаты — `paid_at` из ЮKassa. Итог — таблица по прогонам, медиана и CSV.
"""

from __future__ import annotations

import argparse
import csv
import statistics
import time
import webbrowser
from datetime import datetime
from pathlib import Path

import httpx

DEFAULT_SCRIPT = [
    "Хотим завтра вечером романтический ужин в номере, нас двое",
    "Давайте сет на двоих к 20:00, номер 214, Артём, guest@example.com",
    "Да, всё верно, оформляйте",
]

STEPS = [
    ("card", "запрос → карточка"),
    ("link", "запрос → ссылка на оплату"),
    ("detect", "оплата → агент увидел"),
    ("fd", "оплата → чек с ФД"),
    ("refund", "отмена → возврат"),
    ("refund_fd", "отмена → чек возврата"),
]


def ts(value: str | None) -> float | None:
    if not value:
        return None
    return datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp()


def find_block(messages: list[dict], kind: str) -> dict | None:
    for message in reversed(messages):
        for block in message.get("blocks") or []:
            if block.get("type") == kind:
                return block
    return None


def wait(check, timeout: float, every: float = 1.0):
    deadline = time.time() + timeout
    while time.time() < deadline:
        result = check()
        if result:
            return result
        time.sleep(every)
    return None


def run_once(api: httpx.Client, merchant: str, script: list[str], cancel: bool, pay_timeout: float) -> dict:
    row: dict = {"guest_messages": 0, "guest_clicks": 0}
    token = api.post("/auth/guest").json()["access_token"]
    api.headers["Authorization"] = f"Bearer {token}"
    chat = api.post("/chats", json={"merchant_id": merchant}).json()
    chat_id = chat.get("chat", chat)["id"]

    t0 = time.time()
    card = None
    for text in script:
        response = api.post(f"/chats/{chat_id}/messages", json={"text": text})
        response.raise_for_status()
        row["guest_messages"] += 1
        block = find_block(response.json()["messages"], "confirmation")
        if block:
            card = block["confirmation"]
            break
    if card is None:
        row["error"] = "агент не дошёл до карточки за сценарий"
        return row
    row["card"] = time.time() - t0

    decision = api.post(f"/confirmations/{card['id']}", json={"decision": "approve"}).json()
    row["guest_clicks"] += 1
    row["link"] = time.time() - t0
    order_id = decision["order"]["id"]
    url = (decision.get("payment_link") or {}).get("payment_url")
    if not url:
        row["error"] = "нет ссылки на оплату"
        return row
    print(f"\n  Оплатите картой 5555 5555 5555 4444: {url}")
    webbrowser.open(url)

    def order() -> dict:
        return api.get(f"/orders/{order_id}").json()

    paid = wait(lambda: next((p for p in order()["payments"] if p["status"] == "succeeded"), None), pay_timeout)
    if not paid:
        row["error"] = "оплата не пришла"
        return row
    detected = time.time()
    row["guest_clicks"] += 1  # оплата на странице ЮKassa
    paid_at = ts(paid.get("paid_at")) or detected
    row["detect"] = max(detected - paid_at, 0)

    def fd(kind: str):
        return next(
            (r for r in order().get("receipts", []) if r.get("type") == kind and r.get("fiscal_document_number")), None
        )

    if wait(lambda: fd("payment"), 120):
        row["fd"] = time.time() - paid_at

    if cancel:
        t_cancel = time.time()
        conf = api.post(f"/orders/{order_id}/cancel", json={"reason": "Планы изменились"}).json()
        api.post(f"/confirmations/{conf['id']}", json={"decision": "approve"})
        row["guest_clicks"] += 2
        if wait(lambda: order().get("refunds"), 60, 0.5):
            row["refund"] = time.time() - t_cancel
        if wait(lambda: fd("refund"), 120):
            row["refund_fd"] = time.time() - t_cancel
    return row


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--base", default="http://127.0.0.1:8000/api/v1")
    parser.add_argument("--merchant", default="park-hotel")
    parser.add_argument("--runs", type=int, default=3)
    parser.add_argument("--cancel", action="store_true", help="после оплаты отменить заказ и замерить возврат")
    parser.add_argument("--pay-timeout", type=float, default=600)
    parser.add_argument("--csv", default="data/measurements.csv")
    args = parser.parse_args()

    rows = []
    for n in range(1, args.runs + 1):
        print(f"Прогон {n}/{args.runs}…")
        # trust_env=False: локальный бэкенд не через системный прокси
        with httpx.Client(base_url=args.base, timeout=180, trust_env=False) as api:
            row = run_once(api, args.merchant, DEFAULT_SCRIPT, args.cancel, args.pay_timeout)
        rows.append(row)
        done = ", ".join(f"{label}: {row[key]:.1f} с" for key, label in STEPS if key in row)
        print("  " + (row.get("error") or done))

    print("\nМедиана по успешным прогонам:")
    for key, label in STEPS:
        values = [r[key] for r in rows if key in r]
        if values:
            print(f"  {label:<26} {statistics.median(values):6.1f} с  (n={len(values)})")
    ok = [r for r in rows if "error" not in r]
    if ok:
        print(f"  сообщений гостя            {statistics.median(r['guest_messages'] for r in ok):6.0f}")
        print(f"  нажатий гостя              {statistics.median(r['guest_clicks'] for r in ok):6.0f}")

    path = Path(args.csv)
    path.parent.mkdir(parents=True, exist_ok=True)
    fields = ["guest_messages", "guest_clicks", *(k for k, _ in STEPS), "error"]
    with path.open("w", newline="", encoding="utf-8") as fh:
        writer = csv.DictWriter(fh, fieldnames=fields)
        writer.writeheader()
        writer.writerows(rows)
    print(f"\nCSV: {path.resolve()}")


if __name__ == "__main__":
    main()
