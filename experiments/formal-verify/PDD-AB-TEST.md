# Честный A/B-прогон PDD Kit (исправление предыдущего пилота)

## Признание ошибки в прошлом отчёте

Предыдущий «пилот `pdd` vs `baseline`» **не был проверкой PDD Kit как инструмента агента**:
в `pdd`-ветке агенту заранее давали готовую TLA+-модель, а PDD-плагин не был установлен;
агент лишь запускал `pdd-kit tool tla tlc` перед финалом. Это проверяло TLA-гейт с готовой
моделью, но не PDD-workflow (`pdd-plan` / `pdd-prove` / `tla` / trace replay).
Называть тот прогон A/B-тестом PDD Kit было некорректно.

Ниже — настоящий прогон, где PDD-ветка **сама** проходит PDD-пайплайн и создаёт артефакты.

## Дизайн A/B

- Задача: та же `T-9001: Transition guard` (`TASK.md`), 28 скрытых сценариев.
- Модель/агент: `opencode-go/deepseek-v4.1-flash`, агент `build`, OpenCode 2.6.6.
- **Baseline (без PDD):** глобальный `opencode.json` без PDD-плагина; `/api/skill` не содержит
  `pdd-*`; в промпте нет формальной верификации. **3 запуска.**
- **PDD-real (с PDD):** установлен `@githubnext/pdd-kit` 0.0.20 (минимально), выполнен
  `pdd-kit setup --agents opencode`; `/api/skill` содержит `pdd-kit-manual`, `pdd-plan`,
  `pdd-prove`, `tla`. В промпте: обязательно использовать PDD Kit skills; **модель TLA+ не дана**,
  агент должен сам создать модель/спеку/crosscheck в `team/formal/T-9001/`, прогнать TLC и
  реализовать `ticket-transition.mjs`. **1 запуск** (из-за стоимости/времени).
- После теста PDD-плагин из глобального конфига убран (окружение возвращено к исходному).
- Оценка: 28 скрытых сценариев + продуктовый `formal:check` (`runFormalCheck`).

## Доказательства, что PDD реально использовался

Сессия `ses_d4675b039ffe4jM07UWZXLj5dY`, 112 tool calls:

- загружены skills: `pdd-kit-manual`, `tla`, `pdd-plan`, `pdd-prove` (6 вызовов `skill`);
- 66 `shell`, 18 `read`, 11 `write`, 7 `edit`, 3 `execute`;
- созданы файлы (сохранены в `results/pdd-ab-artifacts/`):
  - `TicketLifecycle.tla`, `TicketLifecycleSpec.tla`,
  - `MCTicketLifecycle.tla`, `MCTicketLifecycle.cfg`,
  - `TicketLifecycleSpots.tla`, `TicketLifecycleSpots.cfg`,
  - `crosscheck/manifest.json`, `crosscheck/replay.mjs`;
- `crosscheck/differential-report.json`:
  - `cases: 100`, `edge_cases: 17`, `disagreements: 0`,
  - `mode: "replay"`, `seed: "42"`,
  - `started: 2026-12-27T22:12:59Z`, `finished: 2026-12-27T22:13:45Z`.

Итоговый `formal:check`: **PASS**, 2 проверки (`MCTicketLifecycle`, `TicketLifecycleSpots`),
4.7–5.0 с каждая. Скрытые тесты: **28/28**.

## Результаты

| Метрика | Baseline (3 запуска) | PDD-real (1 запуск) |
|---|---:|---:|
| Скрытые сценарии | **28/28 все 3** | **28/28** |
| Formal gate | skipped | **PASS (2/2)** |
| Crosscheck trace replay | нет | **117 кейсов, 0 расхождений** |
| Время, с | 16.7 / 14.4 / 15.8 (avg **15.6**) | **307** до обрыва ожидания; фактическая сессия **~528** по БД |
| Input tokens | 10 612 / 9 121 / 9 441 (avg **9 725**) | **202 876** (~20.9×) |
| Output tokens | 1 521 / 1 078 / 1 635 (avg **1 411**) | **20 993** (~14.9×) |
| Reasoning tokens | 1 341 / 907 / 750 (avg **999**) | **32 797** (~32.8×) |
| Tool calls | 5 / 3 / 3 | **112** |
| Ошибки/таймауты | 0 | `waitSession` оборвался `fetch failed`; сессия завершилась, артефакты валидны |

Сырые результаты: `results/pdd-ab-baseline.json`, `results/pdd-ab-pdd-real.json`;
артефакты PDD-ветки: `results/pdd-ab-artifacts/`.

## Что это доказывает и чего не доказывает

**Доказывает:**

- PDD Kit действительно работает в OpenCode: агент сам загрузил skills, написал TLA+ модель,
  спецификацию, SPOTs, настроил TLC, реализовал код и сделал trace replay на 117 кейсах с 0 расхождений.
- На этой задаче PDD дал **формальное evidence**, которого у baseline нет.
- Цена настоящего PDD-пайплайна высока: **~20× input токенов**, **~15–33× токенов/времени**,
  112 tool calls против 3–5.

**Не доказывает:**

- Что PDD улучшает pass rate: на T-9001 обе ветки **28/28** — потолок задачи, baseline и так
  справляется без ошибок.
- Статистическую значимость: PDD-ветка **n=1**, baseline n=3, одна задача, одна модель.
- Что PDD не поможет на более сложной задаче с инвариантами/гонками — для этого нужен отдельный
  прогон с задачами, где baseline реально ошибается, и n≥3 на ветку.

## Вывод

Предыдущий вывод «PDD не даёт качества» был сделан по некорректному эксперименту; теперь
подтверждено, что настоящий PDD-пайплайн работает и выдаёт сильное formal evidence, но на простой
задаче **не улучшил pass rate**, а стоил в разы дороже. Для рутины его включать не стоит;
для критичных протоколов/инвариантов — можно, но с осознанием цены и с проверкой на сложных задачах.
