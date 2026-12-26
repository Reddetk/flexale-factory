# Локальный аналог Confluence — Docmost

Выбран **Docmost** (AGPL-3.0, активен: 22.7k★, push 2026-12-24; открытая альтернатива Confluence: spaces → pages, дерево документов, права, поиск, REST API). Варианты: Wiki.js (AGPL-3.0, 29.5k★, push 2026-12-26), BookStack (MIT, 19.2k★, ушёл на Codeberg), Outline (BSL, не OSI). Для внутреннего self-hosted инструмента AGPL допустим; если станет принципиально — переключение на BookStack без изменения структуры папок.

## Запуск

```powershell
cd deploy/docmost
copy .env.example .env   # заполнить секреты
docker compose up -d
# http://localhost:3000 — создать space "Flexale", папки: product / architecture / requirements / runbooks
```

API-токен Docmost кладётся в `config/docs.json` (не в git):

```json
{ "baseUrl": "http://localhost:3000", "space": "Flexale", "apiTokenEnv": "DOCMOST_API_TOKEN" }
```

## Что кладём в базу знаний

- продуктовые требования и эпик-матрица (`config/epics.json` — источник, Docmost — читаемая витрина);
- архитектура, ADR, схемы BPMN/state (ссылки на `docs/`);
- регламенты: DoR/DoD, протокол, карта ролей и досок (`config/boards.json`);
- отчёты спринтов: Review/Retro, метрики.

Тикеты и код остаются в git/Plane; Docmost — только долгоживущая проектная документация. Синк из файлов — отдельным шагом после запуска инстанса.
