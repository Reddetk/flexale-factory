import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseFrontMatter, phaseForState, setFrontMatterField } from "./dispatch.mjs";

const TICKET_RE = /T-\d{4}/;

export function ingestInbox({ root, workspace, factory, log = () => {} }) {
  const inbox = resolve(root, factory.inboxDir || "inbox");
  if (!existsSync(inbox)) return [];
  const ticketsDir = join(workspace, "team", "tickets");
  mkdirSync(ticketsDir, { recursive: true });
  const moved = [];
  for (const name of readdirSync(inbox)) {
    if (!/^T-\d{4}\.md$/.test(name)) continue;
    const src = join(inbox, name);
    const dst = join(ticketsDir, name);
    if (existsSync(dst)) {
      log(`[ingest] ${name} уже есть в team/tickets — оставляю в inbox`);
      continue;
    }
    let text = readFileSync(src, "utf8");
    const fm = parseFrontMatter(text);
    if (!fm.fields.ticket) {
      log(`[ingest] ${name}: нет YAML-шапки ticket — пропуск`);
      continue;
    }
    if (!fm.fields.dispatch) text = setFrontMatterField(text, "dispatch", "auto");
    writeFileSync(dst, text, "utf8");
    rmSync(src, { force: true });
    moved.push({ file: name, ticket: fm.fields.ticket });
    log(`[ingest] ${name} -> team/tickets/${name}`);
  }
  return moved;
}

export async function tickOnce({ dispatcher, workspace, factory, ingest = true, busy = new Set(), log = () => {} }) {
  if (ingest) ingestInbox({ root: dispatcher.root, workspace, factory, log });
  const ticketsDir = join(workspace, "team", "tickets");
  if (!existsSync(ticketsDir)) return [];
  const triggered = [];
  for (const name of readdirSync(ticketsDir)) {
    if (!/^T-\d{4}\.md$/.test(name)) continue;
    const text = readFileSync(join(ticketsDir, name), "utf8");
    const fm = parseFrontMatter(text).fields;
    if (fm.dispatch !== "auto") continue;
    if (!fm.ticket) continue;
    const ticketId = fm.ticket;
    let slot = null;
    try {
      slot = dispatcher.resolveWorkerSlot(fm);
    } catch {
      /* ошибка выбора слота всплывёт в runPhase */
    }
    const boardMap = slot && dispatcher.boards?.boards?.[slot.board]?.stateToPhase;
    const phase = phaseForState(fm.state, boardMap || factory.stateToPhase || {});
    if (!phase) continue;
    if (slot?.board === "sprint" && !/^S-\d{2,3}$/.test(String(fm.sprint || ""))) {
      log(`[tick] ${ticketId}: позиция ${slot.position} работает в спринт-конвейере — нужен sprint: S-NN`);
      continue;
    }
    if (busy.has(ticketId)) continue;
    const run = dispatcher.readRun(ticketId);
    const st = run.phases?.[phase]?.status;
    if (st === "done" || st === "blocked") continue;
    busy.add(ticketId);
    try {
      log(`[tick] ${ticketId} state="${fm.state}" -> phase=${phase}`);
      await dispatcher.runPhase(ticketId, phase);
      triggered.push({ ticket: ticketId, phase, ok: true });
    } catch (e) {
      log(`[tick] ${ticketId} phase=${phase} FAIL: ${e.message}`);
      triggered.push({ ticket: ticketId, phase, ok: false, error: e.message });
    } finally {
      busy.delete(ticketId);
    }
  }
  return triggered;
}

function collectStrings(node, out = []) {
  if (typeof node === "string") out.push(node);
  else if (Array.isArray(node)) for (const x of node) collectStrings(x, out);
  else if (node && typeof node === "object") for (const v of Object.values(node)) collectStrings(v, out);
  return out;
}

export function planeEventToDispatch(payload, factory, headers = {}) {
  const headerTicket = headers["x-factory-ticket"];
  const headerPhase = headers["x-factory-phase"];
  if (headerTicket && headerPhase) return { ticket: String(headerTicket), phase: String(headerPhase) };
  const strings = collectStrings(payload);
  const ticket = strings.map((s) => TICKET_RE.exec(s)?.[0]).find(Boolean);
  const map = factory.stateToPhase || {};
  let phase = null;
  const lowerKeys = Object.keys(map).map((k) => [k.toLowerCase(), map[k]]);
  for (const s of strings) {
    if (["plan", "execute", "accept", "close"].includes(s)) {
      phase = s;
      break;
    }
    const hit = lowerKeys.find(([k]) => k === s.trim().toLowerCase());
    if (hit) {
      phase = hit[1];
      break;
    }
  }
  if (!ticket || !phase) return null;
  return { ticket, phase };
}

export function verifyPlaneSignature(rawBody, headerSig, secret) {
  if (!secret) return true;
  if (!headerSig) return false;
  const expected = createHmac("sha256", secret).update(rawBody).digest("hex");
  const got = String(headerSig).replace(/^sha256=/, "");
  return expected.length === got.length && createHmac("sha256", secret).update(rawBody).digest("hex") === got;
}

function readBody(req) {
  return new Promise((resolveBody, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolveBody(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

export function startServer({ dispatcher, factory, workspace, port = 4310, host = "127.0.0.1", intervalMs = 2000, log = () => {} }) {
  const busy = new Set();
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
    const send = (code, obj) => {
      res.writeHead(code, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(obj));
    };
    try {
      if (req.method === "GET" && url.pathname === "/health") {
        return send(200, { ok: true, service: "flexale-factory", busy: [...busy] });
      }
      if (req.method === "POST" && url.pathname === "/dispatch") {
        const body = JSON.parse((await readBody(req)) || "{}");
        if (!body.ticket || !body.phase) return send(400, { error: "нужны ticket и phase" });
        busy.add(body.ticket);
        try {
          const r = await dispatcher.runPhase(body.ticket, body.phase);
          return send(200, r);
        } finally {
          busy.delete(body.ticket);
        }
      }
      if (req.method === "POST" && url.pathname === (factory.planeWebhookPath || "/hooks/plane")) {
        const raw = await readBody(req);
        const secret = factory.planeWebhookSecret || process.env.PLANE_WEBHOOK_SECRET || "";
        if (secret && !verifyPlaneSignature(raw, req.headers["x-plane-signature"], secret)) {
          return send(401, { error: "bad signature" });
        }
        let payload;
        try {
          payload = JSON.parse(raw || "{}");
        } catch {
          return send(400, { error: "bad json" });
        }
        const ev = planeEventToDispatch(payload, factory, req.headers);
        if (!ev) return send(422, { error: "не найден ticket/phase в событии доски" });
        send(202, { accepted: true, ...ev });
        if (!busy.has(ev.ticket)) {
          busy.add(ev.ticket);
          dispatcher
            .runPhase(ev.ticket, ev.phase)
            .then((r) => log(`[webhook] ${ev.ticket} ${ev.phase}: done`))
            .catch((e) => log(`[webhook] ${ev.ticket} ${ev.phase}: FAIL ${e.message}`))
            .finally(() => busy.delete(ev.ticket));
        }
        return;
      }
      send(404, { error: "not found" });
    } catch (e) {
      send(500, { error: e.message });
    }
  });
  const timer = setInterval(() => {
    tickOnce({ dispatcher, workspace, factory, busy, log }).catch((e) => log(`[tick] error: ${e.message}`));
  }, intervalMs);
  timer.unref?.();
  server.listen(port, host);
  server.on("close", () => clearInterval(timer));
  return server;
}
