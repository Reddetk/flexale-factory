# Пилот formal-verify / PDD Kit — протокол и результаты

> **Важно (2026-12-28):** этот первый пилот проверял TLA-гейт с **готовой** моделью, а не
> полноценное использование PDD Kit агентом. Честный прогон с установленным PDD-плагином и
> самостоятельным созданием модели/спеки/crosscheck агентом — в `PDD-AB-TEST.md`.
> Вывод «PDD не даёт качества» по первому пилоту к самому PDD Kit не относится.

## Вопрос

Даёт ли режим `formal-verify` (PDD Kit + TLA+/TLC + гейт в диспетчере) лучшее качество работы
агента на задаче с критичным state machine по сравнению с обычным режимом без формальной модели?

## Пример

`T-9001: Transition guard` (`experiments/formal-verify/TASK.md`).

Агент должен реализовать `ticket-transition.mjs` с функцией `attemptTransition`:

- допустимые переходы Sprint-доски `To Do / In Dev / In Review / In QA / Blocked / Done`;
- `stateGuard`: двигать карточку может только `actor: "companion"`;
- gate-флаг обязателен для переходов в `In Review`, `In QA`, `Done`;
- R-07: при `archTriggered` нужен `adrAccepted` для тех же состояний;
- `Done` терминален, rework/Blocked не требуют gate.

TLA+-модель: `experiments/formal-verify/model/TicketLifecycle.model/`
(`TicketLifecycle.tla`, `MCTicketLifecycle.tla`, `MCTicketLifecycle.cfg`).
TLC проверяет инварианты `TypeOK`, `InvGates`, `InvArch`, `InvWorkerGuard`:
**431 достижимое состояние, глубина 9, PASS**.

Скрытая оценка: 28 сценариев (`eval/evaluate.mjs`), включая 4 группы ошибок:
`stateGuard`, `gate`, `adr`, `transition`. Агент этих тестов не видит.

## Ветки эксперимента

| Ветка | Что видит агент | Что проверяется после |
|---|---|---|
| **baseline** | только `TASK.md` | скрытые 28 сценариев; `formal: skipped` |
| **pdd** | `TASK.md` + `team/formal/T-9001/TicketLifecycle.model/`, тикет с `formal_verify: tla`, инструкция прогнать `pdd-kit tool tla tlc` | скрытые 28 сценариев + продуктовый `runFormalCheck` (реальный PDD Kit TLC) |

Одинаково для обеих веток:

- модель `opencode-go/deepseek-v4.1-flash`, агент `build`, OpenCode HTTP API;
- изолированная временная папка на каждый запуск;
- один и тот же `TASK.md`, промпт-обёртка, лимит времени 420 с;
- `runs = 3` на ветку (всего 6 запусков), последовательно;
- PDD Kit `0.0.20`, TLA Tools `1.7.4` (JDK 21), проверка через
  `pdd-kit tool tla tlc MCTicketLifecycle.tla --config MCTicketLifecycle.cfg`.

## Метрики и как снимаются

1. **Качество кода (главная):** `tests_passed / 28` по скрытому evaluator; дополнительно
   `invariant_failures` по категориям (`stateGuard`, `gate`, `adr`, `transition`).
2. **Формальный гейт:** verdict продуктового `runFormalCheck` (`pass` / `counterexample` /
   `unchecked` / `missing-spec` / `skipped`) и `state/formal/<ticket>.json`.
3. **Цена:** wall-clock `durationMs` от `prompt` до `waitSession`; токены OpenCode из сообщений
   (`input`, `output`, `reasoning`), ошибки/таймауты.
4. **Устойчивость модели (mutation benchmark):** 5 внесённых дефектов в TLA-модель
   (убрать build/merge/accept gate, убрать ADR-guard, разрешить worker двигать To Do → In Dev);
   TLC должен вернуть `COUNTEREXAMPLE`. Скрипт `eval/model-mutants.mjs`.

## Результаты (3 запуска × 2 ветки)

Сырые данные: `results/pilot-3runs.json`.

| Метрика | baseline | pdd |
|---|---:|---:|
| Скрытые сценарии | **84/84 (100%)** | **84/84 (100%)** |
| Ошибки инвариантов | 0 | 0 |
| Formal gate | skipped 3/3 | **PASS 3/3** |
| Ошибки/таймауты агента | 0/3 | 0/3 |
| Среднее время, мс | 18 735 | 18 278 |
| Входные токены, сумма за 3 | 74 309 | 82 762 (+11.4%) |
| Выходные токены, сумма за 3 | 3 960 | 4 302 (+8.6%) |
| Reasoning-токены, сумма за 3 | 3 321 | 1 514 |

По запускам:

| Ветка | # | Тесты | Formal | Время, с | Input | Output |
|---|---:|---:|---|---:|---:|---:|
| baseline | 1 | 28/28 | skipped | 10 | 23 963 | 819 |
| baseline | 2 | 28/28 | skipped | 22 | 26 211 | 1 678 |
| baseline | 3 | 28/28 | skipped | 24 | 24 135 | 1 463 |
| pdd | 1 | 28/28 | pass | 15 | 27 458 | 1 168 |
| pdd | 2 | 28/28 | pass | 17 | 27 519 | 1 767 |
| pdd | 3 | 28/28 | pass | 23 | 27 785 | 1 367 |

### Mutation benchmark TLA-модели

Сырые данные: `results/model-mutants.json`.

| Мутант | Ожидание | Результат TLC |
|---|---|---|
| Исходная модель | PASS | PASS (431 состояние, 2948 generated, depth 9) |
| Убран `gates["build"]` в BuildPass | COUNTEREXAMPLE | COUNTEREXAMPLE (~2.6 с) |
| Убран `gates["merge"]` в MergePass | COUNTEREXAMPLE | COUNTEREXAMPLE (~2.6 с) |
| Убран `gates["accept"]` в AcceptPass | COUNTEREXAMPLE | COUNTEREXAMPLE (~2.9 с) |
| Убран `(~arch \/ adr)` | COUNTEREXAMPLE | COUNTEREXAMPLE (~2.6 с) |
| Start двигает карточку от `worker` | COUNTEREXAMPLE | COUNTEREXAMPLE (~2.8 с) |

Итог mutation benchmark: **5/5 дефектов модели пойманы** TLC.

## Вывод

- На простой явно сформулированной задаче **разницы в скрытых тестах нет**: обе ветки 28/28
  (потолок, n=3, один модель/агент). Формальный гейт **не улучшил pass rate** в этом пилоте.
- `pdd`-ветка дала **3/3 PASS формальной модели** и подтверждаемое формальное evidence;
  цена — примерно **+11% входных токенов** и сопоставимое с шумом время (в первом одиночном
  прогоне было 34 с против 9 с; на 3 запусках разброс перекрыл разницу).
- TLA-модель и гейт **ловят 5/5 внесённых дефектов проектирования** (mutation benchmark) —
  это ценность для критичных инвариантов, а не для рутинных тикетов.
- **Рекомендация:** оставить `formal-verify` opt-in по `formal_verify: tla` для критичных
  state machine/протоколов; не включать обязательным для всех 35 слотов.

## Ограничения пилота

- n=3 на ветку, одна задача, один агент/модель — статистической значимости нет.
- Модель TLA+ в pdd-ветке дана агенту как артефакт архитектора; проверялась работа
  «модель + гейт», а не написание TLA+ worker-агентом с нуля.
- TLA-гейт проверяет модель, а не refinement JS-кода к ней (в PDD Kit для этого есть trace replay
  `crosscheck`, в пилоте он не включён); скрытые тесты проверяют именно JS-реализацию.
- PDD Kit установлен минимально (`-Minimal`), плагин в глобальный `opencode.json` не ставился.

## Воспроизведение

```sh
# 1. PDD Kit + TLA tools (Windows, минимально)
powershell -ExecutionPolicy Bypass -File install.ps1 -Minimal
pdd-kit tool tla install

# 2. Проверка модели
node experiments/formal-verify/eval/model-mutants.mjs

# 3. Живой пилот (нужен запущенный OpenCode service)
node experiments/formal-verify/eval/pilot.mjs --arms baseline,pdd --runs 3 \
  --out experiments/formal-verify/results/pilot-3runs.json

# 4. Оценка одной реализации
node experiments/formal-verify/eval/evaluate.mjs <workspace> --formal
```
