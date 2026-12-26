# Исследование: Change Request (CR) — изменение бизнес-логики и контрактов (2026-12-26)

Change Request — не «ещё одна стори», а зафиксированное изменение бизнес-правила, контракта/API, данных или процесса; у него есть причина, влияние, approval и трассировка в тикеты.

1. **Atlassian — IT Change Management: ITIL Framework & Best Practices** — https://atlassian.com/itsm/change-management (доступ 2026-12-26).
   Вывод: у изменения есть оценка риска, влияния на системы, план внедрения и отката; процесс должен быть простым и автоматизированным.
2. **Atlassian — 10 IT Change Management Best Practices** — https://atlassian.com/itsm/change-management/best-practices (доступ 2026-12-26).
   Вывод: маленькие обратимые изменения, стандартизированные типы, collaboration вместо тяжёлого CAB.
3. **Cflow — ITIL Change Management: steps** — https://www.cflowapps.com/itil-change-management/ (доступ 2026-12-26).
   Вывод: цикл: submit request → evaluate risk → approve → implement → review outcome.
4. **Freshworks — ITIL Change Management** — https://freshworks.com/itil/change-management (доступ 2026-12-26).
   Вывод: RFC содержит причину, оценку риска, влияние, ресурсы; после внедрения — проверка результата.
5. **Microsoft Azure DevOps — Scrum best practices** — https://learn.microsoft.com/en-us/azure/devops/boards/sprints/best-practices-scrum?view=azure-devops (доступ 2026-12-26).
   Вывод: для изменений/багов важен отдельный учёт и приоритизация в бэклоге, а не смешивание с фичами без границ.

## Как это отражено в фабрике

- Реестр `config/change-requests.json`: id `CR-NNN`, `kind` (`business-logic|contract-api|data|process`), `title`, `description`, `rationale`, `impact`, `status` (`proposed|approved|rejected|implemented`), `approvedBy`, `tickets[]`.
- В product backlog — элемент `type: "change_request"` с обязательной ссылкой `changeRequest: "CR-NNN"`.
- CR допускается в спринтах типа **PBR** (реализация функционала); в **MANAGEMENT SUPPLY** — баги/техдолг/задачи.
- Проверка: `change-requests:check` (входит в `make check`).
