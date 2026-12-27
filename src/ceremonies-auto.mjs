import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isValidStoryPoints } from "./backlog.mjs";
import { selectReferenceTasks } from "./estimation.mjs";

// Daily Scrum для фабрики LLM-агентов не генерируется: статус виден в Plane и state/runs.
export function scheduleCeremonies(sprint, now = Date.now()) {
  const due = [];
  const status = String(sprint?.status || "");
  if (status === "planned") due.push("sprint-planning");
  else if (status === "active") {
    due.push("sprint-planning");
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

function pointsOf(it) {
  return isValidStoryPoints(it?.points) ? it.points : null;
}

export function collectSprintRows({ sprint, backlog, runsDir }) {
  const items = new Map((backlog.items || []).map((it) => [it.id, it]));
  const rows = [];
  for (const pbId of sprint.items || []) {
    const it = items.get(pbId);
    const points = pointsOf(it);
    const tickets = Array.isArray(it?.tickets) ? it.tickets : [];
    if (!tickets.length) {
      rows.push({ pb: pbId, ticket: null, title: it?.title || "", points, status: it?.status || "missing", run: null, phases: {}, transitions: [], done: false, blocked: 0, rework: 0 });
      continue;
    }
    for (const ticket of tickets) {
      const run = readJson(join(runsDir, `${ticket}.json`), { phases: {}, transitions: [] });
      const phases = run.phases || {};
      const transitions = run.transitions || [];
      const blocked = Object.values(phases).filter((p) => p?.status === "blocked").length;
      const rework = transitions.filter((t) => t.phase === "accept-rework" || t.to === "In Dev" || t.to === "Blocked").length;
      const done = phases.close?.status === "done" || phases.accept?.status === "done" || (phases.build?.status === "done" && phases.accept?.status === "done");
      rows.push({ pb: pbId, ticket, title: it?.title || "", points, status: it?.status || "missing", run, phases, transitions, done, blocked, rework });
    }
  }
  return rows;
}

export function buildSprintPlanning({ sprint, backlog, now = Date.now(), referenceCount = 3 }) {
  const items = new Map((backlog.items || []).map((it) => [it.id, it]));
  const rows = (sprint.items || []).map((pbId) => {
    const it = items.get(pbId);
    return {
      id: pbId,
      title: it?.title || "",
      type: it?.type || "",
      status: it?.status || "missing",
      points: pointsOf(it),
      role: it?.role || "",
      area: it?.area || "",
      tickets: it?.tickets || [],
    };
  });
  const planned = rows.reduce((a, r) => a + Number(r.points || 0), 0);
  const unestimated = rows.filter((r) => r.points === null).map((r) => r.id);
  const capacitySp = Number(sprint.capacity_sp ?? backlog.capacity_per_sprint_sp ?? 0);
  const within = planned <= capacitySp && unestimated.length === 0;
  const references = selectReferenceTasks(backlog.items || [], referenceCount);
  const json = {
    sprint: sprint.id,
    generatedAt: new Date(now).toISOString(),
    type: sprint.type,
    goal: sprint.goal,
    status: sprint.status,
    capacity_sp: capacitySp,
    capacity_per_sprint_sp: backlog.capacity_per_sprint_sp ?? null,
    planned_points: planned,
    remaining_points: capacitySp - planned,
    within_capacity: within,
    reference_tasks: references,
    unestimated,
    items: rows,
  };
  const md = [
    `# ${sprint.id} — Sprint Planning`,
    "",
    `Цель: ${sprint.goal || "—"}`,
    `Тип: ${sprint.type || "—"}; ёмкость: ${capacitySp} SP (story points); запланировано: ${planned} SP; остаток: ${capacitySp - planned} SP; в пределах ёмкости: ${within ? "да" : "нет"}`,
    "",
    "## Эталонные задачи (3 якоря для кросс-эстимации)",
    ...(references.length ? references.map((r) => `- ${r.id} «${r.title}» = ${r.points} SP (${r.status})`) : ["- нет эталонов — нужны reference: true или done-задачи с points"]),
    "",
    unestimated.length ? `## Без оценки (нужна estimation:tick --apply)\n${unestimated.join(", ")}\n` : "",
    "| PB | Тип | Story Points | Роль | Tickets | Статус |",
    "|---|---|---:|---|---|---|",
    ...rows.map((r) => `| ${r.id} | ${r.type} | ${r.points ?? "?"} | ${r.role} | ${(r.tickets || []).join(", ")} | ${r.status} |`),
  ].filter((x) => x !== "").join("\n") + "\n";
  return { json, md };
}

export function buildSprintReview({ sprint, backlog, runsDir, now = Date.now() }) {
  const rows = collectSprintRows({ sprint, backlog, runsDir });
  const pointsPlanned = rows.reduce((a, r) => a + Number(r.points || 0), 0);
  const pointsDone = rows.filter((r) => r.done).reduce((a, r) => a + Number(r.points || 0), 0);
  const metrics = {
    items: rows.length,
    done: rows.filter((r) => r.done).length,
    blocked: rows.reduce((a, r) => a + r.blocked, 0),
    rework: rows.reduce((a, r) => a + r.rework, 0),
    transitions: rows.reduce((a, r) => a + r.transitions.length, 0),
    points_planned: pointsPlanned,
    points_done: pointsDone,
    estimate_accuracy_pct: pointsPlanned > 0 ? Math.round((pointsDone / pointsPlanned) * 100) : null,
  };
  const decision = metrics.items > 0 && metrics.done === metrics.items && metrics.blocked === 0 && metrics.rework === 0 ? "accept" : metrics.blocked || metrics.rework ? "rework" : "condition";
  const json = {
    sprint: sprint.id,
    generatedAt: new Date(now).toISOString(),
    goal: sprint.goal,
    status: sprint.status,
    capacity_sp: sprint.capacity_sp ?? null,
    metrics,
    points: { planned: pointsPlanned, done: pointsDone, remaining: pointsPlanned - pointsDone, accuracy_pct: metrics.estimate_accuracy_pct },
    decision,
    items: rows.map((r) => ({
      pb: r.pb,
      ticket: r.ticket,
      title: r.title,
      status: r.status,
      points: r.points,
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
    `story points: план=${pointsPlanned} SP, факт=${pointsDone} SP, остаток=${pointsPlanned - pointsDone} SP, точность эстимации=${metrics.estimate_accuracy_pct ?? "—"}%`,
    "",
    "## Пункты",
    "| PB | Ticket | Story Points | Done | Blocked | Rework | Фазы |",
    "|---|---|---:|---:|---:|---:|---|",
    ...rows.map((r) => `| ${r.pb} | ${r.ticket || "—"} | ${r.points ?? "?"} | ${r.done ? "да" : "нет"} | ${r.blocked} | ${r.rework} | ${Object.entries(r.phases || {}).map(([k, v]) => `${k}:${v?.status || "?"}`).join(", ")} |`),
  ].join("\n") + "\n";
  return { json, md };
}

export function buildRetrospective({ sprint, backlog, runsDir, now = Date.now() }) {
  const rows = collectSprintRows({ sprint, backlog, runsDir });
  const good = rows.filter((r) => r.done).map((r) => ({ ticket: r.ticket, pb: r.pb, points: r.points, proof: `run phases: ${Object.entries(r.phases || {}).map(([k, v]) => `${k}:${v?.status || "?"}`).join(", ")}` }));
  const bad = rows.filter((r) => !r.done || r.blocked > 0 || r.rework > 0).map((r) => ({ ticket: r.ticket, pb: r.pb, points: r.points, reason: `blocked=${r.blocked}, rework=${r.rework}, done=${r.done}` }));
  const improvements = [];
  if (rows.filter((r) => r.done).length < rows.length) improvements.push({ owner: "product-manager", change: "Завершить незакрытые пункты спринта", metric: "done/items", target: "100%" });
  if (rows.some((r) => r.blocked > 0)) improvements.push({ owner: "business-analyst", change: "Убрать блокеры до Sprint Review", metric: "blocked", target: "0" });
  if (rows.some((r) => r.rework > 0)) improvements.push({ owner: "qa-manual-explorer-1", change: "Сократить rework по результатам QA", metric: "rework", target: "0" });
  if (!improvements.length) improvements.push({ owner: "product-manager", change: "Сохранить темп и точность story-point эстимации", metric: "points_done/points_planned", target: "100%" });
  const pointsPlanned = rows.reduce((a, r) => a + Number(r.points || 0), 0);
  const pointsDone = rows.filter((r) => r.done).reduce((a, r) => a + Number(r.points || 0), 0);
  const json = { sprint: sprint.id, generatedAt: new Date(now).toISOString(), goal: sprint.goal, points: { planned: pointsPlanned, done: pointsDone }, whatWorked: good, whatFailed: bad, improvements };
  const md = [
    `# ${sprint.id} — Retrospective`,
    "",
    `Story points: план=${pointsPlanned} SP, факт=${pointsDone} SP`,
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

export function validateCeremonyArtifacts({ sprintsCfg, stateDir = "state" }) {
  const errors = [];
  for (const s of sprintsCfg?.sprints || []) {
    if (["active", "closed"].includes(s.status) && !existsSync(join(stateDir, `planning/${s.id}.json`))) {
      errors.push(`${s.id}: нет артефакта planning/${s.id}.json (нужен ceremonies:run --apply)`);
    }
    if (s.status === "closed") {
      for (const rel of [`reviews/${s.id}.json`, `retro/${s.id}.json`]) {
        if (!existsSync(join(stateDir, rel))) errors.push(`${s.id}: нет артефакта ${rel} (нужен ceremonies:run --apply)`);
      }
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
    generated.push({ ceremony: rel.split("/")[0], file: rel, sprint: json.sprint });
    log(`[${apply ? "ceremony" : "dry"}] ${rel}${apply ? "" : ` (${json.goal || json.sprint || ""})`}`);
  };
  for (const sprint of sprintsCfg?.sprints || []) {
    const due = scheduleCeremonies(sprint, now);
    for (const ceremony of due) {
      const key = `${sprint.id}:${ceremony}`;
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
