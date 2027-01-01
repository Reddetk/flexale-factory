# Flexale Factory

Автономная фабрика разработки: **Plane** (задача) → **Dispatcher** (гейты) → **агенты OpenCode** → **GitLab MR** → **Done**.

## Палитра команд

| Команда | Действие |
|---|---|
| `make check` | офлайн-проверка конфигов, ролей, DoR/DoD, ADR, реестров |
| `make test` | unit-тесты |
| `make up` | поднять Plane + OpenCode + dispatcher `:4310` |
| `make status` | проверить живой контур |
| `make plane-up` | идемпотентный bootstrap локального Plane |
| `make plane-status` | проверить проект `FACTORY` в Plane |
| `make staff-ensure` | нанять/активировать все 35 слотов вручную |
| `make dispatch T=T-0230 PHASE=build` | одна фаза вручную |
| `make formal-check T=T-0230` | формальный гейт PDD Kit/TLA+ для тикета с `formal_verify: tla` |
| `make gitlab-mr T=T-0230` · `make gitlab-merge MR=10` | создать MR · смержить MR |
| `make project-init-apply NAME=Idea KEY=IDEA` | новый проект: свой workspace/OpenCode-проект, доски, команда, Project Page, тикеты |
| `make new-project NAME=Idea KEY=IDEA` | алиас `project-init-apply` для быстрого старта нового проекта |
| `make project-pm KEY=IDEA` · `make projects-list` | PM-ссылка и сессии проекта · список проектов и workspace |

```sh
# офлайн, нужен только Node.js >= 22
git clone https://github.com/Reddetk/flexale-factory.git && cd flexale-factory
make doctor && make check && make test

# живой контур: Docker Desktop + OpenCode + Git Bash (Windows)
make plane-up && make workspace-init && make workspace-check && make up && make status
```

Подробности установки — [deploy/plane/README.md](deploy/plane/README.md).

## Как это работает

![Контур фабрики](diagrams/factory-loop.png)

Только Dispatcher двигает карточку и только после `pass`; агент ограничен `stateGuard`.

![Путь тикета](diagrams/ticket-flow.png)

Sprint-доска ведёт реализацию и MR, Kanban — анализ и архитектуру. Провал гейта возвращает тикет назад.

![Команда](diagrams/team.png)

35 слотов = 35 постоянных OpenCode-сессий; `staff-auto` сам нанимает, пересоздаёт и обучает их (Teach → `SKILL.md`).

Критичные тикеты с `formal_verify: tla` проходят гейт PDD Kit/TLA+: модель в `team/formal/<ticketId>/` должна получить `PASS` TLC до перехода в `In Review`.

## Структура

```text
src/                 диспетчер, фазы, Plane/GitLab/staff/vision/PBR
config/              доски, роли, критерии, реестры, флаги автоматики
workspace-template/  протокол, фреймы, тикеты, ADR, Python-гейты
diagrams/            схемы draw.io (.drawio) + PNG для README
docs/                подробные разборы + REFERENCE.md
test/                unit-тесты
state/, .env         runtime и секреты — gitignored, создаются заново
```

Документация: [REFERENCE](docs/REFERENCE.md) · [работа через OpenCode](docs/HUMAN-WORKFLOW.md) · [Telegram-бот](docs/TELEGRAM.md) · [формальная верификация](docs/FORMAL-VERIFY.md) · [жизненный цикл тикета](docs/TICKET-LIFECYCLE.md) · [ADR/R-07](docs/ARCHITECTS-ADR.md) · [проект с нуля](docs/PROJECT-INIT.md) · [спринты](docs/SPRINTS.md) · [бэклог](docs/BACKLOG.md) · [воспроизводимость](docs/REPRODUCIBILITY.md).

Проверено live 2026-12-27: E2E `T-0233…T-0239`, штат **35/35 active**, чистый bootstrap Plane (223 issue). 2026-12-28: formal-verify пилот (3×2 запуска, 5/5 мутантов TLA), `make test` — **102/102**. 2027-01-01: per-project workspace/PM/intake/router, `make test` — **111/111**.
