# Plane (self-hosted) — доска и источник истины тикетов

Дата: 2026-12-27. Проверено локально: Plane community на `http://localhost:8088`, workspace `flexale`, **один проект фабрики `FACTORY`** (`Factory`), в нём 2 сохранённые Board-вью (`Kanban`, `Scrum`) по меткам `board:kanban`/`board:scrum`, 215 импортированных work items; webhook на `http://host.docker.internal:4310/hooks/plane`. Отдельные проекты `SPRINT`/`KANBAN` и demo-проект `FLEXA` удалены.

## 1. Установка Plane (воспроизводимо)

Требуется Docker Desktop + Git Bash (Windows) или bash (Linux/macOS).

```bash
mkdir plane-selfhost && cd plane-selfhost
curl -fsSL -o setup.sh https://github.com/makeplane/plane/releases/latest/download/setup.sh
bash setup.sh install
```

В `plane-app/plane.env` выставить:

```env
APP_DOMAIN=localhost
LISTEN_HTTP_PORT=8088
WEB_URL=http://localhost:8088
CORS_ALLOWED_ORIGINS=http://localhost:8088
SECRET_KEY=<random-hex>
LIVE_SERVER_SECRET_KEY=<random-hex>
API_KEY_RATE_LIMIT=6000/minute
WEBHOOK_ALLOWED_HOSTS=host.docker.internal
```

```bash
bash setup.sh start
# открыть http://localhost:8088 → создать админа и workspace (slug flexale)
```

Создать API-ключ и webhook (контейнеры `plane-app-api-1`, `plane-app-worker-1`):

```bash
docker exec plane-app-api-1 python manage.py shell -c "from plane.db.models import APIToken, User; u=User.objects.get(email='<email>'); t=APIToken.objects.create(user=u, label='factory'); print(t.token)"

docker exec plane-app-api-1 python manage.py shell -c "from plane.db.models import Webhook, Workspace, User; ws=Workspace.objects.get(slug='flexale'); u=User.objects.get(email='<email>'); w,_=Webhook.objects.get_or_create(workspace=ws, url='http://host.docker.internal:4310/hooks/plane', defaults={'secret_key':'<PLANE_WEBHOOK_SECRET>','issue':True,'is_active':True,'created_by':u,'updated_by':u}); w.issue=True; w.is_active=True; w.save(); print(w.id)"
```

## 2. Подключение фабрики (одна идемпотентная команда bootstrap)

```bash
node src/cli.mjs plane:up            # dry-run: что будет проверено/создано
node src/cli.mjs plane:up --apply    # bootstrap локального Plane + .env + FACTORY + webhook (make plane-up)
node src/cli.mjs plane:status        # проверить проект, состояния, метки, число issues
node src/cli.mjs serve --workspace ../Diplom --port 4310 --host 0.0.0.0
```

`plane:up --apply` (`src/plane-local.mjs`) идемпотентно:
1. проверяет Docker; если `../plane-selfhost/setup.sh` нет — скачивает `setup.sh` из релиза Plane;
   если нет `plane-app/docker-compose.yaml`/`plane.env` — выполняет `bash setup.sh install`;
2. приводит `plane-app/plane.env` к локальному контуру (`APP_DOMAIN=localhost`, `LISTEN_HTTP_PORT=8088`,
   `WEB_URL`/`CORS_ALLOWED_ORIGINS=http://localhost:8088`, `WEBHOOK_ALLOWED_HOSTS=host.docker.internal`,
   `API_KEY_RATE_LIMIT=6000/minute`; пустые `SECRET_KEY`/`LIVE_SERVER_SECRET_KEY` генерируются, существующие не перезаписываются);
3. если контейнер `plane-app-api-1` не запущен — `bash setup.sh start`; ждёт `GET /api/instances/`;
4. через `plane-app-api-1 python manage.py shell` (ORM Plane) идемпотентно обеспечивает:
   admin-пользователя (`PLANE_ADMIN_EMAIL`/`PLANE_ADMIN_PASSWORD`, пароль не меняется если совпадает),
   workspace (`config/plane.json → workspace`, `WorkspaceMember` role=20), активный `APIToken` (`PLANE_API_KEY`),
   `Webhook` на `config/plane.json → webhook.url` с `issue=true`, `is_active=true` и секретом `PLANE_WEBHOOK_SECRET`;
5. обновляет `.env` только ключами `PLANE_API_KEY`, `PLANE_WEBHOOK_SECRET`, `PLANE_ADMIN_EMAIL`,
   `PLANE_ADMIN_PASSWORD` (остальные строки сохраняются; секреты не печатаются в лог);
6. запускает `plane:bootstrap --apply` (проект FACTORY: состояния/метки/views/импорт тикетов, с guard
   «тикет уже в другом Plane-проекте — не импортировать») и `plane:status`.

Live 2026-12-27 (чистый изолированный контур): `PLANE_SELFHOST_DIR=…/plane-fresh-test`,
`PLANE_BASE_URL=http://localhost:18088`, `PLANE_HTTPS_PORT=18443`, `PLANE_COMPOSE_PROJECT=plane-fresh`,
`PLANE_API_CONTAINER=plane-fresh-api-1`: `plane:up --apply` скачал `setup.sh`, выполнил
`setup.sh install` (через Git Bash `C:\Program Files\Git\bin\bash.exe`, т.к. WSL bash без curl),
поднял 12 контейнеров `plane-fresh-*` на отдельных портах/томах, создал admin/workspace/token/webhook
(`cf0d2084-…`), `plane:bootstrap` создал проект FACTORY и импортировал **223 issue** (`module=159,
cycle=57`), `plane:status` — `features=ok labels=17/17 views=[All work items, Scrum, Kanban]
modules=18(links=159) cycles=113(links=57) issues=223`. Чистая миграция БД занимает ~3 мин, поэтому
`waitForPlane` ждёт до 300 с (`PLANE_WAIT_MS`). После проверки контейнеры/тома `plane-fresh` удалены
(`docker compose -p plane-fresh down -v`), исходные `.env` и `state/plane-tickets.json` восстановлены.
Повторный запуск на существующем контуре: `plane.env уже соответствует`, webhook обновлён,
`plane:bootstrap — создано 0, пропущено 219`, `plane:status ok (issues=218)`. Чистый путь
`setup.sh download/install/start` покрыт unit-тестами `test/plane-local.test.mjs` (fake spawn/fetch).

В `flexale-factory/.env` (gitignored) после bootstrap:

```env
PLANE_API_KEY=plane_api_...
PLANE_WEBHOOK_SECRET=plane_wh_...
PLANE_ADMIN_EMAIL=<email администратора Plane>
PLANE_ADMIN_PASSWORD=<пароль администратора Plane>   # нужен для Project Pages и Board Views (внутренний API)
```

```bash
node src/cli.mjs plane:bootstrap           # dry-run: проект/состояния/метки/views/тикеты
node src/cli.mjs plane:bootstrap --apply   # применить
node src/cli.mjs plane:status              # проверить проект, состояния, метки, число issues
node src/cli.mjs serve --workspace ../Diplom --port 4310 --host 0.0.0.0
```

Что делает `plane:bootstrap --apply` (идемпотентно):
- создаёт/находит **один проект** из `config/plane.json → project` (сейчас `FACTORY` / `Factory`);
- приводит его состояния к общему union: `To Do, In Progress, In Dev, In Review, In QA, Blocked, Done`;
- создаёт метки `factory-auto`, `board:kanban`, `board:scrum`;
- создаёт/обновляет две сохранённые Board-вью в этом же проекте: `Kanban` (фильтр по метке `board:kanban`) и `Scrum` (фильтр по `board:scrum`), layout `board`, группировка по состоянию; (в Plane CE нет публичного API для Views — используется `docker exec plane-app-api-1 python manage.py shell`, поэтому нужен `PLANE_ADMIN_EMAIL`);
- импортирует `<workspace>/team/tickets/T-*.md` (имя `T-NNNN ...`, описание — тело тикета, приоритет P0–P3) в этот проект;
  - каждый issue получает метку доски `board:kanban`/`board:scrum` по слоту/владельцу (`config/boards.json`/`workplaces.json`);
  - тикеты с `dispatch: auto` дополнительно получают `factory-auto`;
  - mapping `T-NNNN → {issueId, projectId, board, state}` пишется в `state/plane-tickets.json`.

## 3. Как работает автоматизация

1. Человек/PO двигает карточку в Plane (например, `To Do → In Dev` или `In QA`) в проекте `FACTORY`.
2. Plane шлёт `issue`-webhook на `POST /hooks/plane` (HMAC `X-Plane-Signature`, секрет `PLANE_WEBHOOK_SECRET`).
3. Диспетчер (`serve`) читает issue через API и по `board` из mapping запускает фазу по состоянию:
   - `board=sprint`: `In Dev → build`, `In QA → accept`, `Done → close`;
   - `board=kanban`: `In Progress → build`, `Done → close`.
4. План/декомпозицию/шаги проверяют companion-сессии; исполнитель не имеет доступа к Plane-API и не может менять состояние.
5. Только после `pass` companion диспетчер через Plane API переводит issue в следующее состояние
   (`build`: sprint `In Dev → In Review`, kanban `In Progress → Done`; `accept`: sprint `In QA → Done`),
   пишет переход в `state/runs`. При попытке воркера изменить state — откат.
6. Webhook принимается и проверяется; при недоставке `serve` раз в 2 с подхватывает активные `dispatch: auto` тикеты опросом.

Ограничение: локальный файл `team/tickets/T-NNNN.md` нужен как описание тикета/план/артефакты для воркеров; **состояние и триггер — в Plane**.

## 4. Документация проекта — Plane Project Pages

Документацию ведём в **Project Pages** самого Plane (self-hosted, v1.5.3).
Публичный `/api/v1` страницы не покрывает (`404`), поэтому `src/plane-pages.mjs` (`PlanePagesClient`) — наш
фасад над внутренним API Plane: `GET /auth/get-csrf-token/` → form `POST /auth/sign-in/` (email/пароль,
cookie `session-id`), затем `GET/POST/PATCH/DELETE /api/workspaces/<slug>/projects/<id>/pages/…`.
Нужны `PLANE_ADMIN_EMAIL` и `PLANE_ADMIN_PASSWORD` в `.env`; `project:init` создаёт страницу
`<NAME> — Project Home` в проекте Plane. Для воркеров доступ выдаётся через фасад, а не через
Plane API-ключ (ключ остаётся у диспетчера/companion).
