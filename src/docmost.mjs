export class DocmostError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

export class DocmostClient {
  constructor({ baseUrl, email, password, fetchImpl = fetch }) {
    this.baseUrl = String(baseUrl || "http://localhost:3000").replace(/\/$/, "");
    this.email = email;
    this.password = password;
    this.fetchImpl = fetchImpl;
    this.cookie = "";
    this.bearer = "";
  }

  async login() {
    const res = await this.fetchImpl(`${this.baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: this.email, password: this.password }),
    });
    const text = await res.text();
    if (!res.ok) throw new DocmostError(`Docmost login HTTP ${res.status}: ${text.slice(0, 200)}`, res.status);
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* ignore */
    }
    const tokens = json?.data?.tokens;
    if (tokens?.accessToken) this.bearer = tokens.accessToken;
    const cookies = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
    const list = cookies.length ? cookies : [res.headers.get("set-cookie") || ""];
    const parts = list.map((c) => c.split(";")[0]).filter(Boolean);
    if (parts.length) this.cookie = parts.join("; ");
    if (!this.cookie && !this.bearer) throw new DocmostError("Docmost login: нет authToken/accessToken в ответе");
    return this;
  }

  async request(path, body = {}, { raw = false, form = null } = {}) {
    const headers = {};
    if (this.cookie) headers.cookie = this.cookie;
    if (this.bearer) headers.authorization = `Bearer ${this.bearer}`;
    let payload;
    if (form) payload = form;
    else {
      headers["content-type"] = "application/json";
      payload = JSON.stringify(body);
    }
    const res = await this.fetchImpl(`${this.baseUrl}/api${path}`, { method: "POST", headers, body: payload });
    const text = await res.text();
    if (!res.ok) throw new DocmostError(`POST /api${path} -> HTTP ${res.status}: ${text.slice(0, 240)}`, res.status);
    if (raw) return text;
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      return text;
    }
    return json?.data !== undefined ? json.data : json;
  }

  async listSpaces() {
    const r = await this.request("/spaces", {});
    return r?.items || r || [];
  }

  async createSpace({ name, slug, description = "" }) {
    const cleanSlug = slug.replace(/[^a-zA-Z0-9]/g, "");
    if (!cleanSlug) throw new Error("slug для Docmost: только буквы и цифры");
    return this.request("/spaces/create", { name, slug: cleanSlug, description });
  }

  async importPage(spaceId, markdown, filename = "page.md") {
    const fd = new FormData();
    fd.append("spaceId", spaceId);
    fd.append("file", new Blob([markdown], { type: "text/markdown" }), filename);
    return this.request("/pages/import", null, { form: fd });
  }

  async searchPage(spaceId, query) {
    return this.request("/search", { query, spaceId });
  }
}

export function docmostConfigFromEnv(env = process.env) {
  return {
    baseUrl: env.DOCMOST_BASE_URL || "http://localhost:3000",
    email: env.DOCMOST_EMAIL || "",
    password: env.DOCMOST_PASSWORD || "",
  };
}
