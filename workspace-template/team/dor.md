# Definition of Ready (DoR) — готовность к спринту

DoR решает, что готово для спринта (Sprint Planning → In Dev). Владелец: dor-agent. Гейты: dor, plan, decompose.
DoD — отдельная сущность (готовность к pull request): team/dod.md.

## DoR — Definition of Ready

| # | Проверка | Как доказать |
|---|---|---|
| 1 | Конверт полный для своего типа (`bus.md` §2) | `python tools/ticket_lint.py team/tickets/T-NNNN.md` → `[ok]` |
| 2 | Есть `plan_ref` на существующий файл плана | файл открывается, в нём заполнены Situation и Plan |
| 2a | Профильный skill загружен или явно назван как отсутствующий | строка `skill: <id>` в плане |
| 3 | План прошёл Critique, нет `fail` | строка «Итог критики» в плане |
| 4 | У каждого шага плана есть проверяемый Result | команда или ожидаемый вывод, не «сделано» |
| 5 | `estimate_h` не больше дневного лимита роли | число в конверте; шаг ≤ 1 дня |
| 6 | Для `bug`: шаги воспроизведения, `expected`, `actual`, `env` | поля конверта заполнены, а не «см. чат» |
| 7 | Для `story`: AC в GWT, 3–5 штук, `invest: pass` | поле `ac[]` |
| 8 | Гейты названы, `block` отсутствует | поле `gates` |
| 9 | WIP роли не превышен | `team/roster.md`, тикеты в `In Progress` |
| 10 | План несёт конверт протокола: `plan, ticket, role, skill, author_model`; тикет совпадает | `python tools/protocol_gate.py <тикет> --stage dor` |
| 11 | План проверен слепым free-субагентом: `stage: plan`, `pass`, модель ≠ автор | `python tools/protocol_gate.py <тикет> --stage plan` |
| 12 | Декомпозиция: каждый шаг покрыт подзадачей с DoD-критерием из фрейма и командой; проверена отдельным запуском | `python tools/protocol_gate.py <тикет> --stage decompose` |
| 13 | Архитектурный гейт: проверены `team/adr/PRINCIPLES.md`; при триггере — `ADR-NNNN` в статусе `Accepted`, указан в тикете/плане, пройдено ревью `architect-review` | `node src/cli.mjs adrs:check`; `config/adrs.json`; `team/adr/ADR-NNNN.md` |

Пункты 1, 2 и 6 проверяются линтером; 3–5, 7–9 — оркестратором до выдачи тикета;
10–13 — гейтом протокола/архитектурой. Каждая команда гейта кумулятивна; переход `To Do → In Progress`
разрешён только после кода 0 на `--stage decompose`, иначе тикет не готов.
