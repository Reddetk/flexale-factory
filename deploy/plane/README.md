# Plane (self-hosted) — доска и источник истины тикетов

Дата: 2026-12-27. Проверено локально: Plane community на `http://localhost:8088`, workspace `flexale`, два проекта (`SPRINT`, `KANBAN`), 215 импортированных work items, webhook на `http://host.docker.internal:4310/hooks/plane`.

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

## 2. Подключение фабрики

В `flexale-factory/.env` (gitignored):

```env
PLANE_API_KEY=plane_api_...
PLANE_WEBHOOK_SECRET=plane_wh_...
```

```bash
node src/cli.mjs plane:bootstrap           # dry-run: какие проекты/состояния/тикеты будут созданы
node src/cli.mjs plane:bootstrap --apply   # создать проекты/состояния, импортировать team/tickets/*
node src/cli.mjs plane:status              # проверить проекты, состояния, число issues
node src/cli.mjs serve --workspace ../Diplom --port 4310 --host 0.0.0.0
```

Что делает `plane:bootstrap --apply` (идемпотентно):
- проект **SPRINT** (`Factory Sprint`): состояния `To Do → In Dev → In Review → In QA → Blocked → Done`;
- проект **KANBAN** (`Factory Kanban`): состояния `To Do → In Progress → In Review → Done`;
- метка `factory-auto`; импорт тикетов из `<workspace>/team/tickets/T-*.md` (имя `T-NNNN ...`, описание — тело тикета, приоритет P0–P3, маппинг `T-NNNN → issue` в `state/plane-tickets.json`); тикеты с `dispatch: auto` получают метку `factory-auto`.

## 3. Как работает автоматизация

1. Человек/PO двигает карточку в Plane (например, `To Do → In Dev` или `In QA`).
2. Plane шлёт `issue`-webhook на `POST /hooks/plane` (HMAC `X-Plane-Signature`, секрет `PLANE_WEBHOOK_SECRET`).
3. Диспетчер (`serve`) делает `refreshTicket` по API, запускает фазу по состоянию:
   - `SPRINT`: `In Dev → build`, `In QA → accept`, `Done → close`;
   - `KANBAN`: `In Progress → build`, `Done → close`.
4. План/декомпозицию/шаги проверяют companion-сессии; исполнитель не имеет доступа к Plane-API и не может менять состояние.
5. Только после `pass` companion диспетчер через Plane API переводит issue в следующее состояние (`build → In Review`, `accept → Done`), пишет комментарий/`state/runs`. При попытке воркера изменить state — откат.
6. Webhook принимается и проверяется; при недоставке `serve` раз в 2 с подхватывает активные `dispatch: auto` тикеты опросом.

Ограничение: локальный файл `team/tickets/T-NNNN.md` пока нужен как описание тикета/план/артефакты для воркеров; **состояние и триггер — в Plane**.
