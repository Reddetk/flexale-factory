# Flexale Factory — технический справочник

> Подробное описание возможностей, модулей и команд. Для первого знакомства начните с [README](../README.md).
> Актуальные проверки: `make check` и `make test`; состояние живого контура — `make status`.

## Формальная верификация (formal-verify, PDD Kit)

- `config/formal.json` — opt-in гейт: включается полем `formal_verify: tla` в шапке тикета;
  backend `tla`, команда `pdd-kit`, модели в `team/formal/<ticketId>/`, таймаут 300 с.
- `src/formal.mjs` — `requestedFormalBackend`, `discoverFormalSpecs`, `runFormalCheck`,
  `parseFormalVerdict`, `validateFormalConfig`; запускает `pdd-kit tool tla tlc`,
  пишет ledger `state/formal/<ticketId>.json`, различает `PASS / COUNTEREXAMPLE / UNCHECKED / ERROR /
  missing-spec / disabled`.
- `Dispatcher`: `runFormalGate` после `phaseExecute` в `build`, повторно в `accept` (если нет PASS),
  отдельная фаза `prove`, evidence в `FACTORY-DOD`; провал блокирует `build` (state не двигается)
  или возвращает `accept` в rework; при rework `run.formal` очищается. Промпт `plan` требует
  TLA+-модель для `formal_verify`-тикетов. `materializePlaneTicket` переносит `formal_verify` и
  `formal_model` из описания Plane.
- CLI: `formal:check --ticket T-NNNN [--workspace ...] [--no-write]`, `make formal-check T=...`.
- Live: PDD Kit 0.0.20 + TLA Tools 1.7.4; TLC `PASS` (431 состояние, 2948 generated, depth 9);
  mutation benchmark — 5/5 дефектов модели пойманы `COUNTEREXAMPLE`; пилот 3×2 — см.
  `docs/FORMAL-VERIFY.md` и `experiments/formal-verify/RESULTS.md`.

## Проекты в OpenCode (per-project workspace + PM)

- `src/projects.mjs` — реестр `state/projects/<KEY>.json` (`workspace`, `plane`, `team`, `pm`),
  `state/projects/<KEY>/{workplaces,runs,plane-tickets.json,formal,runner-seen.json}`,
  `ensureProjectWorkspace` (копия `workspace-template`, `git init`), `projectPm`.
- `project:init` принимает `--workspace` (по умолчанию `projects/<KEY>`), создаёт/дополняет
  workspace, пишет `team/project.json`, создаёт сессии команды в workspace проекта, хранит
  `workplaces` в `state/projects/<KEY>/`, PM-ссылку — в `state/projects/<KEY>.json`.
- `hireSlot`/`ensureStaff`/`teachCheck`/`Dispatcher`/`PlaneBoard`/`runner` принимают
  `stateDir` (и `projectKey`/`projectId`); `PlaneBoard` умеет `onlyDefault`/`projectId`;
  `startProjectRouter` (`src/router.mjs`) поднимает внутренние серверы per-project и роутит
  `/hooks/plane` по project id, `/hooks/gitlab` и `/dispatch` по тикету/проекту.
- CLI: `projects:list`, `project:pm --key KEY`, `ticket:intake --project KEY --title ...`
  (`src/ticket-intake.mjs`: Plane issue + локальный тикет + mapping), `serve --project KEY`.
- PM intake: `workspace-template/team/skills/intake.md` + `team/frames/po.md` обязанность 0;
  `factory.intake-skill` в инструкциях PM-сессии; shell-разрешение `node *src/cli.mjs ticket:intake *`.
- Тесты: `test/projects.test.mjs`, `test/ticket-intake.test.mjs`, `test/router.test.mjs`;
  всего 111 тестов. Подробно — `docs/HUMAN-WORKFLOW.md`.
- Telegram: `.opencode/skills/factory-ops/SKILL.md` (оператор проектов в OpenCode/Telegram),
  `scripts/install-telegram-commands.mjs` (local-command `/factory_projects` для
  `@grinev/opencode-telegram-bot`), `make new-project NAME=... KEY=...`, `docs/TELEGRAM.md`.

## Что уже есть

- `config/models.json` — **фасад моделей**: алиасы `llm:<tier>:<caps>` и пользовательские имена,
  `assignments`, резолвер сверяет с живым каталогом OpenCode; снимок `config/catalog.snapshot.json`.
  Дорогие модели (Claude Sonnet / `llm:high`) удалены: рабочее пространство использует только
  `deepseek-v4.1-flash`, `qwen4`/free-модели и `iceman-contributor-free`.
- `config/boards.json` — **две доски в одном Plane-проекте** (`FACTORY`, `:8088`):
  - **Kanban** — обеспечивающие роли: `discovery-researcher`, `product-manager`, `business-analyst`,
    `system-analyst`, **`architect`** (2 слота: `solution`/`review`), `devops`; непрерывный поток,
    состояния `To Do → In Progress → In Review → In QA → Done` (Kanban: build в In Progress,
    accept в In QA после merge авто-MR, companion-переходы `In Progress→In Review→In QA→Done`).
  - **Sprint conveyor** — производственные роли: дизайн (`ux`, `brand`, `ui`), `qa`, `frontend-dev`,
    `backend-dev`, assurance (`dor-agent`, `dod-agent`, `verifier`, `vision-verifier`); состояния
    `To Do → In Dev → In Review → In QA → Done` (+ `Blocked`), ветки `In Review → In Dev` и
    `In QA → In Dev`; фазы `Sprint Planning → Sprint Teach → Execution → Sprint Review → Retrospective → Closed`.
  - **DoR и DoD — две отдельные сущности:** `config/criteria/dor.json` (owner `dor-agent`, 7 пунктов,
    R-07 — архитектура/ADR) и `config/criteria/dod.json` (owner `dod-agent`, 10 пунктов);
    `criteria:check` проверяет раздельность владельцев/gates/пунктов.
- `config/plane.json`, `src/plane.mjs`, `src/plane-board.mjs`, `src/plane-bootstrap.mjs` — **Plane как
  источник истины тикетов**: один проект `FACTORY` с общим набором состояний, features
  `module/cycle/views/pages=true`, 17 меток (`board:kanban`/`board:scrum`, `factory-auto`, `type:*`,
  `priority:P0..P3`), 3 Saved View (`Kanban`, `Scrum`, `All work items`), модули и циклы;
  `plane:bootstrap --apply` идемпотентно создаёт структуру и импортирует `team/tickets/T-*.md`
  (215 шт.) с mapping `T-NNNN → {issueId, projectId, board, state}` в `state/plane-tickets.json`;
  `plane:status` проверяет проект/метки/модули/циклы/issues. **Автоматизация:** webhook
  `/hooks/plane` (HMAC) — основной триггер: payload `issue` (`data.id`, `data.state.name`) находит
  тикет через `findByIssueId`, edge-trigger (`state/runner-seen.json`) запускает фазу при смене
  состояния; polling fallback — раз в `factory.planePollMs` (5 мин); `dispatch: manual` — opt-out.
  Диспетчер читает state из Plane API и переводит issue только после `pass` companion.
- `src/plane-pages.mjs` — **Project Pages в Plane** (self-hosted v1.5.3): фасад `PlanePagesClient`
  над внутренним API Plane (CSRF/login админа, cookie-сессия, `GET/POST/PATCH/DELETE` страниц
  проекта, `ensurePage`); `project:init` создаёт Project Page `<NAME> — Project Home`. Нужны
  `PLANE_ADMIN_EMAIL`, `PLANE_ADMIN_PASSWORD`.
- `src/project-init.mjs` + `config/initial-team.json` — **инициализация проекта с нуля**:
  один Plane-проект (7 состояний, features `module/cycle/views/pages=true`, 17 меток, 3 View:
  `Kanban`/`Scrum`/`All work items`, 4 стартовых модуля, стартовый цикл `S-01`), 10 отдельных
  Plane-аккаунтов команды (каждый = OpenCode-сессия; в `company_role` ссылка на сессию), Project
  Page в Plane; состав — по Scrum Guide 2020 (≤10). Подробно — `docs/PROJECT-INIT.md`.
- `config/adrs.json`, `src/adr.mjs`, `workspace-template/team/frames/architect.md`,
  `workspace-template/team/adr/` — **архитекторы и ADR**: `architect` на Kanban, PBR `Review`
  параллельно с SA; `team/adr/PRINCIPLES.md` (`P-01…P-07`), шаблон `ADR-0000-template.md`, реестр
  `config/adrs.json`, `adrs:check`; `team/adr/ADR-NNNN.md`; статусы
  `Proposed|Accepted|Rejected|Superseded`; `supersedes`/`superseded_by`; DoR R-07. Модель —
  `docs/ARCHITECTS-ADR.md`.
- `config/refinement.json`, `src/refinement.mjs`, `src/pbr.mjs` — **PBR (Product Backlog Refinement)** в Kanban:
  `New → Refining (BA) → Review (SA + architect) → Ready (PM, DoR)` (+ `Blocked`);
  `refinement:check`, `refinement:board`, **`pbr:tick --apply`** (`pbrAuto: true`, `pbrPollMs: 30000` в `serve`):
  сканирует `config/backlog.json`, будит ответственные active-слоты по колонкам (`New` → researcher,
  `Refining` → BA, `Review` → SA + architect, `Ready` → PM), шлёт `FACTORY-TICKET stage:pbr`,
  принимает JSON-решение, валидирует переход через `refinement.json` и обновляет backlog;
  `state/pbr.json` хранит обработанные сигнатуры. Live 2026-12-27 на тестовом `PB-902`:
  BA `Refining → Review`, SA+architect `Review → Ready`, PM `Ready → Refining` (все ответы JSON).
- `config/sprint-types.json`, `config/sprints.json`, `config/ceremonies.json`,
  `config/change-requests.json`, `config/epics.json`, `config/backlog.json` + `src/`-валидаторы —
  типы спринтов `feature|maintenance|hybrid`, церемонии, change request, эпик-матрица, Product
  Backlog (WSJF/RICE, `backlog:plan --sprint S-NN --apply`); описания — `docs/SPRINTS.md`,
  `docs/BACKLOG.md`.
- `config/workplaces.json` — **штатное расписание**: 16 позиций / 35 слотов (Kanban 6 / Sprint 10),
  отделы, специализации, `board`, фрейм, модель-алиас, MCP, shell, skills, Teach.
- `src/cli.mjs`, `src/hire.mjs`, `src/runner.mjs`, `src/dispatch.mjs` — проверки/найм/Teach,
  dispatcher фаз (`plan → execute → accept → close`), HTTP `/health`, `/dispatch`, `/hooks/plane`,
  `/hooks/gitlab`, stateGuard (воркер не меняет state тикета), companion-переходы.
- `src/gitlab.mjs` + `POST /hooks/gitlab` + `src/gitlab-poll.mjs` — **GitLab MR-поток**: live
  проект `gitlab.com/igar.makhnach/flexale-factory` (project access token в gitignored `.env`);
  poller каждые 15 с (`GITLAB_BASE_URL`/`GITLAB_PROJECT_ID`/`GITLAB_TOKEN`) применяет MR open →
  `In Review`, close → `In Dev`, merge → `In QA`; webhook `/hooks/gitlab` поддерживается как
  fallback/для self-hosted GitLab. Live-проверка 2026-12-27: MR !1 open→In Review, close→In Dev;
  MR !2 open→In Review, merge→In QA на `T-0232` (`dispatch: manual`, без запуска агентов).
  Агенты сами ветки/MR: `src/gitlab-auto.mjs` + `config/factory.json → gitlabAutoMr: true` —
  после pass шагов build и перехода companion в `In Review` диспетчер идемпотентно создаёт ветку
  `T-NNNN-auto` из `main`, коммитит файлы из `mr_files` шапки тикета и открывает MR
  (`gitlab:mr T-NNNN --apply`, `gitlab:merge --mr N --apply`); повторный запуск не плодит
  коммиты/MR; live E2E T-0233 проверяет цепочку целиком.
- `src/docs-sync.mjs`: `diff`-docs — `docs:publish [--apply] --home --ticket T-NNNN --adr ADR-NNNN`
  публикует/обновляет тикет (+план) и ADR в Plane Project Pages; `docs:check --live` проверяет
  Home и страницы для всех проектов из `state/projects` и mapping; `Dispatcher` при
  `factory.docsSync=true` обновляет страницу тикета после успешной фазы. **DoR R-08** добавлен.
- `node src/cli.mjs staff:ensure --apply` (`make staff-ensure`): нанимает/переиспользует все 35
  слотов, создаёт scaffold `SKILL.md` при отсутствии и активирует (`Teach`); live: **35/35 active**.
  `project:init` также активирует 10 стартовых сессий (scaffold + Teach) вместо `initialized`.
- `src/ceremonies-auto.mjs` — **автоматизация скрам-церемоний для LLM-агентов**: Daily Scrum
  не генерируется (статус виден в Plane/`state/runs`); расписание: planned/active → Sprint Planning,
  active после `end_date` → Review+Retro, closed → Planning/Review/Retro; артефакты JSON+MD в
  `state/planning/S-NN.*`, `state/reviews/S-NN.*`, `state/retro/S-NN.*`; оценка в **story points**
  (`capacity_sp`, `planned_points`, `reference_tasks`, `unestimated`; Review — `points_planned`,
  `points_done`, `estimate_accuracy_pct`); ledger `state/ceremonies-state.json`, проверка
  `ceremonies:artifacts`; в `serve` — `ceremoniesAuto` каждые `ceremoniesPollMs` (5 мин).
- `src/estimation.mjs` + `config/estimation.json` — **кросс-эстимация story points**: на планировании/
  рефайнменте выбираются **3 эталонные задачи** (`reference: true` → done → равномерно по шкале),
  активные роли BA/SA/architect/PM независимо голосуют (промпт `FACTORY-TICKET stage:estimation`),
  итог — медиана голосов, округлённая к шкале Фибоначчи `1..89`; `estimation:tick --apply` пишет
  `points` в `config/backlog.json` и голоса в `state/estimation.json`; в `serve` — `estimationAuto`
  (`estimationPollMs` 2 мин); `config/backlog.json` — `capacity_per_sprint_sp: 2000` (2000 SP =
  спринт), `backlog:plan` пропускает ready-элементы без `points`; правила — `team/estimation.md`.
- `src/vision.mjs` + `config/vision.json` + `tools/vision_render.py` — **vision-verifier**: рендер
  BPMN/state-machine JSON-спек (`diagrams/*.json`) в SVG/PNG (Pillow, шрифт с кириллицей,
  квадратичные кривые и автоподбор стороны/места подписи без наложений) и проверка изображения
  локальным `basalt/qwen4` **напрямую** через OpenAI-compatible `/v1/chat/completions`
  (`image_url` data URL, без системного промпта OpenCode): `~2.5k` токенов промпта при
  `n_ctx=12288`, ответ за ~4–8 с. Fallback на слот (`dispatcher.ask`) только при
  `fallbackToSlot: true`; в `Dispatcher.ask` — fail-fast на `error`/`outcome=failed`/провал
  компактации (без 5 холостых итераций). Вердикт JSON (`verdict: pass|fail`, `missing`,
  `reasons`, `engine`) в `state/vision.json`; `vision:validate`, `vision:tick --apply`.
  Live 2026-12-27: `factory-build-flow.bpmn` + `factory-sprint-lifecycle.state-machine` — оба
  `pass` через `qwen4-direct` (2.5k prompt/500 completion токенов, 16 с на две диаграммы);
  глобальный конфиг Qwen приведён к фактическому `limit: {context: 12288, output: 2048}`.
- **Реальные реестры фабрики (2026-12-27)**: `config/epics.json` — 2 эпика / 5 user stories
  (live E2E тикета, авто-ветки/MR агентов, R-07/ADR, bootstrap Plane, IDEA-тикеты);
  `config/backlog.json` — 8 элементов (5 ready-целей + 3 эталона 1/8/34 SP), `points` выставлены
  live-кросс-эстимацией 4 ролей (медианы 34/13/8/13/13 SP) в `state/estimation.json`;
  `config/sprints.json` — спринт **S-01** (feature, planned, `capacity_sp: 2000`,
  `planned_points: 81`, 5 элементов), артефакт `state/planning/S-01.json/.md`;
  `config/adrs.json` — ADR-0001/0002/0003 Accepted (+ документы в `team/adr/`, ADR-0002/0003
  опубликованы в Plane Project Pages live), `config/change-requests.json` — CR-001..003 proposed.
  PBR-автодиспетчер не будит элементы `in_sprint`/`done` (102 теста).
- **DoD-агент live + GitLab evidence**: `hireSlot` теперь сверяет модель/агента живой сессии с разрешённой и
  пересоздаёт сессию при расхождении (старая архивируется); `staff:ensure --only dod-agent --apply`
  пересоздал `dod-agent-dod-criteria` на `opencode-go/deepseek-v4.1-flash`. В `phaseAccept`
  диспетчер подтягивает факты MR из GitLab API (`getMrEvidence`: state merged, ветка, файлы/diff)
  и передаёт их в `FACTORY-DOD` (`buildDodPrompt`): DoD оценивает D-09/D-04 по GitLab MR, а не по
  локальному workspace git. Live 2026-12-27 (T-0236): `[accept] dod-agent — {"verdict":"pass",...}`
  (ранее по T-0233 был advisory fail из-за расхождения репозиториев).
- **Enforcement R-07** (`src/r07.mjs`, `Dispatcher.runPhase`, `tools/protocol_gate.py` стадии
  dor/plan, `FACTORY_ADRS_FILE`): архитектурный триггер без Accepted ADR блокирует фазу (`run.blocked`)
  и гейт; ссылка `ADR-NNNN` в шапке/тикете/плане; self-test 10/10 + `test/r07.test.mjs` (102 теста).
- **`src/staff-auto.mjs` → автономный найм/активация + реальный авто-Teach**: `ensureStaff`
  вызывается автоматически из `serve` на старте и по таймеру (`staffAuto: true`, `staffPollMs: 300000`)
  и из `project:init --apply`: нанимает отсутствующие слоты, пересоздаёт сессии с неверной
  моделью/агентом; для новых/неактивных не-`tools_denied` слотов отправляет `FACTORY-TEACH`
  (`teachPrompt`) в OpenCode-сессию, ждёт ответ (`waitTeachReply`), проверяет `SKILL.md`
  (`validateTeachSkill`: размер, `http(s)`-источники, привязка к роли/слоту) и только затем
  `teachCheck` → `active`; при ошибке слот остаётся `initialized`, `failed++`. Ручной
  `staff:ensure --apply` не обязателен. Live 2026-12-27: удалены state и skill `qa-manual-explorer-2`
  → рестарт `serve` → `[staff-auto] qa-manual-explorer-2: запуск реального Teach …` →
  `нанят -> active (Teach)`; агент создал `SKILL.md` 6290 B с `https://…` источниками,
  `active=35/35, ошибок=0`.
- **Advisory review авто-MR** (`src/gitlab-poll.mjs`): если MR открыт, когда тикет уже `In Review`
  (авто-ветка создаётся после companion-перехода), poller всё равно шлёт `FACTORY-REVIEW`
  коллеге той же должности (`architect-solution → architect-review` и т.п.) без смены state;
  повторная рассылка исключена ledger `state/gitlab-reviews.json`. Live 2026-12-27: MR !9 по
  T-0238 (branch `T-0238-review`) → `[gitlab-poll] T-0238: advisory review -> 1 reviewer`,
  коллега `architect-review` получил `FACTORY-REVIEW {"ticket":"T-0238","mr_iid":"9",...}`.
- **Надёжность webhook-событий** (`src/runner.mjs`): `createEventQueue` откладывает события
  (`Done`/`In QA`), пришедшие пока тикет `busy`, и выполняет их сразу после освобождения (больше
  не нужен ручной `dispatch --phase close`); `createSerialLock` сериализует `materializePlaneTicket`,
  чтобы параллельные webhook-и не плодили дубли `T-ID`/mapping (исправлен инцидент с T-0237/T-0238/T-0239);
  в webhook полное issue из Plane API даёт `name` для корректного T-ID; `project:init` синхронизирует
  описание/metadata существующих starter-issue (включая `mr_files`).
- **`project:init` IDEA**: создаёт 4 стартовых тикета по модулям в цикле S-01 + связи
  `moduleLinks=4/cycleLinks=4` (идемпотентно); в описании есть `owner/area/sprint/done_when/mr_files`;
  `materializePlaneTicket` тянет полное issue из Plane API, сохраняет эти поля и пишет локальный тикет;
  watch-цикл `serve` исполняет IDEA-тикет при переходе `In Dev` → `build`. Live T-0236 прошёл
  полный цикл: build → авто-ветка `T-0236-auto` / GitLab MR !4 → merge → In QA → accept (QA evidence,
  DoD pass с GitLab evidence) → Done → close; Project Page обновлена. `T-0237` (acceptance)
  прошёл build → авто-MR !5 → merge → In QA → accept → Done, а `Done → close` сработал
  автоматически через event queue (без ручного `dispatch --phase close`); DoD по T-0237 —
  advisory fail только из-за исторического несоответствия owner/plan (QA сам себя проверял),
  в стартовом шаблоне acceptance owner исправлен на `product-manager`, reviewer — QA.
  Чистый повтор приёмки **T-0239** (owner `product-manager` ≠ reviewer `qa-manual-explorer-1`,
  deliverable `docs/idea-starter-acceptance-2.md`, MR !10 merged): build → In Review → In QA →
  accept → **DoD `verdict:pass`** (D-01..D-10, GitLab MR !10 evidence) → Done → close автоматически.
- **Bootstrap локального Plane** (`src/plane-local.mjs`, `plane:up [--apply]`, `make plane-up`):
  идемпотентно проверяет/поднимает контейнеры (`setup.sh install/start`), правит `plane.env`
  (`localhost:8088`, `WEBHOOK_ALLOWED_HOSTS`, секреты), через ORM обеспечивает admin/workspace/
  `APIToken`/`Webhook` (`issue=true`), обновляет `.env` (секреты не логируются), запускает
  `plane:bootstrap --apply` + `plane:status`; `importTickets` не импортирует тикет, уже
  принадлежащий другому Plane-проекту (IDEA). Live 2026-12-27: повторный запуск —
  `webhook=8be59823… (обновлён)`, `plane:bootstrap создано 0, пропущено 219`, `plane:status ok`
  (`issues=218`); 102 unit-теста (включая fake `setup.sh start` и миграцию `.env`).
- `src/pbr.mjs` — **PBR-автодиспетчер** (`pbrAuto` в `serve`, `pbr:tick`): будит New/Refining/Review/Ready
  ответственные слоты (researcher/BA/SA+architect/PM), применяет JSON-решение с валидацией
  `refinement.json`; live на тестовом PB-902: `Refining→Review→Ready→Refining`.
- `scripts/start-factory.mjs`, `scripts/install-autostart.ps1` — подъём локального контура и
  автозапуск после перезагрузки Windows.
- `workspace-template/` — протокол, `dor.md`, `dod.md`, фреймы (включая `architect.md`),
  ADR-шаблон и принципы, шаблоны плана/review/retro, Python-гейты `tools/*.py`.

## Команды

```sh
make doctor               # проверка окружения (offline)
make check                # offline-валидация: модели по снимку, штат, доски, DoR/DoD, ADR, эпики...
make test                 # unit-тесты (node --test)
make up                   # поднять локальный контур: Plane/OpenCode -> dispatcher :4310
make status               # проверить Plane, OpenCode и dispatcher
make autostart            # установить автозапуск фабрики при входе в Windows
make workspace-init       # создать ./workspace из workspace-template
make workspace-check      # проверить workspace и фреймы (включая team/adr)
make hire-dry             # dry-run найма по снимку (35 слотов)
make check-live           # live: OpenCode каталог + MCP + workspace + doctor --live
make hire                 # живой найм (WORKSPACE=../Diplom)
make serve                # диспетчер + вебхуки (:4310, Plane webhook)
make plane-status         # проверить проект FACTORY/состояния/метки/issues
make plane-bootstrap      # dry-run синка структуры/тикетов в Plane
make plane-bootstrap-apply # применить в Plane (проект, состояния, метки, вью, импорт тикетов)
make project-init NAME=Idea KEY=IDEA         # dry-run инициализации проекта (Plane)
make project-init-apply NAME=Idea KEY=IDEA   # создать Plane-проект, 2 борды, команду и Project Page
make dispatch T=T-0230 PHASE=build   # одна фаза вручную
make catalog-snapshot     # обновить config/catalog.snapshot.json
```

Документация: `docs/REPRODUCIBILITY.md`, `docs/TICKET-LIFECYCLE.md`, `docs/ARCHITECTS-ADR.md`,
`docs/PROJECT-INIT.md`, `docs/SPRINTS.md`, `docs/BACKLOG.md`, `deploy/plane/README.md`.

Эквиваленты без make:

```sh
node src/cli.mjs check
node src/cli.mjs workplaces:list
node src/cli.mjs boards:check
node src/cli.mjs criteria:check
node src/cli.mjs adrs:check
node src/cli.mjs epics:check
node src/cli.mjs models:list
node src/cli.mjs models:assign ba-llm opencode-go/deepseek-v4.1-flash --capability llm:mid:text+tools
node src/cli.mjs models:assign ba-llm auto
node src/cli.mjs workplaces:link business-analyst ba-llm
node src/cli.mjs hire --only business-analyst
node src/cli.mjs hire --apply --only business-analyst
node src/cli.mjs teach:check --apply
node src/cli.mjs ingest
node src/cli.mjs plane:status
node src/cli.mjs plane:bootstrap --apply
node src/cli.mjs dispatch --ticket T-0230 --phase plan|execute|accept|close
node src/cli.mjs project:init --name Idea --key IDEA --apply
node src/cli.mjs serve
node scripts/start-factory.mjs --status
npm test
```

## Триггеры и переходы

- Человек/PO двигает карточку в Plane (`In Progress` для Kanban, `In Dev` для Sprint) → фаза `build`:
  план → слепые проверки плана/декомпозиции → STAR-шаги → проверки шагов.
- Companion-переходы только после `pass` гейтов: Kanban `In Progress → Done`; Sprint
  `In Dev → In Review`; `In QA → accept` → `Done`; `Done → close`.
- Воркер не двигает тикет: при попытке изменить `state` диспетчер откатывает (`stateGuard`).
  Имена сессий — `<animal>-<position>`.
- Актуальные детали и ограничения — `docs/TICKET-LIFECYCLE.md`.
- GitLab MR (когда поднят): open/reopen → `In Review` + advisory-ревью коллеги; merge → `In QA`;
  close без merge → `In Dev`.
