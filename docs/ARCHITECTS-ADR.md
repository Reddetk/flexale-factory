# Архитекторы и ADR: рабочая модель

Дата: 2026-12-27. Реализовано в `config/workplaces.json`, `config/boards.json`,
`config/refinement.json`, `config/criteria/dor.json`, `config/adrs.json`, `src/adr.mjs`,
`workspace-template/team/frames/architect.md`, `workspace-template/team/adr/`.

## 1. Где архитекторы

Позиция **`architect`** — на **Kanban-доске** (`board: kanban`), не в Sprint-конвейере.
Два слота:
- `architect-solution` — общая архитектура, границы модулей/контекстов, стек, паттерны,
  quality attributes/NFR, безопасность/регуляторика; ведёт принципы и пишет ADR;
- `architect-review` — независимое ревью ADR и архитектурно значимых решений
  (автор ≠ ревьюер).

WIP 2; фрейм `team/frames/architect.md`; MCP `drawio`, `open-notebook`, `browse`, `github`.

Почему Kanban: архитектура решается до и между спринтами (discovery, PBR, change request,
общие принципы). В Sprint-конвейере архитектор стал бы узким горлышком. Sprint-тикет при
архитектурном вопросе поднимает ADR-тикет на Kanban и уходит в `Blocked`.

`initial-team.json` остаётся 10 человек (лимит Scrum Guide); архитекторы — shared Kanban-роль
фабрики. Если архитектор нужен внутри стартовой команды проекта, её состав придётся
пересобрать (например, объединить UX/UI) — это отдельное решение.

## 2. Место в PBR

Поток Kanban-рефинмента: `New (discovery-researcher) → Refining (BA) → Review → Ready (PM)`.
На этапе **`Review` работают параллельно**:
- `system-analyst` — контракты API, модель данных, интеграции, NFR;
- `architect` — архитектурные принципы, границы, паттерны, tech choice, ADR.

`Ready` у PM только если пройдены оба: SA и architect. Архитектурный триггер требует
`Accepted` ADR до `Ready` (и до входа в Sprint при `adr_required`).

Триггеры ADR: новый модуль/сервис/контекст, смена хранилища/схемы данных, внешняя интеграция
или протокол, auth/security/ПДн, межмодульный контракт, новый стек/библиотека,
инфраструктура/deploy, архитектурно значимый NFR, отклонение от принципа.

## 3. ADR: работа и документ

- **Тикет `type: adr`** на Kanban — единица работы архитектора; поля `decision`,
  `alternatives`, `consequences`, `sourcing_level` уже поддерживаются `ticket_lint.py`.
  Связи: story/CR, `principles`, `supersedes`.
- **Документ** `team/adr/ADR-NNNN.md` по шаблону `team/adr/ADR-0000-template.md`: контекст,
  решение, ≥2 альтернативы, последствия, принципы, миграция/откат, ссылки. Git — источник
  истины; читаемая копия публикуется в Plane Project Pages (`<Project> → Architecture → ADR-NNNN`).
- **Принципы** `team/adr/PRINCIPLES.md` (`P-01…P-07`): правило + как проверить; изменение — новым ADR.
- **Реестр** `config/adrs.json`: `id`, `title`, `status` (`Proposed|Accepted|Rejected|Superseded`),
  `date`, `ticket`, `author`, `reviewer`, `principles`, `doc`, `supersedes`, `superseded_by`.
  Проверка `node src/cli.mjs adrs:check` (в `make check`).

Жизненный цикл:
1. `Proposed` — `architect-solution` пишет ADR и тикет; альтернативы ≥2, последствия, откат.
2. `Review` — `architect-review` + SA; автор ≠ ревьюер; замечания закрываются.
3. `Accepted` — документ обязателен; тикет ADR закрывается; ссылка обязательна в story/CR.
4. `Superseded` — старое решение не переписывается: новый ADR ссылается через `supersedes`,
   старый получает `superseded_by`.

Гейты (процесс зафиксирован; автоматическая проверка структуры реестра — `adrs:check` в `make check`):
- DoR R-07 (`config/criteria/dor.json`): архитектурно значимый элемент проверен architect;
  при триггере есть `Accepted` ADR, указанный в тикете/плане, принципы не нарушены.
  **Enforcement R-07 реализован**: `src/r07.mjs` (`checkR07`) в `Dispatcher.runPhase` блокирует
  фазу до вызова агентов (run → `blocked`), и `tools/protocol_gate.py` (`_r07_errors`) проверяет
  стадии `dor` и `plan`; триггеры — `arch_triggers`/`arch_required`/`adr_required` или ключевые
  слова в title/scope/done_when/теле тикета (`новый модуль`, `api-contract`, `миграция`, `auth`,
  `security`, `ПДн`, `инфраструктура`, `deploy`, `bootstrap`, `NFR`, `SLA`); ссылка — `adr: ADR-NNNN`
  в шапке или `ADR-NNNN` в тикете/плане; реестр — `config/adrs.json` (или `FACTORY_ADRS_FILE`).
  Live 2026-12-27: `protocol_gate.py --self-test` 10/10 (Accepted пропускает, без ADR/Proposed —
  R-07 fail), `T-0233` dor/plan/done — ok; unit `test/r07.test.mjs` (включая блокировку фазы).
- Sprint: при обнаружении архитектурного отклонения тикет → `Blocked` + новый ADR-тикет Kanban;
  после `Accepted` возврат в работу. Для live GitLab целевое правило: архитектурно значимые MR
  (auth/security/migration/api-contract/infra) требуют approve `architect-review` в дополнение к DoD.

## 4. Что уже проверяется

- `workplaces:check --offline`: 16 позиций / 35 слотов; `architect` на Kanban.
- `boards:check`: Kanban 6 позиций (включая `architect`).
- `refinement:check`: `architect` обязателен в потоке PBR; работает на Kanban.
- `adrs:check`: реестр ADR, статусы, author/reviewer, ссылки supersedes.
- `criteria:check`: DoR 7 пунктов (R-07 — архитектура/ADR).
- `npm test`: тесты `test/adr.test.mjs`, `test/refinement.test.mjs`, `test/workplaces.test.mjs`.
- Не сделано в этом шаге: автоматический enforcement R-07 в `protocol_gate.py`/диспетчере,
  найм/Teach `architect-solution`/`architect-review` в live OpenCode, live-правило approve в GitLab.
