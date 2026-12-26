# Фактический жизненный цикл тикетов (2026-12-27)

Код работает в **однопроектной схеме Plane**: один проект `FACTORY` (`Factory`, workspace `flexale`)
содержит оба борда. Kanban и Scrum — это сохранённые Board View внутри `FACTORY`, отфильтрованные
по меткам `board:kanban` и `board:scrum`; набор состояний общий:
`To Do, In Progress, In Dev, In Review, In QA, Blocked, Done`.

Живой конвейер привязан к workspace `../Diplom` (`team/tickets/T-NNNN.md`, 215 тикетов;
mapping `state/plane-tickets.json`: `T-NNNN → {issueId, projectId, board, state}`).
Старые отдельные проекты `SPRINT`/`KANBAN` удалены из Plane; активны только `FACTORY` и тестовый
`IDEA` (созданный `project:init` по той же однопроектной схеме).

## Общие правила

- **Источник истины состояния — Plane**: `PlaneBoard.currentState` читает issue через API;
  `applyState` обновляет состояние issue в Plane и зеркалит `state:` в локальный `.md` (нужен
  Python-гейтам). Локальный файл также нужен воркерам/проверяющим как описание тикета.
- **Триггеры:** Plane webhook `POST /hooks/plane` (HMAC `X-Plane-Signature`) отвечает `202` и
  вызывает `tickOnce`; плюс `serve` тикает каждые 2 секунды. `busy` блокирует параллельный тик
  того же тикета; фаза со статусом `run.phases[phase].status = done|blocked` повторно не запускается.
- **Создание тикета:** локальный `team/tickets/T-NNNN.md` с `dispatch: auto` → `plane:bootstrap
  --apply` создаёт issue в **единственном** проекте `FACTORY`, ставит метки `factory-auto` (если
  `dispatch: auto`) и `board:kanban`/`board:scrum` по слоту/владельцу, пишет mapping с полем
  `board`. Тикет, созданный только в UI Plane, диспетчер не увидит: `tickOnce` сканирует
  `team/tickets/T-*.md`.
- **Кто двигает тикет:** воркер (сессия слота) не двигает состояние; `restoreStateIfChanged`
  откатывает изменение состояния и пишет `stateGuard`. Состояние переводит **companion**
  (`Dispatcher`) после гейтов фазы. Исключение — GitLab webhook: меняет состояние по событиям MR.
- **Фазы и переходы:** `config/boards.json` (`stateToPhase`, `advance`) и fallback
  `config/factory.json`. Поле `board` из mapping выбирает нужную карту состояний/фаз.
  Набор `transitions` в `boards.json` — описание/валидация, сам `Dispatcher` его не проверяет.
- **Гейты:** `python tools/protocol_gate.py <ticket> --stage dor|plan|decompose|steps|done` и
  `tools/ticket_lint.py`. Слепые проверки — отдельные слоты `verifier-plan-critic`,
  `verifier-decompose-critic`, `verifier-step-critic` (в live active: `fox-verifier`,
  `owl-verifier`, `bear-verifier`); вердикт — JSON в плане, `verifier_model` должен совпадать с
  моделью проверяющего и отличаться от автора.

## Пример А. Создание user story в Kanban (`T-1001`)

### Слой 1: PBR-рефинмент (Product Backlog Refinement)

```
New ──▶ Refining ──▶ Review ──▶ Ready (DoR)
          │              │
          └──▶ Blocked ◀─┘
```

| Шаг | Кто | Что | Артефакт |
|---|---|---|---|
| `New` | `discovery-researcher` | инсайт/идея | элемент `config/backlog.json` (`PB-NNN`) |
| `Refining` | `business-analyst` | story + AC GWT, бизнес-правила, BPMN | `config/epics.json` + `PB-NNN` |
| `Review` | `system-analyst` | контракты API, модель данных, NFR | те же + проверки SA |
| `Ready` | `product-manager` | порядок, WSJF/RICE, решение DoR, цель/тип спринта | `status: ready`, `refinement: Ready` |
| `Blocked` | любой | нужен `blockedReason` | возврат в `Refining`/`Review` |

`Ready` = DoR (`config/criteria/dor.json`): story в эпик-матрице, AC GWT, оценка/приоритет,
план проверен companion, декомпозиция проверена. **Фактически** `src/refinement.mjs` — валидатор
(`refinement:check`) и рендер (`refinement:board`); `Dispatcher` по элементам `config/backlog.json`
не будит роли, в Plane колонки `New/Refining/Review/Blocked/Ready` не являются состояниями
проекта. Сейчас `config/backlog.json` пуст (0 элементов).

### Слой 2: тикет на Kanban-борде

Пример: `T-1001` (`owner: business-analyst`, `area: business-analyst-bpmn-processes`,
`type: story|task`, `dispatch: auto`, `state: To Do`). `plane:bootstrap --apply` создаёт issue в
`FACTORY` с меткой `board:kanban`; во вью `Kanban` карточка видна, в `Scrum` — нет.

| Шаг | Где | Что реально происходит |
|---|---|---|
| 1. Создание | локально → Plane | `T-1001.md` → `plane:bootstrap --apply` → issue в `FACTORY` (`board:kanban`) + mapping `{board: "kanban"}` |
| 2. `To Do → In Progress` | Plane view `Kanban` | карточку двигает человек/API; webhook `/hooks/plane` или тик 2 с читает state `In Progress`; `boards.kanban.stateToPhase` → `build` |
| 3. `phasePlan` | dispatcher + BA | нужен слот `business-analyst-bpmn-processes` в статусе `active` (иначе `requireActiveSlot` падает). Воркер пишет `team/plans/P-NNNN.md` и `plan_ref`; гейт `dor` (≤2 попыток); слепой `verifier-plan-critic` → JSON `pass`; гейт `plan`; слепой `verifier-decompose-critic`; гейт `decompose` |
| 4. `phaseExecute` | dispatcher + BA | по шагам `## 2. Plan`: воркер заполняет `### Шаг n` (S/T/A/R) и запускает проверку; после каждого шага слепой `verifier-step-critic`; затем гейт `steps` |
| 5. StateGuard | dispatcher | если воркер менял state — откат на `In Progress` |
| 6. Companion-переход | dispatcher | `boards.kanban.advance.build = "Done"` → Plane issue `In Progress → Done`, локальный `state: Done`; run фиксирует переход `by: companion, phase: build, board: kanban` |
| 7. `Done → close` | dispatcher | следующий тик: `stateToPhase.Done = close` → `runPhase("close")` → проверка `protocol_gate --stage done`; состояние не меняется |

Фактические особенности Kanban-ветки:

- Companion переводит `In Progress` **сразу в `Done`**, минуя `In Review`; `In Review` в
  `stateToPhase` Kanban нет — ручной перевод туда не запускает фазу.
- `gate done` (evidence + `reviewed_by` не автор) проверяется **после** перевода в `Done`:
  если не пройден, `run.phases.close.status = blocked`, но карточка остаётся `Done`.
- `epics:check`, `backlog:check`, `refinement:check` диспетчер сам не запускает — это отдельные
  проверки результата BA/PM.

## Пример Б. Реализация другой user story в Sprint (`T-1002`)

`T-1002` (`owner: backend-dev`, `area: backend-dev-auth`, `type: story`, `sprint: S-101`,
`dispatch: auto`, `state: To Do`) создаётся в том же `FACTORY`, но с меткой `board:scrum`; виден
во вью `Scrum`. Готовая story из Product Backlog выбирается в спринт:
`backlog:plan --sprint S-101 --type feature --goal "…" --apply`.

| Шаг | Plane state | Что реально происходит |
|---|---|---|
| 1. Создание | `To Do` | локальный `T-1002.md` → `plane:bootstrap --apply` → issue в `FACTORY` (`board:scrum`) + mapping `{board: "sprint"}` |
| 2. Запуск | `In Dev` | человек/companion двигает карточку в `In Dev`; webhook/тик → `boards.sprint.stateToPhase.In Dev = build` |
| 3. План и декомпозиция | `In Dev` | воркер слота `backend-dev-auth` (`lynx-backend-dev`, active) пишет план; `phasePlan`: `dor` → слепой `verifier-plan-critic` → `plan` → слепой `verifier-decompose-critic` → `decompose` (по 2 попытки) |
| 4. Шаги | `In Dev` | `phaseExecute`: шаги плана, заполнение STAR, команда проверки, слепой `verifier-step-critic` на каждый шаг, затем `gate steps` |
| 5. StateGuard | `In Dev` | попытка воркера сменить state откатывается |
| 6. Companion advance | `In Dev → In Review` | `boards.sprint.advance.build = "In Review"` → Plane issue переведён в `In Review`, локальный `state:` зеркалится; `run.build = done` |
| 7. MR | `In Review` / `In QA` / `In Dev` | `src/gitlab.mjs` + `/hooks/gitlab`: MR open/reopen с `T-1002` из `In Dev` → `In Review` + advisory `FACTORY-REVIEW` одному коллеге той же позиции; MR merged → `In QA`; MR closed без merge из `In Review` → `In Dev`. Живого GitLab нет: ветки/MR агенты сами не создают; обработчик проверен unit-тестами |
| 8. Приёмка | `In QA` | `stateToPhase.In QA = accept` → `phaseAccept`: нужен active `qa-manual-explorer-1` (`wolf-qa`); QA заполняет `## Доказательства`, ставит `reviewed_by: qa-manual-explorer-1` и `verifier: "pass (DoD)"`, проходит `gate done` (≤2 попыток) |
| 9. Companion advance | `In QA → Done` | `boards.sprint.advance.accept = "Done"` → Plane `Done`, локальный `state: Done`, переход `by: companion, phase: accept` |
| 10. Закрытие | `Done` | `stateToPhase.Done = close` → `runPhase("close")` → `gate done`; состояние не меняется, `run.close = done` |

`Blocked` не отображается в фазу — тикет ждёт. Возврат `In Review → In Dev` / `In QA → In Dev`
описан в `boards.json`, но из-за `run.phases[phase].status = done` повторный `build` на том же
`run` будет пропущен: для переделки нужно сбрасывать/удалять запись run. `In Review` без события
GitLab сам по себе ничего не запускает.

## Live-подтверждение

- `T-0230` в `FACTORY`: mapping `{board: "sprint", state: "Done"}`, issue есть; в старом прогоне
  `state/runs/T-0230.json` содержит `plan`, `execute`, `build`, `accept`, `close` = done и
  переходы `In Dev → In Review` (companion, build), `In QA → Done` (companion, accept).
- `plane:status`: проект `FACTORY`, 7 состояний, метки `board:scrum`, `board:kanban`,
  `factory-auto`, 215 issues; во вью `Kanban` 87 issues, в `Scrum` 128.
- Старые проекты `SPRINT`, `KANBAN`, `FLEXA` удалены (soft-delete в Plane).

## Что ещё не готово

1. Целевой проект `IDEA` из `project:init` имеет свою однопроектную структуру (один проект, 2
   вью, 10 аккаунтов), но конвейер `PlaneBoard`/`bootstrap` привязан к `config/plane.json`
   (`FACTORY`): импорта тикетов и mapping для произвольного нового проекта пока нет.
2. 10 аккаунтов/сессий `project:init` — `initialized`, не `active`: до Teach/активации
   `requireActiveSlot` не даст запустить фазу; в live active только старые слоты
   (`backend-dev-auth`, `backend-dev-ai`, `qa-manual-explorer-1`, три verifier).
3. PBR-рефинмент (`New → Refining → Review → Ready`) — только схема/валидатор, без диспетчера.
4. GitLab-flow (MR open/merge/close, advisory-ревью) не live; агенты не создают ветки/MR.
5. Возвраты в `In Dev`/`In Progress` не переигрывают уже `done`-фазу без сброса run.
