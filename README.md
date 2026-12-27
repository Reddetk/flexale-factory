# Flexale Factory

> **Автономная фабрика разработки.** Тикет в Plane → агенты в OpenCode → ветка и MR в GitLab → проверки → Done.
> Этот репозиторий — «мозг» фабрики: правила, роли, границы и диспетчер, который ведёт задачи по конвейеру.

## С одного взгляда

```mermaid
flowchart LR
  P["Plane :8088<br/>тикет + статус<br/>Project Pages"] -->|webhook / poll| D["Dispatcher :4310<br/>фазы и гейты"]
  D -->|задача агенту| O["OpenCode :28894<br/>35 слотов-агентов"]
  O -->|правки по mr_files| G["GitLab<br/>ветка T-NNNN-auto + MR"]
  G -->|факты MR| D
  D -->|только после pass| P
```

**Главное правило:** карточку в Plane двигает только диспетчер и только после успешной проверки.
Агент, который попытается сам сменить статус, будет остановлен (`stateGuard`).

## Где что живёт

| Место | Что там | Кто пишет |
|---|---|---|
| **Plane** | тикеты, статусы, доски, Project Pages | диспетчер; человек ставит задачу в работу |
| **OpenCode** | 35 сессий-слотов: фрейм, `SKILL.md`, модель | `staff-auto` нанимает, пересоздаёт и проводит Teach |
| **Workspace** (`../Diplom` или `./workspace`) | файлы продукта, который разрабатывают агенты | агенты в своих фазах |
| **GitLab** | ветки `T-NNNN-auto`, merge requests, код-ревью | `gitlab-auto` после успешного build |
| **GitHub** (этот репозиторий) | `src/`, `config/`, `workspace-template/`, тесты | разработчики фабрики |
| **`.env`, `state/`** | ключи, mapping тикетов, сессии, логи | только локально, в git не попадают |

## Путь одного тикета

```mermaid
flowchart LR
  TD["To Do"] --> ID["In Dev"] --> IR["In Review"] --> IQ["In QA"] --> DN["Done<br/>+ фаза close"]
  IR -.->|"MR закрыт без merge"| ID
  IQ -.->|rework| ID
```

```mermaid
flowchart LR
  TD["To Do"] --> IP["In Progress"] --> IR["In Review"] --> IQ["In QA"] --> DN["Done"]
  IP -.->|"build: plan → execute"| IR
  IQ -.->|accept| DN
```

| Этап | Что происходит | Кто участвует |
|---|---|---|
| **1. Триггер** | карточка приехала в `In Dev` (Sprint) или `In Progress` (Kanban) | Plane webhook, fallback-poll раз в 5 мин |
| **2. Plan** | план → слепая проверка плана → декомпозиция → проверка декомпозиции | воркер + `verifier-*` |
| **3. Execute** | STAR-шаги по одной задаче; шаг проверяется; меняются только файлы из `mr_files` | воркер + `verifier-step-critic` |
| **4. MR** | `gitlab-auto` создаёт ветку и MR; MR open → `In Review` | GitLab + поллер MR |
| **5. Accept** | QA-проверка + DoD по фактам MR; `pass` → `Done`, затем авто-`close` | `qa-*`, `dod-agent` |
| **6. Rework** | при провале тикет возвращается в `In Dev` или `Blocked`, цикл повторяется | диспетчер + QA |

> **R-07:** если решение архитектурное, без **Accepted ADR** фаза блокируется.
> ADR хранятся в `team/adr/` и дублируются в Plane Project Pages.

## Две доски — две роли

| Доска | Кто работает | Состояния | Назначение |
|---|---|---|---|
| **Kanban** | researcher, PM, BA, SA, architect, DevOps | `To Do → In Progress → In Review → In QA → Done` | discovery, анализ, архитектура, инфраструктура |
| **Sprint conveyor** | дизайн, QA, frontend/backend, DoR/DoD, verifier, vision-verifier | `To Do → In Dev → In Review → In QA → Blocked → Done` | реализация спринта, MR-поток, приёмка |

**Штат:** 16 позиций → **35 слотов**. Каждый слот — постоянная OpenCode-сессия со своим фреймом и `SKILL.md`.
`staff-auto` на старте `serve` и по таймеру сам нанимает отсутствующих, пересоздаёт сессии при смене
модели/агента и запускает реальный Teach с проверкой `SKILL.md` (размер, `http(s)`-источники, привязка к роли).

| Доска | Позиции | Слотов |
|---|---|---:|
| Kanban | discovery-researcher, product-manager, business-analyst ×3, system-analyst ×2, architect ×2, devops | 10 |
| Sprint | ux/brand/ui, dor-agent, dod-agent, verifier ×3, vision-verifier ×2, qa ×5, frontend ×5, backend ×5 | 25 |

## PBR, DoR/DoD и артефакты

```mermaid
flowchart LR
  N["New"] --> R["Refining<br/>BA"] --> RV["Review<br/>SA + architect"] --> RD["Ready<br/>PM + DoR"]
  RD --> S["Sprint<br/>Planning → Execution → Review → Retro"]
```

- **DoR** проверяет `dor-agent` (7 пунктов), **DoD** — `dod-agent` (10 пунктов, включая GitLab MR evidence); это разные сущности.
- **PBR** сам будит ответственные роли по колонкам `New → Refining → Review → Ready`.
- **Скрам-церемонии** (`Planning`, `Review`, `Retrospective`) без Daily: артефакты JSON+MD в `state/`.
- **Оценка** — story points: 3 эталонные задачи, независимые голоса BA/SA/architect/PM, медиана.
- **Vision-verifier** рендерит BPMN/state-machine в SVG/PNG и проверяет изображение локальной vision-моделью.

## Быстрый старт

### 1. Посмотреть без инфраструктуры

Нужен только Node.js ≥ 22.

```sh
git clone https://github.com/Reddetk/flexale-factory.git
cd flexale-factory
make doctor      # окружение
make check       # конфиги, роли, доски, DoR/DoD, ADR, реестры
make test        # unit-тесты
```

### 2. Поднять живой контур

| Шаг | Команда | Что появится |
|---|---|---|
| 1 | `deploy/plane/README.md` или `make plane-up` | локальный Plane `:8088`, admin, workspace, webhook, `.env` |
| 2 | `make plane-bootstrap-apply` | проект `FACTORY`, метки, views, модули, циклы, импорт тикетов |
| 3 | `make workspace-init && make workspace-check` | `./workspace` из шаблона (или свой путь `WORKSPACE=../Diplom`) |
| 4 | `make up` | Plane + OpenCode + dispatcher `:4310` |
| 5 | `make status` | проверка, что всё живо |

Нужны Docker Desktop, OpenCode с настроенными провайдерами/MCP, Git и (на Windows) Git Bash для bootstrap Plane.
Новый проект-цель создаётся командой:

```sh
make project-init-apply NAME=Idea KEY=IDEA   # Plane-проект, 2 доски, команда, Project Page, стартовые тикеты
```

Автозапуск после входа в Windows (опционально): `make autostart`.

## Что где лежит

```text
flexale-factory/
├─ src/                 диспетчер, фазы, Plane/GitLab/staff/vision/PBR/...
├─ config/              доски, штат 35 слотов, критерии, реестры, флаги автоматики
├─ workspace-template/  протокол, фреймы ролей, тикеты, ADR, Python-гейты
├─ deploy/plane/        установка и bootstrap локального Plane
├─ scripts/             start-factory, автозапуск Windows
├─ docs/                подробные разборы + REFERENCE.md
├─ test/                unit-тесты (Node test runner)
└─ state/, .env         runtime и секреты — gitignored, создаются заново
```

## Полезные команды

| Команда | Что делает |
|---|---|
| `make check` | офлайн-валидация конфигов и реестров |
| `make test` | unit-тесты |
| `make status` | проверить Plane, OpenCode и диспетчер |
| `make up` | поднять локальный контур и dispatcher `:4310` |
| `make plane-up` | идемпотентный bootstrap локального Plane |
| `make plane-status` | проверить проект `FACTORY` в Plane |
| `make staff-ensure` | вручную нанять/активировать все 35 слотов |
| `make dispatch T=T-0230 PHASE=build` | одна фаза вручную |
| `make gitlab-mr T=T-0230` / `make gitlab-merge MR=10` | создать MR / смержить MR |
| `make project-init-apply NAME=Idea KEY=IDEA` | инициализировать новый проект |

Полный список и детали — в [docs/REFERENCE.md](docs/REFERENCE.md).

## Документация

- [docs/REFERENCE.md](docs/REFERENCE.md) — все возможности, модули и команды
- [docs/TICKET-LIFECYCLE.md](docs/TICKET-LIFECYCLE.md) — жизненный цикл тикета и переходы фаз
- [docs/PROJECT-INIT.md](docs/PROJECT-INIT.md) — инициализация нового проекта
- [docs/ARCHITECTS-ADR.md](docs/ARCHITECTS-ADR.md) — архитекторы, R-07, ADR
- [docs/SPRINTS.md](docs/SPRINTS.md) и [docs/BACKLOG.md](docs/BACKLOG.md) — спринты, церемонии, бэклог
- [docs/REPRODUCIBILITY.md](docs/REPRODUCIBILITY.md) — воспроизводимость и чистая установка
- [deploy/plane/README.md](deploy/plane/README.md) — локальный Plane и bootstrap

<details>
<summary><b>Проверено live 2026-12-27</b></summary>

- E2E `T-0233…T-0239`: Plane webhook → build → авто-ветка/MR → review → In QA → accept/DoD → Done/close.
- Штат: **35/35 active**; авто-Teach на реальном агенте создал `SKILL.md` 6290 B с источниками.
- Чистый bootstrap изолированного Plane: 12 контейнеров, 223 issue, links 159/57, затем `down -v`.
- `make test` — **97/97 pass**, `make check` — зелёный.

</details>
