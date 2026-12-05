# Демо-стенд

Бэкенд из `ghcr.io/crows-from-hse/kassir-agent`, стенд каталога из `kassir-demo-api/` и Caddy с HTTPS.
Merge в `master` → CD собирает образ → заходит на сервер по SSH и обновляет стенд.

## Сервер
- **В России.** ЮKassa не отвечает на зарубежные IP: с сервера `curl -X POST https://mcp.yookassa.ru/hackathon` должен вернуть `401`, а не таймаут. Заодно проверьте доступ к LLM (`api.z.ai`).
- Docker и Docker Compose, открыты порты 80 и 443.
- DNS: A-запись домена на IP сервера. Сертификат Caddy получит сам.

## Первый запуск
```bash
sudo git clone https://github.com/Crows-from-HSE/kassir-agent /opt/kassir-agent
cd /opt/kassir-agent
cp .env.example .env              # LLM_*, CATALOG_SERVICE_TOKEN, MCP_TOKEN_*, STAFF_TOKEN_*, PAYMENTS_BACKEND=mcp
cp deploy/.env.example deploy/.env  # DOMAIN=…
# если пакет в GHCR приватный:
echo <токен с read:packages> | docker login ghcr.io -u <логин> --password-stdin
cd deploy && docker compose up -d
```
Фронт: собрать `frontend/dist` (`bun run build:all` в `frontend/`) — Caddy раздаёт его с того же домена, `/api/*` уходит в бэкенд.

Проверка: `https://<домен>/api/v1/health` → `{"status":"ok"}`.

## Автодеплой из GitHub
Settings → Secrets and variables → Actions:

| Тип | Имя | Значение |
| --- | --- | --- |
| variable | `DEPLOY_HOST` | IP или домен сервера |
| variable | `DEPLOY_USER` | пользователь с доступом к Docker |
| variable | `DEPLOY_PATH` | `/opt/kassir-agent/deploy` |
| variable | `DEMO_URL` | `https://<домен>` |
| secret | `DEPLOY_SSH_KEY` | приватный ключ для входа под `DEPLOY_USER` |
| secret | `DEPLOY_KNOWN_HOSTS` | вывод `ssh-keyscan <сервер>` |

CD выполняет в `DEPLOY_PATH`: `docker compose pull && docker compose up -d --remove-orphans`.
Код стенда каталога обновляется через `git pull` на сервере и `docker compose up -d --build catalog`.

## Локально
```bash
docker build -t kassir-agent:local .
cd deploy && DOMAIN=localhost KASSIR_IMAGE=kassir-agent:local docker compose up -d --build
curl -k https://localhost/api/v1/health
```
