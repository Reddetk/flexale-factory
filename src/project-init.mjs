import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { PlaneClient, planeConfigFromFactory } from "./plane.mjs";
import { OpenCodeClient } from "./opencode.mjs";
import { hireSlot, installAgentFiles, readWorkplaceState } from "./hire.mjs";
import { expandSlots, loadKnownMcp } from "./workplaces.mjs";
import { resolveAlias, loadJson } from "./models.mjs";
import { loadGlobalDenyRules } from "./opencode.mjs";
import { ensureStates, PROJECT_STATES, ensurePlaneStructure, LABEL_DEFS, STARTER_MODULES, STARTER_CYCLES, PROJECT_VIEWS, syncIssueRelations } from "./plane-bootstrap.mjs";
import { PlanePagesClient, planePagesConfigFromEnv } from "./plane-pages.mjs";
import { ensureStaff } from "./staff-auto.mjs";
import { ensureProjectWorkspace, projectPm, projectStateDir, relProjectPath } from "./projects.mjs";

export { PROJECT_STATES };

const PRIORITY_API = { P0: "urgent", P1: "high", P2: "medium", P3: "low" };

export const STARTER_TICKET_DEFS = [
  {
    key: "discovery",
    module: "Discovery & Requirements",
    cycle: "S-01",
    board: "kanban",
    type: "story",
    priority: "P1",
    title: "Discovery: пользователи, проблема, AC",
    owner: "product-manager",
    area: "product-manager-product-owner",
    done_when: "docs/idea-starter-discovery.md содержит строку 'IDEA discovery ready'",
    mr_files: "docs/idea-starter-discovery.md",
  },
  {
    key: "architecture",
    module: "Architecture & ADR",
    cycle: "S-01",
    board: "kanban",
    type: "task",
    priority: "P1",
    title: "Architecture: границы, контекст, ADR",
    owner: "architect",
    area: "architect-solution",
    done_when: "docs/idea-starter-architecture.md содержит строку 'IDEA architecture ready'",
    mr_files: "docs/idea-starter-architecture.md",
  },
  {
    key: "implementation",
    module: "Implementation",
    cycle: "S-01",
    board: "sprint",
    type: "task",
    priority: "P1",
    title: "Implementation: первый вертикальный срез",
    owner: "backend-dev",
    area: "backend-dev-auth",
    done_when: "docs/idea-starter-implementation.md содержит строку 'IDEA implementation ready'",
    mr_files: "docs/idea-starter-implementation.md",
  },
  {
    key: "acceptance",
    module: "QA & Acceptance",
    cycle: "S-01",
    board: "sprint",
    type: "task",
    priority: "P2",
    title: "Acceptance: проверка и evidence",
    owner: "product-manager",
    area: "product-manager-product-owner",
    done_when: "docs/idea-starter-acceptance.md содержит строку 'IDEA acceptance ready'",
    mr_files: "docs/idea-starter-acceptance.md",
  },
];

export function starterTicketBaseName(projectName, def) {
  return `${projectName}: ${def.title}`;
}

export function makeTicketIdAllocator({ root, workspace, stateDir = null }) {
  const used = new Set();
  const baseState = stateDir ? resolve(root, stateDir) : join(root, "state");
  const mapPath = join(baseState, "plane-tickets.json");
  if (existsSync(mapPath)) {
    try {
      for (const id of Object.keys(JSON.parse(readFileSync(mapPath, "utf8")).tickets || {})) used.add(id);
    } catch {
      /* битый mapping */
    }
  }
  const dir = join(workspace, "team", "tickets");
  if (existsSync(dir)) {
    for (const f of readdirSync(dir)) {
      const m = /^(T-\d{4})\.md$/.exec(f);
      if (m) used.add(m[1]);
    }
  }
  let max = 0;
  for (const id of used) max = Math.max(max, Number(String(id).slice(2)) || 0);
  return () => {
    max++;
    return `T-${String(max).padStart(4, "0")}`;
  };
}

export function starterIssuePayload({ ticketId, projectName, identifier, def, stateId, labelIds }) {
  const base = starterTicketBaseName(projectName, def);
  const lines = [
    `starter: ${def.key}`,
    `owner: ${def.owner}`,
    `area: ${def.area}`,
    `sprint: ${def.cycle}`,
    `done_when: ${def.done_when}`,
    ...(def.mr_files ? [`mr_files: ${def.mr_files}`] : []),
    "",
    `Стартовый тикет проекта ${projectName} (${identifier}): модуль ${def.module}, цикл ${def.cycle}.`,
    "Материализуется в workspace при переходе в работу и исполняется watch-циклом фабрики.",
  ];
  return {
    name: `${ticketId} ${base}`,
    description_html: lines.map((l) => (l ? `<p>${l}</p>` : "<p></p>")).join(""),
    state: stateId,
    priority: PRIORITY_API[def.priority] || "medium",
    labels: labelIds,
  };
}

export function sanitizeProjectName(name) {
  return String(name || "").replace(/[^\p{L}\p{N} ]/gu, " ").replace(/\s+/g, " ").trim();
}
export function sessionLink(baseUrl, sessionID) {
  return `${String(baseUrl).replace(/\/$/, "")}/session/${sessionID}`;
}
export function projectHomeHtml({ projectName, planeUrl, teamCount }) {
  const esc = (s) => String(s || "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  return [
    `<h1>${esc(projectName)} — Project Home</h1>`,
    "<ul>",
    `<li>Plane project: <a href="${esc(planeUrl)}">${esc(planeUrl)}</a></li>`,
    "<li>Boards: Kanban and Scrum (views in the project; labels <code>board:kanban</code>, <code>board:scrum</code>)</li>",
    `<li>Initial team: ${Number(teamCount) || 0} accounts (each linked to its OpenCode session in account description)</li>`,
    "</ul>",
    "<h2>Guidelines</h2>",
    "<ul>",
    "<li>Scrum Guide 2020: Scrum Team typically 10 or fewer, cross-functional; PO, SM, Developers</li>",
    "<li>Kanban and Scrum share one Plane project workflow; two saved Board Views filter work items by <code>board:</code> label</li>",
    "</ul>",
  ].join("");
}

function runPlanePython(code, timeout = 120000) {
  const container = process.env.PLANE_API_CONTAINER || "plane-app-api-1";
  const res = spawnSync("docker", ["exec", "-i", container, "python", "manage.py", "shell"], {
    input: code,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    timeout,
  });
  if (res.status !== 0) {
    throw new Error(`plane python failed: ${(res.stderr || res.stdout || "").slice(-800)}`);
  }
  const m = /RESULT_JSON=(.*)/.exec(res.stdout || "");
  if (!m) throw new Error(`plane python: нет RESULT_JSON в выводе: ${(res.stdout || "").slice(-500)}`);
  return JSON.parse(m[1]);
}

function planeAccounts(data) {
  const payload = JSON.stringify(data).replace(/'''/g, "\\'\\'\\'");
  const py = `
import json
from plane.db.models import User, Profile, Workspace, WorkspaceMember, Project, ProjectMember

DATA = json.loads(r'''${payload}''')
ws = Workspace.objects.get(slug=DATA["workspace"])
proj = Project.objects.get(workspace=ws, identifier=DATA["identifier"])
admin = User.objects.get(email=DATA["adminEmail"])
accounts = []
for m in DATA["members"]:
    u = User.objects.filter(email__iexact=m["email"]).first()
    if u is None:
        u = User(email=m["email"], username=m["username"], first_name=m["display_name"], last_name=m["role"])
    u.username = m["username"]
    u.first_name = m["display_name"]
    u.last_name = m["role"]
    u.display_name = m["display_name"]
    u.set_password(m["password"])
    u.save()
    Profile.objects.get_or_create(user=u)
    wm, _ = WorkspaceMember.objects.get_or_create(workspace=ws, member=u, defaults={"role": 15})
    wm.role = 15
    wm.company_role = m["description"]
    wm.is_active = True
    wm.save()
    pm, _ = ProjectMember.objects.get_or_create(workspace=ws, project=proj, member=u, defaults={"role": 15, "comment": m["role"]})
    pm.role = 15
    pm.comment = m["role"]
    pm.is_active = True
    pm.save()
    accounts.append({"email": u.email, "userId": str(u.id), "username": u.username})
print("RESULT_JSON=" + json.dumps({"accounts": accounts}))
`;
  return runPlanePython(py);
}

export async function initProject({ root, workspace, name, key, apply = false, log = () => {}, env = process.env }) {
  const projectName = sanitizeProjectName(name);
  const identifier = String(key || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!projectName) throw new Error("нужно --name проекта");
  if (identifier.length < 2 || identifier.length > 12) throw new Error("ключ проекта: 2–12 букв/цифр (--key IDEA)");

  const factory = loadJson(resolve(root, "config", "factory.json"));
  const planeCfgFile = loadJson(resolve(root, "config", "plane.json"));
  const planeCfg = planeConfigFromFactory({ ...factory, plane: planeCfgFile }, env);
  if (!planeCfg.apiKey) throw new Error("PLANE_API_KEY не задан");
  const projectKey = identifier;
  const workspacePath = workspace ? resolve(root, workspace) : resolve(root, "projects", identifier);
  const wsPlan = ensureProjectWorkspace({ root, workspace: workspacePath, key: projectKey, apply, log });
  log(`[workspace] ${wsPlan.workspace}${wsPlan.apply ? ` (файлов скопировано=${wsPlan.copied}, git=${wsPlan.gitInitialized ? "init" : "есть"})` : " (dry — будет создан при --apply)"}`);
  const plane = new PlaneClient({ baseUrl: planeCfg.baseUrl, apiKey: planeCfg.apiKey, workspace: planeCfg.workspace });

  const workplaces = loadJson(resolve(root, "config", "workplaces.json"));
  const slots = expandSlots(workplaces);
  const slotById = new Map(slots.map((s) => [s.id, s]));
  const teamCfg = loadJson(resolve(root, "config", "initial-team.json"));
  const membersCfg = teamCfg.members || [];
  if (membersCfg.length > 10) throw new Error("Scrum Guide: команда typically 10 or fewer — в initial-team.json больше 10");

  // Plane project, states, labels
  const existingProjects = await plane.listProjects();
  let project = existingProjects.find((p) => String(p.identifier || "").toUpperCase() === identifier);
  log(`[plane] ${project ? "проект уже есть" : "создать проект"} ${identifier} "${projectName}"`);
  if (apply && !project) {
    project = await plane.createProject({ name: projectName, identifier, description: "Project initialized by flexale-factory" });
  }
  let states = null;
  if (project?.id && apply) states = await ensureStates(plane, project, PROJECT_STATES, true, log);

  // OpenCode-сессии для команды и ссылки
  const opencode = new OpenCodeClient();
  const modelsCfg = loadJson(resolve(root, "config", "models.json"));
  const snapshot = loadJson(resolve(root, "config", "catalog.snapshot.json"));
  const ocPath = join(env.USERPROFILE || env.HOME || "", ".config", "opencode", "opencode.json");
  const knownMcp = existsSync(ocPath) ? loadKnownMcp(ocPath) : [];
  const globalDenyRules = existsSync(ocPath) ? loadGlobalDenyRules(JSON.parse(readFileSync(ocPath, "utf8"))) : [];
  const globalStateDir = resolve(root, factory.stateDir || "state");
  const projectsDir = join(globalStateDir, "projects");
  const projStateDir = projectStateDir(root, identifier);
  const projStatePath = join(projectsDir, `${identifier}.json`);
  const prev = existsSync(projStatePath) ? JSON.parse(readFileSync(projStatePath, "utf8")) : {};
  const prevTeam = new Map((prev.team || []).map((t) => [t.slot, t]));

  let installedAgents = false;
  if (apply) {
    for (const r of installAgentFiles(root, workspacePath, factory.agentFiles || [])) {
      if (r.changed) log(`[agents] ${r.changed ? "updated" : "same"} ${r.target}`);
    }
    installedAgents = true;
  }

  const team = [];
  for (const m of membersCfg) {
    const slot = slotById.get(m.slot);
    if (!slot) throw new Error(`initial-team: слот ${m.slot} не найден в workplaces.json`);
    const username = `${identifier.toLowerCase()}-${m.username}`;
    const email = `${m.username}@${identifier.toLowerCase()}.flexale.local`;
    const password = prevTeam.get(m.slot)?.password || `Fx-${randomBytes(6).toString("hex")}!`;
    let session = readWorkplaceState(projStateDir, slot.id);
    let sessionID = session?.sessionID || null;
    let sessionTitle = session?.title || null;
    if (apply) {
      if (!installedAgents) throw new Error("агенты не установлены");
      if (!sessionID) {
        const resolved = resolveAlias(snapshot, modelsCfg, slot.model);
        const r = await hireSlot({
          slot,
          resolved,
          workspace: workspacePath,
          root,
          client: opencode,
          config: factory,
          knownMcp,
          globalDenyRules,
          apply: true,
          teach: false,
          stateDir: projStateDir,
          projectKey,
        });
        session = readWorkplaceState(projStateDir, slot.id);
        sessionID = r.sessionID || session?.sessionID;
        sessionTitle = r.title || session?.title;
        log(`[session] создана для ${m.role}: ${sessionTitle} (${sessionID}) — Teach не запускался (teach:false)`);
      } else {
        const alive = await opencode.getSession(sessionID);
        if (!alive) {
          throw new Error(`сессия ${sessionID} слота ${slot.id} не найдена в OpenCode`);
        }
        log(`[session] reuse ${sessionTitle} (${sessionID})`);
      }
    }
    const link = sessionID ? sessionLink(opencode.base || "http://127.0.0.1:28894", sessionID) : "";
    team.push({
      slot: slot.id,
      role: m.role,
      board: m.board || slot.board,
      username,
      email,
      password,
      displayName: sessionTitle || `${slot.id}`,
      sessionID,
      sessionLink: link,
      description: `OpenCode session: ${link}`,
    });
    log(`[team] ${m.role}: ${email} (${username}) -> ${sessionTitle || "сессия будет создана"} | ${link || "ссылка после создания сессии"}`);
  }

  if (apply) {
    if (factory.staffAuto !== false) {
      const staffRes = await ensureStaff({
        root,
        workspace: workspacePath,
        factory,
        slots,
        client: opencode,
        knownMcp,
        globalDenyRules,
        stateDir: projStateDir,
        projectKey,
        log,
      });
      log(`[staff-auto] active=${staffRes.active}/${staffRes.total}, нанято=${staffRes.hired}, пересоздано=${staffRes.recreated}, активировано=${staffRes.activated}, ошибок=${staffRes.failed}`);
    }
    const pagesCfg = planePagesConfigFromEnv({ ...env, PLANE_BASE_URL: planeCfg.baseUrl, PLANE_WORKSPACE: planeCfg.workspace });
    const adminEmail = pagesCfg.email;
    const adminPassword = pagesCfg.password;
    if (!adminEmail || !adminPassword) throw new Error("PLANE_ADMIN_EMAIL/PLANE_ADMIN_PASSWORD не заданы (env/.env)");
    const structure = ensurePlaneStructure({
      workspace: planeCfg.workspace,
      identifier,
      adminEmail,
      labels: LABEL_DEFS,
      modules: STARTER_MODULES,
      cycles: STARTER_CYCLES,
      views: PROJECT_VIEWS,
    });
    log(
      `[plane] features: ${Object.entries(structure.features).map(([k, v]) => `${k}=${v}`).join(", ")}; labels=${Object.keys(structure.labels).length}; modules=${structure.modules.length}; cycles=${structure.cycles.length}; views=${structure.views.map((v) => v.name).join(", ")}`,
    );
    const dataMembers = team.map((t) => ({
      email: t.email,
      username: t.username,
      password: t.password,
      display_name: t.displayName,
      role: t.role,
      description: t.description,
    }));
    const res = planeAccounts({
      workspace: planeCfg.workspace,
      identifier,
      adminEmail,
      members: dataMembers,
    });
    log(`[plane] аккаунтов создано/обновлено: ${res.accounts.length}`);

    // Стартовые тикеты проекта: по одному на стартовый модуль, все в цикле S-01, состояние To Do.
    // В workspace попадают только при переходе в работу (webhook materialize) — watch-цикл подхватит.
    const existingIssues = await plane.listAllIssues(project.id);
    const existingByBase = new Map();
    for (const it of existingIssues) {
      const base = String(it.name || "").replace(/^T-\d{4}\s*/, "");
      if (base) existingByBase.set(base, it);
    }
    const nextTicketId = makeTicketIdAllocator({ root, workspace: workspacePath, stateDir: projStateDir });
    const starterTickets = [];
    const starterLinks = [];
    for (const def of STARTER_TICKET_DEFS) {
      const base = starterTicketBaseName(projectName, def);
      const existing = existingByBase.get(base);
      if (existing) {
        const tid = /T-\d{4}/.exec(String(existing.name || ""))?.[0] || nextTicketId();
        const labelNames = ["factory-auto", def.board === "kanban" ? "board:kanban" : "board:scrum", `type:${def.type}`, `priority:${def.priority}`];
        const labelIds = labelNames.map((n) => structure.labels?.[n]).filter(Boolean);
        const payload = starterIssuePayload({
          ticketId: tid,
          projectName,
          identifier,
          def,
          stateId: states?.["To Do"] || null,
          labelIds,
        });
        let synced = false;
        try {
          await plane.updateIssue(project.id, existing.id, { name: existing.name || payload.name, description_html: payload.description_html, labels: labelIds });
          synced = true;
        } catch (e) {
          log(`[warn] starter ${def.key}: описание не обновлено (${e.message})`);
        }
        starterTickets.push({ key: def.key, ticketId: tid, issueId: existing.id, module: def.module, cycle: def.cycle, board: def.board, title: base });
        starterLinks.push({ module: def.module, cycle: def.cycle, issueId: existing.id });
        log(`[plane] starter ${def.key}: уже есть ${tid} (${def.module} / ${def.cycle})${synced ? " — описание/metadata синхронизированы" : ""}`);
        continue;
      }
      const ticketId = nextTicketId();
      const labelNames = ["factory-auto", def.board === "kanban" ? "board:kanban" : "board:scrum", `type:${def.type}`, `priority:${def.priority}`];
      const labelIds = labelNames.map((n) => structure.labels?.[n]).filter(Boolean);
      const stateId = states?.["To Do"];
      if (!stateId) throw new Error("Plane: состояние To Do не найдено для стартовых тикетов");
      const issue = await plane.createIssue(
        project.id,
        starterIssuePayload({ ticketId, projectName, identifier, def, stateId, labelIds }),
      );
      starterTickets.push({ key: def.key, ticketId, issueId: issue.id, module: def.module, cycle: def.cycle, board: def.board, title: base });
      starterLinks.push({ module: def.module, cycle: def.cycle, issueId: issue.id });
      log(`[plane] starter тикет ${ticketId} создан: ${base} (${def.module} / ${def.cycle})`);
    }
    if (starterLinks.length) {
      try {
        const rel = syncIssueRelations({ workspace: planeCfg.workspace, identifier, links: starterLinks });
        log(`[plane] starter links: module=${rel.moduleLinks}, cycle=${rel.cycleLinks}`);
      } catch (e) {
        log(`[warn] starter links не созданы: ${e.message}`);
      }
    }
    log(`[plane] стартовые тикеты: ${starterTickets.length} (${starterTickets.map((t) => `${t.key}:${t.ticketId || "?"}`).join(", ")})`);
    // страница проекта — в Plane Project Pages (фасад над внутренним API)
    const pages = await new PlanePagesClient({
      baseUrl: planeCfg.baseUrl,
      workspace: planeCfg.workspace,
      email: adminEmail,
      password: adminPassword,
    }).login();
    const homeHtml = projectHomeHtml({
      projectName,
      planeUrl: `${planeCfg.baseUrl}/${planeCfg.workspace}/projects/${project.id}/`,
      teamCount: team.length,
    });
    const ensured = await pages.ensurePage(project.id, {
      name: `${projectName} — Project Home`,
      descriptionHtml: homeHtml,
    });
    const pageId = ensured.page?.id || null;
    log(`[plane] project page ${ensured.created ? "создана" : "уже есть"}: ${pageId || "?"}`);
    mkdirSync(projectsDir, { recursive: true });
    const projectState = {
      name: projectName,
      identifier,
      workspace: workspacePath,
      stateDir: relProjectPath(root, projStateDir),
      createdAt: prev.createdAt || new Date().toISOString(),
      plane: {
        baseUrl: planeCfg.baseUrl,
        workspace: planeCfg.workspace,
        projectId: project.id,
        identifier,
        url: `${planeCfg.baseUrl}/${planeCfg.workspace}/projects/${project.id}/`,
        features: structure.features,
        labels: Object.keys(structure.labels),
        views: structure.views,
        modules: structure.modules,
        cycles: structure.cycles,
        states,
        pageId,
      },
      team: team,
      pm: projectPm({ team }),
      starterTickets: starterTickets,
    };
    writeJson(join(workspacePath, "team", "project.json"), {
      key: identifier,
      name: projectName,
      workspace: workspacePath,
      factoryRoot: root,
      plane: { baseUrl: planeCfg.baseUrl, workspace: planeCfg.workspace, projectId: project.id },
    });
    writeJson(projStatePath, projectState);
    return { ok: true, project: projectState };
  }

  // dry-run
  log(`[dry] workspace: ${workspacePath} (будет создан/дополнен из workspace-template при --apply)`);
  log(`[dry] Plane project ${identifier}: ${PROJECT_STATES.map((s) => s.name).join(" → ")}`);
  log(`[dry] labels: ${LABEL_DEFS.length} (board:kanban, board:scrum, factory-auto, type:*, priority:P0..P3)`);
  log(`[dry] features: modules=true, cycles=true, views=true, pages=true; views=${PROJECT_VIEWS.map((v) => v.name).join(", ")}`);
  log(`[dry] starter modules: ${STARTER_MODULES.map((m) => m.name).join(", ")}; cycles: ${STARTER_CYCLES.map((c) => c.name).join(", ")}`);
  log(`[dry] starter tickets: ${STARTER_TICKET_DEFS.length} (${STARTER_TICKET_DEFS.map((d) => `${d.key}: ${d.module} / ${d.cycle}`).join("; ")})`);
  log(`[dry] project page: "${projectName} — Project Home" в Plane Project Pages`);
  log(`[dry] initial team: ${team.length} accounts, отдельные пользователи Plane, описание = ссылка на OpenCode-сессию`);
  return { ok: true, dry: true, team, viewsSpec: PROJECT_VIEWS };
}

function writeJson(file, obj) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(obj, null, 2) + "\n", "utf8");
}
