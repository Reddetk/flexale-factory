import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const CAP_TO_INPUT = { text: "text", cv: "image", pdf: "pdf", audio: "audio", video: "video" };
const CAP_WORDS = Object.keys(CAP_TO_INPUT).concat("tools");

export function loadJson(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

export function parseAlias(alias, tiers) {
  const m = /^llm:([a-z]+):([a-z0-9+]+)$/.exec(String(alias));
  if (!m) throw new Error(`неверный алиас ${alias}: нужно llm:<tier>:<caps>`);
  const tier = m[1];
  if (tiers && !tiers.includes(tier)) throw new Error(`неизвестный tier в алиасе ${alias}`);
  const tokens = m[2].split("+");
  for (const t of tokens) {
    if (!CAP_WORDS.includes(t)) throw new Error(`неизвестная возможность ${t} в алиасе ${alias}`);
  }
  const requireTools = tokens.includes("tools");
  const requireInput = [...new Set(["text", ...tokens.filter((t) => t !== "tools").map((t) => CAP_TO_INPUT[t])])];
  return { tier, caps: tokens, requireTools, requireInput };
}

export function catalogId(model) {
  return `${model.providerID}/${model.id ?? model.modelID}`;
}

export function modelMeets(model, spec, minContext = 0) {
  const why = [];
  if (model.enabled === false) why.push("выключена");
  if (model.status && !["active", "beta"].includes(model.status)) why.push(`статус ${model.status}`);
  const caps = model.capabilities || {};
  if (spec.requireTools && caps.tools !== true) why.push("нет tools");
  const input = caps.input || [];
  for (const need of spec.requireInput) {
    if (!input.includes(need)) why.push(`нет входа ${need}`);
  }
  const ctx = model.limit?.context ?? 0;
  if (ctx < minContext) why.push(`контекст ${ctx} < ${minContext}`);
  return why;
}

export function resolveAlias(catalog, config, alias) {
  const entry = config.aliases?.[alias];
  if (!entry) throw new Error(`алиас ${alias} не описан в models.json`);
  const capability = entry.capability || alias;
  const spec = parseAlias(capability, config.tiers);
  const assigned = config.assignments?.[alias];
  const chain = assigned ? (Array.isArray(assigned) ? assigned : [assigned]) : entry.chain || [];
  const byId = new Map(catalog.map((m) => [catalogId(m), m]));
  const skipped = [];
  for (const id of chain) {
    const model = byId.get(id);
    if (!model) {
      skipped.push({ id, why: ["нет в каталоге"] });
      continue;
    }
    const why = modelMeets(model, spec, entry.min_context || 0);
    if (why.length) {
      skipped.push({ id, why });
      continue;
    }
    return {
      alias,
      capability,
      assigned: Boolean(assigned),
      tier: spec.tier,
      caps: spec.caps,
      providerID: model.providerID,
      id: model.id ?? model.modelID,
      model: `${model.providerID}/${model.id ?? model.modelID}`,
      name: model.name,
      input: model.capabilities?.input || [],
      tools: model.capabilities?.tools === true,
      context: model.limit?.context ?? null,
      cost: model.cost?.[0] || null,
      skipped,
    };
  }
  const detail = skipped.map((s) => `${s.id}: ${s.why.join(", ")}`).join("; ");
  throw new Error(`алиас ${alias} не разрешился (${detail || "пустая цепочка"})`);
}

export function checkModelsConfig(config, catalog) {
  const results = [];
  const errors = [];
  for (const alias of Object.keys(config.aliases || {})) {
    try {
      results.push(resolveAlias(catalog, config, alias));
    } catch (e) {
      errors.push(e.message);
    }
  }
  return { ok: errors.length === 0 && results.length > 0, results, errors };
}

export function loadLiveCatalog() {
  const args = ["api", "get", "/api/model"];
  const opts = { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 30000 };
  const out =
    process.platform === "win32"
      ? execFileSync("cmd", ["/c", "opencode", ...args], opts)
      : execFileSync("opencode", args, opts);
  const json = JSON.parse(out);
  if (!Array.isArray(json.data)) throw new Error("каталог /api/model без массива data");
  return json.data;
}
