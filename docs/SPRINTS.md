# Спринты, скрам-церемонии и PBR в Kanban

Дата: 2026-12-26. **PBR = Product Backlog Refinement — это церемония, а не тип спринта.** Спринт — единица работы с целью (`goal`), типом, ёмкостью и реестром `config/sprints.json`.

## Типы спринтов (`config/sprint-types.json`)

| Тип | Название | Что делаем | Разрешённые элементы бэклога |
|---|---|---|---|
| `feature` | Feature Sprint | новые user stories + change requests (изменение бизнес-логики, контрактов, API, данных) | `story`, `change_request`, `task`, `spike` |
| `maintenance` | Maintenance Sprint (management supply / support) | поддержка и стабильность: закрытие багов, поиск багов, техдолг, мелкие улучшения | `bug`, `tech_debt`, `task` |
| `hybrid` | Hybrid Sprint | гибрид: фичи + поддержка в одном спринте; цель фиксирует фокус и пропорцию | `story`, `change_request`, `bug`, `tech_debt`, `task`, `spike` |

Scrum.org «Special Sprints» предупреждает: специальные типы допустимы, но у каждого спринта должна быть одна цель и инкремент; поэтому `goal` обязателен, а `hybrid` явно описывает смешанный фокус.

## Скрам-церемонии (`config/ceremonies.json`)

| id | Церемония | Когда | Владелец | Артефакты |
|---|---|---|---|---|
| `sprint-planning` | **Sprint Planning** | начало спринта | `product-manager` | `config/sprints.json`, `state/planning/S-NN.json`, `config/backlog.json` |
| `product-backlog-refinement` | **Product Backlog Refinement (PBR)** | непрерывно/регулярно в Kanban, не привязан к границе спринта | `product-manager` + `business-analyst`, `system-analyst`, `discovery-researcher` | `config/backlog.json`, `config/refinement.json`, `config/epics.json` |
| `sprint-review` | **Sprint Review** | конец спринта | `product-manager` | `team/templates/review.md`, `state/reviews/S-NN.json` |
| `retrospective` | Retrospective | конец спринта | `product-manager` | `team/templates/retro.md` |
| `daily-scrum` | Daily Scrum (асинхронно) | ежедневно | `product-manager` | `state/runs/*.json` |

Спринт-тип ссылается на id церемоний; `ceremonies:check` валит отсутствие обязательных (`sprint-planning`, `product-backlog-refinement`, `sprint-review`, `retrospective`) и неизвестные id/владельцев.

## PBR в Kanban: рефинмент от BA/SA/architect/PM (`config/refinement.json`)

Рефинмент идёт **не спринтами**, а непрерывным Kanban-потоком по элементам product backlog:

```
New ──▶ Refining ──▶ Review ──▶ Ready (DoR)
          │              │
          └──▶ Blocked ◀─┘
```

| Роль | Где в потоке | Что делает |
|---|---|---|
| `discovery-researcher` | feeds `New` | приносит инсайты/источники (Science, Forbes, …), сырые идеи |
| `business-analyst` | `Refining` | бизнес-правила, user story + AC GWT, BPMN/state-машины, описание change request |
| `system-analyst` | `Review` | контракты API, модель данных, NFR, системные ограничения |
| `architect` | `Review` (параллельно SA) | архитектурные принципы, границы/контексты, паттерны, tech choice, ADR |
| `product-manager` | `Ready` | порядок product backlog, WSJF/RICE, решение Ready (DoR), цель и тип спринта |

- Состояние элемента: `item.refinement` ∈ `New|Refining|Review|Blocked|Ready`; если не задано — выводится из `item.status` (`new→New`, `refining→Refining`, `ready|in_sprint|done→Ready`).
- `Blocked` требует `blockedReason`. `Ready` = DoR (`config/criteria/dor.json`): story/CR в эпик-матрице, AC GWT, оценка/приоритет, план/декомпозиция проверены companion.
- `architect` работает на `Review` параллельно с `system-analyst`: архитектурные принципы, границы, паттерны, tech choice и ADR; `Ready` только после обоих. ADR-тикет и `ADR-NNNN` обязательны при архитектурном триггере (`Accepted`).
- Готовые (`Ready`) элементы затем попадают в Sprint Planning (`backlog:plan --sprint S-NN --type feature|maintenance|hybrid --goal "…"`).

## Команды

```sh
node src/cli.mjs ceremonies:check
node src/cli.mjs refinement:check
node src/cli.mjs refinement:board        # колонки Kanban рефинмента
node src/cli.mjs sprints:check
node src/cli.mjs backlog:plan --sprint S-114 --type feature --goal "Auth MVP" --capacity 40 --apply
```

Источники: `docs/research/ceremonies-refinement.md`, `docs/research/backlog-sources.md`, `docs/research/change-requests.md`.
