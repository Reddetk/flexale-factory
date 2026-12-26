import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { PlaneClient, planeConfigFromFactory } from "./plane.mjs";
import { parseFrontMatter } from "./dispatch.mjs";
import { expandSlots } from "./workplaces.mjs";

export const DESIRED_STATES = {
  sprint: [
    { name: "To Do", group: "unstarted", color: "#6b7280" },
    { name: "In Dev", group: "started", color: "#3b82f6" },
    { name: "In Review", group: "started", color: "#8b5cf6" },
    { name: "In QA", group: "started", color: "#f59e0b" },
    { name: "Blocked", group: "started", color: "#ef4444" },
    { name: "Done", group: "completed", color: "#10b981" },
  ],
  kanban: [
    { name: "To Do", group: "unstarted", color: "#6b7280" },
    { name: "In Progress", group: "started", color: "#3b82f6" },
    { name: "In Review", group: "started", color: "#8b5cf6" },
    { name: "Done", group: "completed", color: "#10b981" },
  ],
};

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
  return map[s] || (boardKey === "kanban" ? "To Do" : "To Do");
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
    projects.find((x) => String(x.identifier || "").toLowerCase() === def.identifier.toLowerCase()) ||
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
    p = again.find((x) => String(x.identifier || "").toLowerCase() === def.identifier.toLowerCase());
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

export async function ensureLabel(client, projectId, name, apply, log = () => {}) {
  const labels = await client.listLabels(projectId);
  let l = labels.find((x) => x.name === name);
  if (l) return l;
  if (!apply) {
    log(`[dry] label ${name} будет создан`);
    return { id: null, name };
  }
  l = await client.createLabel(projectId, { name, color: "#ef4444" });
  log(`[plane] label создан: ${name}`);
  return l;
}

export async function importTickets({
  client,
  workspace,
  root,
  workplaces,
  boards,
  planeCfg,
  projects,
  statesByKey,
  labelAuto,
  apply,
  log = () => {},
}) {
  const mapPath = join(root, "state", "plane-tickets.json");
  const mapping = existsSync(mapPath) ? JSON.parse(readFileSync(mapPath, "utf8")) : { tickets: {} };
  mapping.tickets = mapping.tickets || {};
  const slots = expandSlots(workplaces);
  const ticketsDir = join(workspace, "team", "tickets");
  const files = existsSync(ticketsDir) ? readdirSync(ticketsDir).filter((f) => /^T-\d{4}\.md$/.test(f)) : [];
  const existingByProject = {};
  if (apply) {
    for (const key of ["sprint", "kanban"]) {
      if (!projects[key]?.id) continue;
      const issues = await client.listAllIssues(projects[key].id);
      existingByProject[key] = new Map();
      for (const it of issues) {
        const m = /T-\d{4}/.exec(it.name || "");
        if (m) existingByProject[key].set(m[0], it);
      }
    }
  }
  let created = 0;
  let skipped = 0;
  for (const f of files) {
    const text = readFileSync(join(ticketsDir, f), "utf8");
    const { fields, body } = parseFrontMatter(text);
    const ticketId = fields.ticket || f.replace(".md", "");
    if (mapping.tickets[ticketId]) {
      skipped++;
      continue;
    }
    const boardKey = planeBoardForTicket(fields, slots, boards);
    const project = projects[boardKey];
    if (!project || !project.id) {
      skipped++;
      continue;
    }
    const existing = existingByProject[boardKey]?.get(ticketId);
    if (existing) {
      mapping.tickets[ticketId] = { issueId: existing.id, projectKey: boardKey, projectId: project.id, state: planeStateForTicket(boardKey, fields.state) };
      skipped++;
      continue;
    }
    const stateName = planeStateForTicket(boardKey, fields.state);
    const stateId = statesByKey[boardKey]?.[stateName];
    if (!apply) {
      created++;
      continue;
    }
    const payload = {
      name: `${ticketId} ${fields.title || ""}`.trim(),
      description_html: textToHtml(`type: ${fields.type || ""}\nowner: ${fields.owner || ""}\nstate_orig: ${fields.state || ""}\n\n${body}`),
      state: stateId,
      priority: PRIORITY[fields.priority] || "medium",
    };
    const labelId = labelAuto?.[boardKey]?.id;
    if (labelId && fields.dispatch === "auto") payload.labels = [labelId];
    const issue = await client.createIssue(project.id, payload);
    mapping.tickets[ticketId] = { issueId: issue.id, projectKey: boardKey, projectId: project.id, state: stateName };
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
