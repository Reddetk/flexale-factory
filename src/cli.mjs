#!/usr/bin/env node
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { loadJson, checkModelsConfig, loadLiveCatalog, resolveAlias, parseAlias } from "./models.mjs";
import { loadJsonFile, validateWorkplaces, loadKnownMcp } from "./workplaces.mjs";
import { installAgentFiles, hireSlot, teachCheck, scaffoldSkill } from "./hire.mjs";
import { OpenCodeClient, loadGlobalDenyRules } from "./opencode.mjs";
import { validateBoards } from "./boards.mjs";
import { validateEpics } from "./epics.mjs";
import { validateCriteria } from "./criteria.mjs";
import { validateAdrs } from "./adr.mjs";
import { validateDocsConfig, validateProjectDocs } from "./docs.mjs";
import { publishDocs, renderHomeDoc } from "./docs-sync.mjs";
import { pbrTick } from "./pbr.mjs";
import { runCeremoniesTick, validateCeremonyArtifacts } from "./ceremonies-auto.mjs";
import { visionTick, listDiagramSpecs, validateDiagramSpec } from "./vision.mjs";
import { estimationTick } from "./estimation.mjs";
import { ensureBranchAndMr, mergeMr, ticketMrFiles } from "./gitlab-auto.mjs";
import { bootstrapLocalPlane } from "./plane-local.mjs";
import { PlanePagesClient, planePagesConfigFromEnv } from "./plane-pages.mjs";
import { validateBacklog, scoreItem, planSprint } from "./backlog.mjs";
import { validateChangeRequests } from "./change-requests.mjs";
import { validateSprintTypes, validateSprints } from "./sprints.mjs";
import { validateCeremonies } from "./ceremonies.mjs";
import { validateRefinement, refinementBoard } from "./refinement.mjs";
import { createPlaneForFactory, ensureProject, ensureStates, ensurePlaneStructure, deriveProjectStructure, importTickets, syncIssueRelations, auditPlaneProject, PROJECT_STATES, LABEL_DEFS, PROJECT_VIEWS } from "./plane-bootstrap.mjs";
import { PlaneBoard } from "./plane-board.mjs";
import { initProject } from "./project-init.mjs";
import { initWorkspace, checkWorkspace } from "./workspace.mjs";
import { Dispatcher, phaseForState, parseFrontMatter } from "./dispatch.mjs";
import { loadFormalConfig, runFormalCheck, validateFormalConfig } from "./formal.mjs";
import { ingestInbox, tickOnce, startServer } from "./runner.mjs";
import { startProjectRouter } from "./router.mjs";
import { createIntakeTicket } from "./ticket-intake.mjs";
import { formatProjectSummary, listProjectSessionLinks, listProjects, normalizeProjectKey, projectPm, projectStatePaths, readProjectMeta, resolveProjectWorkspace } from "./projects.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
try {
  if (existsSync(join(ROOT, ".env"))) process.loadEnvFile(join(ROOT, ".env"));
} catch {
  /* .env опционален */
}

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith("--")) {
        flags[key] = next;
        i++;
      } else flags[key] = true;
    } else positional.push(a);
  }
  return { positional, flags };
}

function catalogFromFlags(flags) {
  if (flags.catalog) return loadJson(resolve(flags.catalog));
  return loadLiveCatalog();
}

function opencodeConfigPath(flags) {
  return resolve(
    flags["opencode-config"] ||
      join(process.env.USERPROFILE || process.env.HOME || "", ".config", "opencode", "opencode.json"),
  );
}

function loadAll(flags) {
  const modelsPath = resolve(flags.models || join(ROOT, "config", "models.json"));
  const workplacesPath = resolve(flags.workplaces || join(ROOT, "config", "workplaces.json"));
  const factoryPath = resolve(flags.factory || join(ROOT, "config", "factory.json"));
  const models = loadJson(modelsPath);
  const workplaces = loadJsonFile(workplacesPath);
  const factory = loadJsonFile(factoryPath);
  let workspace = resolve(
    ROOT,
    flags.workspace || process.env.FACTORY_WORKSPACE || factory.workspace,
  );
  let stateDir = null;
  let projectKey = null;
  let projectMeta = null;
  if (flags.project) {
    projectKey = normalizeProjectKey(flags.project);
    projectMeta = readProjectMeta(ROOT, projectKey);
    if (!projectMeta) throw new Error(`проект ${projectKey} не зарегистрирован (state/projects/${projectKey}.json)`);
    workspace = resolveProjectWorkspace(ROOT, projectKey, projectMeta);
    stateDir = projectStatePaths(ROOT, projectKey).stateDir;
  }
  const ocPath = opencodeConfigPath(flags);
  const opencode = JSON.parse(readFileSync(ocPath, "utf8"));
  const knownMcp = loadKnownMcp(ocPath);
  return { models, workplaces, factory, workspace, stateDir, projectKey, projectMeta, opencode, knownMcp };
}

function selectSlots(slots, only) {
  if (!only) return slots;
  const wanted = String(only).split(",").map((s) => s.trim()).filter(Boolean);
  return slots.filter((s) => wanted.includes(s.id) || wanted.includes(s.position) || wanted.includes(s.department));
}

function fmtModel(r) {
  const cost = r.cost ? `${r.cost.input}/${r.cost.output} $/1M` : "локальная/бесплатная";
  const ctx = r.context ? `${Math.round(r.context / 1000)}k ctx` : "ctx ?";
  return (
    `${r.alias} -> ${r.model} (${r.input.join("+")}${r.tools ? ", tools" : ""}, ${ctx}, ${cost})` +
    (r.skipped.length ? ` [fallback: ${r.skipped.map((s) => s.id).join(", ")}]` : "")
  );
}

function modelsConfigPath(flags) {
  return resolve(flags.models || join(ROOT, "config", "models.json"));
}
function workplacesConfigPath(flags) {
  return resolve(flags.workplaces || join(ROOT, "config", "workplaces.json"));
}
function writeJson(file, obj) {
  writeFileSync(file, JSON.stringify(obj, null, 2) + "\n", "utf8");
}

function cmdModelsList(flags) {
  const cfg = loadJson(modelsConfigPath(flags));
  const catalog = catalogFromFlags(flags);
  let bad = 0;
  for (const alias of Object.keys(cfg.aliases || {})) {
    try {
      const r = resolveAlias(catalog, cfg, alias);
      console.log(`[ok] ${alias}${r.capability !== alias ? ` (capability ${r.capability})` : ""}${r.assigned ? " [assigned]" : ""} -> ${r.model}`);
    } catch (e) {
      bad++;
      console.log(`[FAIL] ${alias}: ${e.message}`);
    }
  }
  return bad ? 1 : 0;
}

function cmdModelsAssign(positional, flags) {
  const alias = positional[1];
  const target = positional[2];
  if (!alias || !target) {
    console.log("usage: models:assign <alias> <provider/model|auto> [--capability llm:<tier>:<caps>]");
    return 2;
  }
  const file = modelsConfigPath(flags);
  const cfg = loadJson(file);
  cfg.aliases = cfg.aliases || {};
  cfg.assignments = cfg.assignments || {};
  if (!cfg.aliases[alias]) {
    const capability = flags.capability || (alias.startsWith("llm:") ? alias : null);
    if (!capability) {
      console.log(`[FAIL] новый алиас ${alias}: нужен --capability llm:<tier>:<caps>`);
      return 1;
    }
    try {
      parseAlias(capability, cfg.tiers);
    } catch (e) {
      console.log(`[FAIL] ${e.message}`);
      return 1;
    }
    cfg.aliases[alias] = { capability, chain: [] };
  }
  if (target === "auto") {
    delete cfg.assignments[alias];
  } else {
    if (!/^[^/\s]+\/\S+$/.test(target)) {
      console.log(`[FAIL] модель должна быть provider/model, получено ${target}`);
      return 1;
    }
    cfg.assignments[alias] = target;
  }
  try {
    const r = resolveAlias(catalogFromFlags(flags), cfg, alias);
    console.log(`[ok] ${alias} -> ${r.model}${r.assigned ? " (назначено пользователем)" : ""}`);
  } catch (e) {
    console.log(`[FAIL] ${e.message}`);
    return 1;
  }
  writeJson(file, cfg);
  console.log(`[ok] записано в ${file}`);
  return 0;
}

function cmdWorkplacesLink(positional, flags) {
  const position = positional[1];
  const alias = positional[2];
  if (!position || !alias) {
    console.log("usage: workplaces:link <position-id> <model-alias>");
    return 2;
  }
  const modelsCfg = loadJson(modelsConfigPath(flags));
  if (!modelsCfg.aliases?.[alias]) {
    console.log(`[FAIL] алиас ${alias} не описан в models.json`);
    return 1;
  }
  const file = workplacesConfigPath(flags);
  const cfg = loadJsonFile(file);
  const pos = (cfg.positions || []).find((p) => p.id === position);
  if (!pos) {
    console.log(`[FAIL] позиция ${position} не найдена`);
    return 1;
  }
  pos.model = alias;
  writeJson(file, cfg);
  console.log(`[ok] ${position} -> ${alias}`);
  return 0;
}

function cmdWorkspaceInit(flags) {
  const factoryPath = resolve(flags.factory || join(ROOT, "config", "factory.json"));
  const factory = existsSync(factoryPath) ? loadJsonFile(factoryPath) : {};
  const workspace = flags.workspace || "workspace";
  try {
    const r = initWorkspace({ root: ROOT, workspace, template: "workspace-template", inbox: factory.inboxDir || "inbox" });
    if (r.skipped) {
      console.log(`[skip] ${r.reason}`);
      return 1;
    }
    console.log(`[ok] workspace создан: ${r.workspace} из ${r.template}`);
    return 0;
  } catch (e) {
    console.log(`[FAIL] ${e.message}`);
    return 1;
  }
}

function cmdWorkspaceCheck(flags) {
  const factory = loadJsonFile(resolve(flags.factory || join(ROOT, "config", "factory.json")));
  const workplaces = loadJsonFile(workplacesConfigPath(flags));
  const workspace = flags.workspace || process.env.FACTORY_WORKSPACE || factory.workspace;
  const r = checkWorkspace({ root: ROOT, workspace, workplaces });
  if (r.ok) {
    console.log(`[ok] workspace ${workspace}: обязательные файлы и фреймы на месте`);
    return 0;
  }
  for (const e of r.errors) console.log(`[FAIL] ${e}`);
  return 1;
}

function cmdCatalogSnapshot(flags) {
  const cfg = loadJson(modelsConfigPath(flags));
  const refs = new Set();
  for (const entry of Object.values(cfg.aliases || {})) {
    for (const id of entry.chain || []) refs.add(id);
    const a = cfg.assignments?.[entry.alias] || null;
    if (a) for (const id of Array.isArray(a) ? a : [a]) refs.add(id);
  }
  for (const [alias, a] of Object.entries(cfg.assignments || {})) {
    if (a) for (const id of Array.isArray(a) ? a : [a]) refs.add(id);
  }
  const live = loadLiveCatalog();
  const slim = live
    .filter((m) => refs.has(`${m.providerID}/${m.id ?? m.modelID}`))
    .map((m) => ({
      providerID: m.providerID,
      id: m.id ?? m.modelID,
      name: m.name,
      status: m.status,
      enabled: m.enabled,
      capabilities: {
        input: m.capabilities?.input || [],
        tools: m.capabilities?.tools === true,
      },
      limit: { context: m.limit?.context ?? null },
      cost: m.cost || [],
    }));
  const out = flags.out ? resolve(flags.out) : join(ROOT, "config", "catalog.snapshot.json");
  writeJson(out, slim);
  console.log(`[ok] снимок каталога: ${slim.length} моделей из ${refs.size} ссылок -> ${out}`);
  return 0;
}

function cmdModelsCheck(flags) {
  const cfg = loadJson(resolve(flags.config || join(ROOT, "config", "models.json")));
  const res = checkModelsConfig(cfg, catalogFromFlags(flags));
  for (const r of res.results) console.log(`[ok] ${fmtModel(r)}`);
  for (const e of res.errors) console.log(`[FAIL] ${e}`);
  console.log(`\n${res.results.length} алиас(ов), ошибок: ${res.errors.length}`);
  return res.ok ? 0 : 1;
}

function cmdWorkplacesCheck(flags) {
  const cfg = loadJsonFile(resolve(flags.config || join(ROOT, "config", "workplaces.json")));
  const modelsCfg = loadJson(resolve(flags.models || join(ROOT, "config", "models.json")));
  const ocPath = opencodeConfigPath(flags);
  const offline = flags.offline === true;
  const knownMcp = offline ? null : existsSync(ocPath) ? loadKnownMcp(ocPath) : null;
  if (offline) console.log("[offline] MCP не проверялись (offline-режим)");
  else if (!knownMcp) console.log(`[warn] не прочитан конфиг OpenCode ${ocPath}; MCP не проверялись`);
  const res = validateWorkplaces(cfg, { aliases: Object.keys(modelsCfg.aliases || {}), knownMcp });
  const byDept = {};
  for (const s of res.slots) byDept[s.department] = (byDept[s.department] || 0) + 1;
  console.log(
    `[${res.ok ? "ok" : "FAIL"}] штат: ${cfg.positions.length} позиций, ${res.slots.length} слотов; по отделам: ` +
      `${Object.entries(byDept).map(([d, n]) => `${d}=${n}`).join(", ")}`,
  );
  if (knownMcp) console.log(`[ok] известные MCP: ${knownMcp.join(", ")}`);
  for (const e of res.errors) console.log(`[FAIL] ${e}`);
  return res.ok ? 0 : 1;
}

function cmdBoardsCheck(flags) {
  const boards = loadJsonFile(resolve(flags.boards || join(ROOT, "config", "boards.json")));
  const workplaces = loadJsonFile(workplacesConfigPath(flags));
  const res = validateBoards(boards, workplaces);
  if (res.ok) {
    for (const [name, b] of Object.entries(boards.boards || {})) {
      const roles = (res.byBoard[name] || []).length;
      console.log(`[ok] board ${name}: ${roles} позиц. (${(b.positions || []).join(", ")}); states: ${(b.states || []).join(" → ")}`);
    }
  }
  for (const e of res.errors) console.log(`[FAIL] ${e}`);
  return res.ok ? 0 : 1;
}

function cmdCriteriaCheck(flags) {
  const dor = loadJsonFile(resolve(flags.dor || join(ROOT, "config", "criteria", "dor.json")));
  const dod = loadJsonFile(resolve(flags.dod || join(ROOT, "config", "criteria", "dod.json")));
  const workplaces = loadJsonFile(workplacesConfigPath(flags));
  const res = validateCriteria(dor, dod, workplaces);
  console.log(
    `[${res.ok ? "ok" : "FAIL"}] критерии: DoR ${res.stats.dorItems} п. (owner=${res.stats.dorOwner}, gates=${res.stats.dorGates.join("/")}) и DoD ${res.stats.dodItems} п. (owner=${res.stats.dodOwner}, gates=${res.stats.dodGates.join("/")}) — 2 отдельные сущности`,
  );
  for (const e of res.errors) console.log(`[FAIL] ${e}`);
  return res.ok ? 0 : 1;
}

function cmdAdrsCheck(flags) {
  const adrs = loadJsonFile(resolve(flags.adrs || join(ROOT, "config", "adrs.json")));
  const workplaces = loadJsonFile(workplacesConfigPath(flags));
  const res = validateAdrs(adrs, workplaces);
  console.log(
    `[${res.ok ? "ok" : "FAIL"}] ADR: всего ${res.stats.total}, Accepted ${res.stats.accepted ?? 0}, Proposed ${res.stats.proposed ?? 0}, Superseded ${res.stats.superseded ?? 0}`,
  );
  for (const e of res.errors) console.log(`[FAIL] ${e}`);
  return res.ok ? 0 : 1;
}

async function cmdCeremoniesRun(flags) {
  const sprintsCfg = loadJsonFile(resolve(flags.sprints || join(ROOT, "config", "sprints.json")));
  const backlogCfg = loadJsonFile(resolve(flags.backlog || join(ROOT, "config", "backlog.json")));
  const stateDir = resolve(flags["state-dir"] || join(ROOT, "state"));
  const runsDir = resolve(flags["runs-dir"] || join(stateDir, "runs"));
  const now = flags.now ? Date.parse(flags.now) : Date.now();
  const res = runCeremoniesTick({ sprintsCfg, backlogCfg, stateDir, runsDir, now, apply: flags.apply === true, log: (m) => console.log(m) });
  console.log(`[${res.ok ? "ok" : "FAIL"}] ceremonies:run: due=${res.due}, generated=${res.generated.length}`);
  return res.ok ? 0 : 1;
}

async function cmdCeremoniesArtifacts(flags) {
  const sprintsCfg = loadJsonFile(resolve(flags.sprints || join(ROOT, "config", "sprints.json")));
  const stateDir = resolve(flags["state-dir"] || join(ROOT, "state"));
  const now = flags.now ? Date.parse(flags.now) : Date.now();
  const res = validateCeremonyArtifacts({ sprintsCfg, stateDir, now });
  console.log(`[${res.ok ? "ok" : "FAIL"}] ceremonies:artifacts: sprints=${sprintsCfg.sprints?.length || 0}`);
  for (const e of res.errors) console.log(`[FAIL] ${e}`);
  return res.ok ? 0 : 1;
}

function cmdVisionValidate(flags) {
  const ws = flags.workspace
    ? resolve(String(flags.workspace))
    : resolve(ROOT, loadJsonFile(join(ROOT, "config", "factory.json")).workspace || "../Diplom");
  const specs = listDiagramSpecs(ws, flags.diagrams || "diagrams");
  let bad = 0;
  for (const it of specs) {
    const v = validateDiagramSpec(it.spec);
    if (!v.ok) {
      bad++;
      console.log(`[FAIL] ${it.rel}: ${v.errors.join("; ")}`);
    } else console.log(`[ok] ${it.rel}: ${v.type}, nodes=${it.spec.nodes.length}, edges=${(it.spec.edges || []).length}`);
  }
  console.log(`[${bad ? "FAIL" : "ok"}] vision:validate: specs=${specs.length}, bad=${bad}`);
  return bad ? 1 : 0;
}

async function cmdVisionTick(flags) {
  const { dispatcher } = await buildDispatcherContext(flags);
  try {
    const res = await visionTick({
      dispatcher,
      apply: flags.apply === true,
      diagramsDir: flags.diagrams ? String(flags.diagrams) : "diagrams",
      stateDir: flags["state-dir"] ? resolve(String(flags["state-dir"])) : undefined,
      statePath: flags["vision-state"] ? resolve(String(flags["vision-state"])) : undefined,
      log: (m) => console.log(m),
    });
    console.log(`[${res.ok ? "ok" : "FAIL"}] vision:tick: items=${res.items}, processed=${res.processed}, passed=${res.passed}, failed=${res.failed}, unchanged=${res.unchanged}, skipped=${res.skipped}, errors=${res.errors}`);
    return res.ok ? 0 : 1;
  } catch (e) {
    console.log(`[FAIL] vision:tick: ${e.message}`);
    return 1;
  }
}

async function cmdGitlabMr(positional, flags) {
  const ticketId = String(positional[1] || flags.ticket || "").toUpperCase();
  if (!/^T-\d{4}$/.test(ticketId)) {
    console.log("[FAIL] нужен T-NNNN: gitlab:mr T-0233 [--apply] [--files a.md,b.md]");
    return 1;
  }
  const { workspace, dispatcher } = await buildDispatcherContext(flags);
  const tp = resolve(workspace, "team", "tickets", `${ticketId}.md`);
  if (!existsSync(tp)) {
    console.log(`[FAIL] нет тикета ${tp}`);
    return 1;
  }
  const fm = parseFrontMatter(readFileSync(tp, "utf8")).fields;
  const files = flags.files
    ? String(flags.files).split(",").map((s) => s.trim()).filter(Boolean)
    : ticketMrFiles(fm);
  const branch = flags.branch ? String(flags.branch) : undefined;
  if (flags.apply !== true) {
    console.log(`[dry] gitlab:mr ${ticketId}: branch=${branch || `${ticketId}-auto`}, files=${files.join(", ") || "—"}, title=${fm.title || ""}`);
    return 0;
  }
  try {
    const mr = await ensureBranchAndMr({
      ticketId,
      workspace,
      title: fm.title || "",
      files,
      branch,
      description: [`Тикет ${ticketId}: ${fm.title || ""}`, fm.done_when ? `Критерий: ${fm.done_when}` : "", `Файлы: ${files.join(", ")}`].filter(Boolean).join("\n"),
      log: (m) => console.log(m),
    });
    const run = dispatcher.readRun(ticketId);
    run.gitlab = mr;
    dispatcher.writeRun(run);
    console.log(`[ok] gitlab:mr ${ticketId}: branch=${mr.branch}, MR !${mr.iid} ${mr.url}${mr.createdMr ? " (создан)" : " (существовал)"}, commits=${mr.commits}`);
    return 0;
  } catch (e) {
    console.log(`[FAIL] gitlab:mr: ${e.message}`);
    return 1;
  }
}

async function cmdGitlabMerge(flags) {
  const iid = Number(flags.mr);
  if (!Number.isInteger(iid) || iid < 1) {
    console.log("[FAIL] нужен --mr N");
    return 1;
  }
  if (flags.apply !== true) {
    console.log(`[dry] gitlab:merge MR !${iid} (добавь --apply)`);
    return 0;
  }
  try {
    const r = await mergeMr({ iid });
    console.log(`[ok] gitlab:merge MR !${iid}: state=${r.state}${r.already ? " (уже)" : ""} ${r.url || ""}`);
    return 0;
  } catch (e) {
    console.log(`[FAIL] gitlab:merge: ${e.message}`);
    return 1;
  }
}

async function cmdEstimationTick(flags) {
  const { dispatcher } = await buildDispatcherContext(flags);
  try {
    const res = await estimationTick({
      dispatcher,
      apply: flags.apply === true,
      backlogPath: flags.backlog ? resolve(String(flags.backlog)) : undefined,
      estimationPath: flags.estimation ? resolve(String(flags.estimation)) : undefined,
      statePath: flags["estimation-state"] ? resolve(String(flags["estimation-state"])) : undefined,
      sprintId: flags.sprint ? String(flags.sprint) : null,
      log: (m) => console.log(m),
    });
    console.log(
      `[${res.ok ? "ok" : "FAIL"}] estimation:tick: targets=${res.targets ?? 0}, updated=${res.updated ?? 0}, references=${(res.references || []).map((r) => `${r.id}=${r.points}SP`).join(",") || "—"}, estimators=${(res.estimators || []).length}`,
    );
    return res.ok ? 0 : 1;
  } catch (e) {
    console.log(`[FAIL] estimation:tick: ${e.message}`);
    return 1;
  }
}

async function cmdPbrTick(flags) {
  const { dispatcher } = await buildDispatcherContext(flags);
  const log = (m) => console.log(m);
  try {
    const res = await pbrTick({
      dispatcher,
      backlogPath: flags.backlog ? resolve(String(flags.backlog)) : undefined,
      refinementPath: flags.refinement ? resolve(String(flags.refinement)) : undefined,
      statePath: flags["pbr-state"] ? resolve(String(flags["pbr-state"])) : undefined,
      apply: flags.apply === true,
      log,
    });
    console.log(`[${res.ok ? "ok" : "FAIL"}] PBR tick: items=${res.items}, processed=${res.processed}, updated=${res.updated}, skipped=${res.skipped}`);
    return res.ok ? 0 : 1;
  } catch (e) {
    console.log(`[FAIL] pbr:tick: ${e.message}`);
    return 1;
  }
}

async function cmdDocsPublish(flags) {
  const { client: planeClient, planeCfg, workspace } = loadPlaneContext(flags);
  const cfg = loadJsonFile(resolve(flags.docs || join(ROOT, "config", "docs.json")));
  const v = validateDocsConfig(cfg);
  if (!v.ok) {
    for (const e of v.errors) console.log(`[FAIL] ${e}`);
    return 1;
  }
  let projectId = flags["project-id"] || "";
  const mapPath = join(ROOT, "state", "plane-tickets.json");
  if (!projectId && existsSync(mapPath) && flags.ticket) {
    const mapping = JSON.parse(readFileSync(mapPath, "utf8"));
    projectId = mapping.tickets?.[String(flags.ticket).toUpperCase()]?.projectId || "";
  }
  if (!projectId) projectId = (flags.projectId || "").trim();
  if (!projectId && flags.home) {
    const projects = await planeClient.listProjects();
    projectId = projects.find((p) => p.identifier === (planeCfg.project?.identifier || "FACTORY"))?.id || "";
  }
  if (flags.apply !== true) {
    console.log(`[dry] docs:publish: projectId=${projectId || "?"}; tickets=${flags.ticket || "—"}; adrs=${flags.adr || "—"}; home=${flags.home ? "да" : "нет"}; добавь --apply`);
    return 0;
  }
  if (!projectId) {
    console.log("[FAIL] не найден projectId (нужен --ticket из mapping или --project-id)");
    return 1;
  }
  try {
    const res = await publishDocs({
      workspace,
      projectId,
      tickets: flags.ticket ? [String(flags.ticket).toUpperCase()] : [],
      adrs: flags.adr ? [String(flags.adr).toUpperCase()] : [],
      home: flags.home ? renderHomeDoc(planeCfg.project?.name || "Factory") : null,
    });
    for (const p of res.published) console.log(`[docs] ${p.kind} ${p.name} -> ${p.id}${p.created ? " (создана)" : " (обновлена)"}`);
    return 0;
  } catch (e) {
    console.log(`[FAIL] docs:publish: ${e.message}`);
    return 1;
  }
}

async function cmdDocsCheck(flags) {
  const cfg = loadJsonFile(resolve(flags.docs || join(ROOT, "config", "docs.json")));
  const res = validateDocsConfig(cfg);
  let errors = [...res.errors];
  let liveProjects = 0;
  if (flags.live === true) {
    const projectsDir = join(ROOT, "state", "projects");
    const targets = new Map();
    if (existsSync(projectsDir)) {
      for (const f of readdirSync(projectsDir).filter((x) => x.endsWith(".json"))) {
        const st = loadJsonFile(join(projectsDir, f));
        if (st?.plane?.projectId) targets.set(st.plane.projectId, st.identifier || f);
      }
    }
    const mapPath = join(ROOT, "state", "plane-tickets.json");
    if (existsSync(mapPath)) {
      const mapping = loadJsonFile(mapPath);
      const planeCfg = loadJsonFile(resolve(flags.plane || join(ROOT, "config", "plane.json")));
      for (const m of Object.values(mapping.tickets || {})) {
        if (m?.projectId) targets.set(m.projectId, planeCfg.project?.identifier || "FACTORY");
      }
    }
    if (targets.size) {
      const baseCfg = planePagesConfigFromEnv(process.env);
      if (!baseCfg.email || !baseCfg.password) errors.push("docs --live: PLANE_ADMIN_EMAIL/PLANE_ADMIN_PASSWORD не заданы");
      else {
        let client = null;
        for (const [projectId, label] of targets) {
          liveProjects++;
          try {
            if (!client) client = await new PlanePagesClient(baseCfg).login();
            const pages = await client.listPages(projectId);
            const projectCheck = validateProjectDocs(pages, cfg);
            errors.push(...projectCheck.errors.map((e) => `${label}: ${e}`));
          } catch (e) {
            errors.push(`${label}: docs live ошибка: ${e.message}`);
          }
        }
      }
    }
  }
  const ok = errors.length === 0;
  console.log(`[${ok ? "ok" : "FAIL"}] docs: provider=${res.stats.provider || "?"} requiredPages=${res.stats.requiredPages || 0}${flags.live ? `, liveProjects=${liveProjects}` : ""}`);
  for (const e of errors) console.log(`[FAIL] ${e}`);
  return ok ? 0 : 1;
}

function backlogFiles(flags) {
  return {
    backlogPath: resolve(flags.backlog || join(ROOT, "config", "backlog.json")),
    epicsPath: resolve(flags.epics || join(ROOT, "config", "epics.json")),
    crPath: resolve(flags["change-requests"] || join(ROOT, "config", "change-requests.json")),
    sprintsPath: resolve(flags.sprints || join(ROOT, "config", "sprints.json")),
    typesPath: resolve(flags["sprint-types"] || join(ROOT, "config", "sprint-types.json")),
    ceremoniesPath: resolve(flags.ceremonies || join(ROOT, "config", "ceremonies.json")),
    refinementPath: resolve(flags.refinement || join(ROOT, "config", "refinement.json")),
  };
}

function cmdCeremoniesCheck(flags) {
  const { ceremoniesPath } = backlogFiles(flags);
  const cfg = loadJsonFile(ceremoniesPath);
  const workplaces = loadJsonFile(workplacesConfigPath(flags));
  const res = validateCeremonies(cfg, workplaces);
  console.log(`[${res.ok ? "ok" : "FAIL"}] церемонии: ${res.stats.ceremonies} шт.; обязательные: ${(cfg.required || []).join(", ")}`);
  for (const e of res.errors) console.log(`[FAIL] ${e}`);
  return res.ok ? 0 : 1;
}

function cmdRefinementCheck(flags) {
  const { refinementPath, backlogPath } = backlogFiles(flags);
  const cfg = loadJsonFile(refinementPath);
  const backlog = loadJsonFile(backlogPath);
  const workplaces = loadJsonFile(workplacesConfigPath(flags));
  const res = validateRefinement(cfg, backlog, workplaces);
  console.log(`[${res.ok ? "ok" : "FAIL"}] PBR в Kanban: ${res.stats.items} элементов; колонки ${JSON.stringify(res.stats.byState)}`);
  for (const e of res.errors) console.log(`[FAIL] ${e}`);
  return res.ok ? 0 : 1;
}

function cmdRefinementBoard(flags) {
  const { refinementPath, backlogPath } = backlogFiles(flags);
  const cfg = loadJsonFile(refinementPath);
  const backlog = loadJsonFile(backlogPath);
  const board = refinementBoard(cfg, backlog);
  for (const col of cfg.columns || []) {
    console.log(`\n== ${col} (${board[col].length}) ==`);
    for (const it of board[col]) {
      console.log(`  ${it.id} [${it.status}] ${it.type}: ${it.title} | ${it.role}/${it.area}${it.blockedReason ? " | blocked: " + it.blockedReason : ""}`);
    }
  }
  return 0;
}

function loadCrsIfExists(path) {
  return existsSync(path) ? loadJsonFile(path) : { requests: [] };
}

function cmdChangeRequestsCheck(flags) {
  const { crPath } = backlogFiles(flags);
  const cfg = loadJsonFile(crPath);
  const res = validateChangeRequests(cfg);
  console.log(`[${res.ok ? "ok" : "FAIL"}] change requests: ${res.stats.requests} шт.; ${JSON.stringify(res.stats.byStatus)}`);
  for (const e of res.errors) console.log(`[FAIL] ${e}`);
  return res.ok ? 0 : 1;
}

function cmdSprintsCheck(flags) {
  const { sprintsPath, typesPath, backlogPath, ceremoniesPath } = backlogFiles(flags);
  const typesCfg = loadJsonFile(typesPath);
  const ceremoniesCfg = loadJsonFile(ceremoniesPath);
  const sprintsCfg = loadJsonFile(sprintsPath);
  const backlog = loadJsonFile(backlogPath);
  const t = validateSprintTypes(typesCfg, ceremoniesCfg);
  const s = validateSprints(sprintsCfg, typesCfg, backlog);
  console.log(
    `[${t.ok && s.ok ? "ok" : "FAIL"}] типы спринтов: ${Object.entries(typesCfg.types || {}).map(([id, x]) => `${id}(${x.allowed_item_types.join("/")})`).join(", ")}; спринтов: ${s.stats.sprints}`,
  );
  for (const e of [...t.errors, ...s.errors]) console.log(`[FAIL] ${e}`);
  return t.ok && s.ok ? 0 : 1;
}

function cmdBacklogCheck(flags) {
  const { backlogPath, epicsPath, crPath } = backlogFiles(flags);
  const backlog = loadJsonFile(backlogPath);
  const epics = loadJsonFile(epicsPath);
  const crs = loadCrsIfExists(crPath);
  const workplaces = loadJsonFile(workplacesConfigPath(flags));
  const res = validateBacklog(backlog, epics, workplaces, crs);
  const st = res.stats;
  console.log(
    `[${res.ok ? "ok" : "FAIL"}] продуктовый бэклог: ${st.items} элементов` +
      (st.top ? `, top=${st.top.id} score=${st.top.score}; statuses=${JSON.stringify(st.byStatus)}` : ""),
  );
  for (const e of res.errors) console.log(`[FAIL] ${e}`);
  return res.ok ? 0 : 1;
}

function cmdBacklogList(flags) {
  const { backlogPath } = backlogFiles(flags);
  const backlog = loadJsonFile(backlogPath);
  const items = [...(backlog.items || [])].sort((a, b) => (a.order || 0) - (b.order || 0));
  if (!items.length) {
    console.log("бэклог пуст");
    return 0;
  }
  for (const it of items) {
    let score = null;
    try {
      score = scoreItem(it);
    } catch {
      /* валидатор покажет ошибку */
    }
    console.log(
      `${String(it.order).padStart(3)}. ${it.id} [${it.status}] score=${score ?? "?"} points=${it.points ?? "?"}SP ${it.type}: ${it.title} | ${it.role}/${it.area} epic=${it.epic || "-"} story=${it.story || "-"} sprint=${it.sprint || "-"}`,
    );
  }
  return 0;
}

function cmdBacklogPlan(flags) {
  if (!flags.sprint) {
    console.log("[FAIL] нужен --sprint S-NN");
    return 1;
  }
  const { backlogPath, epicsPath, crPath, sprintsPath, typesPath } = backlogFiles(flags);
  const backlog = loadJsonFile(backlogPath);
  const epics = loadJsonFile(epicsPath);
  const crs = loadCrsIfExists(crPath);
  const workplaces = loadJsonFile(workplacesConfigPath(flags));
  const typesCfg = loadJsonFile(typesPath);
  const sprintsCfg = loadJsonFile(sprintsPath);
  const chk = validateBacklog(backlog, epics, workplaces, crs);
  if (!chk.ok) {
    for (const e of chk.errors) console.log(`[FAIL] ${e}`);
    return 1;
  }
  const sprintId = String(flags.sprint);
  let entry = (sprintsCfg.sprints || []).find((s) => s.id === sprintId);
  const typeId = flags.type || entry?.type;
  if (!typeId || !typesCfg.types?.[typeId]) {
    console.log(`[FAIL] нужен --type: ${Object.keys(typesCfg.types || {}).join(" | ")} (или существующий спринт)`);
    return 1;
  }
  const typeDef = typesCfg.types[typeId];
  const goal = flags.goal || entry?.goal;
  if (flags.apply === true && !goal) {
    console.log('[FAIL] для спринта нужна цель: --goal "..."');
    return 1;
  }
  const capacity = flags.capacity ? Number(flags.capacity) : entry?.capacity_sp ?? backlog.capacity_per_sprint_sp;
  const plan = planSprint({
    backlog,
    epics,
    sprint: sprintId,
    capacity,
    apply: flags.apply === true,
    allowedTypes: typeDef.allowed_item_types,
  });
  console.log(
    `[${flags.apply === true ? "ok" : "dry"}] Sprint Planning ${plan.sprint} (${typeId}: ${plan.selected.length} элементов, цель: ${goal || "—"}); capacity=${plan.capacity} SP, запланировано=${plan.used} SP, остаток=${plan.remaining} SP`,
  );
  for (const s of plan.selected) console.log(`  + ${s.id} [${s.type}] (${s.points} SP) ${s.title} -> ${s.area}`);
  for (const [slot, ids] of Object.entries(plan.bySlot)) console.log(`  distribute ${slot}: ${ids.join(", ")}`);
  for (const s of plan.skipped) console.log(`  - ${s.id}: ${s.reason} (${s.points ?? "?"} SP)`);
  if (flags.apply === true) {
    const nextSprints = structuredClone(sprintsCfg);
    nextSprints.sprints = nextSprints.sprints || [];
    let sp = nextSprints.sprints.find((s) => s.id === sprintId);
    if (!sp) {
      sp = { id: sprintId, status: "planned" };
      nextSprints.sprints.push(sp);
    }
    sp.type = typeId;
    sp.goal = goal;
    sp.status = sp.status || "planned";
    sp.capacity_sp = plan.capacity;
    sp.items = plan.selected.map((s) => s.id);
    sp.updatedAt = new Date().toISOString();
    const schk = validateSprints(nextSprints, typesCfg, plan.backlog);
    if (!schk.ok) {
      for (const e of schk.errors) console.log(`[FAIL] ${e}`);
      return 1;
    }
    writeJson(backlogPath, plan.backlog);
    writeJson(epicsPath, plan.epics);
    writeJson(sprintsPath, nextSprints);
    const dir = join(ROOT, "state", "planning");
    mkdirSync(dir, { recursive: true });
    writeJson(join(dir, `${plan.sprint}.json`), {
      sprint: plan.sprint,
      type: typeId,
      goal,
      capacity_sp: plan.capacity,
      used_points: plan.used,
      selected: plan.selected.map((s) => ({ id: s.id, order: s.order, type: s.type, points: s.points, role: s.role, area: s.area, story: s.story || null, changeRequest: s.changeRequest || null, ticket: (s.tickets || [])[0] || null })),
      bySlot: plan.bySlot,
      skipped: plan.skipped,
      at: new Date().toISOString(),
    });
    console.log(`[ok] записано: ${backlogPath}, ${epicsPath}, ${sprintsPath}, state/planning/${sprintId}.json`);
  }
  return 0;
}

function cmdEpicsCheck(flags) {
  const epics = loadJsonFile(resolve(flags.epics || join(ROOT, "config", "epics.json")));
  const workplaces = loadJsonFile(workplacesConfigPath(flags));
  const res = validateEpics(epics, workplaces);
  console.log(
    `[${res.ok ? "ok" : "FAIL"}] эпик-матрица: ${res.stats.epics} эпиков, ${res.stats.stories} user stories, ${res.stats.planned} распределено в спринты`,
  );
  for (const e of res.errors) console.log(`[FAIL] ${e}`);
  return res.ok ? 0 : 1;
}

function cmdWorkplacesList(flags) {
  const cfg = loadJsonFile(resolve(flags.config || join(ROOT, "config", "workplaces.json")));
  const res = validateWorkplaces(cfg);
  for (const s of res.slots) {
    console.log(`${s.id}\t${s.department}\t${s.model}\tmcp=[${s.mcp.join(",")}]\tshell=${s.shell.length}\tTeach`);
  }
  return res.ok ? 0 : 1;
}

async function cmdAgentsInstall(flags) {
  const { factory, workspace } = loadAll(flags);
  const res = installAgentFiles(ROOT, workspace, factory.agentFiles || []);
  for (const r of res) console.log(`[${r.changed ? "updated" : "same"}] ${r.target}`);
  console.log(`\nАгенты установлены в ${workspace}/.opencode/agents.`);
  return 0;
}

function resolveModelsFor(flags, models, slots, catalog) {
  const byAlias = {};
  const errors = [];
  for (const alias of new Set(slots.map((s) => s.model))) {
    try {
      byAlias[alias] = resolveAlias(catalog, models, alias);
    } catch (e) {
      errors.push(e.message);
    }
  }
  return { byAlias, errors };
}

async function cmdHire(flags) {
  const { models, workplaces, factory, workspace, opencode, knownMcp, stateDir, projectKey } = loadAll(flags);
  const v = validateWorkplaces(workplaces, { aliases: Object.keys(models.aliases || {}), knownMcp });
  if (!v.ok) {
    for (const e of v.errors) console.log(`[FAIL] ${e}`);
    return 1;
  }
  const slots = selectSlots(v.slots, flags.only);
  if (!slots.length) {
    console.log("[FAIL] не выбрано ни одного слота (--only)");
    return 1;
  }
  const catalog = catalogFromFlags(flags);
  const { byAlias, errors } = resolveModelsFor(flags, models, slots, catalog);
  if (errors.length) {
    for (const e of errors) console.log(`[FAIL] ${e}`);
    return 1;
  }
  const apply = flags.apply === true;
  if (!apply) console.log("[dry-run] ничего не создаётся; добавь --apply, чтобы нанять слоты\n");

  let client = null;
  if (apply) {
    for (const r of installAgentFiles(ROOT, workspace, factory.agentFiles || [])) {
      console.log(`[${r.changed ? "updated" : "same"}] ${r.target}`);
    }
    client = new OpenCodeClient();
    const agents = await client.listAgents(workspace);
    const have = new Set(agents.map((a) => a.id ?? a.name));
    const missing = [factory.agents.worker, factory.agents.verifier].filter((id) => !have.has(id));
    if (missing.length) {
      console.log(`[FAIL] OpenCode не видит агентов: ${missing.join(", ")} (проверь ${workspace}/.opencode/agents)`);
      return 1;
    }
  }

  const globalDenyRules = loadGlobalDenyRules(opencode);
  let failed = 0;
  for (const slot of slots) {
    try {
      const r = await hireSlot({
        slot,
        resolved: byAlias[slot.model],
        workspace,
        root: ROOT,
        client,
        config: factory,
        knownMcp,
        globalDenyRules,
        apply,
        stateDir,
        projectKey,
      });
      if (r.action === "keep") console.log(`[keep] ${slot.id} -> ${r.sessionID} (${r.title || "?"})`);
      else if (r.action === "hired")
        console.log(
          `[hired] ${slot.id} -> ${r.sessionID} (${r.title}; ${r.status === "teach" ? "Teach запущен" : "active: Teach не требуется"})`,
        );
      else
        console.log(
          `[dry] create ${slot.id} | agent=${r.agent} | model=${r.model} | title=${r.title} | instructions=${r.instructions} | rules=${r.permissions}`,
        );
    } catch (e) {
      failed++;
      console.log(`[FAIL] ${slot.id}: ${e.message}`);
    }
  }
  return failed ? 1 : 0;
}

async function cmdStaffEnsure(flags) {
  const { models, workplaces, factory, workspace, opencode, knownMcp, stateDir, projectKey } = loadAll(flags);
  const v = validateWorkplaces(workplaces, { aliases: Object.keys(models.aliases || {}), knownMcp });
  if (!v.ok) {
    for (const e of v.errors) console.log(`[FAIL] ${e}`);
    return 1;
  }
  const slots = selectSlots(v.slots, flags.only);
  const catalog = catalogFromFlags(flags);
  const { byAlias, errors } = resolveModelsFor(flags, models, slots, catalog);
  if (errors.length) {
    for (const e of errors) console.log(`[FAIL] ${e}`);
    return 1;
  }
  const apply = flags.apply === true;
  if (!apply) {
    for (const slot of slots) console.log(`[dry] staff ${slot.id} (${slot.board})`);
    console.log(`[dry] слотов: ${slots.length}; добавь --apply, чтобы создать сессии и активировать после Teach-scaffold`);
    return 0;
  }
  for (const r of installAgentFiles(ROOT, workspace, factory.agentFiles || [])) {
    if (r.changed) console.log(`[agents] ${r.target}`);
  }
  const client = new OpenCodeClient();
  const agents = await client.listAgents(workspace);
  const have = new Set(agents.map((a) => a.id ?? a.name));
  const missingAgents = [factory.agents.worker, factory.agents.verifier].filter((id) => !have.has(id));
  if (missingAgents.length) {
    console.log(`[FAIL] OpenCode не видит агентов: ${missingAgents.join(", ")}`);
    return 1;
  }
  const globalDenyRules = loadGlobalDenyRules(opencode);
  let failed = 0;
  let active = 0;
  for (const slot of slots) {
    try {
      await hireSlot({
        slot,
        resolved: byAlias[slot.model],
        workspace,
        root: ROOT,
        client,
        config: factory,
        knownMcp,
        globalDenyRules,
        apply: true,
        teach: false,
        stateDir,
        projectKey,
      });
      const createdSkill = slot.toolsDenied ? false : scaffoldSkill(slot, workspace);
      const r = teachCheck({ slot, workspace, root: ROOT, config: factory, apply: true, minBytes: factory.teach?.minSkillBytes ?? 200, stateDir });
      if (r.ok) active++;
      else {
        failed++;
        console.log(`[FAIL] ${slot.id}: ${r.reason}`);
      }
      console.log(`[staff] ${slot.id}: ${r.ok ? "active" : "FAIL"}${createdSkill ? " (skill scaffold)" : ""}`);
    } catch (e) {
      failed++;
      console.log(`[FAIL] ${slot.id}: ${e.message}`);
    }
  }
  console.log(`[staff] active=${active}/${slots.length}, failed=${failed}`);
  return failed ? 1 : 0;
}

async function cmdTeachCheck(flags) {
  const { workplaces, factory, workspace, knownMcp, models, stateDir } = loadAll(flags);
  const v = validateWorkplaces(workplaces, { aliases: Object.keys(models.aliases || {}), knownMcp });
  if (!v.ok) {
    for (const e of v.errors) console.log(`[FAIL] ${e}`);
    return 1;
  }
  const slots = selectSlots(v.slots, flags.only);
  const apply = flags.apply === true;
  let bad = 0;
  for (const slot of slots) {
    const r = teachCheck({
      slot,
      workspace,
      root: ROOT,
      config: factory,
      apply,
      minBytes: factory.teach?.minSkillBytes ?? 200,
      stateDir,
    });
    if (r.ok) console.log(`[ok] ${slot.id}: ${r.reason}`);
    else {
      bad++;
      console.log(`[wait] ${slot.id}: ${r.reason}`);
    }
  }
  return bad ? 1 : 0;
}

export async function buildDispatcherContext(flags) {
  const { models, workplaces, factory, workspace, knownMcp, stateDir, projectKey, projectMeta } = loadAll(flags);
  const v = validateWorkplaces(workplaces, { aliases: Object.keys(models.aliases || {}), knownMcp });
  if (!v.ok) throw new Error("штат невалиден: " + v.errors.join("; "));
  const client = new OpenCodeClient();
  const boards = loadJsonFile(resolve(flags.boards || join(ROOT, "config", "boards.json")));
  let planeBoard = null;
  const planeCfgPath = resolve(flags.plane || join(ROOT, "config", "plane.json"));
  if (existsSync(planeCfgPath)) {
    try {
      const planeCfg = loadJsonFile(planeCfgPath);
      planeBoard = await PlaneBoard.create({
        root: ROOT,
        factory: { ...factory, plane: planeCfg },
        env: process.env,
        stateDir,
        projectId: projectMeta?.plane?.projectId || null,
      });
      if (planeBoard) console.log("[plane] подключён как источник истины тикетов/состояний");
    } catch (e) {
      console.log(`[warn] Plane недоступен (${e.message}); fallback на файлы тикетов`);
    }
  }
  const dispatcher = new Dispatcher({
    root: ROOT,
    workspace,
    slots: v.slots,
    factory,
    boards,
    planeBoard,
    client,
    stateDir,
    projectKey,
    log: (m) => console.log(m),
  });
  return { factory, workspace, slots: v.slots, client, dispatcher, planeBoard, stateDir, projectKey, projectMeta };
}

async function buildProjectContexts(flags) {
  const { models, workplaces, factory, knownMcp } = loadAll({ ...flags, project: undefined });
  const v = validateWorkplaces(workplaces, { aliases: Object.keys(models.aliases || {}), knownMcp });
  if (!v.ok) throw new Error("штат невалиден: " + v.errors.join("; "));
  const client = new OpenCodeClient();
  const boards = loadJsonFile(resolve(flags.boards || join(ROOT, "config", "boards.json")));
  const planeCfgPath = resolve(flags.plane || join(ROOT, "config", "plane.json"));
  const planeCfg = existsSync(planeCfgPath) ? loadJsonFile(planeCfgPath) : null;
  const makeContext = async ({ key, meta = null, workspace, stateDir = null, isDefault = false }) => {
    let planeBoard = null;
    if (planeCfg) {
      try {
        planeBoard = await PlaneBoard.create({
          root: ROOT,
          factory: { ...factory, plane: planeCfg },
          env: process.env,
          stateDir,
          projectId: meta?.plane?.projectId || null,
          onlyDefault: isDefault && !meta,
        });
      } catch (e) {
        console.log(`[warn] Plane недоступен для ${key} (${e.message}); fallback на файлы тикетов`);
      }
    }
    const dispatcher = new Dispatcher({
      root: ROOT,
      workspace,
      slots: v.slots,
      factory,
      boards,
      planeBoard,
      client,
      stateDir,
      projectKey: meta ? key : null,
      log: (m) => console.log(`[${key}] ${m}`),
    });
    return {
      key,
      isDefault,
      workspace,
      stateDir,
      dispatcher,
      planeBoard,
      factory,
      planeProjectId: meta?.plane?.projectId || planeBoard?.project?.id || null,
    };
  };
  if (flags.project) {
    const key = normalizeProjectKey(flags.project);
    const meta = readProjectMeta(ROOT, key);
    if (!meta) throw new Error(`проект ${key} не зарегистрирован`);
    return [await makeContext({ key, meta, workspace: resolveProjectWorkspace(ROOT, key, meta), stateDir: projectStatePaths(ROOT, key).stateDir })];
  }
  const defaultWorkspace = resolve(flags.workspace || process.env.FACTORY_WORKSPACE || factory.workspace);
  const contexts = [await makeContext({ key: "FACTORY", workspace: defaultWorkspace, stateDir: null, isDefault: true })];
  for (const meta of listProjects(ROOT)) {
    const key = normalizeProjectKey(meta.identifier || meta.key);
    if (!key) continue;
    if (!meta.workspace) {
      console.log(`[warn] проект ${key}: нет workspace в state/projects/${key}.json — пропуск (перезапусти project:init --apply)`);
      continue;
    }
    contexts.push(
      await makeContext({
        key,
        meta,
        workspace: resolveProjectWorkspace(ROOT, key, meta),
        stateDir: projectStatePaths(ROOT, key).stateDir,
      }),
    );
  }
  return contexts;
}

function loadPlaneContext(flags) {
  const factory = loadJsonFile(resolve(flags.factory || join(ROOT, "config", "factory.json")));
  const planeCfg = loadJsonFile(resolve(flags.plane || join(ROOT, "config", "plane.json")));
  const { client, cfg } = createPlaneForFactory({ ...factory, plane: planeCfg }, process.env);
  const workspace = resolve(flags.workspace || process.env.FACTORY_WORKSPACE || factory.workspace);
  const workplaces = loadJsonFile(workplacesConfigPath(flags));
  const boards = loadJsonFile(resolve(flags.boards || join(ROOT, "config", "boards.json")));
  return { factory, planeCfg, client, cfg, workspace, workplaces, boards };
}

async function cmdPlaneUp(flags) {
  try {
    const res = await bootstrapLocalPlane({
      root: ROOT,
      apply: flags.apply === true,
      log: (m) => console.log(m),
    });
    if (res.dry) console.log("[dry] plane:up: добавь --apply, чтобы поднять/проверить локальный Plane и .env");
    else console.log(`[ok] plane:up: ${res.baseUrl} workspace=${res.workspace}, project=${res.project}, admin=${res.adminEmail}, webhook=${res.webhookId}${res.webhookCreated ? " (создан)" : ""}, containersStarted=${res.containersStarted}, apiKeyCreated=${res.apiKeyCreated}`);
    return 0;
  } catch (e) {
    console.log(`[FAIL] plane:up: ${e.message}`);
    return 1;
  }
}

async function cmdProjectInit(flags) {
  if (!flags.name || !flags.key) {
    console.log("[FAIL] нужны --name <Имя проекта> и --key <KEY> (например, --name Idea --key IDEA)");
    return 1;
  }
  const factory = loadJsonFile(resolve(flags.factory || join(ROOT, "config", "factory.json")));
  const key = normalizeProjectKey(flags.key);
  const workspace = resolve(ROOT, flags.workspace || process.env.FACTORY_WORKSPACE || join("projects", key));
  try {
    const r = await initProject({
      root: ROOT,
      workspace,
      name: String(flags.name),
      key,
      apply: flags.apply === true,
      log: (m) => console.log(m),
    });
    if (r.dry) console.log("[dry] запусти с --apply, чтобы создать проекты, команду и борды");
    else console.log(`[ok] проект ${r.project.identifier} инициализирован; state/projects/${r.project.identifier}.json; workspace=${r.project.workspace}`);
    return 0;
  } catch (e) {
    console.log(`[FAIL] project:init: ${e.message}`);
    return 1;
  }
}

function cmdProjectsList(flags) {
  const metas = listProjects(ROOT);
  const factory = loadJsonFile(resolve(flags.factory || join(ROOT, "config", "factory.json")));
  console.log(`FACTORY\t${factory.workspace}\t(default workspace из config/factory.json)`);
  for (const m of metas) console.log(formatProjectSummary(m));
  return 0;
}

function cmdProjectPm(positional, flags) {
  const key = normalizeProjectKey(flags.key || positional[1] || "");  if (!key) {
    console.log("usage: project:pm --key IDEA");
    return 2;
  }
  const meta = readProjectMeta(ROOT, key);
  if (!meta) {
    console.log(`[FAIL] проект ${key} не найден в state/projects/${key}.json`);
    return 1;
  }
  const pm = projectPm(meta);
  console.log(`[project] ${meta.identifier || key} — ${meta.name || ""}`);
  let wsLabel = "(workspace не задан — перезапусти project:init --apply)";
  try {
    wsLabel = resolveProjectWorkspace(ROOT, key, meta);
  } catch {
    /* старый state/projects/<KEY>.json без workspace */
  }
  console.log(`[workspace] ${wsLabel}`);
  console.log(`[state] ${projectStatePaths(ROOT, key).stateDir}`);
  if (!pm?.sessionLink && !pm?.sessionID) {
    console.log("[FAIL] PM-сессия не записана в state/projects/<KEY>.json; перезапусти project:init --apply");
    return 1;
  }
  console.log(`[pm] ${pm.role || "Product Owner"} | ${pm.title || pm.slot} | ${pm.sessionLink || pm.sessionID}`);
  for (const s of listProjectSessionLinks(meta)) {
    console.log(`  ${s.slot}\t${s.role}\t${s.sessionLink || s.sessionID}`);
  }
  return 0;
}

async function cmdTicketIntake(positional, flags) {
  const key = normalizeProjectKey(flags.project || flags.key || positional[1] || "");
  if (!key) {
    console.log("usage: ticket:intake --project IDEA --title '<...>' [--description-file team/requests/r1.md] [--owner product-manager] [--area product-manager-product-owner] [--type task|bug|story] [--priority P0..P3] [--board kanban|sprint] [--done-when '...'] [--mr-files 'docs/x.md'] [--formal-verify tla]");
    return 2;
  }
  try {
    const r = await createIntakeTicket({ root: ROOT, key, flags, log: (m) => console.log(m) });
    console.log(`[ok] ticket:intake ${r.ticketId} (${r.board}) -> team/tickets/${r.ticketId}.md; Plane: ${r.url}`);
    return 0;
  } catch (e) {
    console.log(`[FAIL] ticket:intake: ${e.message}`);
    return 1;
  }
}

async function cmdPlaneStatus(flags) {
  const { client, planeCfg } = loadPlaneContext(flags);
  const projects = await client.listProjects();
  const def = planeCfg.project || {};
  const p =
    projects.find((x) => String(x.identifier || "").toLowerCase() === String(def.identifier || "").toLowerCase()) ||
    projects.find((x) => def.name && x.name === def.name);
  if (!p) {
    console.log(`[FAIL] проект ${def.identifier || def.name} не найден в Plane`);
    return 1;
  }
  const audit = auditPlaneProject({ workspace: planeCfg.workspace, identifier: p.identifier });
  const labels = await client.listLabels(p.id);
  const issues = await client.listAllIssues(p.id);
  const states = await client.listStates(p.id);
  const missing = PROJECT_STATES.map((s) => s.name).filter((n) => !states.some((s) => s.name === n));
  const needLabels = LABEL_DEFS.map((l) => l.name);
  const missingLabels = needLabels.filter((n) => !labels.some((l) => l.name === n));
  const featuresOk = Object.values(audit.features).every(Boolean);
  const viewsOk = audit.views.length >= 3;
  const ok = !missing.length && !missingLabels.length && featuresOk && viewsOk;
  console.log(
    `[${ok ? "ok" : "FAIL"}] Plane ${p.identifier}: ${p.name} (${p.id}) states=${states.length} labels=${labels.length}/${needLabels.length} features=${featuresOk ? "ok" : JSON.stringify(audit.features)} views=[${audit.views.join(", ")}] modules=${audit.modules} (links=${audit.moduleLinks}) cycles=${audit.cycles} (links=${audit.cycleLinks}) issues=${issues.length}${missing.length ? " missing=" + missing.join(",") : ""}${missingLabels.length ? " missingLabels=" + missingLabels.join(",") : ""}`,
  );
  return ok ? 0 : 1;
}

async function cmdPlaneBootstrap(flags) {
  const apply = flags.apply === true;
  const { client, planeCfg, workspace, workplaces, boards } = loadPlaneContext(flags);
  const log = (m) => console.log(m);
  const project = await ensureProject(client, planeCfg.project || {}, apply, log);
  const statesByName = project.id ? await ensureStates(client, project, PROJECT_STATES, apply, log) : {};
  const { modules, cycles } = deriveProjectStructure({ workspace });
  let labels = {};
  if (apply && project.id) {
    const adminEmail = process.env.PLANE_ADMIN_EMAIL || process.env.PLANE_EMAIL || "";
    if (!adminEmail) throw new Error("PLANE_ADMIN_EMAIL не задан — нужен для Views/Modules/Cycles");
    const res = ensurePlaneStructure({
      workspace: planeCfg.workspace,
      identifier: project.identifier,
      adminEmail,
      labels: LABEL_DEFS,
      modules,
      cycles,
      views: PROJECT_VIEWS,
    });
    labels = res.labels;
    log(
      `[plane] features: ${Object.entries(res.features).map(([k, v]) => `${k}=${v}`).join(", ")}; labels=${Object.keys(res.labels).length}; modules=${res.modules.length}; cycles=${res.cycles.length}; views=${res.views.map((v) => v.name).join(", ")}`,
    );
  } else {
    log(`[dry] структура: labels=${LABEL_DEFS.length}; modules=${modules.length}; cycles=${cycles.length}; views=${PROJECT_VIEWS.map((v) => v.name).join(", ")}; features module/cycle/views/pages=true`);
  }
  const imp = await importTickets({
    client,
    workspace,
    root: ROOT,
    workplaces,
    boards,
    project,
    statesByName,
    labels,
    apply,
    log,
  });
  if (apply && project.id && imp.mapping?.tickets) {
    const links = [];
    const ticketsDir = join(workspace, "team", "tickets");
    if (existsSync(ticketsDir)) {
      for (const f of readdirSync(ticketsDir).filter((x) => /^T-\d{4}\.md$/.test(x))) {
        const { fields } = parseFrontMatter(readFileSync(join(ticketsDir, f), "utf8"));
        const ticketId = fields.ticket || f.replace(".md", "");
        const m = imp.mapping.tickets[ticketId];
        if (!m) continue;
        const module = /E-\d+/.exec(String(fields.parent || ""))?.[0] || null;
        const cycle = /\bS-\d+\b/.exec(`${fields.title || ""} ${fields.sprint || ""}`)?.[0] || null;
        if (module || cycle) links.push({ issueId: m.issueId, module, cycle });
      }
    }
    const rel = syncIssueRelations({ workspace: planeCfg.workspace, identifier: project.identifier, links });
    log(`[plane] связи issues: module=${rel.moduleLinks}, cycle=${rel.cycleLinks}`);
  }
  console.log(
    `[${apply ? "ok" : "dry"}] Plane bootstrap: проект ${project.identifier} (${project.name}); тикеты создано=${imp.created}, пропущено=${imp.skipped}, всего=${imp.total}`,
  );
  return 0;
}

async function cmdFormalCheck(positional, flags) {
  const ticketId = flags.ticket || positional[1];
  if (!ticketId) {
    console.log("usage: formal:check --ticket T-NNNN [--workspace path] [--no-write]");
    return 2;
  }
  const factory = loadJsonFile(resolve(flags.factory || join(ROOT, "config", "factory.json")));
  const workspace = resolve(ROOT, flags.workspace || process.env.FACTORY_WORKSPACE || factory.workspace);
  const tpath = join(workspace, "team", "tickets", `${ticketId}.md`);
  if (!existsSync(tpath)) {
    console.log(`[FAIL] нет тикета ${tpath}`);
    return 1;
  }
  const fields = parseFrontMatter(readFileSync(tpath, "utf8")).fields;
  const cfg = loadFormalConfig(ROOT);
  const r = runFormalCheck({
    root: ROOT,
    workspace,
    ticketId,
    fields,
    config: cfg,
    write: !flags["no-write"],
    log: (m) => console.log(m),
  });
  if (!r.required) {
    console.log(`[ok] formal: ${ticketId} не требует ${cfg.ticketField} — пропуск`);
    return 0;
  }
  if (!r.ok) {
    console.log(`[FAIL] formal: ${ticketId} ${r.verdict}: ${r.error || "проверка не пройдена"}`);
    return 1;
  }
  console.log(`[ok] formal: ${ticketId} ${r.backend} PASS (${r.checks.length} проверок, ${r.durationMs} мс${r.ledger ? `, ${r.ledger}` : ""})`);
  return 0;
}

async function cmdDispatch(flags) {
  if (!flags.ticket) {
    console.log("[FAIL] нужен --ticket T-NNNN");
    return 1;
  }
  const ticket = String(flags.ticket).toUpperCase();
  const { factory, workspace, dispatcher } = await buildDispatcherContext(flags);
  let phase = flags.phase;
  if (!phase) {
    const tf = join(workspace, "team", "tickets", `${ticket}.md`);
    if (!existsSync(tf)) {
      console.log(`[FAIL] нет тикета team/tickets/${ticket}.md`);
      return 1;
    }
    phase = phaseForState(parseFrontMatter(readFileSync(tf, "utf8")).fields.state, factory.stateToPhase || {});
  }
  if (!phase) {
    console.log(`[FAIL] состояние тикета не триггерит агента (нужен --phase plan|execute|accept|close)`);
    return 1;
  }
  try {
    const r = await dispatcher.runPhase(ticket, phase);
    console.log(`[ok] ${ticket} phase=${phase}`);
    return r.ok ? 0 : 1;
  } catch (e) {
    console.log(`[FAIL] ${ticket} phase=${phase}: ${e.message}`);
    return 1;
  }
}

async function cmdIngest(flags) {
  const { factory, workspace } = loadAll(flags);
  const moved = ingestInbox({ root: ROOT, workspace, factory, log: (m) => console.log(m) });
  console.log(`перенесено тикетов: ${moved.length}`);
  return 0;
}

async function cmdServe(flags) {
  const log = (m) => console.log(m);
  let contexts;
  if (flags.project) {
    const ctx = await buildDispatcherContext(flags);
    contexts = [
      {
        key: normalizeProjectKey(flags.project),
        isDefault: false,
        workspace: ctx.workspace,
        stateDir: ctx.stateDir,
        dispatcher: ctx.dispatcher,
        planeBoard: ctx.planeBoard,
        factory: ctx.factory,
        planeProjectId: ctx.projectMeta?.plane?.projectId || ctx.planeBoard?.project?.id || null,
      },
    ];
  } else {
    contexts = await buildProjectContexts(flags);
  }
  const defaultCtx = contexts.find((c) => c.isDefault) || contexts[0];
  const factory = defaultCtx.factory;
  if (flags.once) {
    let total = 0;
    for (const ctx of contexts) {
      const res = await tickOnce({ dispatcher: ctx.dispatcher, workspace: ctx.workspace, factory: ctx.factory, log });
      total += res.length;
    }
    console.log(`tick: обработано ${total}`);
    return 0;
  }
  const port = Number(flags.port || 4310);
  const host = String(flags.host || "127.0.0.1");
  let server;
  if (contexts.length === 1) {
    const ctx = contexts[0];
    server = startServer({ dispatcher: ctx.dispatcher, factory: ctx.factory, workspace: ctx.workspace, port, host, log });
  } else {
    server = await startProjectRouter({ contexts, factory, port, host, log });
  }
  await new Promise((resolveListen) => {
    if (server.listening) resolveListen();
    else server.on("listening", resolveListen);
  });
  console.log(
    `[serve] http://${host}:${port} (health, /dispatch, ${factory.planeWebhookPath || "/hooks/plane"}); проекты: ${contexts.map((c) => c.key).join(", ")}; inbox: ${factory.inboxDir || "inbox"}; Ctrl+C — стоп`,
  );
  await new Promise((resolveClose) => server.on("close", resolveClose));
  return null;
}

const { positional, flags } = parseArgs(process.argv.slice(2));
const cmd = positional[0] || "check";
let code = 0;
if (cmd === "models:check") code = cmdModelsCheck(flags);
else if (cmd === "models:list") code = cmdModelsList(flags);
else if (cmd === "workspace:init") code = cmdWorkspaceInit(flags);
else if (cmd === "workspace:check") code = cmdWorkspaceCheck(flags);
else if (cmd === "catalog:snapshot") code = cmdCatalogSnapshot(flags);
else if (cmd === "models:assign") code = cmdModelsAssign(positional, flags);
else if (cmd === "workplaces:link") code = cmdWorkplacesLink(positional, flags);
else if (cmd === "workplaces:check") code = cmdWorkplacesCheck(flags);
else if (cmd === "boards:check") code = cmdBoardsCheck(flags);
else if (cmd === "epics:check") code = cmdEpicsCheck(flags);
else if (cmd === "criteria:check") code = cmdCriteriaCheck(flags);
else if (cmd === "adrs:check") code = cmdAdrsCheck(flags);
else if (cmd === "docs:check") code = await cmdDocsCheck(flags);
else if (cmd === "docs:publish") code = await cmdDocsPublish(flags);
else if (cmd === "vision:tick") code = await cmdVisionTick(flags);
else if (cmd === "vision:validate") code = cmdVisionValidate(flags);
else if (cmd === "estimation:tick") code = await cmdEstimationTick(flags);
else if (cmd === "gitlab:mr") code = await cmdGitlabMr(positional, flags);
else if (cmd === "gitlab:merge") code = await cmdGitlabMerge(flags);
else if (cmd === "pbr:tick") code = await cmdPbrTick(flags);
else if (cmd === "ceremonies:run") code = await cmdCeremoniesRun(flags);
else if (cmd === "ceremonies:artifacts") code = await cmdCeremoniesArtifacts(flags);
else if (cmd === "backlog:check") code = cmdBacklogCheck(flags);
else if (cmd === "backlog:list") code = cmdBacklogList(flags);
else if (cmd === "backlog:plan") code = cmdBacklogPlan(flags);
else if (cmd === "change-requests:check") code = cmdChangeRequestsCheck(flags);
else if (cmd === "sprints:check") code = cmdSprintsCheck(flags);
else if (cmd === "ceremonies:check") code = cmdCeremoniesCheck(flags);
else if (cmd === "refinement:check") code = cmdRefinementCheck(flags);
else if (cmd === "refinement:board") code = cmdRefinementBoard(flags);
else if (cmd === "plane:status") code = await cmdPlaneStatus(flags);
else if (cmd === "plane:up") code = await cmdPlaneUp(flags);
else if (cmd === "plane:bootstrap") code = await cmdPlaneBootstrap(flags);
else if (cmd === "project:init") code = await cmdProjectInit(flags);
else if (cmd === "projects:list") code = cmdProjectsList(flags);
else if (cmd === "project:pm") code = cmdProjectPm(positional, flags);
else if (cmd === "ticket:intake") code = await cmdTicketIntake(positional, flags);
else if (cmd === "workplaces:list") code = cmdWorkplacesList(flags);
else if (cmd === "agents:install") code = await cmdAgentsInstall(flags);
else if (cmd === "hire") code = await cmdHire(flags);
else if (cmd === "staff:ensure") code = await cmdStaffEnsure(flags);
else if (cmd === "teach:check") code = await cmdTeachCheck(flags);
else if (cmd === "ingest") code = await cmdIngest(flags);
else if (cmd === "dispatch") code = await cmdDispatch(flags);
else if (cmd === "formal:check") code = await cmdFormalCheck(positional, flags);
else if (cmd === "serve") code = await cmdServe(flags);
else if (cmd === "check") {
  code = cmdModelsCheck(flags);
  const w = cmdWorkplacesCheck(flags);
  const b = cmdBoardsCheck(flags);
  const e = cmdEpicsCheck(flags);
  const c = cmdCriteriaCheck(flags);
  const dc = await cmdDocsCheck(flags);
  const bl = cmdBacklogCheck(flags);
  const cr = cmdChangeRequestsCheck(flags);
  const sp = cmdSprintsCheck(flags);
  const ce = cmdCeremoniesCheck(flags);
  const rf = cmdRefinementCheck(flags);
  const vv = cmdVisionValidate(flags);
  const fcfg = loadFormalConfig(ROOT);
  const ferrs = validateFormalConfig(fcfg);
  console.log(ferrs.length ? `[FAIL] formal: ${ferrs.join("; ")}` : `[ok] formal: backend=${fcfg.backend} ticketField=${fcfg.ticketField} modelRoot=${fcfg.modelRoot}`);
  const fm = ferrs.length ? 1 : 0;
  code = code || w || b || e || c || dc || bl || cr || sp || ce || rf || vv || fm;
} else {
  console.error("Команды: check | models:check | models:list | models:assign | catalog:snapshot | workspace:init | workspace:check | boards:check | criteria:check | adrs:check | epics:check | backlog:check | backlog:list | backlog:plan | change-requests:check | sprints:check | ceremonies:check | refinement:check | refinement:board | plane:status | plane:bootstrap | project:init | projects:list | project:pm | ticket:intake | workplaces:check | workplaces:list | workplaces:link | agents:install | hire | teach:check | ingest | dispatch | formal:check | serve");
  code = 2;
}
if (code !== null && code !== undefined) process.exit(code);
