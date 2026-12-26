import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { PlaneClient, planeConfigFromFactory } from "./plane.mjs";
import { OpenCodeClient } from "./opencode.mjs";
import { hireSlot, installAgentFiles, readWorkplaceState } from "./hire.mjs";
import { expandSlots, loadKnownMcp } from "./workplaces.mjs";
import { resolveAlias, loadJson } from "./models.mjs";
import { loadGlobalDenyRules } from "./opencode.mjs";
import { ensureStates, ensureLabel, PROJECT_STATES } from "./plane-bootstrap.mjs";
import { PlanePagesClient, planePagesConfigFromEnv } from "./plane-pages.mjs";

export { PROJECT_STATES };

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
  const res = spawnSync("docker", ["exec", "-i", "plane-app-api-1", "python", "manage.py", "shell"], {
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

function planeAccountsAndViews(data) {
  const payload = JSON.stringify(data).replace(/'''/g, "\\'\\'\\'");
  const py = `
import json
from plane.db.models import User, Profile, Workspace, WorkspaceMember, Project, ProjectMember, IssueView
from plane.utils.issue_filters import issue_filters

DATA = json.loads(r'''${payload}''')
ws = Workspace.objects.get(slug=DATA["workspace"])
proj = Project.objects.get(workspace=ws, identifier=DATA["identifier"])
admin = User.objects.get(email=DATA["adminEmail"])
accounts = []
views = []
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
for v in DATA["views"]:
    filt = {"labels": [v["labelId"]]}
    try:
        query = issue_filters(filt, "POST")
    except Exception:
        query = {}
    df = {"layout": "board", "group_by": "state", "order_by": "sort_order", "sub_issue": False, "sub_group_by": None, "show_empty_groups": False, "calendar": {"layout": "month", "show_weekends": False}}
    obj, created = IssueView.objects.update_or_create(
        workspace=ws, project=proj, name=v["name"],
        defaults={"description": v.get("description", ""), "filters": filt, "query": query, "display_filters": df, "display_properties": {}, "access": 1, "owned_by": admin, "created_by": admin, "updated_by": admin}
    )
    views.append({"name": v["name"], "id": str(obj.id), "created": created})
print("RESULT_JSON=" + json.dumps({"accounts": accounts, "views": views}))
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
  let labelKanban = null;
  let labelScrum = null;
  if (project?.id && apply) {
    labelKanban = await ensureLabel(plane, project.id, "board:kanban", true, log);
    labelScrum = await ensureLabel(plane, project.id, "board:scrum", true, log);
  }

  // OpenCode-сессии для команды и ссылки
  const opencode = new OpenCodeClient();
  const modelsCfg = loadJson(resolve(root, "config", "models.json"));
  const snapshot = loadJson(resolve(root, "config", "catalog.snapshot.json"));
  const ocPath = join(env.USERPROFILE || env.HOME || "", ".config", "opencode", "opencode.json");
  const knownMcp = existsSync(ocPath) ? loadKnownMcp(ocPath) : [];
  const globalDenyRules = existsSync(ocPath) ? loadGlobalDenyRules(JSON.parse(readFileSync(ocPath, "utf8"))) : [];
  const stateDir = resolve(root, factory.stateDir || "state");
  const projectsDir = join(stateDir, "projects");
  const projStatePath = join(projectsDir, `${identifier}.json`);
  const prev = existsSync(projStatePath) ? JSON.parse(readFileSync(projStatePath, "utf8")) : {};
  const prevTeam = new Map((prev.team || []).map((t) => [t.slot, t]));

  let installedAgents = false;
  if (apply) {
    for (const r of installAgentFiles(root, workspace, factory.agentFiles || [])) {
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
    let session = readWorkplaceState(stateDir, slot.id);
    let sessionID = session?.sessionID || null;
    let sessionTitle = session?.title || null;
    if (apply) {
      if (!installedAgents) throw new Error("агенты не установлены");
      if (!sessionID) {
        const resolved = resolveAlias(snapshot, modelsCfg, slot.model);
        const r = await hireSlot({
          slot,
          resolved,
          workspace,
          root,
          client: opencode,
          config: factory,
          knownMcp,
          globalDenyRules,
          apply: true,
          teach: false,
        });
        session = readWorkplaceState(stateDir, slot.id);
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

  // Views + аккаунты в одном Python-заходе внутри Plane
  const viewsSpec = [
    { name: "Scrum", description: "Scrum board (sprint conveyor): work items with label board:scrum", label: "board:scrum" },
    { name: "Kanban", description: "Kanban board (support roles): work items with label board:kanban", label: "board:kanban" },
  ];
  if (apply) {
    const pagesCfg = planePagesConfigFromEnv({ ...env, PLANE_BASE_URL: planeCfg.baseUrl, PLANE_WORKSPACE: planeCfg.workspace });
    const adminEmail = pagesCfg.email;
    const adminPassword = pagesCfg.password;
    if (!adminEmail || !adminPassword) throw new Error("PLANE_ADMIN_EMAIL/PLANE_ADMIN_PASSWORD не заданы (env/.env)");
    const dataMembers = team.map((t) => ({
      email: t.email,
      username: t.username,
      password: t.password,
      display_name: t.displayName,
      role: t.role,
      description: t.description,
    }));
    const res = planeAccountsAndViews({
      workspace: planeCfg.workspace,
      identifier,
      adminEmail,
      members: dataMembers,
      views: viewsSpec.map((v) => ({
        name: v.name,
        description: v.description,
        labelId: (v.label === "board:kanban" ? labelKanban : labelScrum)?.id,
      })),
    });
    log(`[plane] аккаунтов создано/обновлено: ${res.accounts.length}; board views: ${res.views.map((v) => v.name).join(", ")}`);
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
      createdAt: prev.createdAt || new Date().toISOString(),
      plane: {
        baseUrl: planeCfg.baseUrl,
        workspace: planeCfg.workspace,
        projectId: project.id,
        identifier,
        url: `${planeCfg.baseUrl}/${planeCfg.workspace}/projects/${project.id}/`,
        labels: { kanban: labelKanban, scrum: labelScrum },
        views: res.views,
        states,
        pageId,
      },
      team: team,
    };
    writeJson(projStatePath, projectState);
    return { ok: true, project: projectState };
  }

  // dry-run
  log(`[dry] Plane project ${identifier}: ${PROJECT_STATES.map((s) => s.name).join(" → ")}`);
  log(`[dry] labels: board:kanban, board:scrum; views: Scrum (filter board:scrum), Kanban (filter board:kanban)`);
  log(`[dry] project page: "${projectName} — Project Home" в Plane Project Pages`);
  log(`[dry] initial team: ${team.length} accounts, отдельные пользователи Plane, описание = ссылка на OpenCode-сессию`);
  return { ok: true, dry: true, team, viewsSpec };
}

function writeJson(file, obj) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(obj, null, 2) + "\n", "utf8");
}
