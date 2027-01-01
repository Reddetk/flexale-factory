# Как работать с фабрикой через OpenCode

## Модель

Один продукт = **один workspace-каталог** = **один проект OpenCode** = **один проект Plane**.

В OpenCode проекты группируются по `session.directory`. Поэтому сессии каждого продукта
создаются в его workspace (например, `flexale-projects/IDEA`, `../Diplom`,
`../saymo_flutter`) и видны в боковой панели как отдельный проект; сессии `flexale-factory`
остаются в проекте самой фабрики.

## Точка входа: один PM/PO на проект

- В каждом проекте есть **PM-сессия** (`product-manager-product-owner`) — с ней ты
  общаешься в OpenCode.
- **Регистратор — не отдельный чат-агент**, а intake-skill PM: `team/skills/intake.md`
  (подключён в фрейме `team/frames/po.md` и в `factory.intake-skill` инструкции сессии).
- PM:
  1. принимает запрос свободным текстом;
  2. проверяет дубли;
  3. при необходимости задаёт один уточняющий вопрос;
  4. создаёт тикет в Plane проекта в `To Do` (или локальный `team/tickets/T-NNNN.md`);
  5. отвечает ID + ссылка;
  6. переводит в `In Dev`/`In Progress` только по явному «запускай» от тебя.
- PM не пишет код, не делает миграции и не меняет чужие тикеты.

Отдельный Registrar/PO имеет смысл позже, при потоке заявок от нескольких людей; для
одного пользователя это лишний разрыв контекста.

## Команды

```sh
# новый проект: отдельный workspace (по умолчанию projects/<KEY>) + git init + команда + Plane
make project-init-apply NAME=Idea KEY=IDEA
# существующий репозиторий как workspace проекта:
make project-init-apply NAME=Diplom KEY=DIPLOM PWORKSPACE=../Diplom

# какие проекты зарегистрированы и где их workspace
make projects-list
node src/cli.mjs projects:list

# ссылка на PM-сессию проекта и список его сессий
make project-pm KEY=IDEA
node src/cli.mjs project:pm --key IDEA

# создать тикет из PM (обычно вызывает PM-агент; можно и вручную)
node src/cli.mjs ticket:intake --project IDEA --title "CSV export" \
  --description-file team/requests/csv.md --owner product-manager \
  --area product-manager-product-owner --type story --priority P1 \
  --done-when "отчёт выгружается в CSV"

# запуск/отладка одного проекта или всех сразу
node src/cli.mjs dispatch --project IDEA --ticket T-0234 --phase build
node src/cli.mjs serve --project IDEA     # только IDEA
node src/cli.mjs serve                    # роутер: FACTORY + все зарегистрированные проекты
```

## Где лежит состояние

```text
state/projects/IDEA.json              # метаданные: workspace, Plane, team, pm
state/projects/IDEA/
  workplaces/<slot>.json              # сессии команды именно IDEA
  runs/T-NNNN.json                    # прогоны фаз
  plane-tickets.json                  # mapping тикетов IDEA
  formal/                             # evidence formal-verify
  runner-seen.json

projects/IDEA/                        # workspace (по умолчанию; можно указать свой путь)
  team/tickets/, team/plans/, ...
  team/project.json                   # key, workspace, factoryRoot, Plane ids
  .opencode/agents/, .opencode/skills/
```

Все сессии `workplaces` создаются с `location.directory = workspace проекта`, поэтому
OpenCode показывает отдельные проекты. Старые глобальные `state/workplaces` и
`state/plane-tickets.json` остаются для дефолтного `FACTORY`.

## Роутинг сервера

`serve` без `--project` поднимает внутренний сервер на каждый контекст (дефолтный `FACTORY`
+ каждый `state/projects/*.json` с workspace) за одним HTTP-портом `:4310`:

- `/hooks/plane` — выбирает проект по `project`/`project_id` из payload Plane;
- `/hooks/gitlab` — выбирает проект по `T-NNNN` в существующем `team/tickets/`;
- `/dispatch` — по полю `project` или по файлу тикета;
- `/health` — список активных проектов.

## Telegram

Фабрика работает через существующий `@grinev/opencode-telegram-bot` (MIT): в боте
используй `/projects` → `flexale-factory`, `/sessions` → оператор/PM, `/skills` →
`factory-ops`. Новый проект: `make new-project NAME=... KEY=...` или скажи оператору
«создай новый проект KEY Name». Подробнее — `docs/TELEGRAM.md`.

## Ограничения текущей версии

- `project:init --apply` создаёт/активирует штат проекта (Teach может занять время).
- Старые `state/projects/<KEY>.json` без `workspace` пропускаются роутером; перезапусти
  `project:init --apply` для нужного ключа.
- Миграция старых глобальных сессий не автоматическая: они остаются в `Diplom`, новые
  проектные сессии создаются заново в workspace проекта.
- PM создаёт Plane-тикет через `ticket:intake`; если команда недоступна — локальный
  `team/tickets/T-NNNN.md` как fallback.
