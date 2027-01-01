# Инициализация проекта с нуля (`project:init`)

## Что делает

Команда: `make project-init-apply NAME=Idea KEY=IDEA` (dry-run — `make project-init NAME=Idea KEY=IDEA`).
Нужны `.env` (`PLANE_API_KEY`, `PLANE_ADMIN_EMAIL`, `PLANE_ADMIN_PASSWORD`) и запущенный Plane (:8088). Повторный запуск идемпотентен; состояние — `state/projects/<KEY>.json` (gitignored, там же пароли аккаунтов).

1. **Plane — один проект** `<KEY>` с названием `<NAME>`: 7 состояний, features `module_view/cycle_view/issue_views_view/page_view=true`, 17 меток (`factory-auto`, `board:kanban`/`board:scrum`, `type:*`, `priority:P0..P3`).
2. **Две борды + All work items:** сохранённые View `Kanban` (метка `board:kanban`), `Scrum` (`board:scrum`) и `All work items` (list).
2a. **Модули, циклы и стартовые тикеты:** 4 стартовых модуля (`Discovery & Requirements`, `Architecture & ADR`, `Implementation`, `QA & Acceptance`) и стартовый цикл `S-01`; `project:init --apply` создаёт **4 стартовых тикета** `T-NNNN` (по одному на модуль, все в цикле `S-01`, состояние `To Do`, метки `factory-auto` + `board:*` + `type:*` + `priority:*`) и связи `ModuleIssue`/`CycleIssue` (идемпотентно: повторный запуск находит тикеты по имени и не плодит дубли). В описании тикета — `starter/owner/area/sprint/done_when`; при попадании в watched-проект Plane webhook подтягивает полное issue из API и материализует локальный `team/tickets/T-NNNN.md` с этими полями (`materializePlaneTicket`), после чего watch-цикл `serve` исполняет тикет при переходе в `In Dev`/`In Progress`. Live 2026-12-27: IDEA — 4 тикета (`T-0234..T-0237`), audits `modules=4 (links=4), cycles=1 (links=4), issues=4`; повторный `project:init --apply` — `module=0, cycle=0` (без дублей); `T-0236` из IDEA материализован и запущен watch-циклом (`[tick] T-0236 state="In Dev" -> phase=build (Plane)`). Для `FACTORY` bootstrap создаёт 18 модулей из эпик-родителей тикетов и 113 циклов `S-NN`.
3. **Начальная команда:** 10 отдельных аккаунтов Plane (`config/initial-team.json`) — Product Owner, Scrum Master/DoD, BA, SA, UX, UI, Backend, Frontend, QA, DevOps. У каждого свой логин `<key>-<роль>` и пароль; в описании аккаунта (`WorkspaceMember.company_role`) — `OpenCode session: http://127.0.0.1:28894/session/<id>`; имя = animal-title сессии. Пароль в Plane/UI не светится, ссылка на сессию — в профиле участника.
4. **Project Page в Plane:** страница `<NAME> — Project Home` (`Project Pages`, self-hosted internal API через `src/plane-pages.mjs`: admin email/password + CSRF/cookie-сессия) со ссылкой на Plane-проект, списком бордов и команды.

## Почему одна проект = две борды

- **Scrum Guide 2020** (https://scrumguides.org/scrum-guide.html): Scrum Team — «typically 10 or fewer people», кросс-функциональная, без подкоманд; роли — Product Owner, Scrum Master, Developers. Поэтому лимит 10 зашит в `initial-team.json` и проверяется при инициализации.
- **Plane** (self-hosted OSS/CE в этой установке): у проекта один default workflow (набор состояний). Настраиваемые Workflows & Approvals — платная Business/Enterprise-возможность (https://docs.plane.so/workflows-and-approvals/workflows), поэтому в CE разные правила переходов на уровне Plane недоступны. Множественные представления одного проекта — это **Views** (сохранённые фильтры + layout), см. https://docs.plane.so/core-concepts/views.
- **Как у нас:** Kanban и Scrum — два Board View одного проекта, разделённые метками `board:kanban`/`board:scrum`. Разные «форкфлоу» (допустимые переходы, маппинг состояний в фазы) заданы в `config/boards.json` и применяются диспетчером/companion при движении тикета; состояния — общий union. В вебе Plane пользователь может вручную перетащить карточку в любое состояние проекта — это ограничение CE; процесс фабрики всё равно проверяет переходы.
- **Аналогия:** в Jira один проект тоже может иметь несколько досок (Scrum + Kanban) с разными фильтрами; воркфлоу там привязан к типу задачи, а не к доске (Atlassian docs/community). Наш вариант — тот же принцип «одна проектная ёмкость, разные представления»; при переходе на Plane Business можно разнести правила по work item type/кастомным workflow.

## Проверка (live, 2026-12-27)

Создан тестовый проект `IDEA` / `Idea`: Plane API — проект, 7 состояний, метки, 10 участников; Django shell — 2 `IssueView` (`Kanban`, `Scrum`) с фильтрами по меткам; Plane Project Pages — страница `Idea — Project Home` (`6507e8c9-8a32-437f-844f-ac2655074396`); ссылки на сессии в `company_role` 10 участников. Повторный запуск не создал дублей.

## Ограничения

- В Plane CE нет публичного API для Views и Pages — Views создаются через `docker exec plane-app-api-1 python manage.py shell`, Project Pages — через `PlanePagesClient` (внутренний API с логином админа и CSRF).
- Нужны админ Plane (`PLANE_ADMIN_EMAIL`, `PLANE_ADMIN_PASSWORD`) и Docker-доступ к контейнеру `plane-app-api-1` (для Views/аккаунтов).
- Фабричный проект `FACTORY` использует ту же однопроектную схему (один проект, вью `Kanban`/`Scrum` по меткам `board:kanban`/`board:scrum`, импорт тикетов из `config/plane.json`). `project:init` создаёт новый проект с той же структурой; **каждый регистрируется в `state/projects/<KEY>.json` со своим `workspace` и per-project состоянием** (`state/projects/<KEY>/workplaces`, `runs`, `plane-tickets.json`, `formal`) — см. `docs/HUMAN-WORKFLOW.md`. Все сессии проекта создаются с `location.directory = workspace проекта`, поэтому OpenCode показывает отдельные проекты; PM-сессия (`product-manager-product-owner`) — точка входа, intake-скилл `team/skills/intake.md`, создание тикета — `ticket:intake`.
