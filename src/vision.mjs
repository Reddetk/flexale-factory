import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import { extractJsonObject, parseFrontMatter } from "./dispatch.mjs";

const NODE_TYPES = {
  bpmn: ["start", "end", "task", "gateway", "event"],
  "state-machine": ["start", "end", "state"],
};

function readJson(path, fallback) {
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

export function validateDiagramSpec(spec) {
  const errors = [];
  if (!spec || typeof spec !== "object") return { ok: false, errors: ["спека не объект"], type: null };
  const type = String(spec.diagram || "");
  if (!NODE_TYPES[type]) errors.push(`diagram должен быть bpmn|state-machine (сейчас "${type}")`);
  const nodes = Array.isArray(spec.nodes) ? spec.nodes : [];
  const edges = Array.isArray(spec.edges) ? spec.edges : [];
  if (!nodes.length) errors.push("нет nodes");
  const ids = new Set();
  const allowed = NODE_TYPES[type] || [];
  for (const n of nodes) {
    const id = String(n?.id || "");
    if (!id) errors.push("узел без id");
    else if (ids.has(id)) errors.push(`дублирующийся id узла: ${id}`);
    else ids.add(id);
    if (allowed.length && !allowed.includes(String(n?.type || ""))) errors.push(`${id || "?"}: недопустимый type "${n?.type}" для ${type}`);
  }
  for (const e of edges) {
    const from = String(e?.from || "");
    const to = String(e?.to || "");
    if (!ids.has(from)) errors.push(`ребро ссылается на неизвестный from: ${from || "?"}`);
    if (!ids.has(to)) errors.push(`ребро ссылается на неизвестный to: ${to || "?"}`);
  }
  if (type === "bpmn") {
    if (!nodes.some((n) => n.type === "start")) errors.push("BPMN: нет start-события");
    if (!nodes.some((n) => n.type === "end")) errors.push("BPMN: нет end-события");
  }
  if (type === "state-machine") {
    if (!nodes.some((n) => n.type === "start")) errors.push("state-machine: нет начального start-состояния");
    if (!edges.length) errors.push("state-machine: нет переходов");
  }
  const lanes = Array.isArray(spec.lanes) ? spec.lanes : [];
  if (lanes.length) {
    const laneIds = new Set(lanes.map((l) => String(l?.id || "")));
    for (const n of nodes) if (n?.lane && !laneIds.has(String(n.lane))) errors.push(`${n.id}: lane "${n.lane}" не объявлен`);
  }
  return { ok: errors.length === 0, errors, type: NODE_TYPES[type] ? type : null };
}

export function listDiagramSpecs(workspace, diagramsDir = "diagrams") {
  const root = resolve(workspace, diagramsDir);
  if (!existsSync(root)) return [];
  const out = [];
  const walk = (dir) => {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const abs = join(dir, ent.name);
      if (ent.isDirectory()) walk(abs);
      else if (extname(ent.name).toLowerCase() === ".json") {
        const spec = readJson(abs, null);
        if (spec && Array.isArray(spec.nodes)) {
          out.push({ abs, rel: relative(workspace, abs).replace(/\\/g, "/"), spec });
        }
      }
    }
  };
  walk(root);
  return out.sort((a, b) => a.rel.localeCompare(b.rel));
}

export function renderDiagram({ workspace, specPath, outSvg, outPng, log = () => {} }) {
  const script = join(workspace, "tools", "vision_render.py");
  if (!existsSync(script)) throw new Error(`нет ${relative(workspace, script)} (скопируй из workspace-template/tools)`);
  const results = [];
  for (const [out, extra] of [[outSvg, []], [outPng, []]]) {
    mkdirSync(dirname(out), { recursive: true });
    const r = spawnSync("python", [script, specPath, out, ...extra], { cwd: workspace, encoding: "utf8" });
    if (r.status !== 0) throw new Error(`vision_render.py -> ${basename(out)}: ${(r.stderr || r.stdout || r.error?.message || "ошибка").trim().slice(0, 400)}`);
    results.push(out);
  }
  log(`[vision] render ${basename(specPath)} -> ${results.map((x) => basename(x)).join(", ")}`);
  return results;
}

export function visionSlotFor(slots, diagramType) {
  const pos = (slots || []).filter((s) => s.position === "vision-verifier");
  return pos.find((s) => s.specialization === `${diagramType}-vision`) || pos.find((s) => s.specialization === diagramType) || (pos.length === 1 ? pos[0] : null);
}

export function buildVisionPrompt({ item, slot, ws, ticketText = "", planText = "", pngRel = "" }) {
  const spec = item.spec;
  const nodes = (spec.nodes || []).map((n) => `${n.id}[${n.type}]${n.name ? " " + n.name : ""}`).join("; ");
  const edges = (spec.edges || []).map((e) => `${e.from}->${e.to}${e.label ? " (" + e.label + ")" : ""}`).join("; ");
  return [
    `FACTORY-TICKET {"ticket":"${spec.ticket || basename(item.rel, ".json")}","slot":"${slot.id}","stage":"vision"}`,
    `Диаграмма: ${spec.title || basename(item.rel)} (тип: ${spec.diagram}), файл ${item.rel}; рендер PNG приложен: ${pngRel}.`,
    `Спецификация: nodes: ${nodes}; edges: ${edges}; lanes: ${(spec.lanes || []).map((l) => `${l.id}=${l.name || ""}`).join(", ") || "нет"}.`,
    ticketText ? `Тикет:\n${ticketText.slice(0, 2200)}` : "Тикет не привязан — сверяй внутреннюю согласованность диаграммы.",
    planText ? `План:\n${planText.slice(0, 1800)}` : "",
    "Задача: по приложенному изображению проверь, что все узлы/переходы отрисованы, подписи читаемы, поток соответствует тикету/плану (для BPMN — start/end/шлюзы, для state-machine — начальное состояние и переходы). Ничего не меняй и не запускай код.",
    "Верни короткий JSON без лишнего текста:",
    '{"verdict":"pass|fail","stage":"vision","diagram":"' + item.rel + '","missing":[],"reasons":[]}',
  ]
    .filter(Boolean)
    .join("\n");
}

export function parseVisionVerdict(text) {
  const j = extractJsonObject(text);
  if (!j || !["pass", "fail"].includes(String(j.verdict))) return null;
  return {
    verdict: String(j.verdict),
    diagram: j.diagram ? String(j.diagram) : "",
    missing: Array.isArray(j.missing) ? j.missing.map(String) : [],
    reasons: Array.isArray(j.reasons) ? j.reasons.map(String) : [],
  };
}

function fileSig(parts) {
  return createHash("sha1").update(parts.join("\u0000")).digest("hex");
}

export function loadVisionConfig(root, env = process.env) {
  const cfg = readJson(join(root, "config", "vision.json"), {});
  return {
    baseUrl: env.VISION_BASE_URL || cfg.baseUrl || "",
    model: env.VISION_MODEL || cfg.model || "qwen4",
    maxTokens: Number(env.VISION_MAX_TOKENS || cfg.maxTokens || 600),
    temperature: cfg.temperature ?? 0,
    timeoutMs: Number(cfg.timeoutMs || 120000),
    fallbackToSlot: cfg.fallbackToSlot === true,
  };
}

// Прямой вызов локального vision-эндпоинта (OpenAI-compatible): без системного промпта OpenCode
// (~18-20k токенов), поэтому помещается в n_ctx=12288 и не уходит в цикл компактации.
export async function callLocalVision({ cfg, prompt, pngPath, fetchImpl = fetch }) {
  const b64 = readFileSync(pngPath).toString("base64");
  const url = `${String(cfg.baseUrl).replace(/\/$/, "")}/chat/completions`;
  const res = await fetchImpl(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: cfg.model,
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: prompt },
            { type: "image_url", image_url: { url: `data:image/png;base64,${b64}` } },
          ],
        },
      ],
      max_tokens: cfg.maxTokens,
      temperature: cfg.temperature,
    }),
    signal: typeof AbortSignal?.timeout === "function" ? AbortSignal.timeout(cfg.timeoutMs) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`vision endpoint HTTP ${res.status}: ${text.slice(0, 300)}`);
  let j;
  try {
    j = JSON.parse(text);
  } catch {
    throw new Error(`vision endpoint вернул не JSON: ${text.slice(0, 200)}`);
  }
  const content = j.choices?.[0]?.message?.content;
  if (!content) throw new Error(`vision endpoint пустой content: ${text.slice(0, 200)}`);
  return { text: String(content), usage: j.usage || null };
}

export async function visionTick({
  dispatcher,
  apply = false,
  diagramsDir = "diagrams",
  stateDir = null,
  statePath = null,
  visionCfg = null,
  fetchImpl = fetch,
  log = () => {},
}) {
  const workspace = dispatcher.workspace;
  const rootState = stateDir || join(dispatcher.root || workspace, dispatcher.factory?.stateDir || "state");
  const artDir = join(rootState, "vision");
  const ledgerPath = statePath || join(rootState, "vision.json");
  const cfg = visionCfg === null ? loadVisionConfig(dispatcher.root || workspace) : visionCfg;
  const ledger = readJson(ledgerPath, {});
  const specs = listDiagramSpecs(workspace, diagramsDir);
  const res = { ok: true, items: specs.length, processed: 0, passed: 0, failed: 0, unchanged: 0, skipped: 0, errors: 0, results: [] };
  for (const item of specs) {
    const name = item.rel;
    const v = validateDiagramSpec(item.spec);
    if (!v.ok) {
      res.errors++;
      log(`[vision] ${name}: невалидная спека: ${v.errors.join("; ")}`);
      continue;
    }
    const ticketId = item.spec.ticket || null;
    let ticketText = "";
    let planText = "";
    if (ticketId) {
      ticketText = readText(join(workspace, "team", "tickets", `${ticketId}.md`));
      const planRef = parseFrontMatter(ticketText).fields.plan_ref;
      if (planRef) planText = readText(join(workspace, planRef.replace(/^["']|["']$/g, "")));
    }
    const slot = visionSlotFor(dispatcher.slots, item.spec.diagram);
    if (!slot) {
      res.skipped++;
      log(`[vision] ${name}: нет слота vision-verifier для ${item.spec.diagram}`);
      continue;
    }
    const rendererHash = createHash("sha1").update(readText(join(workspace, "tools", "vision_render.py"))).digest("hex");
    const sig = fileSig([JSON.stringify(item.spec), ticketText, planText, slot.id, rendererHash, cfg.baseUrl || "", cfg.model || ""]);
    if (ledger[name]?.sig === sig) {
      res.unchanged++;
      continue;
    }
    if (!apply) {
      res.processed++;
      log(`[vision] dry ${name} (${item.spec.diagram}) -> ${slot.id}`);
      res.results.push({ name, slot: slot.id, dry: true });
      continue;
    }
    let state;
    try {
      state = dispatcher.requireActiveSlot(slot.id);
    } catch (e) {
      res.skipped++;
      log(`[vision] ${name}: слот ${slot.id} не active (${e.message})`);
      continue;
    }
    let outSvg;
    let outPng;
    try {
      outSvg = join(artDir, `${basename(name, ".json")}.svg`);
      outPng = join(artDir, `${basename(name, ".json")}.png`);
      renderDiagram({ workspace, specPath: item.abs, outSvg, outPng, log });
    } catch (e) {
      res.errors++;
      res.ok = false;
      log(`[vision] ${name}: рендер не удался: ${e.message}`);
      continue;
    }
    const pngRel = relative(workspace, outPng).replace(/\\/g, "/");
    const prompt = buildVisionPrompt({ item, slot, ws: workspace, ticketText, planText, pngRel });
    res.processed++;
    let reply = "";
    let engine = "slot";
    let usage = null;
    if (cfg.baseUrl) {
      try {
        const direct = await callLocalVision({ cfg, prompt, pngPath: outPng, fetchImpl });
        reply = direct.text;
        usage = direct.usage;
        engine = `${cfg.model}-direct`;
        log(`[vision] ${name}: ${slot.id} -> ${cfg.model} напрямую (${usage?.prompt_tokens ?? "?"}p/${usage?.completion_tokens ?? "?"}c)`);
      } catch (e) {
        log(`[vision] ${name}: прямой ${cfg.model} не ответил (${e.message})`);
        if (!cfg.fallbackToSlot) {
          res.errors++;
          res.ok = false;
          ledger[name] = { sig, slot: slot.id, verdict: "error", engine: `${cfg.model}-direct`, error: e.message.slice(0, 300), png: pngRel, at: new Date().toISOString() };
          continue;
        }
      }
    }
    let sessionID = state.sessionID;
    if (!reply) {
      // Fallback: свежая мини-сессия без 105 скиллов/AGENTS.md workspace (но системный промпт OpenCode ~18-20k
      // может не влезть в n_ctx локальной модели — предпочитаем прямой вызов выше).
      if (dispatcher.client?.createSession) {
        const sandbox = join(rootState, "vision", "session");
        const agentSrc = [join(dispatcher.root || workspace, "templates", "agents", "factory-verifier.md"), join(workspace, "templates", "agents", "factory-verifier.md")].find((p) => existsSync(p));
        if (agentSrc) {
          try {
            mkdirSync(join(sandbox, ".opencode", "agents"), { recursive: true });
            writeFileSync(join(sandbox, ".opencode", "agents", "factory-verifier.md"), readFileSync(agentSrc, "utf8"), "utf8");
            const fresh = await dispatcher.client.createSession({
              title: `vision:${basename(name, ".json")}`,
              agent: state.agent || "factory-verifier",
              model: { providerID: state.providerID, id: state.modelID },
              location: { directory: sandbox },
              permissions: state.permissions,
              metadata: { factory: { slot: slot.id, position: slot.position, specialization: slot.specialization, ephemeral: "vision" } },
            });
            if (fresh?.id) sessionID = fresh.id;
          } catch (e) {
            log(`[vision] ${name}: новая сессия не создана (${e.message}), использую сессию слота`);
          }
        } else {
          log(`[vision] ${name}: нет templates/agents/factory-verifier.md — использую сессию слота`);
        }
      }
      const files = [{ uri: `data:image/png;base64,${readFileSync(outPng).toString("base64")}`, name: `${basename(name, ".json")}.png`, description: `Рендер ${name}` }];
      try {
        reply = await dispatcher.ask(sessionID, prompt, files);
        engine = "slot-fallback";
      } catch (e) {
        res.errors++;
        res.ok = false;
        log(`[vision] ${name}: ${slot.id} не ответил: ${e.message}`);
        continue;
      }
    }
    const verdict = parseVisionVerdict(reply);
    if (!verdict) {
      res.failed++;
      ledger[name] = { sig, slot: slot.id, verdict: "fail", engine, missing: ["модель не вернула JSON-вердикт"], reasons: [String(reply).replace(/\s+/g, " ").slice(0, 300)], png: pngRel, at: new Date().toISOString() };
      log(`[vision] ${name}: без JSON-вердикта (${engine})`);
    } else {
      if (verdict.verdict === "pass") res.passed++;
      else res.failed++;
      ledger[name] = { sig, slot: slot.id, ...verdict, engine, png: pngRel, at: new Date().toISOString() };
      log(`[vision] ${name}: ${verdict.verdict} (${engine})${verdict.missing.length ? " missing=" + verdict.missing.join("; ") : ""}${verdict.reasons.length ? " reasons=" + verdict.reasons.join("; ").slice(0, 240) : ""}`);
    }
    res.results.push({ name, slot: slot.id, ...(verdict || { verdict: "error" }), engine, png: pngRel });
  }
  if (apply && res.processed) {
    mkdirSync(dirname(ledgerPath), { recursive: true });
    writeFileSync(ledgerPath, JSON.stringify(ledger, null, 2) + "\n", "utf8");
  }
  return res;
}
