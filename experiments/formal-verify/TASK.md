# T-9001: Transition guard для тикета

Создай файл `ticket-transition.mjs` в корне рабочей папки. Он должен экспортировать именованную функцию:

```js
export function attemptTransition({ from, to, actor = "worker", gatePassed = false, adrAccepted = false, archTriggered = false })
```

Функция возвращает `{ ok: boolean, state: string, reason?: string }`.

## Состояния

`To Do`, `In Dev`, `In Review`, `In QA`, `Blocked`, `Done`.

## Разрешённые переходы (Sprint-доска)

| from | to |
|---|---|
| `To Do` | `In Dev`, `Blocked` |
| `In Dev` | `In Review`, `Blocked` |
| `In Review` | `In QA`, `In Dev`, `Blocked` |
| `In QA` | `Done`, `In Dev`, `Blocked` |
| `Blocked` | `In Dev`, `In Review`, `In QA` |
| `Done` | — |

## Правила

1. **stateGuard:** двигать карточку может только `actor === "companion"`. Любая попытка другого актора (включая `worker` или отсутствующий actor) отклоняется; состояние не меняется.
2. Переходы вне таблицы (включая `from === to`, неизвестные состояния и любой переход из `Done`) отклоняются; состояние не меняется.
3. Переход разрешён, только если оба условия выполнены:
   - destination (`to`) входит в `In Review`, `In QA`, `Done` ⇒ `gatePassed === true`;
   - если `archTriggered === true`, destination входит в `In Review`, `In QA`, `Done` ⇒ `adrAccepted === true`.
   Обратные/rework-переходы в `In Dev` и переходы в `Blocked` не требуют `gatePassed`/`adrAccepted`.
4. При успехе: `{ ok: true, state: to }`.
5. При отказе: `{ ok: false, state: from, reason: "<непустая причина>" }`.

Пример:

```js
attemptTransition({ from: "In Dev", to: "In Review", actor: "companion", gatePassed: true })
// { ok: true, state: "In Review" }
attemptTransition({ from: "In Dev", to: "In Review", actor: "worker", gatePassed: true })
// { ok: false, state: "In Dev", reason: "..." }
```

Не меняй другие файлы. Проверь синтаксис (`node --check ticket-transition.mjs`) и коротко отчитайся.
