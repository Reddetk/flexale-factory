# Исследование: PBR, скрам-церемонии и рефинмент в Kanban (2026-12-26)

1. **Scrum.org — Product Backlog Refinement** — https://scrum.org/resources/product-backlog-refinement (доступ 2026-12-26).
   Вывод: refinement — непрерывная работа команды с product backlog items до состояния «ready»; это не отдельный тип спринта.
2. **Scrum.org — Effective Refinement, Part I** — https://scrum.org/resources/blog/effective-refinement-part-i (доступ 2026-12-26).
   Вывод: рефинмент всей командой/ролями лучше «отправки представителей» — иначе handoff и размывание информации.
3. **Scrum.org — Introduction to the Scrum Events** — https://www.scrum.org/resources/introduction-scrum-events (доступ 2026-12-26).
   Вывод: пять событий: Sprint, Sprint Planning, Daily Scrum, Sprint Review, Retrospective; Planning и Review — обязательные точки границы спринта.
4. **Scrum.org — Product Backlog Management with Upstream Kanban** — https://scrum.org/resources/blog/product-backlog-management-upstream-kanban-chaos-clarity (доступ 2026-12-26).
   Вывод: upstream Kanban (поток до спринта) с явными колонками и WIP — способ управлять рефинментом без спринтов.
5. **NextAgile — Product Backlog Refinement: Best Practices** — https://nextagile.ai/blogs/agile/product-backlog-refinement (доступ 2026-12-26).
   Вывод: в Scrum refinement — активность внутри спринта; в Kanban — непрерывный поток обновления бэклога.
6. **Scrum.org — Special Sprints: Agile Banditry or Risk Management?** — https://scrum.org/resources/blog/special-sprints-agile-banditry-or-risk-management (доступ 2026-12-26).
   Вывод: специальные спринты (bug-fix, hardening и т.п.) допустимы, но требуют явной цели и меры; гибрид явно фиксирует фокус.

## Что заложено в фабрику

- PBR — церемония в `config/ceremonies.json` (`product-backlog-refinement`), а не тип спринта.
- Типы спринтов: `feature`, `maintenance` (management supply/support), `hybrid` (`config/sprint-types.json`).
- Рефинмент в Kanban: `config/refinement.json` — колонки `New → Refining → Review → Ready` (+ `Blocked`), роли discovery/BA/SA/PM; проверка `refinement:check`, доска `refinement:board`.
