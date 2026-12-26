# Фактический жизненный цикл тикетов (2026-12-27)

Ниже — что **реально делает код** `flexale-factory`, а не целевая схема. Живой конвейер сейчас
работает с workspace `../Diplom` (`team/tickets/T-NNNN.md` с `dispatch: auto`, mapping
`state/plane-tickets.json`) и **legacy-схемой фабрики из двух отдельных проектов Plane**:
`SPRINT` (`Factory Sprint`) и `KANBAN` (`Factory Kanban`) — они заданы в `config/plane.json`.
Это не борды целевого проекта. В новой схеме `project:init` один проект (например `IDEA`)
содержит две сохранённые Board-вью `Kanban`/`Scrum`, отфильтрованные по меткам
`board:kanban`/`board:scrum` внутри одного проекта. Эти две схемы пока не сведены: тикеты,
созданные `plane:bootstrap`, попадают только в legacy-проекты `SPRINT`/`KANBAN`.

Тикеты создаются локальным `.md` → `plane:bootstrap --apply` создаёт issue в Plane и mapping.
Тикет, созданный только в UI Plane, диспетчер не видит: `tickOnce` сканирует
`team/tickets/T-*.md` и затем обновляет состояние через Plane API.

Новый проект `IDEA`, созданный `project:init`, пока не привязан к конвейеру: в
`state/plane-tickets.json` нет его тикетов, `config/plane.json` всё ещё указывает на
`SPRINT`/`KANBAN`, а 10 созданных аккаунтов/сессий имеют статус `initialized` (не `active`).
Пока слот не `active`, `Dispatcher.requireActiveSlot` завершит любую фазу ошибкой.

## Общие правила

- **Источник истины состояния — Plane** (если `PlaneBoard` подключён): `currentState` читает
  issue через API; `applyState` обновляет issue в Plane и зеркалит `state:` в локальный `.md`
  (нужен Python-гейтам). Без Plane fallback — `state:` в файле тикета.
- **Триггеры:** Plane webhook `POST /hooks/plane` (HMAC `X-Plane-Signature`) отвечает `202` и
  вызывает `tickOnce`; кроме этого `serve` вызывает `tickOnce` каждые 2 секунды. `busy` не даёт
  двум тикам обрабатывать один тикет; фаза с `run.phases[phase].status = done|blocked`
  повторно не запускается.
- **Кто двигает тикет:** воркер (сессия слота) не двигает состояние; если он изменил `state`
  в файле/Plane, `restoreStateIfChanged` возвращает исходное состояние и пишет `stateGuard`.
  Состояние переводит **companion** (`Dispatcher`) только после прохождения гейтов фазы.
  Исключение — GitLab webhook: он меняет состояние по событиям MR (см. пример Б).
- **Фазы и переходы:** определяются `config/boards.json` (`stateToPhase`, `advance`) и
  `config/factory.json` (`stateToPhase`, `advance` — fallback). Набор `transitions` в
  `boards.json` — описание/валидация, сам `Dispatcher` его не проверяет.
- **Гейты:** Python `tools/protocol_gate.py <ticket> --stage dor|plan|decompose|steps|done`
  и `tools/ticket_lint.py`. Слепые проверки делают отдельные слоты `verifier-plan-critic`,
  `verifier-decompose-critic`, `verifier-step-critic` (в live active: `fox-verifier`,
  `owl-verifier`, `bear-verifier`); вердикт — JSON-блок в плане, `verifier_model` должен
  совпадать с моделью проверяющего и отличаться от автора.

## Пример А. Создание user story в Kanban (`T-1001`)

Есть два слоя, и они пока не сшиты автоматически.

### Слой 1: PBR-рефинмент (Product Backlog Refinement)

Канонический поток из `config/refinement.json`:

```
New ──▶ Refining ──▶ Review ──▶ Ready (DoR)
          │              │
          └──▶ Blocked ◀─┘
```

| Шаг | Кто | Что | Артефакт |
|---|---|---|---|
| `New` | `discovery-researcher` | инсайт/идея | элемент `config/backlog.json` (`PB-NNN`) |
| `Refining` | `business-analyst` | story + AC GWT, бизнес-правила, BPMN | `config/epics.json` (story) + `PB-NNN` |
| `Review` | `system-analyst` | контракты API, модель данных, NFR | те же + проверки `system-analyst` |
| `Ready` | `product-manager` | порядок, WSJF/RICE, решение DoR, цель/тип спринта | `status: ready`, `refinement: Ready` |
| `Blocked` | любой | нужен `blockedReason` | возврат в `Refining`/`Review` |

`Ready` = DoR (`config/criteria/dor.json`): story в эпик-матрице, AC GWT, оценка и приоритет,
план проверен companion, декомпозиция проверена. **Фактически** `src/refinement.mjs` — это
валидатор (`refinement:check`) и рендер доски (`refinement:board`); `Dispatcher` по элементам
`config/backlog.json` не будит роли, а в Plane колонки `New/Refining/Review/Blocked/Ready`
не являются состояниями проекта. Сейчас `config/backlog.json` пуст (0 элементов), поэтому шаги
PBR-слоя выполняются вручную/через `refinement:check`.

### Слой 2: тикет на Kanban-борде

Если работа BA/PM/SA по созданию story заведена как тикет `T-1001` (`owner: business-analyst`,
`area: business-analyst-bpmn-processes`, `type: story|task`, `dispatch: auto`, `state: To Do`):

| Шаг | Где | Что реально происходит |
|---|---|---|
| 1. Создание | локально | `team/tickets/T-1001.md` → `plane:bootstrap --apply` в текущей legacy-схеме создаёт issue в проекте `KANBAN` (`Factory Kanban`) и mapping в `state/plane-tickets.json`. Для нового проекта `IDEA` это не работает: `bootstrap` знает только `SPRINT`/`KANBAN` из `config/plane.json`. В целевой схеме issue должен создаваться в проекте `IDEA` с меткой `board:kanban` и попадать в Kanban-вью этого проекта — импорт/маппинг для `IDEA` не реализованы |
| 2. `To Do → In Progress` | Plane UI/API | человек двигает карточку; webhook `/hooks/plane` (или 2-секундный тик) читает Plane state `In Progress`; `boards.kanban.stateToPhase` даёт фазу `build` |
| 3. `phasePlan` | dispatcher + BA | нужен слот `business-analyst-bpmn-processes` в статусе `active` (сейчас в live он `initialized` — фаза упадёт). Воркер пишет `team/plans/P-NNNN.md` и `plan_ref`; гейт `dor` (≤2 попыток); слепой `verifier-plan-critic` → JSON `pass`; гейт `plan`; слепой `verifier-decompose-critic`; гейт `decompose` |
| 4. `phaseExecute` | dispatcher + BA | по шагам из таблицы `## 2. Plan`: воркер заполняет `### Шаг n` (S/T/A/R) и запускает команду проверки; после каждого шага слепой `verifier-step-critic`; затем гейт `steps` |
| 5. StateGuard | dispatcher | если воркер менял state — откат на `In Progress` |
| 6. Companion-переход | dispatcher | `boards.kanban.advance.build = "Done"` → Plane issue `In Progress → Done` (локальный `state:` тоже `Done`), в run пишется переход `by: companion, phase: build` |
| 7. `Done → close` | dispatcher | следующий тик: `stateToPhase.Done = close` → `runPhase("close")` → только повторная проверка `protocol_gate --stage done`; состояние не меняется |

Фактические особенности Kanban-ветки:

- Companion переводит `In Progress` **сразу в `Done`**, минуя `In Review`; `In Review` в
  `stateToPhase` Kanban нет — ручной перевод в `In Review` не запускает никакую фазу.
- `gate done` (evidence + `reviewed_by` не автор) проверяется уже **после** перевода в `Done`:
  если он не пройден, `run.phases.close.status = blocked`, но карточка остаётся в `Done`.
- `epics:check`, `backlog:check`, `refinement:check` диспетчер сам не запускает — это отдельные
  проверки результата работы BA/PM.

## Пример Б. Реализация другой user story в Sprint (`T-1002`)

`T-1002` — отдельный тикет реализации (`owner: backend-dev`, `area: backend-dev-auth`,
`type: story`, `sprint: S-101`, `dispatch: auto`, `state: To Do`). Готовая story из Product
Backlog должна быть выбрана в спринт (`backlog:plan --sprint S-101 --type feature --goal "…"
--apply`); связь story↔тикет — через поле `tickets` элемента бэклога.

| Шаг | Plane state | Что реально происходит |
|---|---|---|
| 1. Создание/вход | `To Do` | локальный `T-1002.md` → `plane:bootstrap --apply` в текущей legacy-схеме создаёт issue в проекте `SPRINT` (`Factory Sprint`); mapping сохраняется. Для `IDEA` нужно было бы создать issue в этом же проекте с меткой `board:scrum` — это пока не реализовано |
| 2. Запуск | `In Dev` | человек/companion переводит карточку в Plane `In Dev`; webhook/тик читает состояние; `boards.sprint.stateToPhase.In Dev = build` |
| 3. План и декомпозиция | `In Dev` | воркер слота (`backend-dev-auth` должен быть `active`; в live `lynx-backend-dev` active) пишет план и проходит `phasePlan`: `dor` → слепой `verifier-plan-critic` → `plan` → слепой `verifier-decompose-critic` → `decompose` (по 2 попытки) |
| 4. Шаги | `In Dev` | `phaseExecute`: шаги из плана, заполнение STAR, команда проверки, слепой `verifier-step-critic` на каждый шаг, затем `gate steps` |
| 5. StateGuard | `In Dev` | попытка воркера сменить `state` откатывается |
| 6. Companion advance | `In Dev → In Review` | `boards.sprint.advance.build = "In Review"` → Plane issue переведён в `In Review`, локальный `state:` зеркалится; run.build = done. На этом реализация по протоколу готова к MR |
| 7. MR | `In Review` / `In QA` / `In Dev` | code path `src/gitlab.mjs` + `/hooks/gitlab`: MR open/reopen с `T-1002` в названии/ветке из `In Dev` → `In Review` + `FACTORY-REVIEW` одному коллеге той же позиции (advisory); MR merged → `In QA`; MR closed без merge из `In Review` → `In Dev`. Живого GitLab нет: ветки/MR агенты сами не создают; обработчик проверен unit-тестами |
| 8. Приёмка | `In QA` | `stateToPhase.In QA = accept` → `phaseAccept`: нужен active `qa-manual-explorer-1` (`wolf-qa` active); QA заполняет `## Доказательства`, ставит `reviewed_by: qa-manual-explorer-1` и `verifier: "pass (DoD)"`, проходит `gate done` (≤2 попыток) |
| 9. Companion advance | `In QA → Done` | `boards.sprint.advance.accept = "Done"` → Plane `Done`, локальный `state: Done`, переход `by: companion, phase: accept` |
| 10. Закрытие | `Done` | `stateToPhase.Done = close` → `runPhase("close")` → `gate done`; состояние не меняется, run.close = done |

`Blocked` и возвраты: в `stateToPhase` спринта `Blocked` не отображается в фазу — тикет просто
ждёт; возврат `In Review → In Dev` или `In QA → In Dev` в `boards.json` описан, но из-за
`run.phases[phase].status = done` повторный `build` на том же `run` будет пропущен: для
переделки нужно сбрасывать/удалять запись run или менять состояние так, чтобы фаза была новой.
`In Review` сам по себе (без события GitLab) не запускает обработчик; ждёт merge/close.

## Live-подтверждение

`T-0230` (SPRINT, mapping `dbca0d10-5d09-4509-8a59-f65678159940`) прошёл через этот код:
`state/runs/T-0230.json` содержит `plan`, `execute`, `build`, `accept`, `close` = done и
переходы `In Dev → In Review` (companion, build) и `In QA → Done` (companion, accept); в Plane
issue в состоянии `Done`. Это единичный live-smoke; после него полный прогон на объединённом
проекте `IDEA` не выполнялся.

## Что фактически не готово для нового проекта `IDEA`

1. Нет привязки тикетов нового проекта к Plane-проекту `IDEA` (mapping и `PlaneBoard` смотрят
   на старые `SPRINT`/`KANBAN`), нет импорта `T-*` в `IDEA` и меток `board:kanban`/`board:scrum`
   на issues (без них карточка не попадёт в сохранённую Board-вью). В целевом проекте нет и не
   должно быть отдельных проектов `KANBAN`/`SPRINT`: обе доски — Views внутри одного `IDEA`.
2. 10 аккаунтов/сессий `project:init` — `initialized`, не `active`: до Teach/активации
   `requireActiveSlot` не даст запустить ни одну фазу; в live active только старые слоты
   (`backend-dev-auth`, `backend-dev-ai`, `qa-manual-explorer-1`, три verifier).
3. PBR-рефинмент (`New → Refining → Review → Ready`) не имеет диспетчера/вебхуков; это только
   схема+валидатор.
4. GitLab-flow (MR open/merge/close, advisory-ревью) не live; агенты не создают ветки/MR.
5. Возвраты в `In Dev`/`In Progress` не переигрывают уже `done`-фазу без сброса run.
