---
name: factory-ops
description: "Управление проектами Flexale Factory из OpenCode/Telegram: список проектов, ссылка на PM-сессию, инициализация нового проекта, intake-тикет. Использовать, когда пользователь просит создать новый проект, показать проекты/PM или завести задачу в проекте фабрики."
---

# Factory Ops — управление фабрикой и проектами

Работай из корня репозитория `flexale-factory`. Команды выполняй через shell в корне фабрики.
Не печатай секреты и токены из `.env`/`state/projects/*.json`.

## Список проектов

```sh
node src/cli.mjs projects:list
```

## PM-сессия проекта

```sh
node src/cli.mjs project:pm --key KEY
```

Верни пользователю ссылку на PM-сессию и короткий список остальных сессий.

## Новый проект (по явному запросу пользователя)

Сначала подтверди параметры: `KEY` (2–12 букв/цифр), `Name` и при необходимости `workspace`.
Если пользователь уже написал их в запросе — не переспрашивай.

```sh
node src/cli.mjs project:init --name "Name" --key KEY --apply
# если нужен существующий репозиторий как workspace:
node src/cli.mjs project:init --name "Name" --key KEY --workspace "path/or/repo" --apply
```

Команда создаёт workspace/OpenCode-проект (по умолчанию `projects/KEY`), Plane-проект,
команду и PM-сессию; может занять несколько минут (Teach-диалоги). После успеха выполни
`node src/cli.mjs project:pm --key KEY` и покажи пользователю:
- `project:pm` ссылку;
- как переключиться в Telegram-боте: `/projects` → проект `KEY` / имя workspace → `/sessions` → PM-сессия;
- что дальше писать PM простым текстом.

## Тикет из сообщения

Если пользователь просит создать задачу в существующем проекте:

```sh
node src/cli.mjs ticket:intake --project KEY --title "..." --description-file team/requests/request.md \
  --owner product-manager --area product-manager-product-owner --type task --priority P2 \
  --done-when "..."
```

Верни ID тикета и ссылку. Не запускай работу без явного «запускай».

## Границы

- Не пиши код и не меняй чужие тикеты из этой роли.
- Тяжёлую инициализацию (`project:init --apply`) запускай только по явной просьбе.
