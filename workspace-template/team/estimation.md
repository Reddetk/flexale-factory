# Оценка в story points (обязательно для BA, SA, architect, PM)

Фабрика — это LLM-агенты, а не люди: ёмкость спринта измеряется в **story points (SP)**, а не в часах.
`capacity_per_sprint_sp` в `config/backlog.json` = 2000 SP (один спринт фабрики). План спринта
(`config/sprints.json`) хранит `capacity_sp` и элементы только с `points`.

## Шкала

Фибоначчи из `config/estimation.json`: `1, 2, 3, 5, 8, 13, 21, 34, 55, 89`. Ставить можно только
значения из шкалы; `estimate` в часах не используется.

## Процесс (Sprint Planning и Product Backlog Refinement)

1. **Три эталонные задачи (якоря).** Берутся из `config/backlog.json`: сначала элементы с
   `reference: true` и `points`, иначе `done`-элементы с `points`, иначе равномерно по шкале из уже
   оценённых. `selectReferenceTasks()` возвращает 3 эталона (id, title, points).
2. **Кросс-эстимация.** Активные слоты ролей `business-analyst`, `system-analyst`, `architect`,
   `product-manager` независимо оценивают цели (ready-элементы без `points`; в спринте — элементы
   спринта без `points`) относительно трёх эталонов. Промпт-конверт `FACTORY-TICKET stage:estimation`;
   ответ — JSON `{"stage":"estimation","estimates":{"PB-NNN":5}}`.
3. **Согласование.** Итог по элементу — медиана голосов экспертов, округлённая к ближайшей точке
   шкалы (`aggregateEstimates`); при равенстве берётся меньшая точка. Минимум экспертов —
   `minEstimators` (2). Если эталонов нет или голосов меньше минимума — `points` не выставляются.
4. **Запись.** `estimation:tick --apply` обновляет `points` в `config/backlog.json` и пишет
   `state/estimation.json` (голоса по слотам, эталоны, медиана, время). Запускается в `serve`
   (`estimationAuto`/`estimationPollMs`) и вручную `make estimation-tick`.
5. **Планирование.** `backlog:plan` берёт готовые `ready`-элементы с `points` по `order`, пока
   сумма SP помещается в `capacity_sp`; элемент без `points` пропускается с причиной
   «нужна кросс-эстимация». Sprint Planning (`ceremonies:run`) фиксирует 3 эталона, `planned_points`,
   `remaining_points`, `unestimated`.
6. **Sprint Review.** Показывает story points план/факт: `points_planned`, `points_done`,
   `estimate_accuracy_pct`; ретроспектива обсуждает точность эстимации и при необходимости правит
   эталоны/шкалу.

## Тичинг

Каждый слот-эксперт (BA, SA, architect, PM) перед первой оценкой проходит Teach по этому файлу
(`team/estimation.md`) и `config/estimation.json`; `teach:check`/`staff:ensure` активируют слот,
после чего он участвует в пулах голосования.
