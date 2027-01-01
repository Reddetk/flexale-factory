# Воспроизводимость фабрики

Цель: с любой машины `git clone` репозитория `flexale-factory` и выполнить сценарии ниже.
Дата проверки: 2026-12-26.

## Сценарии

| # | Сценарий | Команда | Что нужно | Что проверяется |
|---|---|---|---|---|
| R0 | Окружение (offline) | `make doctor` | Node ≥ 22, Python 3.11+, git, GNU Make | версии, remote, наличие/отсутствие OpenCode, Docker; жёсткие FAIL только по Node/Python/git |
| R1 | Статические конфиги | `make check` | только Node | 5 алиасов моделей резолвятся по вшитому снимку `config/catalog.snapshot.json` (Sonnet/`llm:high` удалены; только DeepSeek/free/basalt); штат 16 позиций / 35 слотов; доски Kanban 6 / Sprint 10; эпик-матрица, продуктовый бэклог, change requests, типы/реестр спринтов, церемонии и PBR-рефинмент валидны; критерии (DoR 8 п./DoD 10 п. — 2 отдельные сущности, DoR R-07 архитектура/ADR, R-08 docs); реестр ADR (`adrs:check`, ADR-0001 Accepted); docs-гейт (`docs:check`); OpenCode и `~/.config/opencode` НЕ нужны |
| R2 | Unit-тесты | `make test` | только Node (+python/Pillow для рендера) | 111 тестов: модели, рабочие места, доски, критерии, ADR-реестр, эпики, бэклог/спринт-планирование в story points (Fibonacci, capacity_sp, пропуск неоценённых), change requests, типы спринтов, церемонии без Daily + артефакты Planning/Review/Retro в SP, refinement Kanban, PBR auto-dispatch (включая пропуск in_sprint/done), кросс-эстимация story points (3 эталона, медиана голосов, ledger), vision-verifier (валидация спек, рендер SVG/PNG, прямой qwen4-эндпоинт, fallback на слот, sandbox-сессия, fail-fast `Dispatcher.ask`), R-07 enforcement (гейт dor/plan, блокировка фазы диспетчером, self-test protocol_gate 10/10), gitlab-auto (ветка/коммит/MR идемпотентно, merge, mr_files, getMrEvidence + GitLab-evidence в DoD-промпте), gitlab-poll (advisory review при open для уже In Review, однократность), project-init starter tickets + materialize meta + синк описаний, formal-verify (PDD Kit TLA+: discovery, PASS/COUNTEREXAMPLE/UNCHECKED/missing-spec, ledger, гейт build/accept/rework/prove, materialize formal-verify), per-project (registry/workspace ensure/git init, project-scoped hire/workplaces/runs/PlaneBoard, PM extraction, ticket:intake, project router), staff-auto (авто-найм, реальный Teach-диалог с ожиданием/валидацией SKILL.md+URL, tools_denied, пересоздание сессий), event queue defer + serial lock materialization, plane-local bootstrap (`plane:up`: env/plane.env update, Bash/Git Bash, изолированные `PLANE_COMPOSE_PROJECT`/`PLANE_API_CONTAINER`/`PLANE_HTTPS_PORT`/`PLANE_WAIT_MS`, placeholder secrets, admin/workspace/token/webhook, запуск bootstrap+status; секреты не логируются; live clean `plane-fresh` — 12 контейнеров, 223 issue, links 159/57, затем down -v и восстановление .env/mapping), hire/Teach (пересоздание сессии при смене модели), откат state воркера диспетчером, диспетчер фаз + QA rework/Blocked, GitLab-события, Plane routing/state через PlaneBoard, PlanePagesClient, docs-гейт и docs-sync, project-init helpers/initial team |
| R3 | Bootstrap workspace | `make workspace-init && make workspace-check` | только Node | `./workspace` создаётся из `workspace-template`: протокол, отдельные `team/dor.md` и `team/dod.md`, шаблоны, 14 фреймов, гейты `tools/*.py`; проверяются все фреймы позиций |
| R4 | План найма (offline) | `make hire-dry` | Node + snapshot | все 35 слотов получают агента, алиас модели, animal-имя сессии, число правил/инструкций; ничего не создаётся |
| R5 | Live-проверка моделей и MCP | `make check-live` | запущенный OpenCode + `~/.config/opencode/opencode.json` + workspace | живой каталог `/api/model`, MCP-серверы из конфига OpenCode, workspace, doctor --live |
| R6 | Live-найм и Teach | `make hire` (`WORKSPACE=../Diplom`), `node src/cli.mjs teach:check --apply` | OpenCode server, открытые сессии | создаются постоянные сессии `<animal>-<position>`, инструкции, permissions; слот `active` только после `SKILL.md` |
| R7 | Live-диспетчер | `make serve` / `make dispatch T=… PHASE=…` | OpenCode + workspace с `dispatch: auto`; для спринт-ролей `sprint: S-NN` | фазы `build → In Review`, GitLab webhook, `accept → Done`; companion-переходы |
| R8 | Инфраструктура (опционально) | Plane self-hosted; GitLab webhook | Docker, `.env`, токены | Plane на :8088 (тикеты + Project Pages); GitLab → `/hooks/gitlab` |
| R9 | Plane-интеграция (live) | `make plane-bootstrap-apply`, `make plane-status`, `make serve` | запущенный Plane (:8088), `PLANE_API_KEY`/`PLANE_WEBHOOK_SECRET`/`PLANE_ADMIN_EMAIL` в `.env`, webhook в Plane; workspace с тикетами | один проект `FACTORY`, 7 состояний, метки `board:kanban`/`board:scrum`/`factory-auto`, 2 Board-вью (`Kanban`, `Scrum`), импорт 215 тикетов в `FACTORY` с mapping `{issueId, projectId, board, state}`, webhook issue → `serve` → фаза → companion-переход в Plane. Установка — `deploy/plane/README.md` |
| R10 | Инициализация проекта с нуля (live) | `make project-init-apply NAME=Idea KEY=IDEA` (dry-run: `make project-init …`) | Plane запущен, `.env`: `PLANE_API_KEY`, `PLANE_ADMIN_EMAIL`, `PLANE_ADMIN_PASSWORD`; Docker-доступ к `plane-app-api-1`; OpenCode server | один Plane-проект, 7 состояний, метки `board:kanban`/`board:scrum`, 2 Board-вью (`Kanban`, `Scrum`), 10 отдельных аккаунтов (10 ≤ 10 по Scrum Guide) со ссылкой на OpenCode-сессию в `company_role`, Project Page `<NAME> — Project Home` в Plane; повторный запуск идемпотентен. Детали — `docs/PROJECT-INIT.md` |

| R11 | Перезагрузка/клон | `make autostart` (один раз), затем `make status` / `make up` | Windows Startup + Docker Desktop + OpenCode service/CLI | после входа VBS запускает `scripts/start-factory.mjs`: Plane (Docker `restart=always`), OpenCode service, dispatcher `:4310`; `make status` показывает три сервиса. На новом клоне `.env`, `state/` и внешние сервисы восстанавливаются по README / R8–R10 |

## Что НЕ переносится через git (нужно на новой машине)

- `state/` — нанятые сессии, run-журналы (gitignored). На новой машине создаётся заново: `make hire` + `teach:check --apply`.
- `.env` и секреты: `PLANE_ADMIN_PASSWORD`, `GITLAB_WEBHOOK_SECRET`, токены GitLab/Plane.
- `~/.config/opencode/*` — OpenCode CLI, провайдеры, MCP-серверы, сервисная авторизация (нужны для R5–R7).
- `workspace/` — создаётся `make workspace-init` либо `WORKSPACE=../Diplom`.
- Внешние сервисы: поднятый OpenCode server, Docker-инстанс Plane, GitLab.

## Критерий приёмки воспроизводимости

На чистой копии без `Diplom` и без `state/` команды:
`make check`, `make test`, `make workspace-init`, `make workspace-check`, `make hire-dry`
завершаются с кодом 0. Команда `make doctor` не падает на обязательных проверках. Live-сценарии (R5–R8) требуют окружения, перечисленного в таблице.

Проверено на чистом `git clone` в temp-каталог 2026-12-27: `make check` (0), `make test` (0, 51/51), `make workspace-init` (0), `make workspace-check` (0), `make hire-dry` (0, 35 слотов), `node scripts/start-factory.mjs --status` на живом окружении (0).

## Замечания

- `config/catalog.snapshot.json` — снимок только 9 моделей, на которые ссылаются алиасы; обновляется `make catalog-snapshot` (нужен живой OpenCode). Живые цены/доступность проверяет `make check-live`.
- Полный live-скрипт на другой машине требует настроенного `~/.config/opencode/opencode.json` с MCP `goca`, `github`, `browse`, `playwright`, `drawio`, `open-notebook`, `word`, `context-mode`; без него `workplaces:check --offline` пропускает проверку MCP.
- GitLab-поток проверяется unit-тестами (`test/gitlab.test.mjs`); живой webhook требует GitLab-проект и секрет.
