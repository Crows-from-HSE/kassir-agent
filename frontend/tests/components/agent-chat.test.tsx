import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Message } from "@/entities/chat";
import { ApiProvider, createApi, createQueryClient } from "@/shared/api";
import { ErrorBoundary } from "@/shared/ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { AgentChat, type AgentChatProps } from "@/widgets/agent-chat";

afterEach(cleanup);

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const FULL_BLOCKS_MESSAGES: Message[] = [
  {
    id: "msg_1",
    chat_id: "cht_1",
    role: "agent",
    created_at: "2026-12-05T17:00:00+03:00",
    text: "Здравствуйте! Выберите **услугу** или вариант:",
    blocks: [
      {
        type: "options",
        options: [
          {
            id: "opt_dinner",
            label: "Ужин в номер",
            price: { value: "3200.00", currency: "RUB" },
          },
        ],
      },
      {
        type: "products",
        products: [
          {
            product_id: "spa-60",
            title: "Спа-ритуал 60 мин",
            subtitle: "Расслабляющий уход",
            price: { value: "4500.00", currency: "RUB" },
            option_id: "opt_spa",
          },
        ],
      },
      {
        type: "confirmation",
        confirmation: {
          id: "cnf_1",
          status: "pending",
          action: "create_payment",
          title: "Ужин в номер 214",
          merchant: { id: "park-hotel", name: "Парк-отель" },
          total: { value: "3200.00", currency: "RUB" },
          expires_at: "2026-12-05T17:15:00+03:00",
        },
      },
      {
        type: "payment_link",
        payment_link: {
          payment_id: "pay_1",
          payment_url: "https://yookassa.ru/checkout/pay_1",
          amount: { value: "3200.00", currency: "RUB" },
          expires_at: "2026-12-05T17:30:00+03:00",
        },
      },
      {
        type: "payment_status",
        payment_id: "pay_1",
        status: "succeeded",
        amount: { value: "3200.00", currency: "RUB" },
      },
      {
        type: "order",
        order: {
          id: "ord_1",
          number: "PH-101",
          merchant: { id: "park-hotel", name: "Парк-отель" },
          status: "paid",
          title: "Ужин в номер 214",
          total: { value: "3200.00", currency: "RUB" },
          created_at: "2026-12-05T17:00:00+03:00",
        },
      },
      {
        type: "split",
        split: {
          id: "spl_1",
          status: "collecting",
          title: "Беседка на 6 человек",
          public_url: "https://demo.example.com/s/tok_1",
          total: { value: "6000.00", currency: "RUB" },
          collected: { value: "3000.00", currency: "RUB" },
          shares_total: 6,
          shares_paid: 3,
          deadline: "2026-12-06T12:00:00+03:00",
        },
      },
    ],
  },
  {
    id: "msg_2",
    chat_id: "cht_1",
    role: "agent",
    author: "staff",
    created_at: "2026-12-05T17:01:00+03:00",
    text: "Администратор подключился к диалогу.",
    blocks: [],
  },
];

describe("AgentChat", () => {
  test("рендерит все 7 типов блоков, бейдж сотрудника и отправляет подтверждение/эскалацию", async () => {
    const calls: string[] = [];

    const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      const method = input instanceof Request ? input.method : (init?.method ?? "GET");
      calls.push(`${method} ${new URL(url).pathname}`);

      if (url.endsWith("/merchants/park-hotel")) {
        return json({
          id: "park-hotel",
          name: "Парк-отель",
          short_description: "Ресторан и спа",
          description: "Загородный отель",
          timezone: "Europe/Moscow",
          widget: {
            title: "Консьерж отеля",
            greeting: "Здравствуйте!",
            primary_color: "#2e7d32",
            position: "right",
            quick_replies: ["Ужин в номер"],
          },
        });
      }

      if (method === "POST" && url.endsWith("/chats")) {
        return json(
          {
            chat: {
              id: "cht_1",
              merchant: { id: "park-hotel", name: "Парк-отель" },
              status: "active",
              created_at: "2026-12-05T17:00:00+03:00",
              last_message_at: "2026-12-05T17:01:00+03:00",
            },
            messages: FULL_BLOCKS_MESSAGES,
          },
          201,
        );
      }

      if (method === "GET" && url.includes("/chats/cht_1/messages")) {
        return json({ messages: [], has_more: false });
      }

      if (method === "POST" && url.endsWith("/confirmations/cnf_1")) {
        return json({
          confirmation: {
            id: "cnf_1",
            status: "approved",
            action: "create_payment",
            title: "Ужин в номер 214",
            merchant: { id: "park-hotel", name: "Парк-отель" },
            total: { value: "3200.00", currency: "RUB" },
            expires_at: "2026-12-05T17:15:00+03:00",
          },
          messages: [
            {
              id: "msg_3",
              chat_id: "cht_1",
              role: "agent",
              created_at: "2026-12-05T17:02:00+03:00",
              text: "Оплата подтверждена!",
              blocks: [],
            },
          ],
        });
      }

      if (method === "POST" && url.endsWith("/chats/cht_1/escalate")) {
        return json({
          messages: [
            {
              id: "msg_4",
              chat_id: "cht_1",
              role: "agent",
              created_at: "2026-12-05T17:03:00+03:00",
              text: "Передал диалог сотруднику.",
              blocks: [],
            },
          ],
          has_more: false,
        });
      }

      return json({ code: "not_found", message: "Не найдено" }, 404);
    }) as unknown as typeof fetch;

    const api = createApi({ baseUrl: "http://api.test", fetch: fakeFetch });
    const queryClient = createQueryClient();

    render(
      <ApiProvider client={api}>
        <QueryClientProvider client={queryClient}>
          <AgentChat merchantId="park-hotel" pollEnabled={false} />
        </QueryClientProvider>
      </ApiProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("Спа-ритуал 60 мин")).toBeTruthy();
    });

    expect(screen.getByText("Сотрудник на связи")).toBeTruthy();
    expect(screen.getByText("Заказ PH-101")).toBeTruthy();
    expect(screen.getByText("Беседка на 6 человек")).toBeTruthy();
    expect(screen.getByText("Оплатили 3 из 6")).toBeTruthy();
    expect(screen.getByText("Оплачено")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Подтвердить и оплатить" }));
    await waitFor(() => {
      expect(screen.getByText("Оплата подтверждена!")).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "Позвать человека" }));
    await waitFor(() => {
      expect(screen.getByText("Передал диалог сотруднику.")).toBeTruthy();
    });

    expect(calls).toContain("POST /confirmations/cnf_1");
    expect(calls).toContain("POST /chats/cht_1/escalate");
  });
});

const CHAT = {
  id: "cht_1",
  merchant: { id: "park-hotel", name: "Парк-отель" },
  status: "active" as const,
  created_at: "2026-12-05T17:00:00+03:00",
  last_message_at: "2026-12-05T17:00:00+03:00",
};

const MERCHANT = {
  id: "park-hotel",
  name: "Парк-отель",
  short_description: "Ресторан и спа",
  description: "Загородный отель",
  timezone: "Europe/Moscow",
  widget: {
    title: "Консьерж отеля",
    greeting: "Здравствуйте!",
    primary_color: "#2e7d32",
    position: "right" as const,
    quick_replies: [] as string[],
  },
};

const historyMessage = (id: string, text: string): Message => ({
  id,
  chat_id: "cht_1",
  role: "agent",
  created_at: "2026-12-05T17:00:00+03:00",
  text,
  blocks: [],
});

const readUrl = (input: RequestInfo | URL): URL =>
  new URL(
    typeof input === "string" ? input : input instanceof Request ? input.url : String(input),
    "http://api.test",
  );

const readMethod = (input: RequestInfo | URL, init?: RequestInit): string =>
  (input instanceof Request ? input.method : (init?.method ?? "GET")).toUpperCase();

function BrokenBlock(): never {
  throw new Error("Неизвестный блок «promo»");
}

const sectionOf = (container: HTMLElement): HTMLElement | null =>
  container.querySelector('section[aria-label="Чат с консьержем"]');

function renderChat(fetchImpl: typeof fetch, props: Partial<AgentChatProps> = {}) {
  const api = createApi({ baseUrl: "http://api.test", fetch: fetchImpl });
  const queryClient = createQueryClient();
  queryClient.setDefaultOptions({
    queries: { retry: false, retryDelay: 0, refetchOnWindowFocus: false },
  });

  const utils = render(
    <ApiProvider client={api}>
      <QueryClientProvider client={queryClient}>
        <AgentChat merchantId="park-hotel" {...props} />
      </QueryClientProvider>
    </ApiProvider>,
  );

  return { ...utils, queryClient };
}

/** Базовый бэкенд: продавец, открытие чата и история через `history`. */
function chatBackend(history: (path: URL) => Response | Promise<Response>) {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = readUrl(input);
    const method = readMethod(input, init);

    if (method === "GET" && url.pathname === "/merchants/park-hotel") return json(MERCHANT);
    if (method === "POST" && url.pathname === "/chats") {
      return json({ chat: CHAT, messages: [] }, 201);
    }
    if (method === "GET" && url.pathname === "/chats/cht_1/messages") return history(url);
    return json({ code: "not_found", message: "Не найдено" }, 404);
  }) as unknown as typeof fetch;
}

describe("AgentChat: ошибки истории и защита от падений", () => {
  test("ошибка GET /messages показывается с кнопкой повтора, а не молчит", async () => {
    let historyCalls = 0;
    const fetchImpl = chatBackend(() => {
      historyCalls += 1;
      if (historyCalls === 1) {
        return json({ code: "internal_error", message: "История недоступна" }, 500);
      }
      return json({
        messages: [historyMessage("msg_1", "Первое сообщение")],
        has_more: false,
      });
    });

    renderChat(fetchImpl);

    expect(await screen.findByText("История недоступна")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Повторить" }));

    expect(await screen.findByText("Первое сообщение")).toBeTruthy();
    expect(historyCalls).toBe(2);
  });

  test("ErrorBoundary показывает спокойный fallback и не размонтирует приложение", () => {
    render(
      <ErrorBoundary title="Лента недоступна">
        <BrokenBlock />
      </ErrorBoundary>,
    );

    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.getByText("Лента недоступна")).toBeTruthy();
    expect(screen.getByText("Неизвестный блок «promo»")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Попробовать снова" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "На главную" })).toBeTruthy();
  });

  test("лента с неизвестным типом блока остаётся живой", async () => {
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = readUrl(input);
      const method = readMethod(input, init);
      if (method === "GET" && url.pathname === "/merchants/park-hotel") return json(MERCHANT);
      if (method === "POST" && url.pathname === "/chats") {
        return json(
          {
            chat: CHAT,
            messages: [
              {
                ...historyMessage("msg_1", "Вот акция"),
                blocks: [{ type: "promo", title: "Скидка" }],
              },
            ],
          },
          201,
        );
      }
      return json({ code: "not_found", message: "Не найдено" }, 404);
    }) as unknown as typeof fetch;

    renderChat(fetchImpl, { pollEnabled: false });

    expect(await screen.findByText("Вот акция")).toBeTruthy();
    expect(screen.getByText("Новый блок от консьержа")).toBeTruthy();
    expect(screen.getByLabelText("Сообщение консьержу")).toBeTruthy();
  });
});

describe("AgentChat: высота и вьюпорт", () => {
  const notFoundFetch = (async () =>
    json({ code: "not_found", message: "Не найдено" }, 404)) as unknown as typeof fetch;

  test("height='page' даёт фиксированную высоту с ограничением по dvh", () => {
    const { container } = renderChat(notFoundFetch, { height: "page" });
    const section = sectionOf(container);
    expect(section?.className).toContain("h-[36rem]");
    expect(section?.className).toContain("max-h-[calc(100dvh-2rem)]");
    expect(section?.className).toContain("min-h-0");
  });

  test("height='full' не ломается от min-h-* в className", () => {
    const { container } = renderChat(notFoundFetch, { height: "full", className: "min-h-0" });
    const section = sectionOf(container);
    expect(section?.className).toContain("h-full");
    expect(section?.className).not.toContain("h-[36rem]");
  });
});

describe("AgentChat: умный автоскролл", () => {
  test("чтение истории не срывается новым сообщением, а низ ленты — следует", async () => {
    let escalations = 0;
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = readUrl(input);
      const method = readMethod(input, init);

      if (method === "GET" && url.pathname === "/merchants/park-hotel") return json(MERCHANT);
      if (method === "POST" && url.pathname === "/chats") {
        return json(
          {
            chat: CHAT,
            messages: [
              historyMessage("msg_1", "Первое сообщение"),
              historyMessage("msg_2", "Второе сообщение"),
            ],
          },
          201,
        );
      }
      if (method === "POST" && url.pathname === "/chats/cht_1/escalate") {
        escalations += 1;
        return json({
          messages: [historyMessage(`msg_${escalations + 2}`, "Передал диалог сотруднику.")],
          has_more: false,
        });
      }
      return json({ code: "not_found", message: "Не найдено" }, 404);
    }) as unknown as typeof fetch;

    renderChat(fetchImpl, { pollEnabled: false });
    expect(await screen.findByText("Второе сообщение")).toBeTruthy();

    const feed = screen.getByRole("log");
    Object.defineProperty(feed, "scrollHeight", { configurable: true, value: 1000 });
    Object.defineProperty(feed, "clientHeight", { configurable: true, value: 300 });

    // Гость читает историю: 700 px от низа — «не внизу».
    feed.scrollTop = 0;
    fireEvent.scroll(feed);
    fireEvent.click(screen.getByRole("button", { name: "Позвать человека" }));

    expect(await screen.findByText("Передал диалог сотруднику.")).toBeTruthy();
    expect(feed.scrollTop).toBe(0);

    // Возвращаемся в низ ленты: новое сообщение снова прокручивает вниз.
    feed.scrollTop = 700;
    fireEvent.scroll(feed);
    fireEvent.click(screen.getByRole("button", { name: "Позвать человека" }));

    await waitFor(() => expect(feed.scrollTop).toBe(1000));
  });
});

describe("AgentChat: приветствие не мигает", () => {
  test("приветствие не показывается, пока история грузится", async () => {
    let respond!: (response: Response) => void;
    const pendingHistory = new Promise<Response>((resolve) => {
      respond = resolve;
    });
    const fetchImpl = chatBackend(() => pendingHistory);

    renderChat(fetchImpl);

    await waitFor(() => expect(screen.getByText("Подключаемся к консьержу…")).toBeTruthy());
    expect(screen.queryByText("Здравствуйте!")).toBeNull();

    respond(json({ messages: [], has_more: false }));

    expect(await screen.findByText("Здравствуйте!")).toBeTruthy();
  });
});
