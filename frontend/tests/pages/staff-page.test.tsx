import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router";
import { clearStaffToken, writeStaffToken } from "@/entities/staff";
import { StaffPage } from "@/pages/staff";
import { createQueryClient } from "@/shared/api";

/**
 * Кабинет продавца: вход по токену сотрудника, эскалации, журнал операций,
 * абонементы. Сеть не мокается по путям-заглушкам, а считается: тест проверяет
 * реальные заголовки, тела запросов и порядок действий.
 */
const ROOT = resolve(import.meta.dir, "../..");
const SRC = join(ROOT, "src");

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

interface Call {
  method: string;
  path: string;
  url: URL;
  headers: Headers;
  body: unknown;
}

const ESCALATION = {
  chat_id: "cht_1",
  merchant_id: "park-hotel",
  status: "open" as const,
  reason: "Гость просит человека: поздний заезд",
  source: "guest" as const,
  created_at: "2026-12-05T17:00:00+03:00",
  guest: { id: "gst_1", name: "Иван", phone: "+79990000000" },
};

const CHAT = {
  chat: {
    id: "cht_1",
    merchant: { id: "park-hotel", name: "Парк-отель" },
    status: "active" as const,
    created_at: "2026-12-05T17:00:00+03:00",
    last_message_at: "2026-12-05T17:05:00+03:00",
  },
  messages: [
    {
      id: "msg_1",
      chat_id: "cht_1",
      role: "guest" as const,
      created_at: "2026-12-05T17:00:00+03:00",
      text: "Можно заехать в 23:00?",
      blocks: [],
    },
  ],
};

const OPERATIONS = {
  items: [
    {
      created_at: "2026-12-05T17:02:00+03:00",
      tool: "create_invoice",
      status: "ok" as const,
      duration_ms: 120,
      args: { amount: "3200.00" },
    },
  ],
};

const SUBSCRIPTIONS = {
  items: [
    {
      id: "sub_1",
      merchant: { id: "park-hotel", name: "Парк-отель" },
      title: "Абонемент: спа раз в месяц",
      status: "active" as const,
      amount: { value: "4900.00", currency: "RUB" },
      period_days: 30,
      next_charge_at: "2026-12-12T12:00:00+03:00",
      created_at: "2026-11-12T12:00:00+03:00",
    },
  ],
};

/**
 * Один стабильный `fetch` на весь файл: клиент внутри страницы захватывает
 * `globalThis.fetch` в момент создания, поэтому подменять его на каждый тест
 * нельзя — иначе следующий тест получит «старый» fetch и упадёт по сети.
 */
const requests: Call[] = [];
let handler: (call: Call) => Response | Promise<Response> = () => json({});

const dispatcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const request = input instanceof Request ? input : null;
  const rawUrl = request ? request.url : typeof input === "string" ? input : String(input);
  const url = new URL(rawUrl, "http://api.test");
  const method = (request?.method ?? init?.method ?? "GET").toUpperCase();
  const headers = request ? new Headers(request.headers) : new Headers(init?.headers);

  let body: unknown = null;
  if (request && method !== "GET") {
    const text = await request.clone().text();
    body = text ? JSON.parse(text) : null;
  }

  const call: Call = { method, path: url.pathname, url, headers, body };
  requests.push(call);
  return handler(call);
}) as unknown as typeof fetch;

const stubFetch = (next: (call: Call) => Response | Promise<Response>): Call[] => {
  requests.length = 0;
  handler = next;
  return requests;
};

/**
 * `globalThis.fetch` общий на весь процесс `bun test`, и соседние файлы
 * восстанавливают его в своих `afterEach`. Поэтому переустанавливаем свой
 * диспетчер перед каждым тестом, а не один раз при импорте.
 */
const installFetch = (): void => {
  globalThis.fetch = dispatcher as unknown as typeof fetch;
};

const renderStaff = (initialEntry = "/staff/park-hotel") =>
  render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <Routes>
          <Route path="/staff/:merchantId" element={<StaffPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );

const originalCreateObjectURL = Object.getOwnPropertyDescriptor(URL, "createObjectURL");
const originalRevokeObjectURL = Object.getOwnPropertyDescriptor(URL, "revokeObjectURL");

/**
 * happy-dom кликает по `<a download>` как по навигации и уводит `window.location`
 * на `blob:…`, после чего относительные URL запросов перестают резолвиться.
 * Возвращаем адрес вкладки и перехватываем клик.
 */
const HAPPY_URL = "http://localhost:5173/";
/** Что страница отдала в `URL.createObjectURL` — проверяем содержимое выгрузки. */
let createdBlob: Blob | null = null;

beforeEach(() => {
  installFetch();
  clearStaffToken();
  (window as unknown as { happyDOM?: { setURL?: (url: string) => void } }).happyDOM?.setURL?.(
    HAPPY_URL,
  );
  createdBlob = null;
  Object.defineProperty(URL, "createObjectURL", {
    value: (blob: Blob) => {
      createdBlob = blob;
      return "blob:mock";
    },
    configurable: true,
  });
  Object.defineProperty(URL, "revokeObjectURL", { value: () => undefined, configurable: true });
});

afterEach(() => {
  cleanup();
  requests.length = 0;
  sessionStorage.clear();
  if (originalCreateObjectURL)
    Object.defineProperty(URL, "createObjectURL", originalCreateObjectURL);
  if (originalRevokeObjectURL)
    Object.defineProperty(URL, "revokeObjectURL", originalRevokeObjectURL);
});

describe("StaffPage: доступ", () => {
  test("без токена показывает форму входа и не ходит в сеть", () => {
    const calls = stubFetch(() => json({ items: [] }));

    renderStaff();

    expect(screen.getByLabelText("Токен сотрудника")).toBeTruthy();
    expect(calls).toEqual([]);
  });

  test("неверный токен: 401 показывается, токен уходит в Authorization", async () => {
    const calls = stubFetch(() => json({ code: "unauthorized", message: "Токен не принят" }, 401));

    renderStaff();
    fireEvent.change(screen.getByLabelText("Токен сотрудника"), {
      target: { value: "wrong-token" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Войти" }));

    expect(await screen.findByText("Токен не принят")).toBeTruthy();
    expect(calls[0]?.headers.get("Authorization")).toBe("Bearer wrong-token");
    expect(calls[0]?.path).toBe("/api/staff/merchants/park-hotel/escalations");
  });

  test("ставить noindex на время экрана", async () => {
    writeStaffToken("staff-token");
    stubFetch(({ path }) =>
      path.endsWith("/escalations") ? json({ items: [] }) : json({ items: [] }),
    );

    const view = renderStaff();

    await waitFor(() => {
      expect(document.head.querySelector('meta[name="robots"]')?.getAttribute("content")).toBe(
        "noindex,nofollow",
      );
    });

    // Ушли со страницы — тег обязан исчезнуть, иначе `noindex` повиснет на SPA.
    view.unmount();
    await waitFor(() => {
      expect(document.head.querySelector('meta[name="robots"]')).toBeNull();
    });
  });
});

describe("StaffPage: эскалации", () => {
  test("список → переписка → ответ гостю → закрытие эскалации", async () => {
    writeStaffToken("staff-token");
    const calls = stubFetch(({ method, path, body }) => {
      if (method === "GET" && path.endsWith("/escalations")) return json({ items: [ESCALATION] });
      if (method === "GET" && path.endsWith("/chats/cht_1")) return json(CHAT);
      if (method === "POST" && path.endsWith("/chats/cht_1/messages")) {
        return json(
          {
            ...CHAT.messages[0],
            id: "msg_2",
            role: "agent",
            author: "staff",
            text: (body as { text: string }).text,
          },
          201,
        );
      }
      if (method === "POST" && path.endsWith("/escalations/cht_1/resolve")) {
        return json({
          ...ESCALATION,
          status: "resolved",
          resolved_at: "2026-12-05T17:10:00+03:00",
        });
      }
      return json({ code: "not_found", message: "Нет" }, 404);
    });

    renderStaff();

    expect(await screen.findByText("Иван")).toBeTruthy();
    expect(screen.getByText("Гость просит человека: поздний заезд")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Иван/ }));

    expect(await screen.findByText("Можно заехать в 23:00?")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Ответ гостю"), {
      target: { value: "Да, заезд после 23:00 возможен" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Отправить" }));

    expect(await screen.findByText("Ответ отправлен гостю.")).toBeTruthy();
    const reply = calls.find((call) => call.method === "POST" && call.path.endsWith("/messages"));
    expect(reply?.body).toEqual({ text: "Да, заезд после 23:00 возможен" });

    fireEvent.click(screen.getByRole("button", { name: "Закрыть эскалацию" }));

    expect(await screen.findByText("Эскалация закрыта.")).toBeTruthy();
    expect(calls.some((call) => call.path.endsWith("/escalations/cht_1/resolve"))).toBe(true);
  });

  test("повторный клик по «Закрыть эскалацию» не шлёт второй POST", async () => {
    writeStaffToken("staff-token");
    let resolveCalls = 0;
    stubFetch(({ method, path }) => {
      if (method === "GET" && path.endsWith("/escalations")) return json({ items: [ESCALATION] });
      if (method === "GET" && path.endsWith("/chats/cht_1")) return json(CHAT);
      if (method === "POST" && path.endsWith("/resolve")) {
        resolveCalls += 1;
        return json({
          ...ESCALATION,
          status: "resolved",
          resolved_at: "2026-12-05T17:10:00+03:00",
        });
      }
      return json({ items: [] });
    });

    renderStaff();
    fireEvent.click(await screen.findByRole("button", { name: /Иван/ }));
    await screen.findByText("Можно заехать в 23:00?");

    const close = screen.getByRole("button", { name: "Закрыть эскалацию" });
    fireEvent.click(close);
    fireEvent.click(close);

    await waitFor(() => expect(resolveCalls).toBe(1));
    expect(resolveCalls).toBe(1);
  });
});

/** Бэкенд отдаёт CSV с CRLF и без BOM — см. `staff-page.tsx` (добавляем BOM сами). */
const CSV_TEXT = "created_at,tool\r\n2026-12-05T17:02:00+03:00,create_invoice\r\n";

describe("StaffPage: журнал операций", () => {
  test("таблица вызовов и выгрузка CSV с format=csv", async () => {
    writeStaffToken("staff-token");
    const calls = stubFetch(({ method, path, url }) => {
      if (method === "GET" && path.endsWith("/operations")) {
        if (url.searchParams.get("format") === "csv") {
          return new Response(CSV_TEXT, {
            status: 200,
            headers: { "content-type": "text/csv; charset=utf-8" },
          });
        }
        return json(OPERATIONS);
      }
      return json({ items: [], messages: [] });
    });

    renderStaff();
    await screen.findByRole("button", { name: "Журнал операций" });
    fireEvent.click(screen.getByRole("button", { name: "Журнал операций" }));

    expect(await screen.findByText("create_invoice")).toBeTruthy();

    const downloaded: string[] = [];
    const originalClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function capture(this: HTMLAnchorElement) {
      downloaded.push(this.getAttribute("href") ?? "");
    };

    try {
      fireEvent.click(screen.getByRole("button", { name: "Выгрузить CSV" }));
      expect(await screen.findByText("CSV выгружен.")).toBeTruthy();
    } finally {
      HTMLAnchorElement.prototype.click = originalClick;
    }

    expect(downloaded).toEqual(["blob:mock"]);

    // Файл для Excel: BOM + ровно то, что отдал бэкенд (с CRLF), без пересборки на клиенте.
    const blob = createdBlob as Blob | null;
    expect(blob).toBeTruthy();
    const text = await blob?.text();
    expect(text?.startsWith("\uFEFF")).toBe(true);
    expect(text?.slice(1)).toBe(CSV_TEXT);
    expect(blob?.type).toBe("text/csv;charset=utf-8");
    const csv = calls.find((call) => call.url.searchParams.get("format") === "csv");
    expect(csv).toBeTruthy();
    expect(csv?.path).toBe("/api/staff/merchants/park-hotel/operations");
  });
});

describe("StaffPage: абонементы", () => {
  test("«Предложить продление» выставляет счёт через bill", async () => {
    writeStaffToken("staff-token");
    const calls = stubFetch(({ method, path }) => {
      console.error("STUB", method, path);
      if (method === "GET" && path.endsWith("/subscriptions")) return json(SUBSCRIPTIONS);
      if (method === "POST" && path.endsWith("/subscriptions/sub_1/bill")) {
        return json(
          {
            id: "cnf_bill",
            status: "pending",
            action: "recurring_charge",
            title: "Продление: спа раз в месяц",
            merchant: { id: "park-hotel", name: "Парк-отель" },
            total: { value: "4900.00", currency: "RUB" },
            expires_at: "2026-12-05T18:00:00+03:00",
          },
          201,
        );
      }
      return json({ items: [], messages: [] });
    });

    renderStaff();
    await screen.findByRole("button", { name: "Абонементы" });
    fireEvent.click(screen.getByRole("button", { name: "Абонементы" }));

    expect(await screen.findByText("Абонемент: спа раз в месяц")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Предложить продление" }));

    expect(
      await screen.findByText("Продление выставлено: гость увидит карточку подтверждения в чате."),
    ).toBeTruthy();
    expect(calls.some((call) => call.path.endsWith("/subscriptions/sub_1/bill"))).toBe(true);
  });
});

describe("StaffPage: инвариант приватности", () => {
  test("с публичных экранов нет ни одной ссылки на /staff", () => {
    const PUBLIC_DIRS = ["pages", "widgets", "features"].map((dir) => join(SRC, dir));
    const problems: string[] = [];

    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) {
          // Всё, что относится к кабинету (`pages/staff`, `features/staff-login`),
          // публичным экраном не является — проверяем только остальное.
          if (entry.name.startsWith("staff")) continue;
          walk(path);
          continue;
        }
        if (!/\.(ts|tsx)$/.test(entry.name)) continue;
        const source = readFileSync(path, "utf8");
        if (/\/staff\/|routes\.staff/.test(source)) {
          problems.push(relative(ROOT, path).split("\\").join("/"));
        }
      }
    };

    PUBLIC_DIRS.forEach(walk);
    expect(problems).toEqual([]);
  });
});
