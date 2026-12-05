import { describe, expect, test } from "bun:test";
import { lastMessageId, mergeMessages } from "@/entities/chat";
import type { Message } from "@/entities/chat";

const message = (id: string, role: Message["role"] = "agent"): Message => ({
  id,
  chat_id: "cht_1",
  role,
  created_at: "2026-12-05T17:00:00+03:00",
  text: id,
  blocks: [],
});

describe("mergeMessages", () => {
  test("добавляет только новые сообщения, сохраняя порядок", () => {
    const current = [message("msg_1"), message("msg_2")];
    const merged = mergeMessages(current, [message("msg_2"), message("msg_3")]);
    expect(merged.map((item) => item.id)).toEqual(["msg_1", "msg_2", "msg_3"]);
  });

  test("без новых сообщений возвращает тот же массив", () => {
    const current = [message("msg_1")];
    expect(mergeMessages(current, [message("msg_1")])).toBe(current);
  });

  test("пустой ответ не меняет историю", () => {
    const current = [message("msg_1")];
    expect(mergeMessages(current, [])).toBe(current);
  });
});

describe("lastMessageId", () => {
  test("курсор — id последнего сообщения", () => {
    expect(lastMessageId([message("msg_1"), message("msg_2")])).toBe("msg_2");
  });

  test("для пустой истории курсора нет", () => {
    expect(lastMessageId([])).toBeUndefined();
  });
});
