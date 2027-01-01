import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { PlaneClient, planeConfigFromFactory } from "./plane.mjs";

export class PlaneBoard {
  constructor({ root, client, cfg, stateDir = null, projectId = null, onlyDefault = false }) {
    this.root = root;
    this.client = client;
    this.cfg = cfg;
    this.stateDir = stateDir ? resolve(root, stateDir) : join(root, "state");
    this.onlyProjectId = projectId || null;
    this.onlyDefault = onlyDefault === true;
    this.mapPath = join(this.stateDir, "plane-tickets.json");
    this.mapping = existsSync(this.mapPath) ? JSON.parse(readFileSync(this.mapPath, "utf8").replace(/^\uFEFF/, "")) : { tickets: {} };
    this.mapping.tickets = this.mapping.tickets || {};
    this.project = null;
    this.projectsById = new Map();
    this.statesByName = {};
    this.statesById = {};
    this.statesByProject = {};
    this.ticketCache = new Map();
  }

  static async create({ root, factory, env = process.env, stateDir = null, projectId = null, onlyDefault = false }) {
    const cfg = planeConfigFromFactory(factory, env);
    if (!cfg.apiKey) return null;
    const client = new PlaneClient({ baseUrl: cfg.baseUrl, apiKey: cfg.apiKey, workspace: cfg.workspace });
    const pb = new PlaneBoard({ root, client, cfg, stateDir, projectId, onlyDefault });
    await pb.syncLight();
    return pb;
  }

  saveMapping() {
    mkdirSync(dirname(this.mapPath), { recursive: true });
    writeFileSync(this.mapPath, JSON.stringify(this.mapping, null, 2) + "\n", "utf8");
  }

  // Основной проект (config.project) + проекты, созданные project:init (state/projects/*.json).
  async syncLight() {
    const projects = await this.client.listProjects();
    const def = this.cfg.project || {};
    this.project =
      projects.find((x) => String(x.identifier || "").toLowerCase() === String(def.identifier || "").toLowerCase()) ||
      projects.find((x) => def.name && x.name === def.name) ||
      null;
    this.projectsById = new Map();
    if (this.project) this.projectsById.set(this.project.id, this.project);
    const projectsDir = join(this.root, "state", "projects");
    if (existsSync(projectsDir)) {
      for (const f of readdirSync(projectsDir).filter((x) => x.endsWith(".json"))) {
        try {
          const st = JSON.parse(readFileSync(join(projectsDir, f), "utf8"));
          const pid = st?.plane?.projectId;
          const p = pid && projects.find((x) => x.id === pid);
          if (p && !this.projectsById.has(p.id)) this.projectsById.set(p.id, p);
        } catch {
          /* битый state/project пропускаем */
        }
      }
    }
    if (this.onlyProjectId) {
      const only = this.projectsById.get(this.onlyProjectId) || null;
      this.projectsById = new Map(only ? [[this.onlyProjectId, only]] : []);
      if (only) this.project = only;
    } else if (this.onlyDefault) {
      const only = this.project || null;
      this.projectsById = new Map(only ? [[only.id, only]] : []);
      this.project = only;
    }
    this.statesByProject = {};
    for (const pid of this.projectsById.keys()) {
      const states = await this.client.listStates(pid);
      const byName = {};
      const byId = {};
      for (const s of states) {
        byName[s.name] = s;
        byId[s.id] = s;
      }
      this.statesByProject[pid] = { byName, byId };
    }
    const main = this.project ? this.statesByProject[this.project.id] : null;
    this.statesByName = main?.byName || {};
    this.statesById = main?.byId || {};
    return this;
  }

  isWatchedProject(projectId) {
    return this.projectsById.has(projectId);
  }

  async sync() {
    return this.syncLight();
  }

  async refreshTicket(ticketId) {
    const m = this.mapping.tickets[ticketId];
    if (!m || !m.issueId || !m.board) return null;
    const projectId = m.projectId || this.project?.id;
    if (!projectId) return null;
    const issue = await this.client.request(
      "GET",
      `/workspaces/${this.cfg.workspace}/projects/${projectId}/work-items/${m.issueId}/`,
    );
    const st = (this.statesByProject?.[projectId]?.byId || this.statesById)[issue.state];
    const item = {
      ticketId,
      issueId: m.issueId,
      projectId,
      board: m.board,
      stateId: issue.state,
      stateName: st ? st.name : m.state || "",
      name: issue.name || "",
      labels: issue.labels || [],
    };
    this.ticketCache.set(ticketId, item);
    return item;
  }

  findByIssueId(issueId) {
    for (const [ticketId, m] of Object.entries(this.mapping.tickets || {})) {
      if (m.issueId === issueId) return { ticketId, ...m };
    }
    return null;
  }

  async refreshMapped() {
    const items = new Map();
    for (const projectId of this.projectsById.keys()) {
      const issues = await this.client.listAllIssues(projectId);
      const byId = new Map(issues.map((i) => [i.id, i]));
      const stateMap = this.statesByProject[projectId]?.byId || {};
      for (const [ticketId, m] of Object.entries(this.mapping.tickets || {})) {
        if (m.projectId !== projectId || !m.board) continue;
        const issue = byId.get(m.issueId);
        if (!issue) continue;
        const st = stateMap[issue.state];
        const item = {
          ticketId,
          issueId: m.issueId,
          projectId: m.projectId,
          board: m.board,
          stateId: issue.state,
          stateName: st ? st.name : m.state || "",
          name: issue.name || "",
          labels: issue.labels || [],
        };
        if (item.stateName && m.state !== item.stateName) m.state = item.stateName;
        this.ticketCache.set(ticketId, item);
        items.set(ticketId, item);
      }
    }
    return items;
  }

  ticket(ticketId) {
    const cached = this.ticketCache.get(ticketId);
    if (cached) return cached;
    const m = this.mapping.tickets[ticketId];
    if (!m || !m.board) return null;
    return {
      ticketId,
      issueId: m.issueId,
      projectId: m.projectId,
      board: m.board,
      stateName: m.state || "",
      name: "",
      labels: [],
    };
  }

  listTickets() {
    return [...this.ticketCache.values()];
  }

  async getIssue(projectId, issueId) {
    return this.client.request("GET", `/workspaces/${this.cfg.workspace}/projects/${projectId}/work-items/${issueId}/`);
  }

  async getTicketState(ticketId) {
    const item = await this.refreshTicket(ticketId);
    if (item) return item.stateName;
    const t = this.ticket(ticketId);
    return t ? t.stateName : null;
  }

  async setTicketState(ticketId, stateName) {
    const t = this.ticket(ticketId);
    if (!t || !t.projectId) throw new Error(`Plane: тикет ${ticketId} не найден среди work items (сделай plane:bootstrap)`);
    const byName = this.statesByProject?.[t.projectId]?.byName || this.statesByName;
    const st = byName[stateName];
    if (!st) {
      throw new Error(
        `Plane: state "${stateName}" не найден в проекте ${t.projectId} (есть: ${Object.keys(byName).join(", ")})`,
      );
    }
    await this.client.updateIssue(t.projectId, t.issueId, { state: st.id });
    this.mapping.tickets[ticketId] = {
      issueId: t.issueId,
      projectId: t.projectId,
      board: t.board,
      state: stateName,
    };
    this.saveMapping();
    if (this.ticketCache.has(ticketId)) {
      const c = this.ticketCache.get(ticketId);
      c.stateId = st.id;
      c.stateName = stateName;
    }
    return t;
  }

  async addComment(ticketId, html) {
    const t = this.ticket(ticketId);
    if (!t || !t.projectId) return null;
    return this.client.request("POST", `/workspaces/${this.cfg.workspace}/projects/${t.projectId}/work-items/${t.issueId}/comments/`, {
      comment_html: html,
    });
  }
}
