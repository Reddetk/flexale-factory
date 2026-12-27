import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { PlaneClient, planeConfigFromFactory } from "./plane.mjs";
import { parseFrontMatter } from "./dispatch.mjs";
import { expandSlots } from "./workplaces.mjs";

// Один Plane-проект на цель/фабрику: обе борды — сохранённые Board View внутри него,
// разделённые метками board:kanban / board:scrum. Состояния — общий union.
export const PROJECT_STATES = [
  { name: "To Do", group: "unstarted", color: "#6b7280" },
  { name: "In Progress", group: "started", color: "#3b82f6" },
  { name: "In Dev", group: "started", color: "#2563eb" },
  { name: "In Review", group: "started", color: "#8b5cf6" },
  { name: "In QA", group: "started", color: "#f59e0b" },
  { name: "Blocked", group: "started", color: "#ef4444" },
  { name: "Done", group: "completed", color: "#10b981" },
];
export const BOARD_LABELS = { kanban: "board:kanban", sprint: "board:scrum" };

export const LABEL_DEFS = [
  { name: "factory-auto", color: "#10b981" },
  { name: "board:kanban", color: "#3b82f6" },
  { name: "board:scrum", color: "#8b5cf6" },
  { name: "type:story", color: "#22c55e" },
  { name: "type:task", color: "#6b7280" },
  { name: "type:bug", color: "#ef4444" },
  { name: "type:spike", color: "#f59e0b" },
  { name: "type:adr", color: "#0ea5e9" },
  { name: "type:audit", color: "#a855f7" },
  { name: "type:verdict", color: "#14b8a6" },
  { name: "type:evidence", color: "#84cc16" },
  { name: "type:change_request", color: "#f97316" },
  { name: "type:tech_debt", color: "#d97706" },
  { name: "priority:P0", color: "#dc2626" },
  { name: "priority:P1", color: "#ea580c" },
  { name: "priority:P2", color: "#ca8a04" },
  { name: "priority:P3", color: "#64748b" },
];
export const STARTER_MODULES = [
  { name: "Discovery & Requirements", description: "PBR, user stories, AC, BPMN, change requests" },
  { name: "Architecture & ADR", description: "Принципы, границы, паттерны, ADR" },
  { name: "Implementation", description: "Frontend/backend инкременты по спринтам" },
  { name: "QA & Acceptance", description: "Проверки, evidence, приёмка" },
];
export const STARTER_CYCLES = [{ name: "S-01", description: "Первый цикл (Sprint 1)" }];
export const PROJECT_VIEWS = [
  { name: "Kanban", description: "Kanban board (support roles): label board:kanban", labelName: "board:kanban", layout: "board" },
  { name: "Scrum", description: "Scrum board (sprint conveyor): label board:scrum", labelName: "board:scrum", layout: "board" },
  { name: "All work items", description: "Все work items проекта", labelName: null, layout: "list" },
];

const SPRINT_STATE_MAP = {
  "to do": "To Do",
  backlog: "To Do",
  open: "To Do",
  "in progress": "In Dev",
  "in dev": "In Dev",
  reopened: "In Dev",
  "in review": "In Review",
  "to test": "In QA",
  "in qa": "In QA",
  blocked: "Blocked",
  done: "Done",
  closed: "Done",
  verified: "Done",
  accepted: "Done",
};
const KANBAN_STATE_MAP = {
  "to do": "To Do",
  backlog: "To Do",
  open: "To Do",
  draft: "To Do",
  "in progress": "In Progress",
  "in dev": "In Progress",
  blocked: "In Progress",
  "in review": "In Review",
  "to test": "In Review",
  "in qa": "In Review",
  done: "Done",
  closed: "Done",
  verified: "Done",
  accepted: "Done",
};
const PRIORITY = { P0: "urgent", P1: "high", P2: "medium", P3: "low" };
const OWNER_ALIASES = {
  "product-owner": "product-manager",
  developer: "backend-dev",
  designer: "ui-designer",
  researcher: "discovery-researcher",
  orchestrator: "product-manager",
};

function esc(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
}
function textToHtml(text) {
  const paras = String(text || "")
    .split(/\r?\n\r?\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p>${esc(p).replace(/\r?\n/g, "<br>")}</p>`);
  return paras.join("\n").slice(0, 30000);
}

export function planeBoardForTicket(fields, slots, boards) {
  const slot = slots.find((s) => s.id === fields.area);
  if (slot) return slot.board;
  let owner = fields.owner || "";
  if (OWNER_ALIASES[owner]) owner = OWNER_ALIASES[owner];
  for (const [key, b] of Object.entries(boards.boards || {})) {
    if ((b.positions || []).includes(owner)) return key;
  }
  return "sprint";
}

export function planeStateForTicket(boardKey, state) {
  const s = String(state || "").trim().toLowerCase();
  const map = boardKey === "kanban" ? KANBAN_STATE_MAP : SPRINT_STATE_MAP;
  return map[s] || "To Do";
}

export function createPlaneForFactory(factory, env = process.env) {
  const cfg = planeConfigFromFactory(factory, env);
  if (!cfg.apiKey) throw new Error("PLANE_API_KEY не задан (env или .env)");
  const client = new PlaneClient({ baseUrl: cfg.baseUrl, apiKey: cfg.apiKey, workspace: cfg.workspace });
  return { client, cfg };
}

export async function ensureProject(client, def, apply, log = () => {}) {
  const projects = await client.listProjects();
  let p =
    projects.find((x) => String(x.identifier || "").toLowerCase() === String(def.identifier || "").toLowerCase()) ||
    projects.find((x) => x.name === def.name);
  if (p) return p;
  if (!apply) {
    log(`[dry] создать проект ${def.identifier} (${def.name})`);
    return { id: null, identifier: def.identifier, name: def.name, dry: true };
  }
  try {
    p = await client.createProject({ name: def.name, identifier: def.identifier, description: def.description || "" });
    log(`[plane] проект создан: ${def.identifier} (${def.name})`);
    return p;
  } catch (e) {
    const again = await client.listProjects();
    p = again.find((x) => String(x.identifier || "").toLowerCase() === String(def.identifier || "").toLowerCase());
    if (p) return p;
    throw e;
  }
}

export async function ensureStates(client, project, desired, apply, log = () => {}) {
  const states = await client.listStates(project.id);
  const desiredNames = desired.map((d) => d.name);
  const extras = states.filter((s) => !desiredNames.includes(s.name));
  const result = {};
  for (let i = 0; i < desired.length; i++) {
    const d = desired[i];
    let st = states.find((s) => s.name === d.name);
    const patch = { name: d.name, group: d.group, color: d.color, sequence: (i + 1) * 10000 };
    if (!st && extras.length) st = extras.shift();
    if (st) {
      const needs =
        st.name !== patch.name || st.group !== patch.group || st.color !== patch.color || Number(st.sequence) !== patch.sequence;
      if (apply && needs) await client.updateState(project.id, st.id, patch);
      result[d.name] = st.id;
      log(`[${apply ? "plane" : "dry"}] state ${project.identifier || project.name}: ${st.name} -> ${patch.name} (${patch.group})`);
    } else if (apply) {
      const created = await client.createState(project.id, patch);
      result[d.name] = created.id;
      log(`[plane] state ${project.identifier || project.name}: создан ${patch.name}`);
    } else {
      result[d.name] = null;
      log(`[dry] state ${project.identifier || project.name}: создать ${patch.name}`);
    }
  }
  for (const st of extras) {
    if (!apply) {
      log(`[dry] state ${project.identifier || project.name}: удалить лишний ${st.name}`);
      continue;
    }
    try {
      await client.deleteState(project.id, st.id);
      log(`[plane] state ${project.identifier || project.name}: удалён лишний ${st.name}`);
    } catch (e) {
      log(`[warn] state ${st.name} не удалён: ${e.message}`);
    }
  }
  return result;
}

export async function ensureLabel(client, projectId, name, apply, log = () => {}, color = "#ef4444") {
  const labels = await client.listLabels(projectId);
  let l = labels.find((x) => x.name === name);
  if (l) return l;
  if (!apply) {
    log(`[dry] label ${name} будет создан`);
    return { id: null, name };
  }
  l = await client.createLabel(projectId, { name, color });
  log(`[plane] label создан: ${name}`);
  return l;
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

// Единая структура проекта Plane: features, метки (полная таксономия), модули, циклы и Board-вью.
// Saved Views/модули/циклы создаются через внутренний ORM (публичный API v1.5.3 не покрывает Views).
export function ensurePlaneStructure({ workspace, identifier, adminEmail, labels = LABEL_DEFS, modules = [], cycles = [], views = [] }) {
  const payload = JSON.stringify({ workspace, identifier, adminEmail, labels, modules, cycles, views }).replace(/'''/g, "\\'\\'\\'");
  const py = `
import json
from plane.db.models import User, Workspace, Project, Label, IssueView, Module, Cycle
from plane.utils.issue_filters import issue_filters

DATA = json.loads(r'''${payload}''')
ws = Workspace.objects.get(slug=DATA["workspace"])
proj = Project.objects.get(workspace=ws, identifier=DATA["identifier"])
admin = User.objects.get(email=DATA["adminEmail"])
proj.module_view = True
proj.cycle_view = True
proj.issue_views_view = True
proj.page_view = True
proj.updated_by = admin
proj.save()
labels = {}
for l in DATA["labels"]:
    obj = Label.all_objects.filter(workspace=ws, project=proj, name=l["name"]).order_by("-deleted_at").first()
    if obj is None:
        obj = Label(workspace=ws, project=proj, name=l["name"], color=l["color"], created_by=admin, updated_by=admin)
    obj.deleted_at = None
    obj.color = l["color"]
    obj.updated_by = admin
    obj.save()
    labels[l["name"]] = str(obj.id)
modules = []
for m in DATA["modules"]:
    obj = Module.objects.filter(workspace=ws, project=proj, name=m["name"], deleted_at__isnull=True).first()
    if obj is None:
        obj = Module.objects.create(workspace=ws, project=proj, name=m["name"], description=m.get("description", ""), created_by=admin, updated_by=admin)
    modules.append({"name": m["name"], "id": str(obj.id)})
cycles = []
for c in DATA["cycles"]:
    obj = Cycle.objects.filter(workspace=ws, project=proj, name=c["name"], deleted_at__isnull=True).first()
    if obj is None:
        obj = Cycle.objects.create(workspace=ws, project=proj, name=c["name"], description=c.get("description", ""), owned_by=admin, created_by=admin, updated_by=admin)
    cycles.append({"name": c["name"], "id": str(obj.id)})
views = []
dp = {"assignee": True, "attachment_count": True, "created_on": True, "due_date": True, "estimate": True, "key": True, "labels": True, "link": True, "priority": True, "start_date": True, "state": True, "sub_issue_count": True, "updated_on": True}
for v in DATA["views"]:
    label_name = v.get("labelName")
    filt = {"labels": [labels[label_name]]} if label_name and labels.get(label_name) else {}
    query = issue_filters(filt, "POST") if filt else {}
    df = {"layout": "board" if v.get("layout", "board") == "board" else "list", "group_by": "state" if v.get("layout", "board") == "board" else None, "order_by": "sort_order", "sub_issue": False, "sub_group_by": None, "show_empty_groups": False, "calendar": {"layout": "month", "show_weekends": False}}
    obj, created = IssueView.objects.update_or_create(
        workspace=ws, project=proj, name=v["name"],
        defaults={"description": v.get("description", ""), "filters": filt, "query": query, "display_filters": df, "display_properties": dp, "access": 1, "owned_by": admin, "created_by": admin, "updated_by": admin}
    )
    views.append({"name": v["name"], "id": str(obj.id), "created": created})
print("RESULT_JSON=" + json.dumps({"features": {"module_view": proj.module_view, "cycle_view": proj.cycle_view, "issue_views_view": proj.issue_views_view, "page_view": proj.page_view}, "labels": labels, "modules": modules, "cycles": cycles, "views": views}))
`;
  return runPlanePython(py);
}

export function syncIssueRelations({ workspace, identifier, links }) {
  const payload = JSON.stringify({ workspace, identifier, links }).replace(/'''/g, "\\'\\'\\'");
  const py = `
import json
from plane.db.models import Workspace, Project, Module, Cycle, ModuleIssue, CycleIssue
DATA = json.loads(r'''${payload}''')
ws = Workspace.objects.get(slug=DATA["workspace"])
proj = Project.objects.get(workspace=ws, identifier=DATA["identifier"])
modules = {m.name: m.id for m in Module.objects.filter(workspace=ws, project=proj, deleted_at__isnull=True)}
cycles = {c.name: c.id for c in Cycle.objects.filter(workspace=ws, project=proj, deleted_at__isnull=True)}
mi = ci = 0
for l in DATA["links"]:
    if l.get("module") in modules:
        obj, created = ModuleIssue.objects.get_or_create(workspace=ws, project=proj, module_id=modules[l["module"]], issue_id=l["issueId"])
        if created: mi += 1
    if l.get("cycle") in cycles:
        obj, created = CycleIssue.objects.get_or_create(workspace=ws, project=proj, cycle_id=cycles[l["cycle"]], issue_id=l["issueId"])
        if created: ci += 1
print("RESULT_JSON=" + json.dumps({"moduleLinks": mi, "cycleLinks": ci}))
`;
  return runPlanePython(py);
}

export function auditPlaneProject({ workspace, identifier }) {
  const payload = JSON.stringify({ workspace, identifier }).replace(/'''/g, "\\'\\'\\'");
  const py = `
import json
from plane.db.models import Workspace, Project, Label, IssueView, Module, Cycle, Issue, ModuleIssue, CycleIssue
DATA = json.loads(r'''${payload}''')
ws = Workspace.objects.get(slug=DATA["workspace"])
proj = Project.objects.get(workspace=ws, identifier=DATA["identifier"], deleted_at__isnull=True)
print("RESULT_JSON=" + json.dumps({
    "features": {"module_view": proj.module_view, "cycle_view": proj.cycle_view, "issue_views_view": proj.issue_views_view, "page_view": proj.page_view},
    "views": list(IssueView.objects.filter(workspace=ws, project=proj, deleted_at__isnull=True).values_list("name", flat=True)),
    "labels": Label.objects.filter(workspace=ws, project=proj, deleted_at__isnull=True).count(),
    "modules": Module.objects.filter(workspace=ws, project=proj, deleted_at__isnull=True).count(),
    "cycles": Cycle.objects.filter(workspace=ws, project=proj, deleted_at__isnull=True).count(),
    "issues": Issue.objects.filter(workspace=ws, project=proj, deleted_at__isnull=True).count(),
    "moduleLinks": ModuleIssue.objects.filter(workspace=ws, project=proj, deleted_at__isnull=True).count(),
    "cycleLinks": CycleIssue.objects.filter(workspace=ws, project=proj, deleted_at__isnull=True).count(),
}))
`;
  return runPlanePython(py);
}

export function deriveProjectStructure({ workspace }) {
  const ticketsDir = join(workspace, "team", "tickets");
  const modules = new Map();
  const cycles = new Set();
  if (existsSync(ticketsDir)) {
    for (const f of readdirSync(ticketsDir).filter((x) => /^T-\d{4}\.md$/.test(x))) {
      const { fields } = parseFrontMatter(readFileSync(join(ticketsDir, f), "utf8"));
      const parent = String(fields.parent || "");
      const em = /E-\d+/.exec(parent);
      if (em && !modules.has(em[0])) modules.set(em[0], { name: em[0], description: String(fields.title || em[0]).slice(0, 200) });
      const sm = /\bS-\d+\b/.exec(`${fields.title || ""} ${fields.sprint || ""}`);
      if (sm) cycles.add(sm[0]);
    }
  }
  const sprintsDir = join(workspace, "sprints");
  if (existsSync(sprintsDir)) {
    for (const d of readdirSync(sprintsDir)) {
      const m = /^S-\d+/.exec(d);
      if (m) cycles.add(m[0]);
    }
  }
  const mods = modules.size ? [...modules.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })) : STARTER_MODULES;
  const cycNames = [...cycles].sort((a, b) => Number(a.slice(2)) - Number(b.slice(2)));
  const cyc = cycNames.length ? cycNames.map((name) => ({ name, description: `Спринт ${name}` })) : STARTER_CYCLES;
  return { modules: mods, cycles: cyc };
}

function ticketLabelIds(fields, board, labels) {
  const ids = [];
  const add = (name) => {
    const v = labels?.[name];
    const id = typeof v === "string" ? v : v?.id;
    if (id && !ids.includes(id)) ids.push(id);
  };
  add(BOARD_LABELS[board]);
  if (fields.dispatch !== "manual") add("factory-auto");
  if (fields.type) add(`type:${fields.type}`);
  if (fields.priority) add(`priority:${fields.priority}`);
  return ids;
}

export async function importTickets({
  client,
  workspace,
  root,
  workplaces,
  boards,
  project,
  statesByName,
  labels,
  apply,
  log = () => {},
}) {
  const mapPath = join(root, "state", "plane-tickets.json");
  const mapping = existsSync(mapPath) ? JSON.parse(readFileSync(mapPath, "utf8").replace(/^\uFEFF/, "")) : { tickets: {} };
  mapping.tickets = mapping.tickets || {};
  const slots = expandSlots(workplaces);
  const ticketsDir = join(workspace, "team", "tickets");
  const files = existsSync(ticketsDir) ? readdirSync(ticketsDir).filter((f) => /^T-\d{4}\.md$/.test(f)) : [];
  const existing = new Map();
  if (apply && project.id) {
    const issues = await client.listAllIssues(project.id);
    for (const it of issues) {
      const m = /T-\d{4}/.exec(it.name || "");
      if (m) existing.set(m[0], it);
    }
  }
  let created = 0;
  let skipped = 0;
  for (const f of files) {
    const text = readFileSync(join(ticketsDir, f), "utf8");
    const { fields, body } = parseFrontMatter(text);
    const ticketId = fields.ticket || f.replace(".md", "");
    const board = planeBoardForTicket(fields, slots, boards);
    const labelIds = ticketLabelIds(fields, board, labels);
    const prev = mapping.tickets[ticketId];
    const existingIssue = existing.get(ticketId);
    if (prev && prev.projectId && prev.projectId !== project.id) {
      // Тикет уже принадлежит другому Plane-проекту (например, IDEA) — в этот проект не импортируем.
      skipped++;
      continue;
    }
    if (prev && prev.projectId === project.id && prev.issueId && prev.board) {
      if (apply && labelIds.length && existingIssue) {
        const cur = (existingIssue.labels || []).map((x) => (typeof x === "string" ? x : x?.id)).filter(Boolean).sort();
        const want = [...labelIds].sort();
        if (JSON.stringify(cur) !== JSON.stringify(want)) {
          try {
            await client.updateIssue(project.id, prev.issueId, { labels: labelIds });
          } catch (e) {
            log(`[warn] ${ticketId}: метки не обновлены (${e.message})`);
          }
        }
      }
      skipped++;
      continue;
    }
    const stateName = planeStateForTicket(board, fields.state);
    if (existingIssue) {
      mapping.tickets[ticketId] = { issueId: existingIssue.id, projectId: project.id, board, state: stateName };
      if (apply && labelIds.length) {
        const cur = (existingIssue.labels || []).map((x) => (typeof x === "string" ? x : x?.id)).filter(Boolean).sort();
        const want = [...labelIds].sort();
        if (JSON.stringify(cur) !== JSON.stringify(want)) {
          try {
            await client.updateIssue(project.id, existingIssue.id, { labels: labelIds });
          } catch (e) {
            log(`[warn] ${ticketId}: метки не обновлены (${e.message})`);
          }
        }
      }
      skipped++;
      continue;
    }
    if (!apply) {
      created++;
      continue;
    }
    const stateId = statesByName?.[stateName];
    if (!stateId) throw new Error(`Plane: состояние "${stateName}" не найдено в проекте ${project.identifier}`);
    const payload = {
      name: `${ticketId} ${fields.title || ""}`.trim(),
      description_html: textToHtml(`type: ${fields.type || ""}\nowner: ${fields.owner || ""}\nstate_orig: ${fields.state || ""}\n\n${body}`),
      state: stateId,
      priority: PRIORITY[fields.priority] || "medium",
    };
    if (labelIds.length) payload.labels = labelIds;
    const issue = await client.createIssue(project.id, payload);
    mapping.tickets[ticketId] = { issueId: issue.id, projectId: project.id, board, state: stateName };
    created++;
    if (created % 10 === 0) {
      mkdirSync(join(root, "state"), { recursive: true });
      writeFileSync(mapPath, JSON.stringify(mapping, null, 2) + "\n", "utf8");
    }
  }
  if (apply) {
    mkdirSync(join(root, "state"), { recursive: true });
    writeFileSync(mapPath, JSON.stringify(mapping, null, 2) + "\n", "utf8");
  }
  log(`[plane] тикеты импортированы/замаплены: создано ${created}, пропущено/уже есть ${skipped}, всего файлов ${files.length}`);
  return { created, skipped, total: files.length, mapping };
}
