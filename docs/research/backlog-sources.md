# Исследование: Product Backlog и Sprint Backlog (2026-12-26)

Нужно было по 5 источников на тему. Ниже — списки с выводами, которые заложены в `config/backlog.json`, `src/backlog.mjs` и `docs/BACKLOG.md`.

## Продуктовый бэклог (Product Backlog) — 5 статей

1. **Atlassian — «Product backlog: tips for creation & prioritization»** — https://atlassian.com/agile/scrum/backlogs (доступ 2026-12-26).
   Вывод: бэклог — единый упорядоченный список работы, его порядок и есть приоритет; используют MoSCoW/weighted scoring; пересматривают регулярно.
2. **Mountain Goat Software — «Product Backlog»** — https://mountaingoatsoftware.com/agile/product-backlog (доступ 2026-12-26).
   Вывод: DEEP — Detailed appropriately, Emergent, Estimated, Prioritized; чем ближе к верху, тем детальнее.
3. **Mountain Goat Software — «Make the Product Backlog DEEP»** (через Atlassian backlog refinement) — https://atlassian.com/agile/project-management/backlog-refinement-meeting (доступ 2026-12-26).
   Вывод: refining/grooming — регулярная работа: верхние элементы детализируются и оцениваются, нижние остаются крупными.
4. **Atlassian — «Mastering Product Backlogs to Streamline Product Development»** — https://atlassian.com/software/jira/product-discovery/resources/handbook/product-backlog (доступ 2026-12-26).
   Вывод: product backlog — место, где идеи/инсайты/возможности превращаются в приоритеты и связываются с целями (эпики/роадмап), а не просто список тикетов.
5. **Mountain Goat Software — «5 Key Factors for Effective Product Backlog Prioritization»** — https://www.mountaingoatsoftware.com/agile/5-key-factors-for-effective-product-backlog-prioritization (доступ 2026-12-26).
   Вывод: приоритет учитывает ценность, стоимость, обучение, риск и зависимости, а не только «важность».

## Бэклог тикетов спринта (Sprint Backlog / ticket backlog) — 5 статей

1. **Atlassian — «What is a sprint backlog?»** — https://www.atlassian.com/agile/project-management/sprint-backlog (доступ 2026-12-26).
   Вывод: sprint backlog — выбранные на спринт элементы + план их выполнения; обновляется по ходу спринта, но не расширяется без решения.
2. **Atlassian — «Product backlog vs. sprint backlog»** — https://atlassian.com/agile/project-management/sprint-backlog-product-backlog (доступ 2026-12-26).
   Вывод: product backlog — все возможные работы; sprint backlog — подмножество, выбранное на Sprint Planning из верхушки product backlog.
3. **Atlassian — «Sprint Planning»** — https://atlassian.com/agile/scrum/sprint-planning (доступ 2026-12-26).
   Вывод: на планировании команда выбирает элементы из product backlog под ёмкость спринта и раскладывает их на задачи (декомпозиция/оценка).
4. **Atlassian — «Backlog grooming»** — https://atlassian.com/agile/project-management/backlog-grooming (доступ 2026-12-26).
   Вывод: ухоженный приоритизированный бэклог делает планирование спринта быстрым; DEEP применяется к очереди до спринта.
5. **Azure DevOps — «Best practices for Scrum»** — https://learn.microsoft.com/en-us/azure/devops/boards/sprints/best-practices-scrum?view=azure-devops (доступ 2026-12-26).
   Вывод: sprint backlog/board — рабочий инструмент на итерацию; статусы обновляют ежедневно, чтобы графики отражали факт; ёмкость команды — основа выбора.

## Что из этого следует для фабрики

- **Эпик-матрица (`config/epics.json`)** — декомпозиция и трассировка: эпик → user stories с AC, ролью/слотом; отвечает «ЧТО и КЕМ должно быть сделано», не задаёт порядок исполнения.
- **Product Backlog (`config/backlog.json`)** — упорядоченная очередь (порядок = приоритет) с оценкой/скорингом и статусом готовности; владелец Product Manager; отвечает «ЧТО ДЕЛАЕМ СЛЕДУЮЩИМ».
- **Sprint Backlog** — подмножество, выбранное `backlog:plan` из верхушки product backlog под ёмкость спринта; только после этого тикеты распределяются по слотам.
- **DoR** — готовность элемента к спринту (refined, AC/INVEST, оценка, зависимости) — вход в планирование/In Dev.
- **DoD** — готовность к pull request (тесты, companion-pass шагов, чистый diff) — вход в MR; финальная приёмка после QA — отдельный gate `done`.
