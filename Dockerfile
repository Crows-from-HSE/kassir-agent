# Образ бэкенда kassir-agent. Собирается в CI (джоба docker) и в CD (ghcr.io/crows-from-hse/kassir-agent).
FROM python:3.12-slim AS base

COPY --from=ghcr.io/astral-sh/uv:0.13.13 /uv /usr/local/bin/uv

ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never \
    PYTHONUNBUFFERED=1

WORKDIR /app

# Сначала зависимости — этот слой кэшируется, пока не меняется uv.lock.
COPY pyproject.toml uv.lock README.md ./
RUN uv sync --locked --no-dev --no-install-project

COPY src ./src
COPY merchants ./merchants
RUN uv sync --locked --no-dev

RUN useradd --system --uid 10001 --home /app kassir && mkdir -p /data && chown kassir /data
USER kassir

ENV PATH="/app/.venv/bin:$PATH" \
    DATABASE_PATH=/data/kassir.sqlite3 \
    MERCHANTS_DIR=/app/merchants

VOLUME ["/data"]
EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
    CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/api/v1/health', timeout=3)"

CMD ["kassir-agent", "--host", "0.0.0.0", "--port", "8000"]
