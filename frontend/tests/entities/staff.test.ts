import { afterEach, describe, expect, test } from "bun:test";
import {
  clearStaffToken,
  readStaffToken,
  STAFF_TOKEN_KEY,
  writeStaffToken,
} from "@/entities/staff";

afterEach(() => {
  sessionStorage.clear();
  localStorage.clear();
});

describe("сессия сотрудника продавца", () => {
  test("токен кладётся в sessionStorage, а не в localStorage", () => {
    writeStaffToken("  staff-token-1  ");

    expect(readStaffToken()).toBe("staff-token-1");
    expect(sessionStorage.getItem(`kassir.${STAFF_TOKEN_KEY}`)).toBe("staff-token-1");
    expect(localStorage.getItem(`kassir.${STAFF_TOKEN_KEY}`)).toBeNull();
    expect(localStorage.length).toBe(0);
  });

  test("пустой токен не сохраняется", () => {
    writeStaffToken("   ");
    expect(readStaffToken()).toBeNull();
    expect(sessionStorage.length).toBe(0);
  });

  test("clearStaffToken удаляет доступ и не трогает гостевые ключи", () => {
    localStorage.setItem("kassir.guest-token", JSON.stringify("guest-token"));
    writeStaffToken("staff-token-2");

    clearStaffToken();

    expect(readStaffToken()).toBeNull();
    expect(localStorage.getItem("kassir.guest-token")).toBe(JSON.stringify("guest-token"));
  });
});
