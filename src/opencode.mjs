import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export function loadServiceAuth() {
  try {
    const file = join(homedir(), ".config", "opencode", "service.json");
    const j = JSON.parse(readFileSync(file, "utf8"));
    if (j.password) return "Basic " + Buffer.from("opencode:" + j.password).toString("base64");
  } catch {
    /* без сервиса работаем без заголовка */
  }
  return null;
}

export function discoverServerBase() {
  if (process.env.OPENCODE_SERVER) return process.env.OPENCODE_SERVER.replace(/\/$/, "");
  const args = ["service", "status"];
  const out =
    process.platform === "win32"
      ? execFileSync("cmd", ["/c", "opencode", ...args], { encoding: "utf8", timeout: 15000 })
      : execFileSync("opencode", args, { encoding: "utf8", timeout: 15000 });
  const m = /https?:\/\/[^\s]+/.exec(out);
  if (!m) throw new Error(`не найден URL сервера OpenCode в выводе: ${out.slice(0, 120)}`);
  return m[0].replace(/\/$/, "");
}

export class OpenCodeError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

export class OpenCodeClient {
  constructor({ base = discoverServerBase(), auth = process.env.OPENCODE_AUTH || loadServiceAuth(), fetchImpl = fetch } = {}) {
    this.base = base;
    this.auth = auth;
    this.fetchImpl = fetchImpl;
  }

  async request(method, path, body) {
    const headers = {};
    if (this.auth) headers.authorization = this.auth;
    if (body !== undefined) headers["content-type"] = "application/json";
    const res = await this.fetchImpl(this.base + path, {
      method,
      headers: Object.keys(headers).length ? headers : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    if (!res.ok) throw new OpenCodeError(`${method} ${path} -> HTTP ${res.status}: ${text.slice(0, 300)}`, res.status);
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }

  async listAgents(directory) {
    const q = directory ? "?location%5Bdirectory%5D=" + encodeURIComponent(directory) : "";
    const j = await this.request("GET", "/api/agent" + q);
    return j?.data || [];
  }

  async getSession(sessionID) {
    try {
      const j = await this.request("GET", `/api/session/${sessionID}`);
      return j?.data ?? j;
    } catch (e) {
      if (e.status === 404) return null;
      throw e;
    }
  }

  async createSession(input) {
    const j = await this.request("POST", "/api/session", input);
    return j?.data ?? j;
  }

  async prompt(sessionID, text, files = null) {
    const body = { text };
    if (Array.isArray(files) && files.length) body.files = files;
    const j = await this.request("POST", `/api/session/${sessionID}/prompt`, body);
    return j?.data ?? j;
  }

  async putInstruction(sessionID, key, value) {
    return this.request("PUT", `/api/experimental/session/${sessionID}/instructions/entries/${encodeURIComponent(key)}`, { value });
  }

  async waitSession(sessionID) {
    return this.request("POST", `/api/experimental/session/${sessionID}/wait`, {});
  }

  async messages(sessionID) {
    const j = await this.request("GET", `/api/session/${sessionID}/message?order=desc&limit=10`);
    return j?.data || [];
  }

  async activeSessions() {
    const j = await this.request("GET", "/api/session/active");
    return j?.data || {};
  }

  async updateSession(sessionID, patch) {
    const j = await this.request("PATCH", `/api/session/${sessionID}`, patch);
    return j?.data ?? j;
  }
}

export function loadGlobalDenyRules(opencodeConfig) {
  return (opencodeConfig.permissions || []).filter((r) => r.effect === "deny");
}
