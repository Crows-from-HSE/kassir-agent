import { createStringStore, safeStorage, type StringStore } from "@/shared/lib";

/**
 * Токен сотрудника продавца (`STAFF_TOKEN_*`).
 *
 * Хранится **только в `sessionStorage`**: это доступ к переписке гостей и
 * журналу операций, поэтому токен не должен переживать закрытие вкладки и
 * не должен попадать в `localStorage` рядом с гостевым токеном.
 */
export const STAFF_TOKEN_KEY = "staff-token";

const store = (): StringStore => createStringStore(safeStorage("session"));

export function readStaffToken(): string | null {
  const value = store().get(STAFF_TOKEN_KEY)?.trim();
  return value ? value : null;
}

export function writeStaffToken(token: string): void {
  const value = token.trim();
  if (!value) return;
  store().set(STAFF_TOKEN_KEY, value);
}

export function clearStaffToken(): void {
  store().remove(STAFF_TOKEN_KEY);
}
