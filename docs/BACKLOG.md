# Эпик-матрица, Product Backlog и Sprint Backlog

Дата: 2026-12-26. Источники: `docs/research/backlog-sources.md` (по 5 статей на тему).

## Три разные сущности (не путать)

| Сущность | Где | На какой вопрос отвечает | Владелец | Порядок? |
|---|---|---|---|---|
| **Эпик-матрица** | `config/epics.json` | **ЧТО и КЕМ** должно быть сделано: эпик → user stories (As/I want/So that + GWT AC) → role/area → tickets | Product Manager (декомпозиция) | Нет, это дерево трассировки |
| **Product Backlog** | `config/backlog.json` | **ЧТО ДЕЛАЕМ СЛЕДУЮЩИМ**: одна упорядоченная очередь работы | Product Manager | Да, `order` 1..N = приоритет |
| **Sprint Backlog** | `state/planning/S-NN.json` (результат `backlog:plan`) | **ЧТО В ЭТОМ СПРИНТЕ**: подмножество ready-элементов продукта под ёмкость, распределённое по слотам | PM + команда на Sprint Planning | Да, по порядку product backlog |

Эпик-матрица **не** является бэклогом: в ней нет приоритета/очереди, и по ней нельзя «раздавать задачи» — она только показывает состав и связи. Раздача задач идёт **только по порядку Product Backlog**: сначала верхние `ready`-элементы, пока хватает ёмкости спринта; эпик-матрица даёт для них AC, роль и слот.

## DoR / DoD / приёмка — три разных порога

- **DoR (`config/criteria/dor.json`, владелец `dor-agent`)** — что готово **для спринта**: story в эпик-матрице, AC/done_when в GWT, INVEST, оценка/приоритет в product backlog, план и декомпозиция проверены companion. Гейты: `dor`, `plan`, `decompose`.
- **DoD (`config/criteria/dod.json`, владелец живой `dod-agent`)** — что готово **для pull request**: AC реализованы и покрыты тестами, красный→зелёный, линтеры/сборка/`go vet` зелёные, diff чистый (нет секретов/ПДн/мусора), контракты обновлены, evidence/STAR готовы, ветка содержит T-NNNN. Гейт: `steps`.
- **Финальная приёмка (`gate done`)** — после MR/QA: evidence, `reviewed_by ≠ owner`, QA/DoD-проверка; это не DoD, а отдельный порог `Done`.

## Обязательный функционал Product Manager

1. **Вести product backlog**: один упорядоченный список, без дублей story/ticket, ссылки на эпик-матрицу.
2. **DEEP**: верхний элемент (order 1) обязан быть `ready` (не `new/refining`); у каждого элемента оценка и приоритет.
3. **Скоринг**: `priority.method` = `wsjf` (costOfDelay / jobSize) или `rice` ((reach × impact × confidence) / effort); валидатор считает score сам.
4. **Связь с эпик-матрицей**: story-элемент обязан ссылаться на существующую story из `config/epics.json` с AC; epic совпадает; role/area — валидный слот должности.
5. **Sprint Planning**: `backlog:plan` берёт `ready`-элементы строго по `order`, пока `points` (story points, шкала `config/estimation.json`) помещается в ёмкость `capacity_per_sprint_sp`/`capacity_sp` (2000 SP = спринт); элементы без `points` пропускаются с причиной «нужна кросс-эстимация» (`estimation:tick --apply`: 3 эталонные задачи + независимые голоса BA/SA/architect/PM → медиана). Распределяет по слотам (`area`); по `--apply` пишет `status: in_sprint`, `sprint: S-NN` в бэклог, синхронизирует story в эпик-матрице и создаёт `state/planning/S-NN.json`.
6. **DoR-контроль**: элемент уходит в спринт только `ready` и после DoR-гейтов; DoD — только перед MR; `Done` — после приёмки.

## Команды

```sh
node src/cli.mjs backlog:check
node src/cli.mjs backlog:list
node src/cli.mjs backlog:plan --sprint S-114 --capacity 40          # dry-run
node src/cli.mjs backlog:plan --sprint S-114 --capacity 40 --apply  # записать
```

`backlog:check` входит в `make check` (offline).

## Типы спринтов и change requests

- Спринт — единица работы с целью (`goal`), типом и ёмкостью: `feature` — новые user stories и `change_request` (изменение бизнес-логики/контрактов/API/данных); `maintenance` (management-supply/support) — `bug`, `tech_debt`, `task`; `hybrid` — фичи + поддержка (все типы). **PBR (Product Backlog Refinement) — это церемония, а не тип спринта** (`config/ceremonies.json`).
- Рефинмент в Kanban (`config/refinement.json`): колонки `New → Refining → Review → Ready` (+ `Blocked`), роли discovery-researcher → BA → SA → PM; `refinement:check`, `refinement:board`.
- Реестры: `config/sprint-types.json`, `config/sprints.json`, `config/ceremonies.json`, `config/refinement.json`, `config/change-requests.json`; подробно — `docs/SPRINTS.md`.
- `backlog:plan --sprint S-NN --type feature|maintenance|hybrid --goal "…" --capacity N --apply` пропускает только типы, разрешённые типу спринта, и пишет спринт в реестр.
- `change_request` в бэклоге обязан ссылаться на `CR-NNN` из `config/change-requests.json`; `change-requests:check`, `sprints:check`, `ceremonies:check`, `refinement:check` входят в `make check`.
