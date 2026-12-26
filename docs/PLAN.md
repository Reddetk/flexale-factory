# План и защита от прошлых ошибок

Дата: 2026-12-26. Проект: `flexale-factory` (отдельно от `Diplom`).

- **Plane как система учёта (2026-12-27):** `plane:bootstrap --apply` (идемпотентно) настроил один проект `FACTORY` (`Factory`) с общим набором состояний и двумя Board-вью `Kanban`/`Scrum` по меткам `board:kanban`/`board:scrum`, метку `factory-auto`, импортировал 215 тикетов из `Diplom/team/tickets`; отдельные проекты `SPRINT`/`KANBAN` и demo `FLEXA` удалены. Webhook `issue` на `http://host.docker.internal:4310/hooks/plane` (HMAC) создан в Plane; `serve` при состоянии Plane запускает фазу, companion переводит состояние в Plane через API. Live: `T-0230` из Plane `In Dev → build → In Review` (Plane state обновлён 27.12), затем `In QA → accept → Done`. Воркеры не имеют доступа к Plane API; stateGuard откатывает изменения локального зеркала. Установка — `deploy/plane/README.md`.

Раньше все роли шли одним канбан-потоком — это ошибка. Теперь:
- **Kanban** — только `product-manager`, `business-analyst`, `system-analyst`, `devops`, `discovery-researcher`; непрерывный поток, визуализирует занятость обеспечивающих сил (`config/boards.json`).
- **Sprint conveyor** — все производственные: дизайн (`ux`, `brand`, `ui`), `qa`, `frontend-dev`, `backend-dev`, assurance (`dod-agent`, `verifier`, `vision-verifier`). Тикеты спринт-ролей обязаны иметь `sprint: S-NN`, идут через фазы `Sprint Planning → Sprint Teach → Execution → Sprint Review → Retrospective → Closed`. Состояния: `To Do → In Dev → In Review → In QA → Done` (+ `Blocked`); ветки `In Review → In Dev`, `In QA → In Dev`.
- **GitLab-поток (2026-12-26):** MR open → `In Dev → In Review` + `FACTORY-REVIEW` **одному** коллеге с тем же суффиксом должности в режиме advisory (`review.mode=advisory`, не гейт); MR merge → `In Review → In QA` → QA-фаза; MR close → `In Review → In Dev`. Тело: `src/gitlab.mjs`, `POST /hooks/gitlab`, токен в `GITLAB_WEBHOOK_SECRET`. Практики workflow сверены с Jira workflow guides и GitLab docs (approvals/webhooks). Обязательный approve — только для риск-путей (`review.requiredFor`) и от другой роли.
- **DoR и DoD разделены (2 отдельные сущности, ред. 2):**
  - DoR (`config/criteria/dor.json`, owner `dor-agent`, gates `dor/plan/decompose`) — что готово **для спринта** (refined, AC/INVEST, оценка, план/декомпозиция).
  - DoD (`config/criteria/dod.json`, owner живой `dod-agent`, gates `steps`, `livingAgent:true`) — что готово **для pull request** (тесты, линтеры, чистый diff, companion-pass шагов, evidence); финальная приёмка `gate done` — отдельный порог, не DoD.
  - Документы `team/dor.md` и `team/dod.md`; `criteria:check` в `make check`.
- **Эпик-матрица vs Product Backlog vs Sprint Backlog:** `config/epics.json` — дерево «эпик → user stories → роль/слот» (ЧТО/КЕМ, без порядка); `config/backlog.json` — упорядоченная очередь (ЧТО СЛЕДУЮЩИМ, WSJF/RICE, DEEP, статусы готовности), владелец PM; `backlog:plan --sprint S-NN` — Sprint Planning строго по порядку бэклога под ёмкость, результат в `state/planning/S-NN.json`. Обязательные проверки PM — `backlog:check` (в `make check`).
- Проверка соответствия ролей и досок — `boards:check` (входит в `check`).
- `discovery-researcher` добавлен: Kanban, `browse` (аккаунт пользователя в Chrome) + `open-notebook`, источники Science/Forbes/Nature/MIT TR/HBR. Готовые шаблоны для сверки/замены: `vercel-labs/lead-agent`, `aws-samples/sample-agentcore-deep-research`, Google Gemini Deep Research (hosted).
- Эпик-матрица: `config/epics.json` + `epics:check` (эпик → user story с GWT AC → role/area/sprint/tickets). Пустая — заполняется из существующих эпиков/стори; Sprint Planning берёт `sprint: null`.
- Документация: **Plane Project Pages** (`src/plane-pages.mjs` — фасад над внутренним API Plane: логин админа, CSRF/cookie, CRUD страниц проекта); `project:init` создаёт страницу `<NAME> — Project Home`. Отдельный Docmost не используется.

## 1. Что уже сделано

- P0: репозиторий `Reddetk/flexale-factory`; фасад моделей `config/models.json` + резолвер по живому каталогу; штат `config/workplaces.json` (13 позиций, 31 слот, конвейер дизайна); валидация рабочих мест; 9 unit-тестов.
- P1 (live-проверен): `agents:install`, `hire`, `teach:check`, permissions, инструкции, постоянные сессии. Наняты и прошли Teach: `backend-dev-auth` (5.9 КБ скил), `backend-dev-ai` (6.9 КБ скил), `verifier-plan-critic` / `verifier-decompose-critic` / `verifier-step-critic` (tools_denied → active), `qa-manual-explorer-1` (Teach запущен). Skills легли в `Diplom/.opencode/skills/backend-dev-*`.
- P2 (код + live-цикл): `src/dispatch.mjs` + `src/runner.mjs`: фазы `plan → execute → accept → close` по состоянию тикета/доски; промпты воркеру и слепым верификаторам; вердикты в план пишет диспетчер; `protocol_gate.py` решает, идти ли дальше; `state` тикета и доска агентом не меняются. HTTP: `/health`, `/dispatch`, `/hooks/plane` (HMAC); inbox `inbox/T-NNNN.md`; фон. Live: `qa-manual-explorer-1` прошёл Teach → active; T-0230 прошёл `plan` (DOR/PLAN/DECOMPOSE), `execute` (шаги 1–3), `accept` (QA заполнил evidence/reviewed_by, DoD pass) и `close`; `state` остался `In Progress` — доску двигает человек/Plane.
- P2d (компаньон и имена): `In Progress` → фаза `build` (план+выполнение) → только companion-вердикт двигает тикет в `To Test`; `To Test` → `accept` → companion → `Done`. Названия сессий: `<animal>-<position>`; существующие 6 сессий переименованы (`fox-verifier`, `owl-verifier`, `bear-verifier`, `wolf-qa`, `lynx-backend-dev`, `otter-backend-dev`).
- P2b (unit): 20 тестов (`npm test`), включая mocked-прогон plan→execute→accept и проверку, что dispatcher двигает `state` только по companion-pass, а изменение `state` воркером откатывается; и именованные алиасы моделей.
- P2c (модели): пользователь сам назначает LLM на алиас: `models:assign <alias> <provider/model|auto> [--capability …]`, произвольные имена алиасов (`capability` + `chain`), `models:list`, `workplaces:link <position> <alias>`; позиции ссылаются только на имя алиаса.

## 2. План дальше

1. **Живой найм штата.** `qa-manual-explorer-1` после Teach → `active`; затем остальные слоты по отделам (`hire --apply`), Teach-гейт для каждого.
2. **Завершить прогон T-0230.** `dispatch --ticket T-0230 --phase accept` (QA заполняет evidence/reviewed_by, гейт `done`), затем `--phase close`. Проверить, что `state` тикета не менялся диспетчером; сменить состояние на доске = человек/Plane.
3. **Plane (self-hosted).** Поднять Docker-инстанс, проект/состояния, вебхук перехода на `/hooks/plane`. Основной триггер — перемещение карточки человеком; агенты в Plane статусы не меняют. Проверить на инстансе workflow hooks (план features) или fallback: workspace webhook / поллинг API. Учесть публичный URL (localhost / туннель).
4. **Vision-этап и DoD-агент.** Рендер BPMN/state в PNG → `llm:free:cv` (локальный `basalt/qwen4`); живой DoD-агент пересматривает критерии по метрикам и глоссарию.
5. **Sprint Teach / Planning / Review** как тикеты-церемонии через тот же диспетчер: Teach по расписанию; Planning из эпик-матрицы; Review с узкими местами (blocked, cycle time, verifier fail, rework).
6. **Приёмка:** `serve` (HTTP + inbox) на тестовом тикете; второй тикет переиспользует ту же сессию слота (история копится), повторный `hire` не создаёт дублей.

## 3. Ошибки прошлого и механическая защита

| Ошибка | Как не повторить (аппаратно) |
|---|---|
| Правила и чек-листы написаны, но агент их не исполняет | Этап запускается только диспетчером после `exit 0` гейта; ручной вызов субагента не нужен и не является путём работы. |
| Автор проверяет сам себя | Проверяющий — отдельный агент/модель (`verifier`/`vision-verifier`), ему запрещены `edit`, `shell`, `subagent`; вердикт в план пишет диспетчер. |
| Агент делает всё сам, контекст распухает | Постоянные слоты с узкой специализацией и scope; один слот = один активный тикет; чужие тикеты/планы не читаются; permissions на shell/MCP выданы под должность. |
| «Почти сделано», `Done` без доказательств | Дефект = провал гейта; `teach:check` без `SKILL.md` не переводит слот в `active`; тикет не получает следующий этап без вердикта. |
| Ничего не коммитилось, правки поверх грязного дерева | Отдельный репозиторий и отдельная папка; каждый слой — коммит + push, тесты (`npm test`), проверки (`npm run check`), `state/` в `.gitignore`. |
| Непроверенные цифры/допущения (старые расхождения в исследовании) | Алиасы моделей резолвятся по живому `/api/model`, MCP — по реальному конфигу OpenCode; в конфиге нет «заявленных» сущностей без проверки; спорные вещи помечаются, а не выдаются за факт. |
| Обещанные функции доски, которых нет на тарифе | Проверено по докам: workflow hooks требуют plan features; localhost-вебхуки отклоняются; предусмотрен fallback (вебхук/поллинг API). |
| Расползание объёма: писать свою доску, свои инструкции | Доска — готовая Plane; свой код — только фасад, найм, диспетчер, синк. Инструкции Diplom не переписываются. |
| Зависимость от устаревшего корневого `AGENTS.md` Diplom | У фабрики свои конфиги и README; целевой проект задаётся `config/factory.json → workspace`, а не хардкодом путей. |
| Мелкие дефекты конфигов остаются незамеченными | Схемы проверяются тестами и `check`; сломанный алиас/слот/MCP валит команду с кодом 1. |

## 4. Проверка текущего слоя

```sh
npm test            # 14 тестов
npm run check       # живой каталог моделей + штат
node src/cli.mjs hire --only business-analyst   # dry-run плана найма
```

Результат на 2026-12-26: `npm test` 14/14, `check` — 6 алиасов и 31 слот без ошибок, `hire --only business-analyst` — 3 dry-run слота; live smoke: сессия `verifier-plan-critic` создана и видна в OpenCode, инструкции и permissions применены.
