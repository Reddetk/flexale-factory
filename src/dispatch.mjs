import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ensureBranchAndMr, getMrEvidence, ticketMrFiles } from "./gitlab-auto.mjs";
import { checkR07 } from "./r07.mjs";
import { formatFormalEvidence, loadFormalConfig, requestedFormalBackend, runFormalCheck } from "./formal.mjs";

export function parseFrontMatter(text) {
  const m = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!m) return { fields: {}, body: text };
  const fields = {};
  for (const line of m[1].split(/\r?\n/)) {
    if (!line || /^\s/.test(line) || line.trim().startsWith("#")) continue;
    const i = line.indexOf(":");
    if (i < 0) continue;
    const key = line.slice(0, i).trim();
    let val = line.slice(i + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1);
    fields[key] = val;
  }
  return { fields, body: text.slice(m[0].length) };
}

export function setFrontMatterField(text, key, value) {
  const m = /^(\uFEFF?---\r?\n)([\s\S]*?)(\r?\n---\r?\n?)/.exec(text);
  if (!m) throw new Error("нет YAML-шапки");
  const re = new RegExp(`^${key}:.*$`, "m");
  let raw = m[2];
  if (re.test(raw)) raw = raw.replace(re, `${key}: ${value}`);
  else raw = raw.replace(/\s*$/, "") + `\n${key}: ${value}`;
  return m[1] + raw + m[3] + text.slice(m[0].length);
}

export function extractJsonObject(text) {
  const blocks = [...String(text).matchAll(/```(?:json)?\s*([\s\S]*?)```/g)].map((m) => m[1].trim());
  const sources = [...blocks.reverse(), String(text)];
  for (const c of sources) {
    try {
      const j = JSON.parse(c);
      if (j && typeof j === "object") return j;
    } catch {
      /* ищем ниже по скобкам */
    }
    for (let i = 0; i < c.length; i++) {
      if (c[i] !== "{") continue;
      let depth = 0;
      let inStr = false;
      let esc = false;
      for (let k = i; k < c.length; k++) {
        const ch = c[k];
        if (inStr) {
          if (esc) esc = false;
          else if (ch === "\\") esc = true;
          else if (ch === '"') inStr = false;
        } else if (ch === '"') inStr = true;
        else if (ch === "{") depth++;
        else if (ch === "}") {
          depth--;
          if (depth === 0) {
            try {
              const j = JSON.parse(c.slice(i, k + 1));
              if (j && typeof j === "object" && ("verdict" in j || "stage" in j)) return j;
            } catch {
              /* not json */
            }
            break;
          }
        }
      }
    }
  }
  return null;
}

export function planStepNumbers(planText) {
  const m = /^##\s+2\.\s*Plan\b.*$/m.exec(planText);
  if (!m) return [];
  const rest = planText.slice(m.index + m[0].length);
  const end = /^(?:###\s+2\.1|##\s+3\.)/m.exec(rest);
  const block = end ? rest.slice(0, end.index) : rest;
  return [...new Set([...block.matchAll(/^\|\s*(\d+)\s*\|/gm)].map((x) => Number(x[1])))];
}

export function planCore(planText) {
  const body = parseFrontMatter(planText).body;
  const i = body.search(/^##\s+3\./m);
  return i >= 0 ? body.slice(0, i) : body;
}

export function decomposeBlock(planText) {
  const m = /^###\s+2\.1.*$/m.exec(planText);
  if (!m) return "";
  const rest = planText.slice(m.index + m[0].length);
  const end = /^(?:##\s|###\s)/m.exec(rest);
  return m[0] + "\n" + (end ? rest.slice(0, end.index) : rest);
}

export function stepBlock(planText, n) {
  const re = new RegExp(`^###\\s+Шаг\\s+${n}\\b.*$`, "m");
  const m = re.exec(planText);
  if (!m) return "";
  const rest = planText.slice(m.index + m[0].length);
  const end = /^(?:###\s|##\s)/m.exec(rest);
  return m[0] + "\n" + (end ? rest.slice(0, end.index) : rest);
}

export function appendVerdict(planText, verdict) {
  const sep = planText.endsWith("\n") ? "" : "\n";
  return `${planText}${sep}\n\`\`\`json\n${JSON.stringify(verdict)}\n\`\`\`\n`;
}

export function verdictsIn(planText) {
  return [...planText.matchAll(/```json\s*(\{[\s\S]*?\})\s*```/g)].flatMap((m) => {
    try {
      return [JSON.parse(m[1])];
    } catch {
      return [];
    }
  });
}

export function runGateCmd(workspace, ticketRel, stage, root = null) {
  const env = { ...process.env };
  if (root) env.FACTORY_ADRS_FILE = resolve(root, "config", "adrs.json");
  const r = spawnSync("python", ["tools/protocol_gate.py", ticketRel, "--stage", stage], {
    cwd: workspace,
    encoding: "utf8",
    env,
  });
  return { ok: r.status === 0, output: `${r.stdout || ""}${r.stderr || ""}`.trim() };
}

export function phaseForState(state, map = {}) {
  const s = String(state || "").trim().toLowerCase();
  const defaults = {
    "in dev": "build",
    "in qa": "accept",
    done: "close",
  };
  const table = { ...defaults, ...map };
  for (const [k, v] of Object.entries(table)) {
    if (k.toLowerCase() === s) return v;
  }
  return null;
}

export function buildDodPrompt({ ticketId, dodSlotId, mrEvidence = null, formalEvidence = null }) {
  const evidence = mrEvidence ? JSON.stringify(mrEvidence).slice(0, 2500) : "MR evidence не передан (MR не создавался или недоступен)";
  return [
    `FACTORY-DOD {"ticket":"${ticketId}","slot":"${dodSlotId}","stage":"dod-check"}`,
    "Проверь Definition of Done по config/criteria/dod.json (team/criteria/dod.json): AC закрыты, evidence с командами/результатами/датой, reviewed_by ≠ owner, verifier pass, контракт/секреты/хвосты. Не меняй state тикета.",
    "Если в проекте отдельный GitLab-проект для авто-ветки/MR (локальный workspace git может быть другим репозиторием), оценивай D-09 (ветка/MR) и D-04 (diff) по переданным фактам GitLab MR ниже, а не по локальному git workspace.",
    `GitLab MR evidence: ${evidence}`,
    ...(formalEvidence ? [`Formal verification evidence: ${formalEvidence}`] : []),
    "Ответь коротко: pass/fail и чего не хватает (advisory).",
  ].join("\n");
}

function pluralSteps(steps) {
  return steps.length ? steps.join(", ") : "—";
}

export class Dispatcher {
  constructor({
    root,
    workspace,
    slots,
    factory,
    client,
    gate = runGateCmd,
    sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
    log = () => {},
    boards = null,
    planeBoard = null,
    formalRunner = null,
    stateDir = null,
    projectKey = null,
  }) {
    this.root = root;
    this.workspace = workspace;
    this.slots = slots;
    this.slotById = new Map(slots.map((s) => [s.id, s]));
    this.factory = factory;
    this.boards = boards;
    this.planeBoard = planeBoard;
    this.client = client;
    this.gate = (ws, tr, st) => gate(ws, tr, st, this.root);
    this.sleep = sleep;
    this.log = log;
    this.formalRunner = formalRunner;
    this._stateDir = stateDir;
    this.projectKey = projectKey;
  }

  get stateDir() {
    return this._stateDir ? resolve(this.root, this._stateDir) : resolve(this.root, this.factory.stateDir || "state");
  }
  get slotsDir() {
    return join(this.stateDir, "workplaces");
  }
  get runsDir() {
    return join(this.stateDir, "runs");
  }
  runPath(ticketId) {
    return join(this.runsDir, `${ticketId}.json`);
  }
  readRun(ticketId) {
    const f = this.runPath(ticketId);
    if (!existsSync(f)) return { ticket: ticketId, phases: {} };
    try {
      return JSON.parse(readFileSync(f, "utf8"));
    } catch {
      return { ticket: ticketId, phases: {} };
    }
  }
  writeRun(run) {
    mkdirSync(this.runsDir, { recursive: true });
    run.updatedAt = new Date().toISOString();
    writeFileSync(this.runPath(run.ticket), JSON.stringify(run, null, 2) + "\n", "utf8");
  }
  readTicket(ticketId) {
    const rel = `team/tickets/${ticketId}.md`;
    const abs = join(this.workspace, rel);
    if (!existsSync(abs)) throw new Error(`нет тикета ${rel}`);
    const text = readFileSync(abs, "utf8");
    return { rel, abs, text, ...parseFrontMatter(text) };
  }
  readPlan(planRel) {
    const abs = join(this.workspace, planRel);
    if (!existsSync(abs)) throw new Error(`нет плана ${planRel}`);
    const text = readFileSync(abs, "utf8");
    return { rel: planRel, abs, text, ...parseFrontMatter(text) };
  }
  slotState(slotId) {
    const f = join(this.slotsDir, `${slotId}.json`);
    if (!existsSync(f)) return null;
    try {
      return JSON.parse(readFileSync(f, "utf8"));
    } catch {
      return null;
    }
  }
  requireActiveSlot(slotId) {
    const st = this.slotState(slotId);
    if (!st) throw new Error(`слот ${slotId} не нанят (нужен hire)`);
    if (st.status !== "active") throw new Error(`слот ${slotId} не active (status=${st.status}; нужен teach/onboarding)`);
    return st;
  }
  resolveWorkerSlot(ticketFields) {
    const OWNER_ALIASES = {
      "product-owner": "product-manager",
      developer: "backend-dev",
      designer: "ui-designer",
      researcher: "discovery-researcher",
      orchestrator: "product-manager",
    };
    const rawOwner = ticketFields.owner || "";
    const owner = OWNER_ALIASES[rawOwner] || rawOwner;
    const area = ticketFields.area || ticketFields.slot || "";
    const candidates = [area, owner].filter(Boolean);
    for (const c of candidates) {
      if (this.slotById.has(c)) return this.slotById.get(c);
    }
    if (owner) {
      const matches = this.slots.filter((s) => s.position === owner);
      if (matches.length === 1) return matches[0];
      if (matches.length > 1) {
        const active = matches.filter((s) => this.slotState(s.id)?.status === "active");
        if (active.length) return active[0];
      }
    }
    throw new Error(`не выбран слот: укажи area=<slot-id> или owner=<слот или позиция с 1 слотом> (owner=${rawOwner || "?"})`);
  }
  async ask(sessionID, text, files = null) {
    const since = Date.now() - 1000;
    await this.client.prompt(sessionID, text, files);
    for (let i = 0; i < 5; i++) {
      await this.client.waitSession(sessionID);
      const msgs = await this.client.messages(sessionID);
      const recent = (msgs || []).filter((x) => (x.time?.created ?? 0) >= since);
      const m = recent.find((x) => x.type === "assistant");
      if (m) {
        if (m.error || m.finish === "error") {
          const errMsg = m.error?.message || m.finish || "error";
          const hint = /context window|max_tokens|fit-max-tokens/i.test(errMsg) ? " (переполнение контекста)" : "";
          throw new Error(`ассистент вернул ошибку${hint}: ${String(errMsg).slice(0, 300)}`);
        }
        const out = (m.content || []).filter((c) => c.type === "text").map((c) => c.text).join("\n").trim();
        if (out) return out;
      }
      // Цикл компактации или падение сессии: не ждём 5 итераций, выходим сразу с причиной.
      const failed = recent.find((x) => (x.type === "idle" && x.outcome === "failed") || (x.type === "compaction" && x.status === "failed") || x.error);
      if (failed) {
        const errMsg = failed.error?.message || failed.message || failed.reason || failed.outcome || failed.status || "failed";
        const hint = /context window|max_tokens|fit-max-tokens/i.test(errMsg) ? " (переполнение контекста)" : /compaction/i.test(String(failed.type) + errMsg) ? " (компактация не удалась)" : "";
        throw new Error(`сессия ${sessionID} упала${hint}: ${String(errMsg).slice(0, 300)}`);
      }
      await this.sleep(500);
    }
    throw new Error(`нет ответа ассистента от сессии ${sessionID}`);
  }
  gateOrThrow(ticketRel, stage) {
    const r = this.gate(this.workspace, ticketRel, stage);
    if (!r.ok) throw new Error(`гейт ${stage} не пройден:\n${r.output.slice(0, 1500)}`);
    return r;
  }
  ticketState(ticketId) {
    const p = join(this.workspace, "team", "tickets", `${ticketId}.md`);
    return parseFrontMatter(readFileSync(p, "utf8")).fields.state || "";
  }
  async currentState(ticketId) {
    if (this.planeBoard) {
      const st = await this.planeBoard.getTicketState(ticketId);
      if (st) return st;
    }
    return this.ticketState(ticketId);
  }
  setTicketState(ticketId, state) {
    const p = join(this.workspace, "team", "tickets", `${ticketId}.md`);
    writeFileSync(p, setFrontMatterField(readFileSync(p, "utf8"), "state", state), "utf8");
  }
  async applyState(ticketId, state) {
    if (this.planeBoard) await this.planeBoard.setTicketState(ticketId, state);
    this.setTicketState(ticketId, state);
  }
  async restoreStateIfChanged(ticketId, expected, run) {
    const now = await this.currentState(ticketId);
    if (now !== expected) {
      await this.applyState(ticketId, expected);
      run.stateGuard = `state "${expected}" -> "${now}" возвращён: двигать тикет может только companion`;
      this.log(`[companion] ${ticketId}: ${run.stateGuard}`);
    }
  }
  async prepare() {
    if (this.planeBoard) await this.planeBoard.sync();
  }
  allocatePlanRel() {
    const dir = join(this.workspace, "team", "plans");
    const nums = existsSync(dir)
      ? readdirSync(dir).map((f) => /^P-(\d+)\.md$/.exec(f)).filter(Boolean).map((m) => Number(m[1]))
      : [];
    const next = (nums.length ? Math.max(...nums) : 0) + 1;
    return `team/plans/P-${String(next).padStart(4, "0")}.md`;
  }

  planPrompt({ ticketId, slot, worker, planRel, gateOut, formalNote = "" }) {
    const planId = /P-(\d+)/.exec(planRel)?.[0] || planRel;
    return [
      `FACTORY-TICKET {"ticket":"${ticketId}","slot":"${slot.id}","stage":"plan"}`,
      `Прочитай team/protocol.md, свой фрейм ${slot.frame}, шаблон team/templates/plan.md и тикет team/tickets/${ticketId}.md.`,
      `Создай план ${planRel} по шаблону (если файл уже существует — обнови его, не создавай другой и не меняй путь) со своей YAML-шапкой:`,
      "---",
      `plan: ${planId}`,
      `ticket: ${ticketId}`,
      `role: ${slot.position}`,
      'skill: <загруженный skill или "нет (причина)">',
      `author_model: ${worker.model}`,
      "---",
      "Заполни: Situation; Plan (шаги ≤7, Task/Action/Result/Est); ### 2.1 Декомпозиция (каждый шаг покрыт: Подзадача, DoD-критерий из чек-листа фрейма, команда проверки); Critique (≥4 критерия, pass/condition, без fail); разделы 4–6 по шаблону.",
      `В YAML-шапку тикета team/tickets/${ticketId}.md добавь plan_ref: "${planRel}" (поле state и остальные поля не меняй).`,
      formalNote || "",
      "Не выполняй шаги и не пиши код. Закончи коротким Handoff.",
      gateOut ? `\nПредыдущая попытка не прошла гейт dor. Исправь:\n${gateOut.slice(0, 1200)}` : "",
    ].filter((x) => x !== "").join("\n");
  }
  formalConfig() {
    return loadFormalConfig(this.root);
  }
  formalInstruction(ticketId, fields) {
    const cfg = this.formalConfig();
    const backend = requestedFormalBackend(fields, cfg);
    if (!backend) return "";
    return [
      `Тикет требует формальной верификации (${backend}).`,
      `Создай TLA+-модель по конвенции PDD Kit в ${cfg.modelRoot}/${ticketId}/<Module>.model/:`,
      "<Module>.tla (модель), <Module>Spec.tla (свойства/инварианты), MC<Module>.tla и MC<Module>.cfg (конфигурация TLC с INVARIANT/PROPERTY).",
      `Проверка выполняется командой \`${cfg.command} tool tla tlc <MC>.tla --config <MC>.cfg\`; без PASS гейт formal не пропустит build.`,
      "Если PDD Kit доступен как skill/plugin — используй его; иначе пиши TLA+ вручную и проверь локально.",
    ].join(" ");
  }
  async runFormalGate(ticketId, ticketRel, run, { stage = "build" } = {}) {
    const t = this.readTicket(ticketId);
    const cfg = this.formalConfig();
    const backend = requestedFormalBackend(t.fields, cfg);
    if (!backend) return null;
    if (stage !== "build" && run.formal?.verdict === "pass" && run.formal?.backend === backend) return run.formal;
    const fn = this.formalRunner || ((opts) => runFormalCheck({ ...opts, root: this.root, stateDir: this.stateDir, log: this.log }));
    const result = await fn({
      root: this.root,
      workspace: this.workspace,
      ticketId,
      fields: t.fields,
      config: cfg,
      stateDir: this.stateDir,
      log: this.log,
      run,
    });
    run.formal = result;
    if (!result || !result.ok) {
      const msg = `formal verification (${result?.backend || backend}) ${result?.verdict || "fail"}: ${result?.error || "не пройдена"}`;
      this.log(`[formal] ${ticketId}: ${msg}`);
      throw new Error(msg);
    }
    this.log(`[formal] ${ticketId}: ${result.backend || backend} PASS${result.ledger ? ` (${result.ledger})` : ""}`);
    this.writeRun(run);
    return result;
  }
  fixPlanPrompt(ticketId, slot, issues) {
    return [
      `FACTORY-TICKET {"ticket":"${ticketId}","slot":"${slot.id}","stage":"fix-plan"}`,
      "Проверяющий или гейт не принял план. Исправь только план и plan_ref, не выполняй шаги и не меняй state:",
      issues.slice(0, 1500),
    ].join("\n");
  }
  verifyPrompt({ ticketId, stage, verifier, verifierModel, artifact, criteria }) {
    return [
      `FACTORY-VERIFY {"ticket":"${ticketId}","stage":"${stage}","verifier":"${verifier}"}`,
      "Ты слепой проверяющий: файлы не читай, оценивай только текст ниже по критериям.",
      `Критерии: ${criteria}`,
      "Верни ТОЛЬКО JSON без пояснений вокруг:",
      `{"stage":"${stage}","verdict":"pass|fail","verifier_model":"${verifierModel}","reasons":[],"missing":[]}`,
      "--- АРТЕФАКТ ---",
      artifact,
    ].join("\n");
  }
  normalizeVerdict(reply, expectedStage, verifierModel) {
    const j = extractJsonObject(reply);
    if (!j) throw new Error(`проверяющий не вернул JSON для ${expectedStage}: ${String(reply).slice(0, 300)}`);
    if (!["pass", "fail", "condition"].includes(j.verdict)) throw new Error(`вердикт ${expectedStage} без verdict: ${JSON.stringify(j).slice(0, 200)}`);
    if (!j.verifier_model) throw new Error(`вердикт ${expectedStage} без verifier_model`);
    if (j.verifier_model !== verifierModel) throw new Error(`verifier_model ${j.verifier_model} ≠ ${verifierModel}`);
    return {
      stage: expectedStage,
      verdict: j.verdict === "condition" ? "fail" : j.verdict,
      verifier_model: j.verifier_model,
      reasons: Array.isArray(j.reasons) ? j.reasons : [],
      missing: Array.isArray(j.missing) ? j.missing : [],
    };
  }
  verifierState(role) {
    const verifiers = this.factory.verifiers || {};
    const fallback = { plan: "verifier-plan-critic", decompose: "verifier-decompose-critic", step: "verifier-step-critic" };
    const slotId = verifiers[role] || fallback[role];
    return { slotId, state: this.requireActiveSlot(slotId) };
  }

  async phasePlan(ticketId, ticketRel) {
    const t0 = this.readTicket(ticketId);
    const slot = this.resolveWorkerSlot(t0.fields);
    const worker = this.requireActiveSlot(slot.id);
    let planRel = t0.fields.plan_ref || this.allocatePlanRel();
    let gateOut = "";
    let dorOk = false;
    const formalNote = this.formalInstruction(ticketId, t0.fields);
    for (let round = 1; round <= 2; round++) {
      await this.ask(worker.sessionID, this.planPrompt({ ticketId, slot, worker, planRel, gateOut, formalNote }));
      const g = this.gate(this.workspace, ticketRel, "dor");
      if (g.ok) {
        dorOk = true;
        break;
      }
      gateOut = g.output;
      const t = this.readTicket(ticketId);
      if (t.fields.plan_ref) planRel = t.fields.plan_ref;
    }
    if (!dorOk) throw new Error(`гейт dor не пройден после 2 попыток:\n${gateOut.slice(0, 1200)}`);

    const t1 = this.readTicket(ticketId);
    planRel = t1.fields.plan_ref || planRel;
    let plan = this.readPlan(planRel);

    // --- слепая проверка плана
    let planPassed = false;
    let lastIssues = "";
    for (let round = 1; round <= 2; round++) {
      const { slotId, state: v } = this.verifierState("plan");
      const reply = await this.ask(
        v.sessionID,
        this.verifyPrompt({
          ticketId,
          stage: "plan",
          verifier: slotId,
          verifierModel: v.model,
          criteria: "план покрывает AC и DoR/DoD; Situation ясна; шаги ≤7 с проверяемым Result; критика без fail; skill назван; состояние тикета не менялось",
          artifact: plan.body,
        }),
      );
      const vd = this.normalizeVerdict(reply, "plan", v.model);
      plan = { ...plan, text: appendVerdict(plan.text, vd) };
      writeFileSync(plan.abs, plan.text, "utf8");
      const g = this.gate(this.workspace, ticketRel, "plan");
      if (g.ok) {
        planPassed = true;
        break;
      }
      lastIssues = `${JSON.stringify(vd.missing || [])} ${JSON.stringify(vd.reasons || [])}\n${g.output}`;
      await this.ask(worker.sessionID, this.fixPlanPrompt(ticketId, slot, lastIssues));
      const gd = this.gate(this.workspace, ticketRel, "dor");
      if (!gd.ok) throw new Error(`план развалил dor при исправлении:\n${gd.output.slice(0, 1000)}`);
      plan = this.readPlan(planRel);
    }
    if (!planPassed) throw new Error(`гейт plan не пройден после 2 попыток:\n${lastIssues.slice(0, 1000)}`);

    // --- слепая проверка декомпозиции
    let decPassed = false;
    lastIssues = "";
    for (let round = 1; round <= 2; round++) {
      plan = this.readPlan(planRel);
      const { slotId, state: v } = this.verifierState("decompose");
      const steps = planStepNumbers(plan.text);
      const reply = await this.ask(
        v.sessionID,
        this.verifyPrompt({
          ticketId,
          stage: "decompose",
          verifier: slotId,
          verifierModel: v.model,
          criteria: `каждый шаг (${pluralSteps(steps)}) покрыт подзадачей; DoD-критерий наблюдаемый (не «сделано»); есть команда проверки; AC тикета / done_when отражены в декомпозиции явно`,
          artifact: `${decomposeBlock(plan.text)}\n\n--- КОНТЕКСТ ПЛАНА (Situation, AC, шаги) ---\n${planCore(plan.text)}`,
        }),
      );
      const vd = this.normalizeVerdict(reply, "decompose", v.model);
      plan = { ...plan, text: appendVerdict(plan.text, vd) };
      writeFileSync(plan.abs, plan.text, "utf8");
      const g = this.gate(this.workspace, ticketRel, "decompose");
      if (g.ok) {
        decPassed = true;
        break;
      }
      lastIssues = `${JSON.stringify(vd.missing || [])} ${JSON.stringify(vd.reasons || [])}\n${g.output}`;
      await this.ask(worker.sessionID, this.fixPlanPrompt(ticketId, slot, lastIssues));
      plan = this.readPlan(planRel);
    }
    if (!decPassed) throw new Error(`гейт decompose не пройден после 2 попыток:\n${lastIssues.slice(0, 1000)}`);
    this.log(`[plan] ${ticketId}: DOR, PLAN, DECOMPOSE — pass`);
  }

  async phaseExecute(ticketId, ticketRel) {
    this.gateOrThrow(ticketRel, "decompose");
    const t = this.readTicket(ticketId);
    const slot = this.resolveWorkerSlot(t.fields);
    const worker = this.requireActiveSlot(slot.id);
    const planRel = t.fields.plan_ref;
    let plan = this.readPlan(planRel);
    const steps = planStepNumbers(plan.text);
    if (!steps.length) throw new Error(`в плане ${planRel} нет шагов`);

    for (const n of steps) {
      plan = this.readPlan(planRel);
      const existing = verdictsIn(plan.text).filter((v) => v.stage === `step-${n}`);
      if (existing.length && existing.at(-1).verdict === "pass") continue;

      let stepPassed = false;
      let issues = "";
      for (let round = 1; round <= 2; round++) {
        const stepPrompt = [
          `FACTORY-TICKET {"ticket":"${ticketId}","slot":"${slot.id}","stage":"step-${n}"}`,
          `Выполни ТОЛЬКО шаг ${n} плана ${planRel} по team/protocol.md и своему фрейму ${slot.frame}.`,
          `Заполни в плане блок «### Шаг ${n}»: S (что было), T (что требовалось), A (что сделал: файлы, команды), R (результат: вывод/числа). Запусти команду проверки из декомпозиции.`,
          "Не трогай другие шаги, не меняй state и board. Верни короткий Handoff.",
          issues ? `\nПредыдущая попытка не принята:\n${issues.slice(0, 1200)}` : "",
        ].join("\n");
        await this.ask(worker.sessionID, stepPrompt);
        plan = this.readPlan(planRel);
        const stepText = stepBlock(plan.text, n);
        if (!stepText.trim()) {
          issues = `нет блока «### Шаг ${n}» в плане`;
          continue;
        }
        const { slotId, state: v } = this.verifierState("step");
        const reply = await this.ask(
          v.sessionID,
          this.verifyPrompt({
            ticketId,
            stage: `step-${n}`,
            verifier: slotId,
            verifierModel: v.model,
            criteria: `шаг ${n} плана выполнен; блок STAR заполнен фактами; DoD-критерий и команда проверки из декомпозиции подтверждены`,
            artifact: `ШАГ ${n} ПЛАНА:\n${stepText}\n\nДЕКОМПОЗИЦИЯ:\n${decomposeBlock(plan.text)}`,
          }),
        );
        const vd = this.normalizeVerdict(reply, `step-${n}`, v.model);
        plan = { ...plan, text: appendVerdict(plan.text, vd) };
        writeFileSync(plan.abs, plan.text, "utf8");
        if (vd.verdict === "pass") {
          stepPassed = true;
          break;
        }
        issues = `${JSON.stringify(vd.missing || [])} ${JSON.stringify(vd.reasons || [])}`;
      }
      if (!stepPassed) throw new Error(`шаг ${n} не прошёл проверку после 2 попыток: ${issues.slice(0, 800)}`);
    }
    this.gateOrThrow(ticketRel, "steps");
    this.log(`[execute] ${ticketId}: шаги ${pluralSteps(steps)} — pass`);
  }

  async phaseAccept(ticketId, ticketRel, run = null) {
    this.gateOrThrow(ticketRel, "steps");
    const activeRun = run || this.readRun(ticketId);
    try {
      await this.runFormalGate(ticketId, ticketRel, activeRun, { stage: "accept" });
    } catch (e) {
      e.qaReply = `Formal verification failed: ${e.message}`;
      e.gateIssues = e.message;
      throw e;
    }
    const t = this.readTicket(ticketId);
    const qaSlotId = this.factory.qaSlot || "qa-manual-explorer-1";
    const qa = this.requireActiveSlot(qaSlotId);
    const planRel = t.fields.plan_ref;
    let issues = "";
    let reply = "";
    for (let round = 1; round <= 2; round++) {
      const prompt = [
        `FACTORY-TICKET {"ticket":"${ticketId}","slot":"${qaSlotId}","stage":"accept"}`,
        `Проверь финальную приёмку тикета ${ticketId} после MR (gate done; DoD — готовность к PR — уже должна быть подтверждена по team/dod.md, DoR — готовность к спринту — отдельная сущность team/dor.md): тикет team/tickets/${ticketId}.md, план ${planRel} (если plan_ref пуст — найди по тикету).`,
        `Заполни в тикете раздел «## Доказательства» строками «команда | результат | дата» по реально выполненным проверкам. В YAML-шапку тикета добавь reviewed_by: ${qaSlotId} и verifier: "pass (DoD)", но только если проверка действительно пройдена.`,
        "Поле state не меняй, тикет на доске не двигай. Если что-то не подтверждено — не подписывай, напиши чего не хватает в ответе.",
        issues ? `\nПредыдущая попытка не принята гейтом:\n${issues.slice(0, 1200)}` : "",
      ].join("\n");
      reply = await this.ask(qa.sessionID, prompt);
      const g = this.gate(this.workspace, ticketRel, "done");
      if (g.ok) {
        this.log(`[accept] ${ticketId}: DoD — pass`);
        const dodSlotId = this.factory.dodSlot || "dod-agent-dod-criteria";
        try {
          const dod = this.requireActiveSlot(dodSlotId);
          let mrEvidence = null;
          const runState = this.readRun(ticketId);
          if (runState.gitlab?.iid) {
            try {
              mrEvidence = await getMrEvidence({ iid: runState.gitlab.iid });
            } catch (e) {
              this.log(`[accept] ${ticketId}: GitLab MR evidence не получен (${e.message})`);
              mrEvidence = runState.gitlab;
            }
          }
          const dodReply = await this.ask(dod.sessionID, buildDodPrompt({ ticketId, dodSlotId, mrEvidence, formalEvidence: formatFormalEvidence(activeRun.formal) || null }));
          this.log(`[accept] ${ticketId}: dod-agent — ${String(dodReply).replace(/\s+/g, " ").slice(0, 220)}`);
        } catch (e) {
          this.log(`[accept] ${ticketId}: dod-agent не вызван (${e.message})`);
        }
        return { ok: true, reply };
      }
      issues = g.output;
    }
    const err = new Error(`гейт done не пройден после 2 попыток:\n${issues.slice(0, 1200)}`);
    err.qaReply = reply;
    err.gateIssues = issues;
    throw err;
  }

  async runPhase(ticketId, phase) {
    const ticketRel = `team/tickets/${ticketId}.md`;
    if (!existsSync(join(this.workspace, ticketRel))) throw new Error(`нет тикета ${ticketRel}`);
    if (!["plan", "execute", "prove", "build", "accept", "close"].includes(phase)) throw new Error(`неизвестная фаза ${phase}`);
    const run = this.readRun(ticketId);
    run.ticket = ticketId;
    run.phase = phase;
    const initialState = await this.currentState(ticketId);
    // локальный файл тикета — зеркало состояния Plane (нужен гейтам/линтеру)
    if (this.ticketState(ticketId) !== initialState) this.setTicketState(ticketId, initialState);
    try {
      const r07 = checkR07({ workspace: this.workspace, ticketRel, adrsPath: join(this.root, "config", "adrs.json") });
      if (!r07.ok) throw new Error(r07.errors.join("; "));
      if (phase === "plan") await this.phasePlan(ticketId, ticketRel);
      else if (phase === "execute") await this.phaseExecute(ticketId, ticketRel);
      else if (phase === "build") {
        await this.phasePlan(ticketId, ticketRel);
        await this.phaseExecute(ticketId, ticketRel);
        await this.runFormalGate(ticketId, ticketRel, run, { stage: "build" });
      } else if (phase === "prove") await this.runFormalGate(ticketId, ticketRel, run, { stage: "prove" });
      else if (phase === "accept") await this.phaseAccept(ticketId, ticketRel, run);
      else this.gateOrThrow(ticketRel, "done");

      // исполнитель не двигает тикет: state, изменённый воркером, откатывается
      await this.restoreStateIfChanged(ticketId, initialState, run);
      // companion (проверяющий) дал pass на всех гейтах фазы -> только теперь тикет двигается дальше
      let board = null;
      try {
        board = this.resolveWorkerSlot(parseFrontMatter(readFileSync(join(this.workspace, ticketRel), "utf8")).fields).board;
      } catch {
        /* оставляем глобальный fallback */
      }
      const advanceMap = this.boards?.boards?.[board]?.advance || this.factory.advance || {};
      const target = advanceMap[phase];
      if (target) {
        await this.applyState(ticketId, target);
        run.transitions = run.transitions || [];
        run.transitions.push({ from: initialState, to: target, by: "companion", phase, board, at: new Date().toISOString() });
        this.log(`[companion] ${ticketId}: ${initialState} -> ${target} (критерии подтверждены, board=${board || "?"})`);
      }
      run.phases = run.phases || {};
      run.phases[phase] = { status: "done", at: new Date().toISOString() };
      // Авто-ветка T-NNNN и MR после pass шагов build (только если в шапке тикета задан mr_files).
      if (phase === "build" && this.factory.gitlabAutoMr !== false) {
        try {
          const tf = parseFrontMatter(readFileSync(join(this.workspace, ticketRel), "utf8")).fields;
          const mrFiles = ticketMrFiles(tf);
          if (!mrFiles.length) {
            this.log(`[gitlab-auto] ${ticketId}: mr_files не заданы — ветка/MR не создаются`);
          } else {
            const mr = await ensureBranchAndMr({
              ticketId,
              workspace: this.workspace,
              title: tf.title || "",
              files: mrFiles,
              description: [`Тикет ${ticketId}: ${tf.title || ""}`, tf.done_when ? `Критерий: ${tf.done_when}` : "", `Файлы: ${mrFiles.join(", ")}`, `План: ${tf.plan_ref || "—"}; evidence: state/runs/${ticketId}.json`].filter(Boolean).join("\n"),
              env: process.env,
              log: this.log,
            });
            run.gitlab = mr;
            this.log(`[gitlab-auto] ${ticketId}: branch ${mr.branch}, MR !${mr.iid} ${mr.url}${mr.createdMr ? " (создан)" : " (существовал)"}`);
          }
        } catch (e) {
          run.gitlabError = e.message;
          this.log(`[gitlab-auto] ${ticketId}: ошибка ${e.message}`);
        }
      }
      this.writeRun(run);
      // Документация проекта: публикуем страницу тикета/плана в Plane Project Pages (если включено).
      if (this.factory.docsSync === true) {
        try {
          const mapPath = this.planeBoard?.mapPath || join(this.stateDir, "plane-tickets.json");
          if (existsSync(mapPath)) {
            const m = JSON.parse(readFileSync(mapPath, "utf8")).tickets?.[ticketId];
            if (m?.projectId) {
              const { publishDocs } = await import("./docs-sync.mjs");
              const { planePagesConfigFromEnv } = await import("./plane-pages.mjs");
              const r = await publishDocs({ workspace: this.workspace, projectId: m.projectId, tickets: [ticketId], pagesCfg: planePagesConfigFromEnv(process.env) });
              this.log(`[docs] ${ticketId}: страница Project Pages обновлена (${r.published[0]?.id || "?"})`);
            }
          }
        } catch (e) {
          this.log(`[docs] ${ticketId}: публикация не удалась (${e.message})`);
        }
      }
      return { ok: true, ticket: ticketId, phase };
    } catch (e) {
      await this.restoreStateIfChanged(ticketId, initialState, run);
      run.phases = run.phases || {};
      // QA не принял работу: companion возвращает тикет в rework или Blocked (не оставляет в In QA навсегда).
      if (phase === "accept" && typeof e.qaReply === "string" && e.qaReply.length >= 0) {
        const blocked = /blocked|блок|нет доступа|недоступ|заблок|жду ответ|внешн/i.test(`${e.qaReply} ${e.gateIssues || ""}`);
        const target = blocked ? "Blocked" : "In Dev";
        await this.applyState(ticketId, target);
        run.transitions = run.transitions || [];
        run.transitions.push({ from: initialState, to: target, by: "companion", phase: "accept-rework", reason: blocked ? "blocked" : "bugs", at: new Date().toISOString() });
        delete run.phases.build;
        delete run.phases.accept;
        delete run.phases.close;
        delete run.formal;
        run.phases.accept = { status: "rework", at: new Date().toISOString(), target, error: e.message };
        this.writeRun(run);
        this.log(`[companion] ${ticketId}: ${initialState} -> ${target} (QA rework${blocked ? ", blocked" : ", bugs"})`);
        return { ok: false, ticket: ticketId, phase, rework: true, target };
      }
      run.phases[phase] = { status: "blocked", at: new Date().toISOString(), error: e.message };
      this.writeRun(run);
      throw e;
    }
  }
}
