import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { PlaneClient, planeConfigFromFactory } from "./plane.mjs";
import { PlaneBoard } from "./plane-board.mjs";
import { materializePlaneTicket } from "./runner.mjs";
import { makeTicketIdAllocator } from "./project-init.mjs";
import { normalizeProjectKey, projectStatePaths, readProjectMeta, resolveProjectWorkspace } from "./projects.mjs";

const PRIORITY_API = { P0: "urgent", P1: "high", P2: "medium", P3: "low" };
const BOARDS = { kanban: "board:kanban", sprint: "board:scrum" };

function esc(s) {
  return String(s || "").replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);
}

export function intakeIssuePayload({ ticketId, title, description = "", fields = {}, stateId, labelIds }) {
  const type = String(fields.type || "task").toLowerCase();
  const priority = String(fields.priority || "P2").toUpperCase();
  const lines = [];
  lines.push(`owner: ${fields.owner || "product-manager"}`);
  lines.push(`area: ${fields.area || "product-manager-product-owner"}`);
  lines.push(`type: ${type}`);
  lines.push(`priority: ${priority}`);
  if (fields.board) lines.push(`board: ${fields.board}`);
  if (fields.done_when) lines.push(`done_when: ${fields.done_when}`);
  if (fields.mr_files) lines.push(`mr_files: ${fields.mr_files}`);
  if (fields.formal_verify) lines.push(`formal_verify: ${fields.formal_verify}`);
  if (fields.sprint) lines.push(`sprint: ${fields.sprint}`);
  const descLines = String(description || "").split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
  const html = [
    ...lines.map((l) => `<p>${esc(l)}</p>`),
    ...(descLines.length ? descLines.map((l) => `<p>${esc(l)}</p>`) : []),
  ].join("");
  return {
    name: `${ticketId} ${String(title || "").trim()}`,
    description_html: html,
    state: stateId,
    priority: PRIORITY_API[priority] || "medium",
    labels: labelIds,
  };
}

export async function createIntakeTicket({
  root,
  key,
  flags = {},
  plane = null,
  planeBoard = null,
  factory = null,
  planeCfg = null,
  log = () => {},
}) {
  const projectKey = normalizeProjectKey(key || flags.project);
  if (!projectKey) throw new Error("нужен --project KEY");
  const meta = readProjectMeta(root, projectKey);
  if (!meta) throw new Error(`проект ${projectKey} не зарегистрирован (state/projects/${projectKey}.json)`);
  const workspace = meta.workspace ? resolveProjectWorkspace(root, projectKey, meta) : null;
  if (!workspace) throw new Error(`проект ${projectKey}: в state/projects/${projectKey}.json нет workspace`);
  const stateDir = projectStatePaths(root, projectKey).stateDir;
  const projectId = meta.plane?.projectId;
  if (!projectId) throw new Error(`проект ${projectKey}: нет plane.projectId — перезапусти project:init --apply`);

  const title = String(flags.title || "").trim();
  if (!title) throw new Error("нужен --title '<заголовок тикета>'");
  let description = flags.description || "";
  if (flags["description-file"]) {
    const rel = String(flags["description-file"]);
    const file = isAbsolute(rel) ? rel : resolve(workspace, rel);
    const r = relative(resolve(workspace), file);
    if (r.startsWith("..") || isAbsolute(r)) throw new Error("description-file должен быть внутри workspace проекта");
    description = readFileSync(file, "utf8");
  }

  const cfg = planeCfg || planeConfigFromFactory({ plane: loadPlaneJson(root, factory) }, process.env);
  const client = plane || new PlaneClient({ baseUrl: cfg.baseUrl, apiKey: cfg.apiKey, workspace: cfg.workspace });
  const states = await client.listStates(projectId);
  const toDo = states.find((s) => String(s.name).toLowerCase() === "to do");
  if (!toDo) throw new Error(`Plane: состояние To Do не найдено в проекте ${projectId}`);

  const type = String(flags.type || "task").toLowerCase();
  const priority = String(flags.priority || "P2").toUpperCase();
  let board = String(flags.board || "").toLowerCase();
  if (!board) board = meta.team?.find((t) => t.slot === (flags.area || ""))?.board || (type === "bug" || flags.formal_verify ? "sprint" : "kanban");
  if (!["kanban", "sprint"].includes(board)) throw new Error(`board должен быть kanban|sprint, получено ${board}`);
  const desiredLabels = ["factory-auto", BOARDS[board], `type:${type}`, `priority:${priority}`];
  const labels = await client.listLabels(projectId);
  const byName = new Map((labels || []).map((l) => [l.name, l.id]));
  const missing = desiredLabels.filter((n) => !byName.has(n));
  if (missing.length) throw new Error(`Plane: в проекте ${projectId} нет меток: ${missing.join(", ")} (перезапусти project:init --apply)`);
  const labelIds = desiredLabels.map((n) => byName.get(n));

  mkdirSync(stateDir, { recursive: true });
  const boardMap = planeBoard || new PlaneBoard({ root, client, cfg: { workspace: cfg.workspace, project: { identifier: projectKey } }, stateDir, projectId });
  const ticketId = flags.ticket || makeTicketIdAllocator({ root, workspace, stateDir })();
  const payload = intakeIssuePayload({
    ticketId,
    title,
    description,
    fields: {
      owner: flags.owner || "product-manager",
      area: flags.area || "product-manager-product-owner",
      type,
      priority,
      board,
      done_when: flags["done-when"] || flags.done_when || "",
      mr_files: flags["mr-files"] || flags.mr_files || "",
      formal_verify: flags["formal-verify"] || flags.formal_verify || "",
      sprint: flags.sprint || "",
    },
    stateId: toDo.id,
    labelIds,
  });
  const issue = await client.createIssue(projectId, payload);
  const created = materializePlaneTicket({
    workspace,
    planeBoard: boardMap,
    issue: {
      id: issue.id,
      project: projectId,
      name: payload.name,
      state: { name: "To Do" },
      labels: desiredLabels,
      description_html: payload.description_html,
    },
  });
  const url = `${cfg.baseUrl}/${cfg.workspace}/projects/${projectId}/`;
  log(`[intake] ${created.ticketId} создан в Plane ${projectKey}: ${url}`);
  return { ...created, url, workspace, stateDir, board, title };
}

function loadPlaneJson(root, factory) {
  const p = join(root, "config", "plane.json");
  if (!existsSync(p)) return factory?.plane || {};
  try {
    return { ...(factory?.plane || {}), ...JSON.parse(readFileSync(p, "utf8").replace(/^\uFEFF/, "")) };
  } catch {
    return factory?.plane || {};
  }
}
