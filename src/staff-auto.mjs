import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { resolveAlias } from "./models.mjs";
import { hireSlot, readWorkplaceState, scaffoldSkill, teachCheck } from "./hire.mjs";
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
  log = () => {},
}) {
  const stateDir = resolve(root, factory.stateDir || "state");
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
      });
      if (!apply) {
        res.results.push({ slot: slot.id, action: r.action, status: before?.status || "missing" });
        continue;
      }
      let createdSkill = false;
      if (!slot.toolsDenied) createdSkill = scaffoldSkill(slot, workspace);
      const t = teachCheck({
        slot,
        workspace,
        root,
        config: factory,
        apply: true,
        minBytes: factory.teach?.minSkillBytes ?? 200,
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
        log(`[staff-auto] ${slot.id}: ${before?.sessionID ? "пересоздан" : "нанят"} -> ${after?.status || "?"}${createdSkill ? " (skill scaffold)" : ""}`);
      } else if (before?.status !== "active" && after?.status === "active") {
        res.activated++;
        log(`[staff-auto] ${slot.id}: активирован (${before?.status || "missing"} -> active)${createdSkill ? " (skill scaffold)" : ""}`);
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
