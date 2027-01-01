# Telegram и OpenCode: работа с фабрикой

## Что уже установлено

На этой машине установлен **@grinev/opencode-telegram-bot 0.30.2** (MIT):
`%APPDATA%\npm\node_modules\@grinev\opencode-telegram-bot`.
Он уже подключён к OpenCode V2 service, разрешён один Telegram user id, модель
`opencode-go/deepseek-v4.1-flash`, язык `ru`. Токен и пароль лежат только в
`%APPDATA%\opencode-telegram-bot\.env` (не в git).

Бот из коробки умеет:
- `/projects` — список/поиск/переключение OpenCode-проектов;
- `/sessions` — список/поиск/переключение сессий, включая PM проекта;
- `/open` — добавить проект по папке;
- `/new`, `/messages`, `/commands`, `/skills`, `/task`, `/settings`;
- **local-commands** (`%APPDATA%\opencode-telegram-bot\local-commands\*.json`) — свои
  команды без аргументов, вывод shell в чат.

## Как работать с фабрикой через существующего бота (без форка)

1. Один раз переключись в проект `flexale-factory` в `/projects`.
2. Создай/выбери сессию в `/sessions` (или `/new`) — это оператор фабрики.
3. В `/skills` выбери `factory-ops` и напиши задачу, например:
   - «покажи проекты и ссылки на PM»;
   - «создай новый проект IDEA Idea» (агент вызовет `project:init --apply`, затем
     покажет PM-ссылку);
   - «дай PM проекта IDEA».
4. Для работы с продуктом переключись в `/projects` на проект `KEY` (или имя workspace),
   затем в `/sessions` выбери PM-сессию (`product-manager-product-owner`) и пиши запросы
   простым текстом — это тот самый PM/PO и его intake-skill.

Локальная команда `/factory_projects` (устанавливается
`node scripts/install-telegram-commands.mjs`) печатает реестр:
ключ, workspace, Plane project id, ссылку на PM. После установки перезапусти бота
(`opencode-telegram restart` или watchdog).

## Инициализация нового проекта

Из OpenCode/Telegram-оператора (skill `factory-ops`):

```sh
make new-project NAME=Idea KEY=IDEA
# или с существующим репозиторием:
make new-project NAME=Diplom KEY=DIPLOM PWORKSPACE=../Diplom
```

Агент выполнит `node src/cli.mjs project:init --name ... --key ... --apply`, создаст
workspace (`projects/<KEY>` по умолчанию), Plane-проект, команду, PM-сессию и покажет
`project:pm --key <KEY>`. В Telegram после этого появятся проект `KEY` в `/projects` и
его PM-сессия в `/sessions`.

## Если нужен «родной» `/newproject` с аргументами

Бот MIT, его можно форкнуть (`github.com/grinev/opencode-telegram-bot`):
- добавить команды `/factory_projects`, `/factory_new KEY Name`, `/factory_pm KEY`;
- читать `state/projects/*.json` либо вызывать `node src/cli.mjs ...` из форка;
- после `/factory_new` автоматически вызывать `project:pm` и переключать бота на
  новую PM-сессию.

Это отдельный форк/патч бота; базовый сценарий выше уже работает без форка через
`/projects` + `/sessions` + skill `factory-ops` и local-command.

## Ограничения

- Текущий `currentProject` бота сейчас указывает на личный `Проект по умолчанию`;
  переключи его в `/projects`.
- Бот не знает про `state/projects/*.json` без local-command/форка; PM-сессии видны
  как обычные сессии OpenCode-проекта.
- Никогда не кладите токен бота в репозиторий; он только в `%APPDATA%`.
