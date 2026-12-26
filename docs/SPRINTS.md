# Спринты и скрам-церемонии

Дата: 2026-12-26. Спринт — единица работы с **целью** (`goal`), типом и ёмкостью. Типы заданы в `config/sprint-types.json`, реестр — `config/sprints.json`.

## Типы спринтов

| Тип | Назначение | Разрешённые элементы бэклога | Церемонии |
|---|---|---|---|
| **pbr** | Реализация функционала: новые user stories и change requests (изменение бизнес-логики, контрактов, API, данных) | `story`, `change_request`, `task`, `spike` | Sprint Planning → Backlog Refinement (PBR) → Sprint Review → Retrospective |
| **management-supply** (maintenance/support) | Поддерживающий: закрытие багов, поиск багов, техдолг, стабильность | `bug`, `tech_debt`, `task` | Sprint Planning → Bug triage / bug hunt → Sprint Review → Retrospective |

Общее: `ceremonies_common` = Sprint Planning, Sprint Review, Retrospective; у каждого спринта обязательны `id` (`S-NN`), `type`, `goal`, `status` (`planned|active|closed`), `capacity_h > 0`.

## Как выбираются элементы

1. **Product Backlog** (`config/backlog.json`) — упорядоченная очередь PM; `ready`-элементы отранжированы `order`, score (WSJF/RICE), есть `estimate`, `role`, `area`, ссылки на эпик/стори или CR.
2. **Sprint Planning**: `backlog:plan --sprint S-NN --type pbr|management-supply --goal "…" --capacity N --apply` берёт `ready`-элементы строго по `order`, пропуская типы, не разрешённые типу спринта; считает ёмкость; пишет `config/backlog.json` (`in_sprint`, `sprint`), синхронизирует story в эпик-матрице, пишет `config/sprints.json` и `state/planning/S-NN.json`.
3. **DoR** (`config/criteria/dor.json`) — готовность элемента к спринту; **DoD** (`config/criteria/dod.json`) — готовность к pull request; финальная приёмка после MR/QA — отдельный gate `done`.
4. Внутри спринта производственные роли идут по sprint-доске: `To Do → In Dev → In Review → In QA → Blocked → Done`.

## Команды

```sh
node src/cli.mjs change-requests:check
node src/cli.mjs backlog:plan --sprint S-114 --type pbr --goal "Auth MVP" --capacity 40 --apply
node src/cli.mjs sprints:check
```

Обе проверки входят в `make check` (offline). Источники по спринтам/бэклогу — `docs/research/backlog-sources.md`, по change requests — `docs/research/change-requests.md`.
