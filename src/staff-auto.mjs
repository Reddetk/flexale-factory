import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { resolveAlias } from "./models.mjs";
import { hireSlot, readWorkplaceState, teachCheck, teachPrompt } from "./hire.mjs";
import { loadKnownMcp } from "./workplaces.mjs";
import { loadGlobalDenyRules } from "./opencode.mjs";

function readJson(path, fallback = null) {
  if (!existsSync(path)) return fallback;
  try {
    return JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return fallback;
  }
}

function readTeachSkill(slot, workspace) {
  const p = join(workspace, ".opencode", "skills", slot.id, "SKILL.md");
  if (!existsSync(p)) return null;
  return readFileSync(p, "utf8");
}

export function validateTeachSkill({ slot, workspace, minBytes = 200 }) {
  const errors = [];
  const p = join(workspace, ".opencode", "skills", slot.id, "SKILL.md");
  if (!existsSync(p)) return { ok: false, errors: [`нет ${p}`] };
  const size = statSync(p).size;
  if (size < minBytes) errors.push(`SKILL.md слишком мал (${size} B < ${minBytes})`);
  const text = readFileSync(p, "utf8");
  if (!/https?:\/\//.test(text)) errors.push("в SKILL.md нет источников с URL (Teach должен указать источники)");
  if (!new RegExp(slot.position, "i").test(text) && !new RegExp(slot.id, "i").test(text)) {
    errors.push(`SKILL.md не привязан к роли/слоту ${slot.position}/${slot.id}`);
  }
  return { ok: errors.length === 0, errors, size };
}

async function waitTeachReply(client, sessionID, since, timeoutMs = 180000, log = () => {}) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      await client.waitSession(sessionID);
    } catch {
      /* ждём дальше */
    }
    const msgs = await client.messages(sessionID);
    const recent = (msgs || []).filter((x) => (x.time?.created ?? 0) >= since);
    const m = recent.find((x) => x.type === "assistant");
    if (m) {
      if (m.error || m.finish === "error") throw new Error(`Teach-сессия вернула ошибку: ${String(m.error?.message || m.finish).slice(0, 200)}`);
      const out = (m.content || []).filter((c) => c.type === "text").map((c) => c.text).join("\n").trim();
      if (out) return out;
    }
    const failed = recent.find((x) => (x.type === "idle" && x.outcome === "failed") || x.error);
    if (failed) throw new Error(`Teach-сессия упала: ${String(failed.error?.message || failed.outcome || "failed").slice(0, 200)}`);
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`Teach не ответил за ${timeoutMs} мс`);
}

// Автономный найм/активация всех слотов: без ручного `staff:ensure --apply`.
// Вызывается из serve на старте/по таймеру и из project:init --apply.
export async function ensureStaff({
  root,
  workspace,
  factory,
  slots,
  modelsCfg = null,
  snapshot = null,
  client,
  knownMcp = null,
  globalDenyRules = null,
  apply = true,
  stateDir: stateDirOverride = null,
  projectKey = null,
  log = () => {},
}) {
  const stateDir = resolve(root, stateDirOverride || factory.stateDir || "state");
  const models = modelsCfg || readJson(join(root, "config", "models.json"), { aliases: {} });
  const catalog = snapshot || readJson(join(root, "config", "catalog.snapshot.json"), []);
  let known = knownMcp;
  let deny = globalDenyRules;
  if (known === null || deny === null) {
    const ocPath = join(process.env.USERPROFILE || process.env.HOME || homedir(), ".config", "opencode", "opencode.json");
    if (existsSync(ocPath)) {
      if (known === null) known = loadKnownMcp(ocPath);
      if (deny === null) {
        try {
          deny = loadGlobalDenyRules(JSON.parse(readFileSync(ocPath, "utf8")));
        } catch {
          deny = [];
        }
      }
    } else {
      known = known ?? [];
      deny = deny ?? [];
    }
  }
  const res = { ok: true, total: 0, active: 0, hired: 0, recreated: 0, activated: 0, failed: 0, results: [], errors: [] };
  if (!Array.isArray(slots) || !slots.length) {
    res.ok = false;
    res.errors.push("нет слотов для найма");
    return res;
  }
  for (const slot of slots) {
    res.total++;
    const before = readWorkplaceState(stateDir, slot.id);
    try {
      const resolved = resolveAlias(catalog, models, slot.model);
      const r = await hireSlot({
        slot,
        resolved,
        workspace,
        root,
        client,
        config: factory,
        knownMcp: known,
        globalDenyRules: deny,
        apply,
        teach: false,
        stateDir,
        projectKey,
      });
      if (!apply) {
        res.results.push({ slot: slot.id, action: r.action, status: before?.status || "missing" });
        continue;
      }
      const minBytes = factory.teach?.minSkillBytes ?? 200;
      const skillTextBefore = slot.toolsDenied ? null : readTeachSkill(slot, workspace);
      const skillOkBefore = !slot.toolsDenied && skillTextBefore && skillTextBefore.length >= minBytes && /https?:\/\//.test(skillTextBefore);
      const wasActive = before?.status === "active";
      const needsTeach = !slot.toolsDenied && !wasActive && (r.action === "hired" || !skillOkBefore || before?.status === "teach" || before?.status === "initialized");
      if (needsTeach) {
        const teachSince = Date.now() - 1000;
        log(`[staff-auto] ${slot.id}: запуск реального Teach (${slot.id})…`);
        await client.prompt(r.sessionID || before?.sessionID, teachPrompt(slot, resolved, workspace));
        const reply = await waitTeachReply(client, r.sessionID || before?.sessionID, teachSince, Number(factory.teach?.timeoutMs || 180000), log);
        const v = validateTeachSkill({ slot, workspace, minBytes });
        if (!v.ok) throw new Error(`Teach не оставил валидный SKILL.md: ${v.errors.join("; ")}`);
        res.teachReplies = res.teachReplies || {};
        res.teachReplies[slot.id] = String(reply).replace(/\s+/g, " ").slice(0, 200);
      }
      let createdSkill = false;
      if (!slot.toolsDenied) createdSkill = false;
      const t = teachCheck({
        slot,
        workspace,
        root,
        config: factory,
        apply: true,
        minBytes,
        stateDir,
      });
      const after = readWorkplaceState(stateDir, slot.id);
      if (after?.status === "active") res.active++;
      else {
        res.failed++;
        res.errors.push(`${slot.id}: ${t.ok ? "не active" : t.reason}`);
      }
      if (r.action === "hired") {
        if (before?.sessionID) res.recreated++;
        else res.hired++;
        log(`[staff-auto] ${slot.id}: ${before?.sessionID ? "пересоздан" : "нанят"} -> ${after?.status || "?"}${needsTeach ? " (Teach)" : createdSkill ? " (skill scaffold)" : ""}`);
      } else if (before?.status !== "active" && after?.status === "active") {
        res.activated++;
        log(`[staff-auto] ${slot.id}: активирован (${before?.status || "missing"} -> active)${needsTeach ? " (Teach)" : createdSkill ? " (skill scaffold)" : ""}`);
      }
      res.results.push({ slot: slot.id, action: r.action, status: after?.status || "missing" });
    } catch (e) {
      res.failed++;
      res.errors.push(`${slot.id}: ${e.message}`);
      log(`[staff-auto] ${slot.id}: ошибка ${e.message}`);
    }
  }
  res.ok = res.failed === 0;
  return res;
}
