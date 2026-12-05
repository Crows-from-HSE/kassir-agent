import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ReactElement, ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router";
import type { Chat, Confirmation, Message } from "@/entities/chat";
import {
  chatKeys,
  useChatMessagesQuery,
  useChatQuery,
  useChatsQuery,
  useConfirmationQuery,
  useResetChatMutation,
} from "@/entities/chat";
import type { OrderSummary } from "@/entities/order";
import type { PaymentLink } from "@/entities/payment";
import type { PublicSplit, ShareStatus } from "@/entities/split";
import type { Subscription } from "@/entities/subscription";
import { useSubscriptionsQuery } from "@/entities/subscription";
import { SplitPage } from "@/pages/split";
import { ApiError, ApiProvider, createApi, createQueryClient, type Amount } from "@/shared/api";
import { AgentChat } from "@/widgets/agent-chat";
import { OrdersBoard } from "@/widgets/orders-board";

/**
 * Комплексные e2e-сценарии гостевого API.
 *
 * Сети нет: `fetch` — это stateful-заглушка бэкенда, которая помнит состояние
 * (статус подтверждения, доли, абонемента) и отвечает как настоящий контракт.
 * Рендерим реальные виджеты/страницы и ходим по ним как гость.
 */

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const notFound = () => json({ code: "not_found", message: "Не найдено" }, 404);

const rub = (value: string): Amount => ({ value, currency: "RUB" });

const NOW = "2026-12-05T17:00:00+03:00";
const LATER = "2026-12-06T17:00:00+03:00";
const SOON = "2026-12-05T17:15:00+03:00";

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

const CHAT: Chat = {
  id: "cht_1",
  merchant: { id: "park-hotel", name: "Парк-отель" },
  status: "active",
  created_at: NOW,
  last_message_at: NOW,
};

const message = (id: string, overrides: Partial<Message> = {}): Message => ({
  id,
  chat_id: "cht_1",
  role: "agent",
  created_at: NOW,
  text: `Текст ${id}`,
  blocks: [],
  ...overrides,
});

const CONFIRMATION: Confirmation = {
  id: "cnf_1",
  status: "pending",
  action: "create_payment",
  title: "Ужин в номер 214",
  merchant: { id: "park-hotel", name: "Парк-отель" },
  total: rub("3200.00"),
  expires_at: SOON,
};

const PAYMENT_LINK: PaymentLink = {
  payment_id: "pay_1",
  payment_url: "https://yookassa.ru/checkout/pay_1",
  amount: rub("3200.00"),
  expires_at: SOON,
};

const ORDER: OrderSummary = {
  id: "ord_1",
  number: "PH-101",
  merchant: { id: "park-hotel", name: "Парк-отель" },
  status: "paid",
  title: "Ужин в номер 214",
  total: rub("3200.00"),
  created_at: NOW,
};

const CANCELABLE_ORDER: OrderSummary = {
  ...ORDER,
  id: "ord_cancel",
  number: "PH-202",
  status: "awaiting_payment",
  title: "Спа-ритуал 6 декабря",
};

const CANCEL_CONFIRMATION: Confirmation = {
  id: "cnf_cancel",
  status: "pending",
  action: "cancel_order",
  title: "Отменить спа-ритуал и вернуть 3 200 ₽",
  merchant: { id: "park-hotel", name: "Парк-отель" },
  total: rub("3200.00"),
  expires_at: SOON,
};

const SUBSCRIPTION: Subscription = {
  id: "sub_1",
  merchant: { id: "park-hotel", name: "Парк-отель" },
  title: "Абонемент: Программирование в Minecraft",
  status: "active",
  amount: rub("4900.00"),
  period_days: 30,
  next_charge_at: LATER,
  last_charged_at: NOW,
  created_at: NOW,
};

const PUBLIC_SPLIT: PublicSplit = {
  title: "Беседка на 6 человек",
  merchant: { id: "park-hotel", name: "Парк-отель" },
  status: "collecting",
  items: [
    {
      product_id: "besedka",
      title: "Беседка",
      quantity: 1,
      unit_price: rub("2000.00"),
      amount: rub("2000.00"),
    },
  ],
  total: rub("2000.00"),
  collected: rub("1000.00"),
  organizer_name: "Анна",
  deadline: LATER,
  shares: [
    { id: "shr_1", amount: rub("1000.00"), status: "free" },
    { id: "shr_2", name: "Дима", amount: rub("1000.00"), status: "paid" },
  ],
};

interface BackendRequest {
  readonly method: string;
  readonly path: string;
  readonly url: URL;
  readonly headers: Headers;
  readonly body: unknown;
}

type BackendHandler = (request: BackendRequest) => Response | Promise<Response>;

interface Backend {
  readonly fetch: typeof fetch;
  readonly calls: BackendRequest[];
}

/** Stateful-заглушка бэкенда: помнит вызовы и отдаёт то, что решил handler. */
function createBackend(handler: BackendHandler): Backend {
  const calls: BackendRequest[] = [];

  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = input instanceof Request ? input : null;
    const rawUrl = request ? request.url : typeof input === "string" ? input : String(input);
    const url = new URL(rawUrl, "http://api.test");
    const method = (request?.method ?? init?.method ?? "GET").toUpperCase();
    const headers = request ? new Headers(request.headers) : new Headers(init?.headers);

    let body: unknown = null;
    if (request && method !== "GET" && method !== "HEAD") {
      const text = await request.clone().text();
      body = text ? JSON.parse(text) : null;
    } else if (typeof init?.body === "string") {
      body = JSON.parse(init.body);
    }

    const call: BackendRequest = { method, path: url.pathname, url, headers, body };
    calls.push(call);
    return handler(call);
  }) as unknown as typeof fetch;

  return { fetch: fetchImpl, calls };
}

interface WrapperOptions {
  readonly fetch: typeof fetch;
  readonly queryClient?: QueryClient;
}

function createWrapper({ fetch: fetchImpl, queryClient = createQueryClient() }: WrapperOptions) {
  const api = createApi({ baseUrl: "http://api.test", fetch: fetchImpl });
  const wrapper = ({ children }: { children: ReactNode }): ReactElement => (
    <ApiProvider client={api}>
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    </ApiProvider>
  );
  return { wrapper, queryClient, api };
}

interface RenderOptions extends WrapperOptions {
  readonly route?: string;
  readonly path?: string;
}

function renderApp(node: ReactElement, options: RenderOptions) {
  const api = createApi({ baseUrl: "http://api.test", fetch: options.fetch });
  const queryClient = options.queryClient ?? createQueryClient();
  const content = options.path ? (
    <Routes>
      <Route path={options.path} element={node} />
    </Routes>
  ) : (
    node
  );

  const utils = render(
    <ApiProvider client={api}>
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[options.route ?? "/"]}>{content}</MemoryRouter>
      </QueryClientProvider>
    </ApiProvider>,
  );

  return { ...utils, queryClient, api };
}

const pluralGet = (backend: Backend, path: string): number =>
  backend.calls.filter((call) => call.method === "GET" && call.path === path).length;

const postCalls = (backend: Backend, path: string): number =>
  backend.calls.filter((call) => call.method === "POST" && call.path === path).length;

let originalOpen: typeof window.open | null = null;

beforeEach(() => {
  originalOpen = window.open;
  window.open = (() => null) as unknown as typeof window.open;
});

afterEach(() => {
  cleanup();
  if (originalOpen) window.open = originalOpen;
  originalOpen = null;
});

describe("E2E 1: чат → решение → подтверждение → заказ", () => {
  test("гость пишет в чат, подтверждает карточку и получает ссылку на оплату и заказ", async () => {
    const backend = createBackend(({ method, path }) => {
      if (method === "GET" && path === "/merchants/park-hotel") return json(MERCHANT);

      if (method === "POST" && path === "/chats") {
        return json(
          {
            chat: CHAT,
            messages: [
              message("msg_1", {
                text: "Здравствуйте! Что подобрать?",
                blocks: [
                  {
                    type: "options",
                    options: [{ id: "opt_dinner", label: "Ужин в номер", price: rub("3200.00") }],
                  },
                ],
              }),
            ],
          },
          201,
        );
      }

      if (method === "POST" && path === "/chats/cht_1/messages") {
        return json({
          messages: [
            message("msg_2", { role: "guest", text: "Хочу ужин в номер" }),
            message("msg_3", {
              text: "Проверьте детали — сумма зафиксирована.",
              blocks: [{ type: "confirmation", confirmation: CONFIRMATION }],
            }),
          ],
          has_more: false,
        });
      }

      if (method === "POST" && path === "/confirmations/cnf_1") {
        return json({
          confirmation: { ...CONFIRMATION, status: "approved" },
          payment_link: PAYMENT_LINK,
          order: ORDER,
          messages: [
            message("msg_4", {
              text: "Оплата подтверждена. Ссылка на оплату ниже.",
              blocks: [
                { type: "payment_link", payment_link: PAYMENT_LINK },
                { type: "order", order: ORDER },
              ],
            }),
          ],
        });
      }

      return notFound();
    });

    const openedOrders: string[] = [];
    renderApp(
      <AgentChat
        merchantId="park-hotel"
        pollEnabled={false}
        onOpenOrder={(id) => openedOrders.push(id)}
      />,
      {
        fetch: backend.fetch,
      },
    );

    expect(await screen.findByText("Здравствуйте! Что подобрать?")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Сообщение консьержу"), {
      target: { value: "Хочу ужин в номер" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Отправить сообщение" }));

    const approve = await screen.findByRole("button", { name: "Подтвердить и оплатить" });
    fireEvent.click(approve);

    expect(await screen.findByText("Оплата подтверждена. Ссылка на оплату ниже.")).toBeTruthy();
    expect(screen.getByText("Заказ PH-101")).toBeTruthy();

    const link = screen.getByRole("link", { name: "Открыть ссылку" });
    expect(link.getAttribute("href")).toBe(PAYMENT_LINK.payment_url);

    fireEvent.click(screen.getByRole("button", { name: "К заказам" }));
    expect(openedOrders).toEqual(["ord_1"]);

    const decision = backend.calls.find(
      (call) => call.method === "POST" && call.path === "/confirmations/cnf_1",
    );
    expect(decision?.body).toEqual({ decision: "approve" });
    expect(postCalls(backend, "/confirmations/cnf_1")).toBe(1);
  });

  test("corner: пока мутация подтверждения в полёте, второй клик не шлёт дубль", async () => {
    let decisionCalls = 0;
    let resolveDecision: ((response: Response) => void) | null = null;

    const backend = createBackend(({ method, path }) => {
      if (method === "GET" && path === "/merchants/park-hotel") return json(MERCHANT);

      if (method === "POST" && path === "/chats") {
        return json(
          {
            chat: CHAT,
            messages: [
              message("msg_1", {
                text: "Подтвердите ужин",
                blocks: [{ type: "confirmation", confirmation: CONFIRMATION }],
              }),
            ],
          },
          201,
        );
      }

      if (method === "POST" && path === "/confirmations/cnf_1") {
        decisionCalls += 1;
        return new Promise<Response>((resolve) => {
          resolveDecision = resolve;
        });
      }

      return notFound();
    });

    renderApp(<AgentChat merchantId="park-hotel" pollEnabled={false} />, {
      fetch: backend.fetch,
    });

    const approve = (await screen.findByRole("button", {
      name: "Подтвердить и оплатить",
    })) as HTMLButtonElement;

    fireEvent.click(approve);
    await waitFor(() => expect(decisionCalls).toBe(1));
    expect(approve.disabled).toBe(true);

    fireEvent.click(approve);
    expect(decisionCalls).toBe(1);

    await act(async () => {
      resolveDecision?.(
        json({ confirmation: { ...CONFIRMATION, status: "approved" }, messages: [] }),
      );
    });

    expect(decisionCalls).toBe(1);
  });
});

describe("E2E 2: сбор вскладчину /s/:publicToken", () => {
  test("гость открывает сбор, платит долю с Idempotence-Key и видит обновление", async () => {
    let shareStatus: ShareStatus = "free";
    let collected = "1000.00";
    let idempotenceKey: string | null = null;
    let payerBody: unknown = null;

    const backend = createBackend(({ method, path, headers, body }) => {
      if (method === "GET" && path === "/public/splits/tok_abc") {
        return json({
          ...PUBLIC_SPLIT,
          collected: rub(collected),
          shares: [
            { id: "shr_1", amount: rub("1000.00"), status: shareStatus },
            { id: "shr_2", name: "Дима", amount: rub("1000.00"), status: "paid" },
          ],
        });
      }

      if (method === "POST" && path === "/public/splits/tok_abc/shares/shr_1/payment") {
        idempotenceKey = headers.get("Idempotence-Key");
        payerBody = body;
        shareStatus = "pending";
        collected = "2000.00";
        return json(PAYMENT_LINK, 201);
      }

      return notFound();
    });

    renderApp(<SplitPage />, {
      fetch: backend.fetch,
      route: "/s/tok_abc",
      path: "/s/:publicToken",
    });

    expect(await screen.findByText("Беседка на 6 человек")).toBeTruthy();
    expect(screen.getByText("Свободна")).toBeTruthy();

    fireEvent.change(screen.getByLabelText(/Ваше имя/), { target: { value: "Олег" } });
    fireEvent.change(screen.getByLabelText(/Email для чека/), {
      target: { value: "oleg@example.com" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Оплатить/ }));

    expect(await screen.findByText("Оплачивается")).toBeTruthy();
    // Ссылка-фолбэк остаётся кликабельной даже когда доля стала `pending`
    // и форма оплаты исчезла: иначе после блокировки попапа платить нечем.
    const payLink = screen.getByRole("link", { name: "Перейти к оплате" });
    expect(payLink.getAttribute("href")).toBe(PAYMENT_LINK.payment_url);
    expect(idempotenceKey === null).toBe(false);
    expect(payerBody).toEqual({ payer_name: "Олег", payer_email: "oleg@example.com" });
    expect(pluralGet(backend, "/public/splits/tok_abc")).toBeGreaterThanOrEqual(2);
    expect(postCalls(backend, "/public/splits/tok_abc/shares/shr_1/payment")).toBe(1);
  });

  test("corner: два сабмита в одном тике — один POST и один Idempotence-Key", async () => {
    const keys: (string | null)[] = [];

    const backend = createBackend(({ method, path, headers }) => {
      if (method === "GET" && path === "/public/splits/tok_double") return json(PUBLIC_SPLIT);
      if (method === "POST" && path === "/public/splits/tok_double/shares/shr_1/payment") {
        keys.push(headers.get("Idempotence-Key"));
        return json(PAYMENT_LINK, 201);
      }
      return notFound();
    });

    renderApp(<SplitPage />, {
      fetch: backend.fetch,
      route: "/s/tok_double",
      path: "/s/:publicToken",
    });

    expect(await screen.findByText("Беседка на 6 человек")).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/Ваше имя/), { target: { value: "Олег" } });

    const form = screen.getByRole("button", { name: /Оплатить/ }).closest("form");
    expect(form).toBeTruthy();

    // Enter + клик в одном тике: `isPending` ещё false, спасает только ref-гвард.
    fireEvent.submit(form as HTMLFormElement);
    fireEvent.submit(form as HTMLFormElement);

    await waitFor(() =>
      expect(postCalls(backend, "/public/splits/tok_double/shares/shr_1/payment")).toBe(1),
    );
    expect(keys).toHaveLength(1);
    expect(keys[0]).toBeTruthy();
  });

  test("corner: протухшая ссылка сбрасывает Idempotence-Key для новой попытки", async () => {
    const keys: (string | null)[] = [];
    let attempts = 0;

    const backend = createBackend(({ method, path, headers }) => {
      if (method === "GET" && path === "/public/splits/tok_stale") return json(PUBLIC_SPLIT);
      if (method === "POST" && path === "/public/splits/tok_stale/shares/shr_1/payment") {
        attempts += 1;
        keys.push(headers.get("Idempotence-Key"));
        if (attempts === 1) {
          return json({ code: "checkout_expired", message: "Ссылка оплаты истекла" }, 410);
        }
        return json(PAYMENT_LINK, 201);
      }
      return notFound();
    });

    renderApp(<SplitPage />, {
      fetch: backend.fetch,
      route: "/s/tok_stale",
      path: "/s/:publicToken",
    });

    expect(await screen.findByText("Беседка на 6 человек")).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/Ваше имя/), { target: { value: "Олег" } });
    fireEvent.click(screen.getByRole("button", { name: /Оплатить/ }));

    expect(await screen.findByText("Ссылка оплаты истекла")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Оплатить/ }));

    await waitFor(() => expect(keys).toHaveLength(2));
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBeTruthy();
    expect(keys[1]).not.toBe(keys[0]);
  });

  test("corner: невалидный email блокирует оплату доли", async () => {
    const backend = createBackend(({ method, path }) => {
      if (method === "GET" && path === "/public/splits/tok_abc") return json(PUBLIC_SPLIT);
      return notFound();
    });

    renderApp(<SplitPage />, {
      fetch: backend.fetch,
      route: "/s/tok_abc",
      path: "/s/:publicToken",
    });

    expect(await screen.findByText("Беседка на 6 человек")).toBeTruthy();

    fireEvent.change(screen.getByLabelText(/Ваше имя/), { target: { value: "Олег" } });
    fireEvent.change(screen.getByLabelText(/Email для чека/), {
      target: { value: "not-an-email" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Оплатить/ }));

    expect(
      await screen.findByText("Укажите корректный email в формате name@example.com."),
    ).toBeTruthy();
    expect(backend.calls.some((call) => call.method === "POST")).toBe(false);
  });

  test("corner: 404 на несуществующий publicToken показывает ошибку и повтор", async () => {
    const backend = createBackend(() =>
      json({ code: "not_found", message: "Сбор не найден" }, 404),
    );

    renderApp(<SplitPage />, {
      fetch: backend.fetch,
      route: "/s/missing",
      path: "/s/:publicToken",
    });

    expect(await screen.findByText("Сбор не найден")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Повторить" })).toBeTruthy();
  });
});

describe("E2E 3: абонементы в OrdersBoard", () => {
  test("активный абонемент отображается, отключается и обновляет статус", async () => {
    let subscription: Subscription = SUBSCRIPTION;
    let listVersion = 0;

    const backend = createBackend(({ method, path }) => {
      if (method === "GET" && path === "/orders") return json({ items: [] });

      if (method === "GET" && path === "/subscriptions") {
        listVersion += 1;
        return json({ items: [subscription] });
      }

      if (method === "POST" && path === "/subscriptions/sub_1/cancel") {
        subscription = { ...subscription, status: "canceled", canceled_at: NOW };
        return json(subscription);
      }

      return notFound();
    });

    renderApp(<OrdersBoard />, { fetch: backend.fetch });

    expect(await screen.findByText("Абонемент: Программирование в Minecraft")).toBeTruthy();
    expect(screen.getByText("Активен")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Отключить" }));

    // Явное подтверждение: одиночный клик не отключает абонемент.
    expect(postCalls(backend, "/subscriptions/sub_1/cancel")).toBe(0);
    expect(await screen.findByText(/Отключить абонемент/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Подтвердить отключение" }));

    await waitFor(() => expect(screen.getByText("Отключён")).toBeTruthy());
    expect(screen.queryByRole("button", { name: "Отключить" })).toBeNull();
    expect(postCalls(backend, "/subscriptions/sub_1/cancel")).toBe(1);
    expect(listVersion).toBeGreaterThanOrEqual(2);
  });
});

describe("E2E 4: отмена заказа — два шага без авто-approve", () => {
  test("первый клик создаёт карточку, approve уходит только после подтверждения", async () => {
    const backend = createBackend(({ method, path }) => {
      if (method === "GET" && path === "/orders") return json({ items: [CANCELABLE_ORDER] });
      if (method === "GET" && path === "/subscriptions") return json({ items: [] });

      if (method === "POST" && path === "/orders/ord_cancel/cancel") {
        return json(CANCEL_CONFIRMATION, 201);
      }

      if (method === "POST" && path === "/confirmations/cnf_cancel") {
        return json({
          confirmation: { ...CANCEL_CONFIRMATION, status: "approved" },
          messages: [],
        });
      }

      return notFound();
    });

    renderBoard(backend.fetch);

    fireEvent.click(await screen.findByRole("button", { name: "Отменить" }));

    expect(await screen.findByText(/Подтвердить отмену заказа PH-202/)).toBeTruthy();
    expect(postCalls(backend, "/orders/ord_cancel/cancel")).toBe(1);
    // Опасный авто-approve убран: возврат ещё не инициирован.
    expect(postCalls(backend, "/confirmations/cnf_cancel")).toBe(0);

    fireEvent.click(screen.getByRole("button", { name: "Подтвердить отмену" }));

    expect(await screen.findByText(/Отмена заказа PH-202 подтверждена/)).toBeTruthy();
    expect(postCalls(backend, "/confirmations/cnf_cancel")).toBe(1);
    const decision = backend.calls.find(
      (call) => call.method === "POST" && call.path === "/confirmations/cnf_cancel",
    );
    expect(decision?.body).toEqual({ decision: "approve" });
  });

  test("«Оставить» отклоняет отмену и не инициирует возврат", async () => {
    const backend = createBackend(({ method, path }) => {
      if (method === "GET" && path === "/orders") return json({ items: [CANCELABLE_ORDER] });
      if (method === "GET" && path === "/subscriptions") return json({ items: [] });
      if (method === "POST" && path === "/orders/ord_cancel/cancel") {
        return json(CANCEL_CONFIRMATION, 201);
      }
      if (method === "POST" && path === "/confirmations/cnf_cancel") {
        return json({
          confirmation: { ...CANCEL_CONFIRMATION, status: "rejected" },
          messages: [],
        });
      }
      return notFound();
    });

    renderBoard(backend.fetch);
    fireEvent.click(await screen.findByRole("button", { name: "Отменить" }));
    expect(await screen.findByText(/Подтвердить отмену заказа PH-202/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Оставить" }));

    expect(await screen.findByText("Заказ остаётся в силе — отмена отклонена.")).toBeTruthy();
    const decision = backend.calls.find(
      (call) => call.method === "POST" && call.path === "/confirmations/cnf_cancel",
    );
    expect(decision?.body).toEqual({ decision: "reject" });
  });
});

describe("E2E 5: ссылки на оплату и попап-блокировщик", () => {
  test("если вкладка заблокирована, «Перейти к оплате» — настоящая ссылка", async () => {
    const backend = createBackend(({ method, path }) => {
      if (method === "GET" && path === "/orders") return json({ items: [CANCELABLE_ORDER] });
      if (method === "GET" && path === "/subscriptions") return json({ items: [] });
      if (method === "POST" && path === "/orders/ord_cancel/payment-link") {
        return json(PAYMENT_LINK, 201);
      }
      return notFound();
    });

    renderBoard(backend.fetch);

    // `window.open` в тестах возвращает null — как настоящий попап-блокировщик.
    fireEvent.click(await screen.findByRole("button", { name: "Оплатить" }));

    expect(await screen.findByText(/Браузер заблокировал новую вкладку/)).toBeTruthy();
    const link = screen.getByRole("link", { name: "Перейти к оплате" });
    expect(link.getAttribute("href")).toBe(PAYMENT_LINK.payment_url);
    expect(link.getAttribute("target")).toBe("_blank");
  });

  test("небезопасную ссылку из API не рендерим вовсе", async () => {
    const backend = createBackend(({ method, path }) => {
      if (method === "GET" && path === "/orders") return json({ items: [CANCELABLE_ORDER] });
      if (method === "GET" && path === "/subscriptions") return json({ items: [] });
      if (method === "POST" && path === "/orders/ord_cancel/payment-link") {
        return json({ ...PAYMENT_LINK, payment_url: "javascript:alert(1)" }, 201);
      }
      return notFound();
    });

    renderBoard(backend.fetch);
    fireEvent.click(await screen.findByRole("button", { name: "Оплатить" }));

    expect(await screen.findByText(/небезопасную ссылку на оплату/)).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Перейти к оплате" })).toBeNull();
  });
});

describe("corner: просроченное / уже обработанное подтверждение", () => {
  for (const [status, code] of [
    [409, "confirmation_already_decided"],
    [410, "confirmation_expired"],
  ] as const) {
    test(`GET /confirmations/{id} → ${status} без ретраев`, async () => {
      const backend = createBackend(() =>
        json({ code, message: "Карточка уже обработана" }, status),
      );
      const { wrapper } = createWrapper({ fetch: backend.fetch });

      const { result } = renderHook(() => useConfirmationQuery("cnf_1"), { wrapper });

      await waitFor(() => expect(result.current.isError).toBe(true));
      const error = result.current.error as ApiError;
      expect(error).toBeInstanceOf(ApiError);
      expect(error.status).toBe(status);
      expect(error.code).toBe(code);
      expect(backend.calls.length).toBe(1);
    });

    test(`POST /confirmations/{id} → ${status} показывается гостю`, async () => {
      const backend = createBackend(({ method, path }) => {
        if (method === "GET" && path === "/merchants/park-hotel") return json(MERCHANT);
        if (method === "POST" && path === "/chats") {
          return json(
            {
              chat: CHAT,
              messages: [
                message("msg_1", {
                  blocks: [{ type: "confirmation", confirmation: CONFIRMATION }],
                }),
              ],
            },
            201,
          );
        }
        if (method === "POST" && path === "/confirmations/cnf_1") {
          return json({ code, message: "Карточка уже обработана" }, status);
        }
        return notFound();
      });

      renderApp(<AgentChat merchantId="park-hotel" pollEnabled={false} />, {
        fetch: backend.fetch,
      });

      fireEvent.click(await screen.findByRole("button", { name: "Подтвердить и оплатить" }));

      expect(await screen.findByText("Карточка уже обработана")).toBeTruthy();
      expect(postCalls(backend, "/confirmations/cnf_1")).toBe(1);
    });
  }
});

describe("corner: истечение токена 401", () => {
  test("клиент возвращает ApiError.isUnauthorized и делает не больше одного повтора", async () => {
    const backend = createBackend(() =>
      json({ code: "unauthorized", message: "Сессия истекла" }, 401),
    );
    const api = createApi({
      baseUrl: "http://api.test",
      fetch: backend.fetch,
      tokenStore: { get: () => "expired" },
      onUnauthorized: async () => null,
    });

    const error = await api.request((client) => client.GET("/me")).catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).isUnauthorized).toBe(true);
    // Переавторизация не удалась — повторять нечего: ровно один запрос.
    expect(backend.calls.length).toBe(1);
  });

  test("запросы 401 не ретраятся бесконечно внутри TanStack Query", async () => {
    const backend = createBackend(() =>
      json({ code: "unauthorized", message: "Сессия истекла" }, 401),
    );
    const { wrapper } = createWrapper({ fetch: backend.fetch });

    const { result } = renderHook(() => useChatsQuery(), { wrapper });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect((result.current.error as ApiError).isUnauthorized).toBe(true);
    expect(backend.calls.length).toBe(1);
  });
});

describe("corner: отсутствующие и невалидные параметры", () => {
  test("пустые chatId/confirmationId не ходят в сеть, пустой merchantId — без фильтра", async () => {
    const backend = createBackend(({ method, path }) => {
      if (method === "GET" && path === "/chats") return json({ items: [] });
      return notFound();
    });
    const { wrapper } = createWrapper({ fetch: backend.fetch });

    const chat = renderHook(() => useChatQuery(null), { wrapper });
    const confirmation = renderHook(() => useConfirmationQuery(null), { wrapper });

    expect(chat.result.current.fetchStatus).toBe("idle");
    expect(confirmation.result.current.fetchStatus).toBe("idle");
    expect(backend.calls.length).toBe(0);

    const chats = renderHook(() => useChatsQuery(""), { wrapper });
    await waitFor(() => expect(chats.result.current.isSuccess).toBe(true));

    expect(backend.calls.length).toBe(1);
    expect(backend.calls[0]?.url.searchParams.get("merchant_id")).toBeNull();
  });

  test("useChatQuery и useConfirmationQuery загружают данные по id", async () => {
    const backend = createBackend(({ method, path }) => {
      if (method === "GET" && path === "/chats/cht_1") return json(CHAT);
      if (method === "GET" && path === "/confirmations/cnf_1") return json(CONFIRMATION);
      return notFound();
    });
    const { wrapper } = createWrapper({ fetch: backend.fetch });

    const chat = renderHook(() => useChatQuery("cht_1"), { wrapper });
    const confirmation = renderHook(() => useConfirmationQuery("cnf_1"), { wrapper });

    await waitFor(() => expect(chat.result.current.data?.id).toBe("cht_1"));
    await waitFor(() => expect(confirmation.result.current.data?.id).toBe("cnf_1"));
  });

  test("абонементы грузятся без merchant_id и с ним", async () => {
    const backend = createBackend(({ method, path }) => {
      if (method === "GET" && path === "/subscriptions") return json({ items: [SUBSCRIPTION] });
      return notFound();
    });
    const { wrapper } = createWrapper({ fetch: backend.fetch });

    const all = renderHook(() => useSubscriptionsQuery(), { wrapper });
    await waitFor(() => expect(all.result.current.data?.items.length).toBe(1));
    expect(backend.calls[0]?.url.searchParams.get("merchant_id")).toBeNull();

    const filtered = renderHook(() => useSubscriptionsQuery("park-hotel"), { wrapper });
    await waitFor(() => expect(filtered.result.current.data?.items.length).toBe(1));
    expect(backend.calls[1]?.url.searchParams.get("merchant_id")).toBe("park-hotel");
  });
});

describe("corner: сброс чата и гонка поллинга", () => {
  test("после reset лента очищается, а следующий GET after не возвращает удалённые сообщения", async () => {
    const afterLog: (string | null)[] = [];
    const backend = createBackend(({ method, path, url }) => {
      if (method === "POST" && path === "/chats/cht_1/reset") {
        return json({
          messages: [message("msg_welcome", { text: "Начнём заново" })],
          has_more: false,
        });
      }
      if (method === "GET" && path === "/chats/cht_1/messages") {
        const after = url.searchParams.get("after");
        afterLog.push(after);
        return json({
          messages:
            after === "msg_welcome"
              ? [message("msg_new", { text: "Новое сообщение" })]
              : [
                  message("msg_old_1", { text: "Старое 1" }),
                  message("msg_old_2", { text: "Старое 2" }),
                ],
          has_more: false,
        });
      }
      return notFound();
    });

    const { wrapper, queryClient } = createWrapper({ fetch: backend.fetch });
    queryClient.setQueryData<Message[]>(chatKeys.messages("cht_1"), [
      message("msg_old_1"),
      message("msg_old_2"),
    ]);

    const { result } = renderHook(
      () => ({
        messages: useChatMessagesQuery("cht_1"),
        reset: useResetChatMutation("cht_1"),
      }),
      { wrapper },
    );

    await act(async () => {
      await result.current.messages.refetch();
    });
    expect(afterLog.at(-1)).toBe("msg_old_2");
    expect(result.current.messages.data?.length).toBe(2);

    await act(async () => {
      await result.current.reset.mutateAsync();
    });

    await waitFor(() =>
      expect(result.current.messages.data?.map((item) => item.id)).toEqual(["msg_welcome"]),
    );

    await act(async () => {
      await result.current.messages.refetch();
    });

    expect(afterLog.at(-1)).toBe("msg_welcome");
    await waitFor(() => {
      const ids = (result.current.messages.data ?? []).map((item) => item.id);
      expect(ids).toEqual(["msg_welcome", "msg_new"]);
    });
    const ids = (result.current.messages.data ?? []).map((item) => item.id);
    expect(ids).not.toContain("msg_old_1");
    expect(ids).not.toContain("msg_old_2");
  });
});

const renderBoard = (fetchImpl: typeof fetch) => {
  const queryClient = createQueryClient();
  queryClient.setDefaultOptions({ queries: { retry: false, refetchOnWindowFocus: false } });
  return renderApp(<OrdersBoard />, { fetch: fetchImpl, queryClient });
};

describe("corner: сбой сети и 500 с восстановлением по кнопке", () => {
  test("сетевая ошибка показывается и уходит после повтора", async () => {
    let attempts = 0;
    const backend = createBackend(({ method, path }) => {
      if (method === "GET" && path === "/orders") return json({ items: [] });
      if (method === "GET" && path === "/subscriptions") {
        attempts += 1;
        if (attempts === 1) throw new TypeError("Failed to fetch");
        return json({ items: [SUBSCRIPTION] });
      }
      return notFound();
    });

    renderBoard(backend.fetch);

    expect(
      await screen.findByText("Нет связи с сервисом. Проверьте интернет и попробуйте ещё раз."),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Повторить" }));

    expect(await screen.findByText("Абонемент: Программирование в Minecraft")).toBeTruthy();
    expect(attempts).toBe(2);
  });

  test("500 показывается и уходит после повтора", async () => {
    let attempts = 0;
    const backend = createBackend(({ method, path }) => {
      if (method === "GET" && path === "/orders") return json({ items: [] });
      if (method === "GET" && path === "/subscriptions") {
        attempts += 1;
        if (attempts === 1) {
          return json({ code: "internal_error", message: "Сервис недоступен" }, 500);
        }
        return json({ items: [SUBSCRIPTION] });
      }
      return notFound();
    });

    renderBoard(backend.fetch);

    expect(await screen.findByText("Сервис недоступен")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Повторить" }));

    expect(await screen.findByText("Абонемент: Программирование в Minecraft")).toBeTruthy();
    expect(attempts).toBe(2);
  });

  test("пустой список абонементов показывает спокойное пустое состояние", async () => {
    const backend = createBackend(({ method, path }) => {
      if (method === "GET" && path === "/orders") return json({ items: [] });
      if (method === "GET" && path === "/subscriptions") return json({ items: [] });
      return notFound();
    });

    renderBoard(backend.fetch);

    expect(
      await screen.findByText(
        "Абонементов пока нет. Оформите его в чате — продления появятся здесь.",
      ),
    ).toBeTruthy();
  });
});

describe("E2E 6: продление подписки (recurring_charge) и 3-DS", () => {
  const SUB_CONFIRMATION: Confirmation = {
    ...CONFIRMATION,
    id: "cnf_sub",
    action: "recurring_charge",
    title: "Продление: Программирование в Minecraft",
    total: rub("4900.00"),
  };

  test("«Списать с сохранённой карты» → approve → payment_link открывается как безопасная ссылка", async () => {
    const backend = createBackend(({ method, path }) => {
      if (method === "GET" && path === "/merchants/park-hotel") return json(MERCHANT);

      if (method === "POST" && path === "/chats") {
        return json(
          {
            chat: CHAT,
            messages: [
              message("msg_sub_1", {
                text: "Продлеваем абонемент на следующий период?",
                blocks: [{ type: "confirmation", confirmation: SUB_CONFIRMATION }],
              }),
            ],
          },
          201,
        );
      }

      if (method === "POST" && path === "/confirmations/cnf_sub") {
        // 3-D Secure: после подтверждения приходит ссылка на досписывание.
        return json({
          confirmation: { ...SUB_CONFIRMATION, status: "approved" },
          payment_link: PAYMENT_LINK,
          messages: [
            message("msg_sub_2", {
              text: "Откройте страницу банка, чтобы подтвердить списание.",
              blocks: [{ type: "payment_link", payment_link: PAYMENT_LINK }],
            }),
          ],
        });
      }

      return notFound();
    });

    renderApp(<AgentChat merchantId="park-hotel" pollEnabled={false} />, {
      fetch: backend.fetch,
    });

    const approve = await screen.findByRole("button", { name: "Списать с сохранённой карты" });
    fireEvent.click(approve);

    const link = await screen.findByRole("link", { name: "Открыть ссылку" });
    expect(link.getAttribute("href")).toBe(PAYMENT_LINK.payment_url);
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(postCalls(backend, "/confirmations/cnf_sub")).toBe(1);
  });

  test("повторный клик по «Списать с сохранённой карты» не создаёт второе списание", async () => {
    let decisionCalls = 0;

    const backend = createBackend(({ method, path }) => {
      if (method === "GET" && path === "/merchants/park-hotel") return json(MERCHANT);
      if (method === "POST" && path === "/chats") {
        return json(
          {
            chat: CHAT,
            messages: [
              message("msg_sub_1", {
                blocks: [{ type: "confirmation", confirmation: SUB_CONFIRMATION }],
              }),
            ],
          },
          201,
        );
      }
      if (method === "POST" && path === "/confirmations/cnf_sub") {
        decisionCalls += 1;
        return json({
          confirmation: { ...SUB_CONFIRMATION, status: "approved" },
          payment_link: PAYMENT_LINK,
          messages: [],
        });
      }
      return notFound();
    });

    renderApp(<AgentChat merchantId="park-hotel" pollEnabled={false} />, {
      fetch: backend.fetch,
    });

    const approve = (await screen.findByRole("button", {
      name: "Списать с сохранённой карты",
    })) as HTMLButtonElement;

    fireEvent.click(approve);
    fireEvent.click(approve);
    await waitFor(() => expect(decisionCalls).toBe(1));
    expect(decisionCalls).toBe(1);
  });
});
