import type { components } from "./schema";

export type ApiErrorBody = components["schemas"]["Error"];

/**
 * Единая ошибка фронта. `message` из контракта можно показывать человеку
 * как есть — бэкенд уже отдаёт текст на русском.
 */
export class ApiError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(body: ApiErrorBody, status: number) {
    super(body.message);
    this.name = "ApiError";
    this.code = body.code;
    this.status = status;
  }

  /** Сеть недоступна или запрос не дошёл: status = 0. */
  get isNetwork(): boolean {
    return this.status === 0;
  }

  get isUnauthorized(): boolean {
    return this.status === 401;
  }

  /** 409 — агент уже отвечает в этом чате. */
  get isBusy(): boolean {
    return this.status === 409;
  }

  static from(payload: unknown, status: number): ApiError {
    if (isErrorBody(payload)) {
      return new ApiError(payload, status);
    }
    return new ApiError(
      {
        code: status === 0 ? "network_error" : "unexpected_error",
        message:
          status === 0
            ? "Нет связи с сервисом. Проверьте интернет и попробуйте ещё раз."
            : "Что-то пошло не так. Попробуйте ещё раз.",
      },
      status,
    );
  }

  static network(): ApiError {
    return ApiError.from(null, 0);
  }
}

export function isErrorBody(value: unknown): value is ApiErrorBody {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.code === "string" && typeof candidate.message === "string";
}
