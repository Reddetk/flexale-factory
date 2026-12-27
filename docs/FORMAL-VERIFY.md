# Формальная верификация (formal-verify / PDD Kit)

Режим **formal-verify** — опциональный формальный гейт для тикетов с критичными инвариантами.
Он встроен в `Dispatcher` и использует [PDD Kit](https://github.com/githubnext/pdd-kit) (MIT) + TLA+/TLC.

## Когда включается

Только если в YAML-шапке тикета (локально или в описании Plane) есть поле:

```yaml
formal_verify: tla
```

Остальные тикеты не замедляются: `runFormalCheck` сразу возвращает `skipped`.

Опционально можно указать конкретную модель:

```yaml
formal_verify: tla
formal_model: team/formal/T-9001/TicketLifecycle.model/MCTicketLifecycle.tla
formal_config: team/formal/T-9001/TicketLifecycle.model/MCTicketLifecycle.cfg
```

Без `formal_model` гейт ищет в `team/formal/<ticketId>/` все пары `*.tla` + одноимённый `*.cfg`
(например, `MC<Module>.tla` + `MC<Module>.cfg`).

## Что происходит в жизненном цикле

1. **Plan:** если тикет помечен `formal_verify`, промпт планировщика требует создать TLA+-модель
   в `team/formal/<ticketId>/<Module>.model/` (`<Module>.tla`, `<Module>Spec.tla`, `MC<Module>.tla`,
   `MC<Module>.cfg`) и включить её в план.
2. **Build:** после `plan` и `execute` диспетчер запускает `runFormalGate`.
   - `pdd-kit tool tla tlc <spec> --config <cfg>` должен вернуть `PASS`;
   - `COUNTEREXAMPLE`, `UNCHECKED`, `ERROR`, таймаут, отсутствие спеки или `pdd-kit` — блокируют фазу;
   - state тикета не меняется, `run.phases.build.status = "blocked"` с причиной.
3. **Accept:** если в `run.formal` уже `pass`, повторно TLC не запускается; после QA-rework
   `run.formal` очищается, и проверка обязательна снова.
4. **Evidence:** результат пишется в `state/formal/<ticketId>.json` (verdict, specs, exitCode, durationMs,
   outputTail) и передаётся в `FACTORY-DOD` как формальное evidence.
5. **Ручной запуск:** `make formal-check T=T-9001` или
   `node src/cli.mjs formal:check --ticket T-9001 --workspace ../Diplom`; фаза `prove` доступна через
   `dispatch --phase prove`.

## Установка PDD Kit

```powershell
# Windows, минимально (не трогает настройки агентов)
powershell -ExecutionPolicy Bypass -File install.ps1 -Minimal
# либо вручную по инструкции PDD Kit; затем proof-тулзы TLA+:
pdd-kit tool tla install
```

Продукт ищет `pdd-kit` в `PATH`; если не находит на Windows — проверяет
`%LOCALAPPDATA%\pdd-kit\bin\pdd-kit.cmd`. Команду можно переопределить:

```sh
PDD_KIT_CMD=/path/to/pdd-kit node src/cli.mjs formal:check --ticket T-9001 --workspace ../Diplom
```

Опционально плагин для OpenCode: `pdd-kit setup --agents opencode` (добавляет skills/plugin;
по умолчанию продукт его не устанавливает, чтобы не менять глобальный `opencode.json`).

## Конфиг

`config/formal.json`:

```json
{
  "enabled": true,
  "backend": "tla",
  "command": "pdd-kit",
  "ticketField": "formal_verify",
  "modelRoot": "team/formal",
  "timeoutMs": 300000
}
```

## Ограничения

- **TLA+ проверяет модель, а не реализацию кода.** Без trace replay (`crosscheck` / refinement)
  гейт гарантирует, что спецификация-модель не нарушает инварианты, но не доказывает, что JS/Go-код
  ей соответствует. Код проверяют тесты/QA/DoD. Для строгой связи нужен PDD Kit trace replay.
- Поддержан только backend `tla`; Python-PDD-backend в PDD Kit отсутствует.
- Proof-тулзы скачиваются при первом запуске; на Windows нужен доступ к сети и `cmd.exe`.
- Режим рекомендован для критичных инвариантов (state machines, протоколы, платежи, доступы),
  а не как обязательный шаг для всех тикетов.

## Пилот и метрики

Эксперимент `experiments/formal-verify/` сравнивает работу агента **без** и **с** formal-verify
на задаче `T-9001` (transition guard). Первый пилот и честный A/B с реальным PDD-workflow —
в `experiments/formal-verify/RESULTS.md` и `experiments/formal-verify/PDD-AB-TEST.md`;
сырые данные — `experiments/formal-verify/results/`.
Оценка эффекта по реальной истории OpenCode-сессий — в
`experiments/formal-verify/REAL-WORLD-ASSESSMENT.md`.
