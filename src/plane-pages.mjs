// Фасад над внутренним API Plane Pages (self-hosted): логин по email/паролю + CSRF,
// cookie-сессия, CRUD страниц проекта. Публичный API-key в v1.5.3 страницы не покрывает.
export class PlanePagesError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

export class PlanePagesClient {
  constructor({ baseUrl, workspace, email, password, fetchImpl = fetch }) {
    this.baseUrl = String(baseUrl || "http://localhost:8088").replace(/\/$/, "");
    this.workspace = workspace;
    this.email = email;
    this.password = password;
    this.fetchImpl = fetchImpl;
    this.cookies = new Map();
  }

  cookieHeader() {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
  }

  absorbCookies(res) {
    const list =
      typeof res.headers.getSetCookie === "function"
        ? res.headers.getSetCookie()
        : [res.headers.get("set-cookie") || ""];
    for (const raw of list) {
      if (!raw) continue;
      const [kv] = raw.split(";");
      const i = kv.indexOf("=");
      if (i > 0) this.cookies.set(kv.slice(0, i).trim(), kv.slice(i + 1));
    }
  }

  async login() {
    const base = this.baseUrl;
    const csrfRes = await this.fetchImpl(`${base}/auth/get-csrf-token/`);
    this.absorbCookies(csrfRes);
    const csrfText = await csrfRes.text();
    if (!csrfRes.ok) throw new PlanePagesError(`Plane CSRF HTTP ${csrfRes.status}: ${csrfText.slice(0, 200)}`, csrfRes.status);
    let csrf = "";
    try {
      csrf = JSON.parse(csrfText).csrf_token || "";
    } catch {
      /* ниже общая ошибка */
    }
    if (!csrf) throw new PlanePagesError("Plane login: нет csrf_token в ответе", csrfRes.status);
    const body = new URLSearchParams({ email: this.email, password: this.password, csrfmiddlewaretoken: csrf });
    const res = await this.fetchImpl(`${base}/auth/sign-in/`, {
      method: "POST",
      redirect: "manual",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "x-csrftoken": csrf,
        cookie: this.cookieHeader(),
        referer: `${base}/`,
      },
      body,
    });
    this.absorbCookies(res);
    await res.text();
    if (!res.ok && res.status !== 302) throw new PlanePagesError(`Plane login HTTP ${res.status}`, res.status);
    if (!this.cookies.has("session-id")) throw new PlanePagesError(`Plane login не дал session-id (HTTP ${res.status})`, res.status);
    return this;
  }

  async request(method, path, body) {
    const headers = { cookie: this.cookieHeader(), referer: `${this.baseUrl}/` };
    const csrf = this.cookies.get("csrftoken");
    if (csrf) headers["x-csrftoken"] = csrf;
    let payload;
    if (body !== undefined) {
      headers["content-type"] = "application/json";
      payload = JSON.stringify(body);
    }
    const res = await this.fetchImpl(`${this.baseUrl}/api${path}`, { method, headers, body: payload });
    this.absorbCookies(res);
    const text = await res.text();
    if (!res.ok) throw new PlanePagesError(`${method} /api${path} -> HTTP ${res.status}: ${text.slice(0, 240)}`, res.status);
    return text ? JSON.parse(text) : null;
  }

  pagesPath(projectId) {
    return `/workspaces/${this.workspace}/projects/${projectId}/pages/`;
  }

  async listPages(projectId) {
    const r = await this.request("GET", this.pagesPath(projectId));
    return Array.isArray(r) ? r : r?.results || [];
  }

  async getPage(projectId, pageId) {
    return this.request("GET", `${this.pagesPath(projectId)}${pageId}/`);
  }

  async createPage(projectId, { name, descriptionHtml = "<p></p>", parent = null, access = 0 }) {
    const body = { name, description_html: descriptionHtml, access };
    if (parent) body.parent = parent;
    return this.request("POST", this.pagesPath(projectId), body);
  }

  async updatePage(projectId, pageId, { name, descriptionHtml }) {
    const body = {};
    if (name !== undefined) body.name = name;
    if (descriptionHtml !== undefined) body.description_html = descriptionHtml;
    return this.request("PATCH", `${this.pagesPath(projectId)}${pageId}/`, body);
  }

  async archivePage(projectId, pageId) {
    return this.request("POST", `${this.pagesPath(projectId)}${pageId}/archive/`, {});
  }

  async deletePage(projectId, pageId) {
    return this.request("DELETE", `${this.pagesPath(projectId)}${pageId}/`);
  }

  async ensurePage(projectId, { name, descriptionHtml = "<p></p>" }) {
    const pages = await this.listPages(projectId);
    const existing = pages.find((p) => p.name === name && !p.archived_at);
    if (existing) {
      let full = existing;
      if (descriptionHtml !== undefined && existing.description_html === undefined) {
        full = await this.getPage(projectId, existing.id);
      }
      if (descriptionHtml !== undefined && full.description_html !== descriptionHtml) {
        const page = await this.updatePage(projectId, existing.id, { descriptionHtml });
        return { page, created: false };
      }
      return { page: full, created: false };
    }
    const page = await this.createPage(projectId, { name, descriptionHtml });
    return { page, created: true };
  }
}

export function planePagesConfigFromEnv(env = process.env) {
  return {
    baseUrl: env.PLANE_BASE_URL || "http://localhost:8088",
    workspace: env.PLANE_WORKSPACE || "flexale",
    email: env.PLANE_ADMIN_EMAIL || "",
    password: env.PLANE_ADMIN_PASSWORD || "",
  };
}
