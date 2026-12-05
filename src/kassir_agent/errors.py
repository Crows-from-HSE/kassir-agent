from __future__ import annotations


class ApiError(Exception):
    """Ошибка для гостя: HTTP-статус, машинный код и текст на русском (схема Error в backend-api.yaml)."""

    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message


def not_found(message: str = "Не найдено") -> ApiError:
    return ApiError(404, "not_found", message)


def conflict(code: str, message: str) -> ApiError:
    return ApiError(409, code, message)


def bad_request(message: str) -> ApiError:
    return ApiError(400, "validation_error", message)
