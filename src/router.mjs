import { createServer, request as httpRequest } from "node:http";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { startServer } from "./runner.mjs";

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function forward(port, req, raw) {
  return new Promise((resolve, reject) => {
    const headers = { ...req.headers, host: `127.0.0.1:${port}`, "content-length": String(raw.length) };
    const r = httpRequest(
      {
        host: "127.0.0.1",
        port,
        method: req.method,
        path: req.url,
        headers,
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode || 502, headers: res.headers, body: Buffer.concat(chunks) }));
      },
    );
    r.on("error", reject);
    if (raw.length) r.write(raw);
    r.end();
  });
}

function collectProjectIds(node, out = new Set(), depth = 0) {
  if (!node || typeof node !== "object" || depth > 6) return out;
  if (Array.isArray(node)) {
    for (const x of node) collectProjectIds(x, out, depth + 1);
    return out;
  }
  for (const [k, v] of Object.entries(node)) {
    if (typeof v === "string" && /^project(_?id)?$/i.test(k) && v) out.add(v);
    else if (v && typeof v === "object") collectProjectIds(v, out, depth + 1);
  }
  return out;
}

function chooseByPlane(contexts, raw, fallback) {
  try {
    const payload = JSON.parse(raw.toString("utf8") || "{}");
    const ids = collectProjectIds(payload);
    return contexts.find((c) => c.planeProjectId && ids.has(c.planeProjectId)) || fallback;
  } catch {
    return fallback;
  }
}

function chooseByTicket(contexts, raw, fallback) {
  const m = /(T-\d{4})/.exec(raw.toString("utf8"));
  if (!m) return fallback;
  return contexts.find((c) => existsSync(join(c.workspace, "team", "tickets", `${m[1]}.md`))) || fallback;
}

export async function startProjectRouter({ contexts, factory, port = 4310, host = "127.0.0.1", intervalMs = 2000, log = () => {} }) {
  if (!Array.isArray(contexts) || !contexts.length) throw new Error("router: нет контекстов проектов");
  const defaultContext = contexts.find((c) => c.isDefault) || contexts[0];
  const routes = [];
  for (const ctx of contexts) {
    const internal = startServer({
      dispatcher: ctx.dispatcher,
      factory: ctx.factory || factory,
      workspace: ctx.workspace,
      port: 0,
      host: "127.0.0.1",
      intervalMs,
      log: (m) => log(`[${ctx.key}] ${m}`),
    });
    await new Promise((resolve, reject) => {
      internal.once("listening", resolve);
      internal.once("error", reject);
    });
    const internalPort = internal.address().port;
    routes.push({ ...ctx, internal, internalPort });
    log(`[serve] проект ${ctx.key}: workspace=${ctx.workspace} state=${ctx.dispatcher.stateDir} internal=127.0.0.1:${internalPort}`);
  }
  const defaultRoute = routes.find((c) => c.isDefault) || routes[0];
  const planePath = factory?.planeWebhookPath || "/hooks/plane";
  const gitlabPath = factory?.gitlabWebhookPath || "/hooks/gitlab";
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
      if (req.method === "GET" && url.pathname === "/health") {
        res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        return res.end(JSON.stringify({ ok: true, service: "flexale-factory", busy: [], projects: routes.map((r) => r.key) }));
      }
      const raw = await readBody(req);
      let route = defaultRoute;
      if (req.method === "POST" && url.pathname === planePath) {
        route = chooseByPlane(routes, raw, defaultRoute);
      } else if (req.method === "POST" && url.pathname === gitlabPath) {
        route = chooseByTicket(routes, raw, defaultRoute);
      } else if (req.method === "POST" && url.pathname === "/dispatch") {
        let body = null;
        try {
          body = JSON.parse(raw.toString("utf8") || "{}");
        } catch {
          /* пусть внутренний сервер вернёт 400 */
        }
        if (body?.project) route = routes.find((r) => r.key === String(body.project).toUpperCase()) || defaultRoute;
        else route = chooseByTicket(routes, raw, defaultRoute);
      }
      const out = await forward(route.internalPort, req, raw);
      res.writeHead(out.status, out.headers);
      res.end(out.body);
    } catch (e) {
      if (!res.headersSent) res.writeHead(500, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: e.message }));
    }
  });
  server.on("close", () => {
    for (const r of routes) {
      try {
        r.internal.close();
      } catch {
        /* ignore */
      }
    }
  });
  server.listen(port, host);
  return server;
}
