import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Message } from "@/entities/chat";
import { ApiProvider, createApi, createQueryClient } from "@/shared/api";
import { QueryClientProvider } from "@tanstack/react-query";
import { AgentChat } from "@/widgets/agent-chat";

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
