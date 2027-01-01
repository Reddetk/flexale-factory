import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseFrontMatter, phaseForState, setFrontMatterField } from "./dispatch.mjs";
import { teachCheck, readWorkplaceState } from "./hire.mjs";
import { verifyGitlabToken, parseGitlabMrEvent, mrEventTransition, colleagueSlots, reviewPrompt } from "./gitlab.mjs";
import { pollGitlab } from "./gitlab-poll.mjs";
import { pbrTick } from "./pbr.mjs";
import { runCeremoniesTick } from "./ceremonies-auto.mjs";
import { ensureStaff } from "./staff-auto.mjs";
import { visionTick } from "./vision.mjs";
import { estimationTick } from "./estimation.mjs";

// Авто-завершение Teach: как только слот написал SKILL.md >= minBytes, слот становится active (без ручного --apply).
export function autoFinishTeach({ dispatcher, factory, apply = true, log = () => {} }) {
  const finished = [];
  const stateBase = dispatcher.stateDir || resolve(dispatcher.root, factory.stateDir || "state");
  for (const slot of dispatcher.slots || []) {
    const st = readWorkplaceState(stateBase, slot.id);
    if (!st || st.status !== "teach") continue;
    const r = teachCheck({
      slot,
      workspace: dispatcher.workspace,
      root: dispatcher.root,
      config: factory,
      apply,
      minBytes: factory.teach?.minSkillBytes ?? 200,
      stateDir: stateBase,
    });
    if (r.ok && apply) {
      finished.push(slot.id);
      if (/-> active/.test(r.reason)) log(`[teach] ${slot.id}: ${r.reason}`);
    }
  }
  return finished;
}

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

export async function tickOnce({ dispatcher, workspace, factory, ingest = true, busy = new Set(), log = () => {}, eventItem = null, scanPlane = true }) {
  autoFinishTeach({ dispatcher, factory, log });
  if (ingest && !eventItem) ingestInbox({ root: dispatcher.root, workspace, factory, log });
  const ticketsDir = join(workspace, "team", "tickets");
  if (!existsSync(ticketsDir)) return [];
  const triggered = [];

  const runTicket = async (ticketId, phase, stateLabel) => {
    if (busy.has(ticketId)) return;
    const run = dispatcher.readRun(ticketId);
    if (phase === "close" && !Object.keys(run.phases || {}).length) return;
    const st = run.phases?.[phase]?.status;
    if (st === "done") return;
    busy.add(ticketId);
    try {
      log(`[tick] ${ticketId} state="${stateLabel}" -> phase=${phase}${dispatcher.planeBoard ? " (Plane)" : ""}`);
      await dispatcher.runPhase(ticketId, phase);
      triggered.push({ ticket: ticketId, phase, ok: true });
    } catch (e) {
      log(`[tick] ${ticketId} phase=${phase} FAIL: ${e.message}`);
      triggered.push({ ticket: ticketId, phase, ok: false, error: e.message });
    } finally {
      busy.delete(ticketId);
    }
  };

  const processTicket = async (ticketId, fm, stateValue, boardKey = null) => {
    let slot = null;
    try {
      slot = dispatcher.resolveWorkerSlot(fm);
    } catch {
      /* ошибка выбора слота всплывёт в runPhase */
    }
    const board = boardKey || slot?.board || null;
    const boardMap = board && dispatcher.boards?.boards?.[board]?.stateToPhase;
    const phase = phaseForState(stateValue, boardMap || factory.stateToPhase || {});
    if (!phase) return;
    if (board === "sprint" && !dispatcher.planeBoard && !/^S-\d{2,3}$/.test(String(fm.sprint || ""))) {
      log(`[tick] ${ticketId}: позиция ${slot.position} работает в спринт-конвейере — нужен sprint: S-NN`);
      return;
    }
    await runTicket(ticketId, phase, stateValue);
  };

  // Плановый режим: состояние тикета читается из Plane (источник истины — доска Plane).
  // Основной триггер — webhook issue (eventItem); polling раз в N секунд — fallback.
  // Срабатывание на смену состояния (edge-trigger); dispatch: manual — opt-out.
  if (dispatcher.planeBoard) {
    const seenDir = dispatcher.stateDir || join(dispatcher.root, "state");
    const seenPath = join(seenDir, "runner-seen.json");
    const serialized = existsSync(seenPath) ? readFileSync(seenPath, "utf8") : "";
    let seen = {};
    try {
      seen = serialized ? JSON.parse(serialized) : {};
    } catch {
      seen = {};
    }
    const persistSeen = () => {
      mkdirSync(seenDir, { recursive: true });
      writeFileSync(seenPath, JSON.stringify(seen, null, 2) + "\n", "utf8");
    };
    if (!serialized) {
      // Базовое состояние берём из mapping/локального зеркала — без тяжёлого обхода всех issues.
      for (const [ticketId, m] of Object.entries(dispatcher.planeBoard.mapping?.tickets || {})) {
        seen[ticketId] = m.state || "";
      }
      persistSeen();
    }

    if (eventItem) {
      if (busy.has(eventItem.ticketId)) return triggered;
      const tf = join(ticketsDir, `${eventItem.ticketId}.md`);
      if (!existsSync(tf)) return triggered;
      const fm = parseFrontMatter(readFileSync(tf, "utf8")).fields;
      if (fm.dispatch === "manual") return triggered;
      if (seen[eventItem.ticketId] === eventItem.stateName) return triggered;
      seen[eventItem.ticketId] = eventItem.stateName;
      persistSeen();
      const mapped = dispatcher.planeBoard.mapping?.tickets?.[eventItem.ticketId];
      if (mapped && mapped.state !== eventItem.stateName) {
        mapped.state = eventItem.stateName;
        dispatcher.planeBoard.saveMapping?.();
      }
      if (!Object.keys(dispatcher.planeBoard.statesByName || {}).length) await dispatcher.planeBoard.syncLight();
      await processTicket(eventItem.ticketId, fm, eventItem.stateName, eventItem.board);
      return triggered;
    }

    if (!scanPlane) return triggered;
    await dispatcher.planeBoard.syncLight();
    const items = await dispatcher.planeBoard.refreshMapped();
    let seenChanged = false;
    for (const name of readdirSync(ticketsDir)) {
      if (!/^T-\d{4}\.md$/.test(name)) continue;
      const tf = join(ticketsDir, name);
      const fm = parseFrontMatter(readFileSync(tf, "utf8")).fields;
      if (fm.dispatch === "manual") continue;
      const item = items.get(fm.ticket);
      if (!item) continue;
      const prev = seen[item.ticketId];
      if (prev === item.stateName) continue;
      seen[item.ticketId] = item.stateName;
      seenChanged = true;
      await processTicket(item.ticketId, fm, item.stateName, item.board);
    }
    if (seenChanged) persistSeen();
    return triggered;
  }

  // Fallback без Plane (локальный файл тикета как доска)
  for (const name of readdirSync(ticketsDir)) {
    if (!/^T-\d{4}\.md$/.test(name)) continue;
    const text = readFileSync(join(ticketsDir, name), "utf8");
    const fm = parseFrontMatter(text).fields;
    if (fm.dispatch !== "auto") continue;
    if (!fm.ticket) continue;
    await processTicket(fm.ticket, fm, fm.state, null);
  }
  return triggered;
}

function nextTicketId(workspace, planeBoard) {
  const dir = join(workspace, "team", "tickets");
  const used = new Set(Object.keys(planeBoard.mapping?.tickets || {}));
  if (existsSync(dir)) {
    for (const f of readdirSync(dir)) {
      const m = /^(T-\d{4})\.md$/.exec(f);
      if (m) used.add(m[1]);
    }
  }
  let max = 0;
  for (const id of used) max = Math.max(max, Number(id.slice(2)));
  const next = max + 1;
  if (next > 9999) throw new Error("закончились id T-NNNN");
  return `T-${String(next).padStart(4, "0")}`;
}

export function materializePlaneTicket({ workspace, planeBoard, issue }) {
  const names = (issue.labels || []).map((l) => (typeof l === "string" ? l : l?.name || "")).filter(Boolean);
  const board = names.includes("board:kanban") ? "kanban" : "sprint";
  const type = names.find((n) => n.startsWith("type:"))?.slice(5) || "task";
  const priority = names.find((n) => n.startsWith("priority:"))?.slice(9) || "P2";
  const stateLabel = names.find((n) => n.startsWith("state:"))?.slice(6) || "";
  const stateName = issue.state?.name || stateLabel || "To Do";
  const areaLabel = names.find((n) => n.startsWith("area:"))?.slice(5) || "";
  const dir = join(workspace, "team", "tickets");
  mkdirSync(dir, { recursive: true });
  let ticketId = /T-\d{4}/.exec(String(issue.name || ""))?.[0] || null;
  const isFree = (id) => id && !existsSync(join(dir, `${id}.md`)) && !planeBoard.mapping.tickets?.[id];
  if (ticketId && existsSync(join(dir, `${ticketId}.md`)) && !planeBoard.mapping.tickets?.[ticketId]) {
    // локальный тикет уже есть (например, импорт/bootstrap ещё не записал mapping) — не плодим дубль
    planeBoard.mapping.tickets[ticketId] = { issueId: issue.id, projectId: issue.project, board, state: stateName };
    planeBoard.saveMapping();
    return { ticketId, issueId: issue.id, projectId: issue.project, board, state: stateName };
  }
  if (!isFree(ticketId)) ticketId = nextTicketId(workspace, planeBoard);
  const title = String(issue.name || ticketId).replace(/T-\d{4}\s*/, "").trim() || "Plane work item";
  const raw = String(issue.description_html || issue.description_stripped || issue.description || "")
    .replace(/<\s*br\s*\/?>/gi, "\n")
    .replace(/<\/(p|li|div|h\d)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s+/g, "\n")
    .trim();
  const meta = {};
  for (const line of raw.split(/\r?\n/)) {
    const m = /^([a-z_]+):\s*(.+)$/i.exec(line.trim());
    if (m && meta[m[1].toLowerCase()] === undefined) meta[m[1].toLowerCase()] = m[2].trim();
  }
  const owner = meta.owner || (board === "kanban" ? "product-manager" : "backend-dev");
  const area = meta.area || areaLabel || (board === "kanban" ? "product-manager-product-owner" : "backend-dev-auth");
  const doneWhen = meta.done_when || "gate done: evidence, reviewed_by != author, verifier pass (DoD)";
  const sprint = meta.sprint || "";
  const mrFiles = meta.mr_files || "";
  const formalVerify = meta.formal_verify || "";
  const formalModel = meta.formal_model || "";
  const text = [
    "---",
    `ticket: ${ticketId}`,
    `type: ${meta.type || type}`,
    `title: "${title.replace(/"/g, '\\"')}"`,
    `state: ${stateName}`,
    "producer: orchestrator",
    `consumer: ${owner}`,
    `owner: ${owner}`,
    `area: ${area}`,
    "dispatch: auto",
    ...(sprint ? [`sprint: ${sprint}`] : []),
    ...(mrFiles ? [`mr_files: "${mrFiles.replace(/"/g, '\\"')}"`] : []),
    ...(formalVerify ? [`formal_verify: ${formalVerify.replace(/"/g, '\\"')}`] : []),
    ...(formalModel ? [`formal_model: "${formalModel.replace(/"/g, '\\"')}"`] : []),
    `priority: ${priority}`,
    `created: ${new Date().toISOString().slice(0, 10)}`,
    `done_when: "${doneWhen.replace(/"/g, '\\"')}"`,
    `visibility: [orchestrator, ${owner}, qa, auditor]`,
    "---",
    "",
    "## Что",
    "",
    raw || title,
    "",
    "## Done when",
    "",
    `\`${doneWhen}\``,
    "",
  ].join("\n");
  writeFileSync(join(dir, `${ticketId}.md`), text, "utf8");
  planeBoard.mapping.tickets[ticketId] = { issueId: issue.id, projectId: issue.project, board, state: stateName };
  planeBoard.saveMapping();
  return { ticketId, issueId: issue.id, projectId: issue.project, board, state: stateName };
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
    if (["plan", "execute", "prove", "accept", "close"].includes(s)) {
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

async function notifyPeerReviewers({ dispatcher, evt, log }) {
  try {
    const tf = join(dispatcher.workspace, "team", "tickets", `${evt.ticket}.md`);
    if (!existsSync(tf)) return;
    const fm = parseFrontMatter(readFileSync(tf, "utf8")).fields;
    const slot = dispatcher.resolveWorkerSlot(fm);
    const reviewCfg = dispatcher.factory.review || { mode: "advisory", maxReviewers: 1 };
    if (reviewCfg.mode === "off") {
      log(`[gitlab] ${evt.ticket}: ревью отключено (review.mode=off)`);
      return;
    }
    const maxReviewers = Math.max(1, Number(reviewCfg.maxReviewers || 1));
    const colleagues = colleagueSlots(dispatcher.slots, slot.id);
    const sent = [];
    for (const col of colleagues) {
      if (sent.length >= maxReviewers) break;
      try {
        const st = dispatcher.requireActiveSlot(col.id);
        await dispatcher.client.prompt(st.sessionID, reviewPrompt(evt, col, reviewCfg.mode || "advisory"));
        sent.push(col.id);
      } catch (e) {
        log(`[gitlab] ${evt.ticket}: коллега ${col.id} не может ревьюить (${e.message})`);
      }
    }
    log(`[gitlab] ${evt.ticket}: ${reviewCfg.mode || "advisory"}-ревью (≤${maxReviewers}): ${sent.join(", ") || "нет активных коллег"}`);
  } catch (e) {
    log(`[gitlab] ${evt.ticket}: ошибка рассылки ревью: ${e.message}`);
  }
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

export function createSerialLock() {
  let chain = Promise.resolve();
  return {
    run(fn) {
      const p = chain.then(fn, fn);
      chain = p.catch(() => {});
      return p;
    },
  };
}

// Очередь webhook-событий: событие, пришедшее пока тикет busy (например, Done во время accept),
// не теряется, а откладывается и выполняется сразу после освобождения busy.
export function createEventQueue({ isBusy, onEvent, log = () => {} }) {
  const pending = new Map();
  const drain = () => {
    for (const [ticket, event] of [...pending]) {
      if (isBusy(ticket)) continue;
      pending.delete(ticket);
      const r = onEvent(event);
      if (r && typeof r.finally === "function") r.finally(drain);
    }
  };
  return {
    put(event) {
      if (isBusy(event.ticketId)) {
        pending.set(event.ticketId, event);
        log(`[queue] ${event.ticketId}: state="${event.stateName}" отложен (busy)`);
        return false;
      }
      const r = onEvent(event);
      if (r && typeof r.finally === "function") r.finally(drain);
      return true;
    },
    drain,
    pendingCount: () => pending.size,
  };
}

export function startServer({ dispatcher, factory, workspace, port = 4310, host = "127.0.0.1", intervalMs = 2000, log = () => {} }) {
  const busy = new Set();
  let scanning = false;
  const enqueueTick = (opts = {}) => {
    const fullScan = !opts.eventItem && opts.scanPlane !== false;
    if (fullScan) {
      if (scanning) return null;
      scanning = true;
    }
    const p = tickOnce({ dispatcher, workspace, factory, busy, log, ...opts })
      .catch((e) => log(`[tick] error: ${e.message}`))
      .finally(() => {
        if (fullScan) scanning = false;
      });
    return p;
  };
  const eventQueue = createEventQueue({
    isBusy: (ticket) => busy.has(ticket),
    onEvent: (ev) => enqueueTick({ eventItem: ev, scanPlane: false }),
    log,
  });
  const materializeLock = createSerialLock();
  const staffPollMs = Number(factory.staffPollMs || 300000);
  let lastStaffEnsure = 0;
  let staffEnsuring = false;
  const runStaffEnsure = async (reason) => {
    if (factory.staffAuto === false || staffEnsuring || !dispatcher.client) return;
    staffEnsuring = true;
    lastStaffEnsure = Date.now();
    try {
      const r = await ensureStaff({
        root: dispatcher.root,
        workspace,
        factory,
        slots: dispatcher.slots,
        client: dispatcher.client,
        stateDir: dispatcher.stateDir || null,
        projectKey: dispatcher.projectKey || null,
        log,
      });
      if (r.hired || r.recreated || r.activated || r.failed || reason === "startup") {
        log(`[staff-auto] (${reason}) active=${r.active}/${r.total}, нанято=${r.hired}, пересоздано=${r.recreated}, активировано=${r.activated}, ошибок=${r.failed}`);
      }
    } catch (e) {
      log(`[staff-auto] error: ${e.message}`);
    } finally {
      staffEnsuring = false;
    }
  };
  if (factory.staffAuto !== false) void runStaffEnsure("startup");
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
          eventQueue.drain();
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
        if (dispatcher.planeBoard) {
          let eventItem = null;
          const issue = payload?.event === "issue" ? payload.data : null;
          if (issue?.id) {
            let m = dispatcher.planeBoard.findByIssueId(issue.id);
            if (!m && issue.project && dispatcher.planeBoard.isWatchedProject(issue.project)) {
              try {
                // Материализация под lock: параллельные webhook-и не должны плодить дубли T-ID/mapping.
                m = await materializeLock.run(async () => {
                  const again = dispatcher.planeBoard.findByIssueId(issue.id);
                  if (again) return again;
                  // В webhook payload описание может быть без HTML-разметки; берём полное issue из Plane API.
                  let full = null;
                  try {
                    full = await dispatcher.planeBoard.getIssue(issue.project, issue.id);
                  } catch {
                    /* fallback на payload */
                  }
                  const forMat = full
                    ? {
                        ...issue,
                        name: full.name || issue.name,
                        description_html: full.description_html || issue.description_html,
                        description_stripped: full.description_stripped || issue.description_stripped,
                        description: full.description || issue.description,
                      }
                    : issue;
                  const created = materializePlaneTicket({ workspace, planeBoard: dispatcher.planeBoard, issue: forMat });
                  log(`[plane] новый тикет из Plane UI: ${created.ticketId} (${forMat.name || issue.id})`);
                  return created;
                });
              } catch (e) {
                log(`[plane] не удалось материализовать issue ${issue.id}: ${e.message}`);
              }
            }
            if (m) {
              const st = dispatcher.planeBoard.statesByProject?.[m.projectId]?.byName?.[issue.state?.name];
              eventItem = {
                ticketId: m.ticketId,
                issueId: m.issueId,
                projectId: m.projectId,
                board: m.board,
                stateName: issue.state?.name || m.state || "",
                stateId: issue.state?.id || st?.id || null,
              };
            }
          }
          send(202, { accepted: true, source: "plane", event: req.headers["x-plane-event"] || "", ticket: eventItem?.ticketId || null, state: eventItem?.stateName || null });
          if (eventItem) eventQueue.put(eventItem);
          return;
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
      if (req.method === "POST" && url.pathname === (factory.gitlabWebhookPath || "/hooks/gitlab")) {
        const raw = await readBody(req);
        const secretEnv = factory.gitlabWebhookSecretEnv || "GITLAB_WEBHOOK_SECRET";
        const secret = factory.gitlabWebhookSecret || process.env[secretEnv] || "";
        if (secret && !verifyGitlabToken(req.headers["x-gitlab-token"], secret)) {
          return send(401, { error: "bad gitlab token" });
        }
        let payload;
        try {
          payload = JSON.parse(raw || "{}");
        } catch {
          return send(400, { error: "bad json" });
        }
        const evt = parseGitlabMrEvent(req.headers, payload);
        if (!evt) return send(422, { error: "не найден Merge Request Hook или T-NNNN в MR" });
        const tr = mrEventTransition(evt);
        if (!tr) return send(202, { accepted: true, ignored: true, reason: `событие ${evt.action}/${evt.state} не меняет state` });
        const tf = join(workspace, "team", "tickets", `${evt.ticket}.md`);
        if (!existsSync(tf)) return send(404, { error: `нет тикета ${evt.ticket}` });
        const current = await dispatcher.currentState(evt.ticket);
        if (!tr.from.includes(current)) {
          return send(200, { accepted: true, ignored: true, reason: `state ${current} не в ${tr.from.join("/")}` });
        }
        await dispatcher.applyState(evt.ticket, tr.to);
        const run = dispatcher.readRun(evt.ticket);
        run.transitions = run.transitions || [];
        run.transitions.push({
          from: current,
          to: tr.to,
          by: "gitlab",
          event: tr.event,
          mr_iid: evt.mrIid,
          url: evt.url,
          at: new Date().toISOString(),
        });
        dispatcher.writeRun(run);
        log(`[gitlab] ${evt.ticket}: MR !${evt.mrIid} ${tr.event}: ${current} -> ${tr.to}`);
        send(200, { accepted: true, ticket: evt.ticket, from: current, to: tr.to, event: tr.event });
        if (tr.event === "open") notifyPeerReviewers({ dispatcher, evt, log }).catch(() => {});
        return;
      }
      send(404, { error: "not found" });
    } catch (e) {
      send(500, { error: e.message });
    }
  });
  const planePollMs = Number(factory.planePollMs || 300000);
  const gitlabPollMs = Number(factory.gitlabPollMs || 15000);
  const pbrPollMs = Number(factory.pbrPollMs || 30000);
  const ceremoniesPollMs = Number(factory.ceremoniesPollMs || 300000);
  const visionPollMs = Number(factory.visionPollMs || 60000);
  const estimationPollMs = Number(factory.estimationPollMs || 120000);
  let lastPlaneScan = Date.now();
  let lastGitlabPoll = 0;
  let lastPbrTick = Date.now();
  let lastCeremoniesTick = Date.now();
  let lastVisionTick = Date.now();
  let lastEstimationTick = Date.now();
  let pollingGitlab = false;
  let pbrBusy = false;
  let ceremoniesBusy = false;
  let visionBusy = false;
  let estimationBusy = false;
  const timer = setInterval(() => {
    eventQueue.drain();
    if (factory.staffAuto !== false && !staffEnsuring && Date.now() - lastStaffEnsure >= staffPollMs) void runStaffEnsure("poll");
    if (dispatcher.planeBoard) {
      if (Date.now() - lastPlaneScan >= planePollMs) {
        lastPlaneScan = Date.now();
        enqueueTick({ scanPlane: true });
      } else {
        enqueueTick({ scanPlane: false, ingest: true });
      }
    } else {
      enqueueTick();
    }
    if (!pollingGitlab && Date.now() - lastGitlabPoll >= gitlabPollMs) {
      lastGitlabPoll = Date.now();
      pollingGitlab = true;
      pollGitlab({ dispatcher, workspace, factory, log })
        .catch((e) => log(`[gitlab-poll] error: ${e.message}`))
        .finally(() => {
          pollingGitlab = false;
        });
    }
    if (factory.pbrAuto !== false && !pbrBusy && Date.now() - lastPbrTick >= pbrPollMs) {
      lastPbrTick = Date.now();
      pbrBusy = true;
      pbrTick({ dispatcher, apply: true, log })
        .catch((e) => log(`[pbr] error: ${e.message}`))
        .finally(() => {
          pbrBusy = false;
        });
    }
    if (factory.ceremoniesAuto !== false && !ceremoniesBusy && Date.now() - lastCeremoniesTick >= ceremoniesPollMs) {
      lastCeremoniesTick = Date.now();
      ceremoniesBusy = true;
      try {
        const stateDir = join(dispatcher.root, factory.stateDir || "state");
        const sprintsCfg = JSON.parse(readFileSync(join(dispatcher.root, "config", "sprints.json"), "utf8").replace(/^\uFEFF/, ""));
        const backlogCfg = JSON.parse(readFileSync(join(dispatcher.root, "config", "backlog.json"), "utf8").replace(/^\uFEFF/, ""));
        runCeremoniesTick({ sprintsCfg, backlogCfg, stateDir, runsDir: join(stateDir, "runs"), apply: true, log });
      } catch (e) {
        log(`[ceremonies] error: ${e.message}`);
      } finally {
        ceremoniesBusy = false;
      }
    }
    if (factory.visionAuto !== false && !visionBusy && Date.now() - lastVisionTick >= visionPollMs) {
      lastVisionTick = Date.now();
      visionBusy = true;
      visionTick({ dispatcher, apply: true, log })
        .catch((e) => log(`[vision] error: ${e.message}`))
        .finally(() => {
          visionBusy = false;
        });
    }
    if (factory.estimationAuto !== false && !estimationBusy && Date.now() - lastEstimationTick >= estimationPollMs) {
      lastEstimationTick = Date.now();
      estimationBusy = true;
      estimationTick({ dispatcher, apply: true, log })
        .catch((e) => log(`[estimation] error: ${e.message}`))
        .finally(() => {
          estimationBusy = false;
        });
    }
  }, intervalMs);
  timer.unref?.();
  server.listen(port, host);
  server.on("close", () => clearInterval(timer));
  return server;
}
