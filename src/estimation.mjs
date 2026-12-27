import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { STORY_POINT_SCALE, isValidStoryPoints } from "./backlog.mjs";
import { extractJsonObject } from "./dispatch.mjs";

const DEFAULT_ESTIMATORS = ["business-analyst", "system-analyst", "architect", "product-manager"];

function readJson(path, fallback) {
  if (!existsSync(path)) return fallback;
  try {
    return JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return fallback;
  }
}

function spreadPick(sorted, count) {
  if (sorted.length <= count) return sorted;
  if (count <= 1) return [sorted[0]];
  const idx = [];
  for (let i = 0; i < count; i++) idx.push(Math.round((i * (sorted.length - 1)) / (count - 1)));
  return [...new Set(idx)].map((i) => sorted[i]);
}

// Три эталонные задачи для кросс-эстимации: явные reference, иначе done-задачи, иначе равномерно по шкале.
export function selectReferenceTasks(items, count = 3) {
  const scored = (items || []).filter((it) => isValidStoryPoints(it.points));
  const explicit = scored.filter((it) => it.reference === true).sort((a, b) => a.points - b.points);
  let pool;
  if (explicit.length >= count) pool = explicit;
  else {
    const done = scored.filter((it) => it.status === "done").sort((a, b) => a.points - b.points);
    pool = done.length >= count ? done : scored;
  }
  return spreadPick(pool, count).map((it) => ({ id: it.id, title: it.title, points: it.points, status: it.status, reference: it.reference === true }));
}

export function nearestPoint(value, scale = STORY_POINT_SCALE) {
  let best = scale[0];
  let bestDist = Math.abs(value - best);
  for (const p of scale) {
    const d = Math.abs(value - p);
    if (d < bestDist || (d === bestDist && p < best)) {
      best = p;
      bestDist = d;
    }
  }
  return best;
}

export function aggregateEstimates(votes, scale = STORY_POINT_SCALE) {
  const nums = (votes || []).map(Number).filter((n) => Number.isFinite(n) && n > 0);
  if (!nums.length) return null;
  nums.sort((a, b) => a - b);
  const mid = Math.floor(nums.length / 2);
  const median = nums.length % 2 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;
  return nearestPoint(median, scale);
}

export function buildEstimationPrompt({ horizonId = "backlog", sprintId = null, slot, references = [], targets = [], scale = STORY_POINT_SCALE, capacitySp = 2000 }) {
  const refLines = references.length
    ? references.map((r) => `- ${r.id} «${r.title}» = ${r.points} SP${r.status ? ` (${r.status})` : ""}`).join("\n")
    : "- (эталонов нет — оценивай по шкале и типовому размеру)";
  const targetLines = targets
    .map((it) => `- ${it.id} «${it.title}» type=${it.type || "?"} role=${it.role || "?"}; ${String(it.description || it.acceptance || "").replace(/\s+/g, " ").slice(0, 320)}`)
    .join("\n");
  return [
    `FACTORY-TICKET {"ticket":"${sprintId || horizonId}","slot":"${slot.id}","stage":"estimation"}`,
    `Ты — один из экспертов фабрики LLM-агентов. Оцени элементы Product Backlog в story points (SP) независимо от других экспертов; итог — медиана голосов.`,
    `Шкала story points: ${scale.join(", ")}. Ёмкость спринта: ${capacitySp} SP.`,
    `Эталонные задачи (якоря для сравнения):\n${refLines}`,
    `Цели для оценки:\n${targetLines}`,
    "Правила: ставь только значения из шкалы; оценивай относительно эталонов (задача ~в 2 раза больше эталона X → следующая точка); не меняй state/файлы и не запускай код.",
    'Верни короткий JSON без лишнего текста: {"stage":"estimation","estimates":{"PB-NNN":5},"note":"..."}',
  ].join("\n");
}

export function parseEstimateReply(text, targetIds, scale = STORY_POINT_SCALE) {
  const j = extractJsonObject(text);
  if (!j) return null;
  const raw = j.estimates && typeof j.estimates === "object" ? j.estimates : j;
  const estimates = {};
  const invalid = [];
  const wanted = new Set(targetIds || []);
  for (const [id, v] of Object.entries(raw)) {
    if (!wanted.has(id)) continue;
    const n = Number(v);
    if (scale.includes(n)) estimates[id] = n;
    else invalid.push({ id, value: v });
  }
  return { estimates, invalid, note: j.note ? String(j.note) : "" };
}

export async function estimationTick({
  dispatcher,
  apply = false,
  backlogPath = null,
  estimationPath = null,
  statePath = null,
  sprintId = null,
  log = () => {},
}) {
  const root = dispatcher.root || dispatcher.workspace;
  const bp = backlogPath || join(root, "config", "backlog.json");
  const ep = estimationPath || join(root, "config", "estimation.json");
  const sp = statePath || join(root, "state", "estimation.json");
  if (!existsSync(bp)) return { ok: true, targets: 0, updated: 0, references: [], estimators: [], results: [] };
  const backlog = readJson(bp, null);
  if (!backlog || !Array.isArray(backlog.items)) return { ok: false, error: `не читается backlog: ${bp}`, targets: 0, updated: 0 };
  const cfg = readJson(ep, {});
  const scale = Array.isArray(cfg.scale) && cfg.scale.length ? cfg.scale : STORY_POINT_SCALE;
  const refCount = Number(cfg.referenceCount || 3);
  const minEstimators = Number(cfg.minEstimators ?? 2);
  const estimatorPositions = Array.isArray(cfg.estimators) && cfg.estimators.length ? cfg.estimators : DEFAULT_ESTIMATORS;
  const items = backlog.items;
  const targets = items.filter((it) => {
    if (isValidStoryPoints(it.points)) return false;
    if (sprintId) return it.sprint === sprintId || it.status === "ready";
    return ["ready", "in_sprint", "done"].includes(it.status);
  });
  const references = selectReferenceTasks(items, refCount);
  if (!targets.length) {
    log(`[estimation] нечего оценивать: все цели имеют story points`);
    return { ok: true, targets: 0, updated: 0, references, estimators: [], results: [] };
  }
  if (!references.length) {
    const error = "нет ни одной эталонной задачи с points (reference: true или done с points) — кросс-эстимация невозможна";
    log(`[estimation] ${error}`);
    return { ok: false, error, targets: targets.length, updated: 0, references, estimators: [], results: [] };
  }
  const active = [];
  for (const position of estimatorPositions) {
    for (const s of dispatcher.slots || []) {
      if (s.position !== position) continue;
      try {
        const st = dispatcher.requireActiveSlot(s.id);
        active.push({ slot: s, sessionID: st.sessionID });
        break;
      } catch {
        /* слот не active — пробуем следующую специализацию этой роли */
      }
    }
  }
  if (!apply) {
    log(`[estimation] dry: goals=${targets.map((t) => t.id).join(", ")}, эталоны=${references.map((r) => `${r.id}=${r.points}SP`).join(", ")}, эксперты=${active.map((a) => a.slot.id).join(", ") || "нет"}`);
    return { ok: active.length >= minEstimators, targets: targets.length, updated: 0, references, estimators: active.map((a) => a.slot.id), dry: true, results: [] };
  }
  if (active.length < minEstimators) {
    const error = `активных экспертов ${active.length} < ${minEstimators} (нужны роли: ${estimatorPositions.join(", ")})`;
    log(`[estimation] ${error}`);
    return { ok: false, error, targets: targets.length, updated: 0, references, estimators: active.map((a) => a.slot.id), results: [] };
  }
  const targetIds = targets.map((t) => t.id);
  const votesBySlot = {};
  for (const { slot, sessionID } of active) {
    const prompt = buildEstimationPrompt({
      slot,
      sprintId,
      references,
      targets,
      scale,
      capacitySp: backlog.capacity_per_sprint_sp || 2000,
    });
    try {
      const reply = await dispatcher.ask(sessionID, prompt);
      const parsed = parseEstimateReply(reply, targetIds, scale);
      if (parsed && Object.keys(parsed.estimates).length) {
        votesBySlot[slot.id] = parsed.estimates;
        log(`[estimation] ${slot.id}: ${JSON.stringify(parsed.estimates)}`);
      } else {
        log(`[estimation] ${slot.id}: нет валидных оценок в ответе`);
      }
    } catch (e) {
      log(`[estimation] ${slot.id}: не ответил (${e.message})`);
    }
  }
  if (Object.keys(votesBySlot).length < minEstimators) {
    const error = `получено голосов от ${Object.keys(votesBySlot).length} экспертов < ${minEstimators}`;
    log(`[estimation] ${error}`);
    return { ok: false, error, targets: targetIds.length, updated: 0, references, estimators: active.map((a) => a.slot.id), results: [] };
  }
  const ledger = readJson(sp, {});
  const results = [];
  let updated = 0;
  for (const target of targets) {
    const votes = [];
    const bySlot = {};
    for (const [slotId, estimates] of Object.entries(votesBySlot)) {
      if (estimates[target.id] !== undefined) {
        votes.push(estimates[target.id]);
        bySlot[slotId] = estimates[target.id];
      }
    }
    if (!votes.length) {
      results.push({ id: target.id, points: null, skipped: "нет голосов" });
      continue;
    }
    const consensus = aggregateEstimates(votes, scale);
    target.points = consensus;
    updated++;
    ledger[target.id] = {
      points: consensus,
      votes: bySlot,
      references: references.map((r) => ({ id: r.id, points: r.points })),
      sprint: sprintId || target.sprint || null,
      at: new Date().toISOString(),
    };
    results.push({ id: target.id, points: consensus, votes: bySlot });
    log(`[estimation] ${target.id}: ${consensus} SP (медиана голосов ${votes.join(", ")})`);
  }
  if (updated) {
    mkdirSync(dirname(bp), { recursive: true });
    writeFileSync(bp, JSON.stringify(backlog, null, 2) + "\n", "utf8");
    mkdirSync(dirname(sp), { recursive: true });
    writeFileSync(sp, JSON.stringify(ledger, null, 2) + "\n", "utf8");
  }
  return { ok: true, targets: targetIds.length, updated, references, estimators: active.map((a) => a.slot.id), results };
}
