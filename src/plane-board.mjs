import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PlaneClient, planeConfigFromFactory } from "./plane.mjs";

const TICKET_RE = /T-\d{4}/;

export class PlaneBoard {
  constructor({ root, client, cfg }) {
    this.root = root;
    this.client = client;
    this.cfg = cfg;
    this.mapPath = join(root, "state", "plane-tickets.json");
    this.mapping = existsSync(this.mapPath) ? JSON.parse(readFileSync(this.mapPath, "utf8")) : { tickets: {} };
    this.mapping.tickets = this.mapping.tickets || {};
    this.projectsByKey = {};
    this.statesByKey = {};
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

  // Быстрая синхронизация: только проекты и состояния (без перечисления всех work items).
  async syncLight() {
    const projects = await this.client.listProjects();
    this.projectsByKey = {};
    this.statesByKey = {};
    for (const [key, def] of Object.entries(this.cfg.projects || {})) {
      const p = projects.find((x) => String(x.identifier || "").toLowerCase() === def.identifier.toLowerCase());
      if (!p) continue;
      this.projectsByKey[key] = p;
      const states = await this.client.listStates(p.id);
      const byName = {};
      const byId = {};
      for (const s of states) {
        byName[s.name] = s;
        byId[s.id] = s;
      }
      this.statesByKey[key] = { byName, byId };
    }
    return this;
  }

  async sync() {
    return this.syncLight();
  }

  async refreshTicket(ticketId) {
    const m = this.mapping.tickets[ticketId];
    if (!m || !m.projectId || !m.issueId) return null;
    const issue = await this.client.request("GET", `/workspaces/${this.cfg.workspace}/projects/${m.projectId}/work-items/${m.issueId}/`);
    const key = m.projectKey;
    const st = this.statesByKey[key]?.byId[issue.state];
    const item = {
      ticketId,
      issueId: m.issueId,
      projectKey: key,
      projectId: m.projectId,
      stateId: issue.state,
      stateName: st ? st.name : m.state || "",
      name: issue.name || "",
      labels: issue.labels || [],
    };
    this.ticketCache.set(ticketId, item);
    return item;
  }

  ticket(ticketId) {
    const cached = this.ticketCache.get(ticketId);
    if (cached) return cached;
    const m = this.mapping.tickets[ticketId];
    if (!m) return null;
    return { ticketId, issueId: m.issueId, projectKey: m.projectKey, projectId: m.projectId, stateName: m.state || "", name: "", labels: [] };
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
    const st = this.statesByKey[t.projectKey]?.byName[stateName];
    if (!st) {
      throw new Error(
        `Plane: state "${stateName}" не найден в проекте ${t.projectKey} (есть: ${Object.keys(this.statesByKey[t.projectKey]?.byName || {}).join(", ")})`,
      );
    }
    await this.client.updateIssue(t.projectId, t.issueId, { state: st.id });
    this.mapping.tickets[ticketId] = {
      issueId: t.issueId,
      projectKey: t.projectKey,
      projectId: t.projectId,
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
