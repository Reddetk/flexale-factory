import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export function scheduleCeremonies(sprint, now = Date.now()) {
  const due = [];
  const status = String(sprint?.status || "");
  if (status === "planned") due.push("sprint-planning");
  else if (status === "active") {
    due.push("daily-scrum");
    if (sprint.end_date && new Date(now).getTime() >= new Date(sprint.end_date).getTime()) {
      due.push("sprint-review", "retrospective");
    }
  } else if (status === "closed") {
    due.push("sprint-planning", "sprint-review", "retrospective");
  }
  return [...new Set(due)];
}

function readJson(path, fallback = null) {
  if (!existsSync(path)) return fallback;
  try {
    return JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return fallback;
  }
}

function readText(path) {
  try {
    return readFileSync(path, "utf8").replace(/^\uFEFF/, "");
  } catch {
    return "";
  }
}

export function collectSprintRows({ sprint, backlog, runsDir }) {
  const items = new Map((backlog.items || []).map((it) => [it.id, it]));
  const rows = [];
  for (const pbId of sprint.items || []) {
    const it = items.get(pbId);
    const tickets = Array.isArray(it?.tickets) ? it.tickets : [];
    if (!tickets.length) {
      rows.push({ pb: pbId, ticket: null, title: it?.title || "", estimate: it?.estimate || 0, status: it?.status || "missing", run: null, phases: {}, transitions: [], done: false, blocked: 0, rework: 0 });
      continue;
    }
    for (const ticket of tickets) {
      const run = readJson(join(runsDir, `${ticket}.json`), { phases: {}, transitions: [] });
      const phases = run.phases || {};
      const transitions = run.transitions || [];
      const blocked = Object.values(phases).filter((p) => p?.status === "blocked").length;
      const rework = transitions.filter((t) => t.phase === "accept-rework" || t.to === "In Dev" || t.to === "Blocked").length;
      const done = phases.close?.status === "done" || phases.accept?.status === "done" || phases.build?.status === "done" && phases.accept?.status === "done";
      rows.push({ pb: pbId, ticket, title: it?.title || "", estimate: it?.estimate || 0, status: it?.status || "missing", run, phases, transitions, done, blocked, rework });
    }
  }
  return rows;
}

export function buildSprintPlanning({ sprint, backlog, now = Date.now() }) {
  const items = new Map((backlog.items || []).map((it) => [it.id, it]));
  const rows = (sprint.items || []).map((pbId) => {
    const it = items.get(pbId);
    return { id: pbId, title: it?.title || "", type: it?.type || "", status: it?.status || "missing", estimate: it?.estimate || 0, role: it?.role || "", area: it?.area || "", tickets: it?.tickets || [] };
  });
  const total = rows.reduce((a, r) => a + Number(r.estimate || 0), 0);
  const json = {
    sprint: sprint.id,
    generatedAt: new Date(now).toISOString(),
    type: sprint.type,
    goal: sprint.goal,
    status: sprint.status,
    capacity_h: sprint.capacity_h,
    planned_estimate_h: total,
    within_capacity: total <= Number(sprint.capacity_h || 0),
    items: rows,
  };
  const md = [
    `# ${sprint.id} — Sprint Planning`,
    "",
    `Цель: ${sprint.goal || "—"}`,
    `Тип: ${sprint.type || "—"}; ёмкость: ${sprint.capacity_h || 0} ч; оценка: ${total} ч; в пределах ёмкости: ${json.within_capacity ? "да" : "нет"}`,
    "",
    "| PB | Тип | Оценка, ч | Роль | Tickets | Статус |",
    "|---|---|---:|---|---|---|",
    ...rows.map((r) => `| ${r.id} | ${r.type} | ${r.estimate} | ${r.role} | ${(r.tickets || []).join(", ")} | ${r.status} |`),
  ].join("\n") + "\n";
  return { json, md };
}

export function buildSprintReview({ sprint, backlog, runsDir, now = Date.now() }) {
  const rows = collectSprintRows({ sprint, backlog, runsDir });
  const metrics = {
    items: rows.length,
    done: rows.filter((r) => r.done).length,
    blocked: rows.reduce((a, r) => a + r.blocked, 0),
    rework: rows.reduce((a, r) => a + r.rework, 0),
    transitions: rows.reduce((a, r) => a + r.transitions.length, 0),
  };
  const decision = metrics.items > 0 && metrics.done === metrics.items && metrics.blocked === 0 && metrics.rework === 0 ? "accept" : metrics.blocked || metrics.rework ? "rework" : "condition";
  const json = {
    sprint: sprint.id,
    generatedAt: new Date(now).toISOString(),
    goal: sprint.goal,
    status: sprint.status,
    metrics,
    decision,
    items: rows.map((r) => ({
      pb: r.pb,
      ticket: r.ticket,
      title: r.title,
      status: r.status,
      done: r.done,
      phases: Object.fromEntries(Object.entries(r.phases || {}).map(([k, v]) => [k, v?.status || ""])),
      blocked: r.blocked,
      rework: r.rework,
      transitions: r.transitions.length,
    })),
  };
  const md = [
    `# ${sprint.id} — Sprint Review`,
    "",
    `Цель: ${sprint.goal || "—"}`,
    `Решение: **${decision}**`,
    "",
    "## Метрики",
    `items=${metrics.items}, done=${metrics.done}, blocked=${metrics.blocked}, rework=${metrics.rework}, transitions=${metrics.transitions}`,
    "",
    "## Пункты",
    "| PB | Ticket | План/факт | Done | Blocked | Rework | Фазы |",
    "|---|---|---|---:|---:|---:|---|",
    ...rows.map((r) => `| ${r.pb} | ${r.ticket || "—"} | ${r.estimate || 0} ч | ${r.done ? "да" : "нет"} | ${r.blocked} | ${r.rework} | ${Object.entries(r.phases || {}).map(([k, v]) => `${k}:${v?.status || "?"}`).join(", ")} |`),
  ].join("\n") + "\n";
  return { json, md };
}

export function buildRetrospective({ sprint, backlog, runsDir, now = Date.now() }) {
  const rows = collectSprintRows({ sprint, backlog, runsDir });
  const good = rows.filter((r) => r.done).map((r) => ({ ticket: r.ticket, pb: r.pb, proof: `run phases: ${Object.entries(r.phases || {}).map(([k, v]) => `${k}:${v?.status || "?"}`).join(", ")}` }));
  const bad = rows.filter((r) => !r.done || r.blocked > 0 || r.rework > 0).map((r) => ({ ticket: r.ticket, pb: r.pb, reason: `blocked=${r.blocked}, rework=${r.rework}, done=${r.done}` }));
  const improvements = [];
  if (rows.filter((r) => r.done).length < rows.length) improvements.push({ owner: "product-manager", change: "Завершить незакрытые пункты спринта", metric: "done/items", target: "100%" });
  if (rows.some((r) => r.blocked > 0)) improvements.push({ owner: "business-analyst", change: "Убрать блокеры до Sprint Review", metric: "blocked", target: "0" });
  if (rows.some((r) => r.rework > 0)) improvements.push({ owner: "qa-manual-explorer-1", change: "Сократить rework по результатам QA", metric: "rework", target: "0" });
  if (!improvements.length) improvements.push({ owner: "product-manager", change: "Сохранить темп и evidence-дисциплину", metric: "done/items", target: "100%" });
  const json = { sprint: sprint.id, generatedAt: new Date(now).toISOString(), goal: sprint.goal, whatWorked: good, whatFailed: bad, improvements };
  const md = [
    `# ${sprint.id} — Retrospective`,
    "",
    "## Что сработало",
    ...(good.length ? good.map((g) => `- ${g.ticket || g.pb}: ${g.proof}`) : ["- —"]),
    "",
    "## Что не сработало",
    ...(bad.length ? bad.map((b) => `- ${b.ticket || b.pb}: ${b.reason}`) : ["- —"]),
    "",
    "## Правки (1–3)",
    ...improvements.map((x, i) => `${i + 1}. ${x.change} — владелец ${x.owner}, метрика ${x.metric} (цель ${x.target})`),
  ].join("\n") + "\n";
  return { json, md };
}

export function buildDailyScrum({ sprint, backlog, runsDir, now = Date.now() }) {
  const rows = collectSprintRows({ sprint, backlog, runsDir });
  const day = new Date(now).toISOString().slice(0, 10);
  const active = rows.filter((r) => !r.done);
  const blocked = rows.filter((r) => r.blocked > 0 || (r.phases?.accept?.status === "blocked") || (r.phases?.build?.status === "blocked"));
  const json = {
    date: day,
    generatedAt: new Date(now).toISOString(),
    sprint: sprint.id,
    goal: sprint.goal,
    items: rows.map((r) => ({ pb: r.pb, ticket: r.ticket, done: r.done, blocked: r.blocked, rework: r.rework, phases: Object.fromEntries(Object.entries(r.phases || {}).map(([k, v]) => [k, v?.status || ""])) })),
    active: active.map((r) => r.ticket || r.pb),
    blocked: blocked.map((r) => r.ticket || r.pb),
  };
  const md = [
    `# Daily Scrum — ${day} (${sprint.id})`,
    "",
    `Цель: ${sprint.goal || "—"}`,
    `В работе: ${json.active.join(", ") || "—"}`,
    `Блокеры: ${json.blocked.join(", ") || "—"}`,
  ].join("\n") + "\n";
  return { json, md };
}

export function validateCeremonyArtifacts({ sprintsCfg, stateDir = "state", now = Date.now() }) {
  const errors = [];
  for (const s of sprintsCfg?.sprints || []) {
    if (s.status === "closed") {
      for (const rel of [`planning/${s.id}.json`, `reviews/${s.id}.json`, `retro/${s.id}.json`]) {
        if (!existsSync(join(stateDir, rel))) errors.push(`${s.id}: нет артефакта ${rel} (нужен ceremonies:run --apply)`);
      }
    }
    if (s.status === "active") {
      const day = new Date(now).toISOString().slice(0, 10);
      if (!existsSync(join(stateDir, "daily", `${day}.json`))) errors.push(`${s.id}: нет daily/${day}.json`);
    }
  }
  return { ok: errors.length === 0, errors };
}

export function runCeremoniesTick({ sprintsCfg, backlogCfg, stateDir = "state", runsDir = null, now = Date.now(), apply = true, log = () => {} }) {
  const runs = runsDir || join(stateDir, "runs");
  const ledgerPath = join(stateDir, "ceremonies-state.json");
  const ledger = readJson(ledgerPath, { generated: {} });
  ledger.generated = ledger.generated || {};
  const generated = [];
  let changed = false;
  const writeArt = (rel, json, md) => {
    const abs = join(stateDir, rel);
    if (apply) {
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, JSON.stringify(json, null, 2) + "\n", "utf8");
      writeFileSync(abs.replace(/\.json$/, ".md"), md, "utf8");
    }
    generated.push({ ceremony: rel.split("/")[0], file: rel, sprint: json.sprint || json.date });
    log(`[${apply ? "ceremony" : "dry"}] ${rel}${apply ? "" : ` (${json.goal || json.sprint || ""})`}`);
  };
  for (const sprint of sprintsCfg?.sprints || []) {
    const due = scheduleCeremonies(sprint, now);
    for (const ceremony of due) {
      const day = new Date(now).toISOString().slice(0, 10);
      const key = ceremony === "daily-scrum" ? `${sprint.id}:daily:${day}` : `${sprint.id}:${ceremony}`;
      if (ledger.generated[key]) continue;
      if (ceremony === "sprint-planning") {
        const a = buildSprintPlanning({ sprint, backlog: backlogCfg, now });
        writeArt(`planning/${sprint.id}.json`, a.json, a.md);
      } else if (ceremony === "sprint-review") {
        const a = buildSprintReview({ sprint, backlog: backlogCfg, runsDir: runs, now });
        writeArt(`reviews/${sprint.id}.json`, a.json, a.md);
      } else if (ceremony === "retrospective") {
        const a = buildRetrospective({ sprint, backlog: backlogCfg, runsDir: runs, now });
        writeArt(`retro/${sprint.id}.json`, a.json, a.md);
      } else if (ceremony === "daily-scrum") {
        const a = buildDailyScrum({ sprint, backlog: backlogCfg, runsDir: runs, now });
        writeArt(`daily/${day}.json`, a.json, a.md);
      } else {
        continue;
      }
      ledger.generated[key] = new Date(now).toISOString();
      changed = true;
    }
  }
  if (apply && changed) {
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(ledgerPath, JSON.stringify(ledger, null, 2) + "\n", "utf8");
  }
  return { ok: true, due: generated.length, generated };
}
