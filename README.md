# Flexale Factory

Отдельный проект: рантайм «фабрики» для команды агентов (OpenCode-сессии как сотрудники, тикеты как единственный вход, доска Plane как пульт).

## Что уже есть

- `config/models.json` — **фасад моделей**: алиасы. Имена алиасов задаёт пользователь: можно использовать `llm:<tier>:<caps>` (`tier ∈ free|low|mid|high`, `caps` из `text, cv, pdf, audio, video, tools`), а можно завести своё имя с `capability` и цепочкой/назначением. `assignments` — ручное назначение конкретной LLM на алиас (перекрывает цепочку). Должности ссылаются только на имя алиаса, сырой `provider/model` в `workplaces.json` не пишется. Резолвер сверяет с живым каталогом `opencode api get /api/model`.
- `config/boards.json` — **две доски**:
  - **Kanban** — только обеспечивающие роли: `discovery-researcher`, `product-manager`, `business-analyst`, `system-analyst`, `devops`; непрерывный поток, визуализирует занятость производственных сил; состояния `To Do → In Progress → In Review → Done`.
  - **Sprint conveyor** — производственные роли: дизайн (`ux`, `brand`, `ui`), `qa`, `frontend-dev`, `backend-dev`, assurance (`dor-agent`, `dod-agent`, `verifier`, `vision-verifier`); рабочий процесс: `To Do → In Dev → In Review → In QA → Done` (+ `Blocked`), ветки `In Review → In Dev` (правки по ревью) и `In QA → In Dev` (баг); фазы спринта `Sprint Planning → Sprint Teach → Execution → Sprint Review → Retrospective → Closed`. Тикет спринт-роли без `sprint: S-NN` диспетчер не берёт.
  - **DoR и DoD — две отдельные сущности:** `config/criteria/dor.json` (owner `dor-agent`, gates `dor/plan/decompose`, 6 пунктов) и `config/criteria/dod.json` (owner живой `dod-agent`, gates `steps/done`, 10 пунктов); в workspace — отдельные `team/dor.md` и `team/dod.md`; проверка `criteria:check` валит совпадение владельца, пересечение gates или дубли пунктов. `team/dor-dod.md` остался историческим индексом.
  - **Кросс-ревью — advisory, не гейт мерджа:** `config/factory.json → review` (`mode: advisory`, `maxReviewers: 1`, `requiredFor: auth/security/migration/api-contract/infra`); на MR open один коллега получает `FACTORY-REVIEW` с пометкой advisory; обязательный approve — только для риск-путей и от другой роли, не от коллеги той же должности.
  - Ветки подтверждены практиками (Jira workflow guides / Atlassian community, 2026-12-26): код-ревью и QA — отдельные состояния, возврат в разработку из обоих; `Done` только после QA.
- `config/epics.json` — **эпик-матрица**: эпик → user stories (As/I want/So that + Given-When-Then AC) → `role` + `area` (слот) + `sprint` + `tickets`; проверка `epics:check`. Отвечает «что и кем», не задаёт очередь.
- `config/backlog.json` + `src/backlog.mjs` — **Product Backlog** (владелец PM): упорядоченная очередь (`order`), WSJF/RICE-скоринг, статусы `new/refining/ready/in_sprint/done`, типы `story/change_request/bug/task/spike/tech_debt`, DEEP-контроль; `backlog:check`, `backlog:list`, `backlog:plan --sprint S-NN [--type feature|maintenance|hybrid] [--goal …] [--apply]` = Sprint Planning по порядку бэклога. Разница эпик-матрицы/бэклога/спринт-бэклога и DoR/DoD/приёмки — `docs/BACKLOG.md`, источники — `docs/research/backlog-sources.md`.
- `config/sprint-types.json`, `config/sprints.json`, `config/ceremonies.json`, `config/refinement.json`, `config/change-requests.json` + `src/sprints.mjs`, `src/ceremonies.mjs`, `src/refinement.mjs`, `src/change-requests.mjs` — типы спринтов **feature** (user stories + change requests), **maintenance** (management supply: баги, поиск багов, техдолг) и **hybrid** (гибрид); **PBR = Product Backlog Refinement — церемония**, не тип спринта; рефинмент в Kanban для discovery/BA/SA/PM (`New → Refining → Review → Ready`, `Blocked`); проверки `sprints:check`, `ceremonies:check`, `refinement:check`, `change-requests:check`; описание — `docs/SPRINTS.md`, источники — `docs/research/ceremonies-refinement.md`, `docs/research/change-requests.md`.
- `config/plane.json`, `src/plane.mjs`, `src/plane-board.mjs`, `src/plane-bootstrap.mjs` — **Plane (self-hosted, :8088) как доска/источник истины тикетов в одном проекте**: проект `FACTORY` (`Factory`) с общим набором состояний `To Do → In Progress/In Dev → In Review → In QA → Blocked → Done`, метки `board:kanban`/`board:scrum`, метка `factory-auto`, две сохранённые Board-вью `Kanban`/`Scrum` в этом же проекте (фильтр по метке борды); `plane:bootstrap --apply` идемпотентно создаёт проект/состояния/метки/вью и импортирует `team/tickets/T-*.md` (215 шт.) с mapping `T-NNNN → {issueId, projectId, board, state}` в `state/plane-tickets.json`; `plane:status` проверяет. Webhook Plane (`/hooks/plane`, HMAC) будит `serve`; диспетчер читает state из Plane API и переводит issue в следующий state только после `pass` companion (воркер к Plane-API доступа не имеет). Установка и воспроизводимость — `deploy/plane/README.md`.
- `src/plane-pages.mjs` — **документация проекта в Plane Project Pages** (self-hosted v1.5.3): фасад `PlanePagesClient` над внутренним API Plane — логин админа по email/паролю + CSRF/cookie-сессия (`/auth/get-csrf-token/` → `/auth/sign-in/`), затем `GET/POST/PATCH/DELETE /api/workspaces/<slug>/projects/<id>/pages/…`; нужны `PLANE_ADMIN_EMAIL` и `PLANE_ADMIN_PASSWORD` в `.env`.
- `src/project-init.mjs` + `config/initial-team.json` — **инициализация проекта с нуля** (`project:init`): один проект в Plane (единый набор состояний, метки `board:kanban`/`board:scrum`, две сохранённые Board-вью — Kanban и Scrum), отдельные аккаунты команды (каждый = OpenCode-сессия, в описании `company_role` ссылка на сессию), Project Page `<NAME> — Project Home` в самом Plane. Состав команды — по Scrum Guide 2020 (≤10 человек: PO, SM, разработчики). Как это устроено и почему одна проект/две борды — `docs/PROJECT-INIT.md`.
- `config/adrs.json`, `src/adr.mjs`, `workspace-template/team/frames/architect.md`, `workspace-template/team/adr/` — **архитекторы и ADR**: позиция `architect` (2 слота `architect-solution`/`architect-review`) на Kanban; на PBR `Review` работают параллельно с SA; ADR-тикет + `team/adr/ADR-NNNN.md` + реестр `config/adrs.json` (`adrs:check`, статусы `Proposed|Accepted|Rejected|Superseded`, `supersedes`); DoR R-07. Модель — `docs/ARCHITECTS-ADR.md`.
- `config/workplaces.json` — **штатное расписание и рабочие места**: отделы, позиции, специализации, `board`, фрейм, алиас модели, MCP, shell, скилы, обязательный Teach. `tools_denied: true` — слепой проверяющий без MCP/shell. `conveyors` — порядок дизайн-конвейера. `discovery-researcher` настроен на Science/Forbes/Nature/MIT TR/HBR через `browse` (профиль пользователя) и `open-notebook`.
- `src/models.mjs` — парсер алиасов и резолвер.
- `src/workplaces.mjs` — разворот позиции в слоты (`<позиция>-<специализация>`) и валидация: нельзя оставить слот без MCP/shell (кроме `tools_denied`), пустого skills, без Teach или с MCP, которого нет в OpenCode.
- `src/cli.mjs` — команды проверки и найма.
  - `agents:install` — положить агентов `factory-worker`/`factory-verifier` в `<workspace>/.opencode/agents/`.
  - `hire [--apply] [--only ...]` — dry-run/создание постоянных сессий, инструкции, permissions, Teach-промпт; состояние в `state/workplaces/<slot>.json`.
  - `teach:check [--apply]` — принимает Sprint Teach только после `SKILL.md ≥ 200 B`, переводит слот в `active`.

## Команды

```sh
make doctor               # проверка окружения (offline)
make check                # offline-валидация по снимку каталога (без OpenCode)
make test                 # unit-тесты
make workspace-init       # создать ./workspace из workspace-template
make workspace-check      # проверить workspace и фреймы
make hire-dry             # dry-run найма по снимку
make check-live           # live: OpenCode каталог + MCP + workspace
make hire                 # живой найм (WORKSPACE=../Diplom)
make serve                # диспетчер + вебхуки (:4310, Plane webhook)
make plane-status         # проверить проекты/состояния/issues в Plane
make plane-bootstrap      # dry-run синка структуры/тикетов в Plane
make plane-bootstrap-apply # применить в Plane (проекты, состояния, импорт тикетов)
make project-init NAME=Idea KEY=IDEA         # dry-run инициализации проекта (Plane)
make project-init-apply NAME=Idea KEY=IDEA   # создать Plane-проект, 2 борды, команду и Project Page
make dispatch T=T-0230 PHASE=build   # одна фаза вручную
make catalog-snapshot     # обновить config/catalog.snapshot.json
```

Сценарии воспроизводимости и что именно проверяется — `docs/REPRODUCIBILITY.md`.
Фактический жизненный цикл тикетов (Kanban-создание story и Sprint-реализация) — `docs/TICKET-LIFECYCLE.md`.

Эквиваленты без make (нужен только Node там, где нет GNU Make):

```sh
node src/cli.mjs check    # живой check вместо make check
node src/cli.mjs workplaces:list
node src/cli.mjs boards:check
node src/cli.mjs epics:check
node src/cli.mjs models:list
node src/cli.mjs models:assign ba-llm opencode-go/deepseek-v4.1-flash --capability llm:mid:text+tools
node src/cli.mjs models:assign llm:mid:text+tools opencode-go/deepseek-v4.1-flash-fast
node src/cli.mjs models:assign ba-llm auto        # вернуть цепочку из aliases[].chain
node src/cli.mjs workplaces:link business-analyst ba-llm
node src/cli.mjs hire --only business-analyst       # dry-run
node src/cli.mjs hire --apply --only business-analyst
node src/cli.mjs teach:check --apply
node src/cli.mjs ingest                               # перенести тикеты из inbox/ в team/tickets
node src/cli.mjs dispatch --ticket T-0230 --phase plan|execute|accept|close
node src/cli.mjs adrs:check
node src/cli.mjs project:init --name Idea --key IDEA --apply
node src/cli.mjs serve                                # HTTP :4310 + inbox + тик каждые 2 с
npm test                  # unit-тесты
```

- `src/gitlab.mjs` + `POST /hooks/gitlab` — GitLab webhook (`Merge Request Hook`, заголовок `X-Gitlab-Token` → env `GITLAB_WEBHOOK_SECRET`):
  - MR open/reopen (ветка/название содержит `T-NNNN`) → тикет `In Dev → In Review`; коллегам той же должности (сессии с суффиксом `-<position>`) уходит `FACTORY-REVIEW` — ревью «между делом», ответ `approve|changes`;
  - MR merge → `In Review → In QA` → тик диспетчера запускает QA-приёмку;
  - MR close без merge → `In Review → In Dev`;
  - «болванчик» (companion-верификаторы) проверяет план/декомпозицию/шаги до MR; финальное добро на MR дают коллеги в GitLab (approval rules GitLab docs).

Триггеры и переходы: человек/Plane двигает карточку в `In Progress` → фаза `build` (план → слепые проверки → выполнение шагов → проверки шагов) → если **companion** (проверяющие) подтвердил критерии, только тогда тикет двигается в `To Test`; `To Test` → фаза `accept` (QA заполняет evidence) → companion подтвердил DoD → `Done`. Воркер не двигает тикет: если он изменил `state`, диспетчер откатывает; агенты (`in_progress`-статус) сами статусы на доске не меняют. Названия сессий — английское животное + должность: `fox-verifier`, `owl-verifier`, `wolf-qa`, `lynx-backend-dev`, `otter-backend-dev`.

План и таблица защиты от прошлых ошибок — `docs/PLAN.md`.

## Схема (следующие слои)

1. `init/hire`: создать постоянные сессии на слоты, выдать инструкции (специализация, scope, фрейм), permissions из `mcp`/`shell`, прогнать Sprint Teach, только потом `status: active`.
2. Диспетчер этапов S0–S6: гейт `protocol_gate.py` пропускает только следующий этап; состояние тикета меняет доска.
3. Plane (self-hosted): рабочая доска; переход тикета человеком → workflow hook / webhook → диспетчер будит нужный слот; агенты статусы в Plane не меняют.
4. Idle-агент DoD: следит за полнотой/актуальностью/объективностью критериев и глоссарием.

Проверка: `npm run check` должна давать exit 0 (все алиасы резолвятся в живом каталоге, все MCP прописаны в OpenCode). Последняя проверка — 2026-12-26.
