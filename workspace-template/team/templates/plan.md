---
plan: P-0000
ticket: T-0000
role: <role>
skill: <id> | нет (причина)
author_model: opencode-go/deepseek-v4.1-flash
---

# P-0000 — план шага

## 1. Situation

Что дано: тикет, вход, ограничения. 1–2 строки. Ничего сверх своего конверта.

## 2. Plan

| # | Task | Action | Result | Est |
|---|---|---|---|---|
| 1 | | | | 2 ч |
| 2 | | | | 3 ч |

Итого: N ч при `estimate_h: M` — N ≤ M, иначе оценка поднимается, а не подгоняется.

### 2.1. Декомпозиция (DoD шага + проверка)

| # | Подзадача | DoD-критерий (из чек-листа фрейма) | Проверка (команда) |
|---|---|---|---|
| 1.1 | | | `` `…` `` |

Каждый шаг покрыт минимум одной строкой. Критерий — наблюдаемый факт (число, файл,
exit 0), не «сделано».

## 3. Critique

| # | Критерий | Стандарт | Вердикт | Что поменять |
|---|---|---|---|---|
| 1 | AC покрыты шагами | BDD / GWT | pass | — |
| 2 | у каждого шага проверяемый Result | DoD | pass | — |
| 3 | L0–L2 пройдены | Sourcing ladder | pass | — |
| 4 | риски и план Б | ISO 31000 | pass | — |
| 5 | антипаттерны роли | Brown et al.; `team/frames/<role>.md` | pass | — |
| 6 | WIP не превышен | Kanban | pass | — |
| 7 | профильный skill загружен или назван отсутствующим | skill-first | pass | — |
| 8 | сумма часов ≤ `estimate_h` | Kanban | pass | — |

## 4. Verify

Проверка плана — новый слепой free-субагент; вход только план и критерии.

```json
{"stage":"plan","verdict":"pass","verifier_model":"opencode-go/iceman-contributor-free","reasons":[],"missing":[]}
```

Проверка декомпозиции — ещё один новый слепой запуск.

```json
{"stage":"decompose","verdict":"pass","verifier_model":"opencode-go/iceman-contributor-free","reasons":[],"missing":[]}
```

## 5. Шаги

### Шаг 1

- **S:** что было до шага.
- **T:** что требовалось.
- **A:** что сделано — команда, файл, запрос.
- **R:** что получилось — вывод, число, ссылка.

Проверка шага:

```json
{"stage":"step-1","verdict":"pass","verifier_model":"opencode-go/iceman-contributor-free","reasons":[],"missing":[]}
```

## 6. Handoff

```yaml
plan_ref: "team/plans/P-0000.md"
critique: pass
verifier: {model: opencode-go/iceman-contributor-free, rounds: 1, verdict: pass}
```
