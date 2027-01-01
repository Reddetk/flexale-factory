# Flexale factory — воспроизводимые команды.
# Требования: Node.js >= 22, GNU Make; Python 3.11+ (гейты); опционально OpenCode CLI/сервер, Docker.
NODE ?= node
WORKSPACE ?= workspace
SNAPSHOT ?= config/catalog.snapshot.json
PORT ?= 4310
HOST ?= 0.0.0.0

.DEFAULT_GOAL := help
.PHONY: help doctor check check-offline check-live test workspace-init workspace-check hire-dry hire catalog-snapshot serve dispatch ingest clean plane-status plane-bootstrap plane-bootstrap-apply project-init project-init-apply new-project projects-list project-pm up status autostart pbr-tick ceremonies-run ceremonies-artifacts vision-validate vision-tick estimation-tick gitlab-mr gitlab-merge plane-up formal-check

help:
	@echo "Flexale factory targets:"
	@echo "  make doctor           проверка окружения (offline)"
	@echo "  make check            offline-валидация: модели по снимку, штат, доски, эпики"
	@echo "  make test             unit-тесты (node --test)"
	@echo "  make workspace-init   создать $(WORKSPACE) из workspace-template"
	@echo "  make workspace-check  проверить структуру workspace и фреймы"
	@echo "  make hire-dry         dry-run найма по снимку каталога"
	@echo "  make check-live       live-проверка: каталог OpenCode + MCP"
	@echo "  make hire             живой найм (нужен сервер OpenCode)"
	@echo "  make serve            диспетчер + вебхуки на :$(PORT)"
	@echo "  make up               поднять локальный контур (Docker/Plane -> OpenCode -> serve)"
	@echo "  make status           проверить Plane, OpenCode и dispatcher"
	@echo "  make autostart        установить автозапуск фабрики при входе в Windows"
	@echo "  make dispatch T=T-0230 PHASE=build"
	@echo "  make project-init NAME=Idea KEY=IDEA         dry-run инициализации проекта"
	@echo "  make project-init-apply NAME=Idea KEY=IDEA   создать Plane-проект, команду, 2 борды и Project Page"
	@echo "  make catalog-snapshot обновить $(SNAPSHOT) из живого OpenCode"
	@echo "  make clean            удалить $(WORKSPACE)"
	@echo "  node src/cli.mjs backlog:check | backlog:list | backlog:plan --sprint S-NN [--apply]"

doctor:
	$(NODE) src/doctor.mjs --workspace "$(WORKSPACE)"

check: check-offline

check-offline:
	$(NODE) src/cli.mjs models:check --catalog "$(SNAPSHOT)"
	$(NODE) src/cli.mjs workplaces:check --offline
	$(NODE) src/cli.mjs boards:check
	$(NODE) src/cli.mjs criteria:check
	$(NODE) src/cli.mjs adrs:check
	$(NODE) src/cli.mjs docs:check
	$(NODE) src/cli.mjs epics:check
	$(NODE) src/cli.mjs backlog:check
	$(NODE) src/cli.mjs change-requests:check
	$(NODE) src/cli.mjs sprints:check
	$(NODE) src/cli.mjs ceremonies:check
	$(NODE) src/cli.mjs refinement:check

check-live:
	$(NODE) src/cli.mjs models:check
	$(NODE) src/cli.mjs workplaces:check
	$(NODE) src/cli.mjs boards:check
	$(NODE) src/cli.mjs criteria:check
	$(NODE) src/cli.mjs adrs:check
	$(NODE) src/cli.mjs docs:check
	$(NODE) src/cli.mjs epics:check
	$(NODE) src/cli.mjs backlog:check
	$(NODE) src/cli.mjs change-requests:check
	$(NODE) src/cli.mjs sprints:check
	$(NODE) src/cli.mjs ceremonies:check
	$(NODE) src/cli.mjs refinement:check
	$(NODE) src/doctor.mjs --live --workspace "$(WORKSPACE)"

test:
	$(NODE) --test

workspace-init:
	$(NODE) src/cli.mjs workspace:init --workspace "$(WORKSPACE)"

workspace-check:
	$(NODE) src/cli.mjs workspace:check --workspace "$(WORKSPACE)"

hire-dry:
	$(NODE) src/cli.mjs hire --catalog "$(SNAPSHOT)" --workspace "$(WORKSPACE)"

hire:
	$(NODE) src/cli.mjs hire --apply --workspace "$(WORKSPACE)"

staff-ensure:
	$(NODE) src/cli.mjs staff:ensure --apply --workspace "$(WORKSPACE)"

catalog-snapshot:
	$(NODE) src/cli.mjs catalog:snapshot --out "$(SNAPSHOT)"

serve:
	$(NODE) src/cli.mjs serve --workspace "$(WORKSPACE)" --host $(HOST) --port $(PORT)

up:
	$(NODE) scripts/start-factory.mjs

status:
	$(NODE) scripts/start-factory.mjs --status

autostart:
	powershell -ExecutionPolicy Bypass -File scripts/install-autostart.ps1

plane-status:
	$(NODE) src/cli.mjs plane:status

plane-bootstrap:
	$(NODE) src/cli.mjs plane:bootstrap

plane-bootstrap-apply:
	$(NODE) src/cli.mjs plane:bootstrap --apply

plane-up:
	$(NODE) src/cli.mjs plane:up --apply

project-init:
	$(NODE) src/cli.mjs project:init --name "$(NAME)" --key "$(KEY)" $(if $(PWORKSPACE),--workspace "$(PWORKSPACE)",)

project-init-apply:
	$(NODE) src/cli.mjs project:init --name "$(NAME)" --key "$(KEY)" $(if $(PWORKSPACE),--workspace "$(PWORKSPACE)",) --apply

new-project: project-init-apply

projects-list:
	$(NODE) src/cli.mjs projects:list

project-pm:
	$(NODE) src/cli.mjs project:pm --key "$(KEY)"

dispatch:
	$(NODE) src/cli.mjs dispatch --ticket "$(T)" --phase "$(PHASE)" --workspace "$(WORKSPACE)"

formal-check:
	$(NODE) src/cli.mjs formal:check --ticket "$(T)" --workspace "$(WORKSPACE)"

pbr-tick:
	$(NODE) src/cli.mjs pbr:tick --apply --workspace "$(WORKSPACE)"

ceremonies-run:
	$(NODE) src/cli.mjs ceremonies:run --apply --workspace "$(WORKSPACE)"

ceremonies-artifacts:
	$(NODE) src/cli.mjs ceremonies:artifacts --workspace "$(WORKSPACE)"

vision-validate:
	$(NODE) src/cli.mjs vision:validate --workspace "$(WORKSPACE)"

vision-tick:
	$(NODE) src/cli.mjs vision:tick --apply --workspace "$(WORKSPACE)"

estimation-tick:
	$(NODE) src/cli.mjs estimation:tick --apply

gitlab-mr:
	$(NODE) src/cli.mjs gitlab:mr "$(T)" --apply

gitlab-merge:
	$(NODE) src/cli.mjs gitlab:merge --mr "$(MR)" --apply

ingest:
	$(NODE) src/cli.mjs ingest --workspace "$(WORKSPACE)"

clean:
	$(NODE) -e "require('node:fs').rmSync(process.argv[1],{recursive:true,force:true})" "$(WORKSPACE)"
