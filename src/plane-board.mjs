import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PlaneClient, planeConfigFromFactory } from "./plane.mjs";

export class PlaneBoard {
  constructor({ root, client, cfg }) {
    this.root = root;
    this.client = client;
    this.cfg = cfg;
    this.mapPath = join(root, "state", "plane-tickets.json");
    this.mapping = existsSync(this.mapPath) ? JSON.parse(readFileSync(this.mapPath, "utf8")) : { tickets: {} };
    this.mapping.tickets = this.mapping.tickets || {};
    this.project = null;
    this.statesByName = {};
    this.statesById = {};
    this.ticketCache = new Map();
  }

  static async create({ root, factory, env = process.env }) {
    const cfg = planeConfigFromFactory(factory, env);
    if (!cfg.apiKey) return null;
    const client = new PlaneClient({ baseUrl: cfg.baseUrl, apiKey: cfg.apiKey, workspace: cfg.workspace });
    const pb = new PlaneBoard({ root, client, cfg });
    await pb.syncLight();
    return pb;
  }

  saveMapping() {
    mkdirSync(join(this.root, "state"), { recursive: true });
    writeFileSync(this.mapPath, JSON.stringify(this.mapping, null, 2) + "\n", "utf8");
  }

  // Один Plane-проект; состояния общие для Kanban/Scrum-бордов.
  async syncLight() {
    const projects = await this.client.listProjects();
    const def = this.cfg.project || {};
    this.project =
      projects.find((x) => String(x.identifier || "").toLowerCase() === String(def.identifier || "").toLowerCase()) ||
      projects.find((x) => def.name && x.name === def.name) ||
      null;
    this.statesByName = {};
    this.statesById = {};
    if (this.project) {
      const states = await this.client.listStates(this.project.id);
      for (const s of states) {
        this.statesByName[s.name] = s;
        this.statesById[s.id] = s;
      }
    }
    return this;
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
    const st = this.statesById[issue.state];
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
    if (!this.project?.id) return items;
    const issues = await this.client.listAllIssues(this.project.id);
    const byId = new Map(issues.map((i) => [i.id, i]));
    for (const [ticketId, m] of Object.entries(this.mapping.tickets || {})) {
      if (m.projectId !== this.project.id || !m.board) continue;
      const issue = byId.get(m.issueId);
      if (!issue) continue;
      const st = this.statesById[issue.state];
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

  async getTicketState(ticketId) {
    const item = await this.refreshTicket(ticketId);
    if (item) return item.stateName;
    const t = this.ticket(ticketId);
    return t ? t.stateName : null;
  }

  async setTicketState(ticketId, stateName) {
    const t = this.ticket(ticketId);
    if (!t || !t.projectId) throw new Error(`Plane: тикет ${ticketId} не найден среди work items (сделай plane:bootstrap)`);
    const st = this.statesByName[stateName];
    if (!st) {
      throw new Error(
        `Plane: state "${stateName}" не найден в проекте ${this.cfg.project?.identifier || "?"} (есть: ${Object.keys(this.statesByName).join(", ")})`,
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
