export class PlaneError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

export class PlaneClient {
  constructor({ baseUrl, apiKey, workspace, fetchImpl = fetch }) {
    this.baseUrl = String(baseUrl || "").replace(/\/$/, "");
    this.apiKey = apiKey;
    this.workspace = workspace;
    this.fetchImpl = fetchImpl;
  }

  async request(method, path, body, { raw = false } = {}) {
    const headers = { "X-API-Key": this.apiKey };
    if (body !== undefined) headers["content-type"] = "application/json";
    const res = await this.fetchImpl(`${this.baseUrl}/api/v1${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }
    }
    if (!res.ok) {
      throw new PlaneError(`${method} ${path} -> HTTP ${res.status}: ${typeof data === "string" ? data : JSON.stringify(data)}`, res.status);
    }
    return raw ? data : data;
  }

  async listProjects() {
    const r = await this.request("GET", `/workspaces/${this.workspace}/projects/`);
    return r?.results || r || [];
  }

  async createProject({ name, identifier, description }) {
    return this.request("POST", `/workspaces/${this.workspace}/projects/`, { name, identifier, description });
  }

  async listStates(projectId) {
    const r = await this.request("GET", `/workspaces/${this.workspace}/projects/${projectId}/states/`);
    return r?.results || r || [];
  }

  async createState(projectId, body) {
    return this.request("POST", `/workspaces/${this.workspace}/projects/${projectId}/states/`, body);
  }

  async updateState(projectId, stateId, patch) {
    return this.request("PATCH", `/workspaces/${this.workspace}/projects/${projectId}/states/${stateId}/`, patch);
  }

  async deleteState(projectId, stateId) {
    return this.request("DELETE", `/workspaces/${this.workspace}/projects/${projectId}/states/${stateId}/`);
  }

  async listLabels(projectId) {
    const r = await this.request("GET", `/workspaces/${this.workspace}/projects/${projectId}/labels/`);
    return r?.results || r || [];
  }

  async createLabel(projectId, body) {
    return this.request("POST", `/workspaces/${this.workspace}/projects/${projectId}/labels/`, body);
  }

  async listIssues(projectId) {
    const r = await this.request("GET", `/workspaces/${this.workspace}/projects/${projectId}/work-items/`);
    return r?.results || r || [];
  }

  async listAllIssues(projectId) {
    const out = [];
    let cursor = "";
    for (let guard = 0; guard < 100; guard++) {
      const q = cursor ? `?per_page=100&cursor=${encodeURIComponent(cursor)}` : "?per_page=100";
      const r = await this.request("GET", `/workspaces/${this.workspace}/projects/${projectId}/work-items/${q}`);
      out.push(...(r?.results || []));
      cursor = r?.next_cursor || "";
      if (!cursor) break;
    }
    return out;
  }

  async createIssue(projectId, body) {
    return this.request("POST", `/workspaces/${this.workspace}/projects/${projectId}/work-items/`, body);
  }

  async updateIssue(projectId, issueId, patch) {
    return this.request("PATCH", `/workspaces/${this.workspace}/projects/${projectId}/work-items/${issueId}/`, patch);
  }
}

export function planeConfigFromFactory(factory, env = process.env) {
  const p = factory.plane || {};
  return {
    baseUrl: env.PLANE_BASE_URL || p.baseUrl || "http://localhost:8088",
    workspace: env.PLANE_WORKSPACE || p.workspace || "flexale",
    apiKey: env[p.apiKeyEnv || "PLANE_API_KEY"] || env.PLANE_API_KEY || "",
    webhookSecret: env[p.webhookSecretEnv || "PLANE_WEBHOOK_SECRET"] || env.PLANE_WEBHOOK_SECRET || "",
    project: p.project || {},
    labels: p.labels || {},
  };
}
