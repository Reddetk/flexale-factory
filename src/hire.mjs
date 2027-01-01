import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { buildPermissions } from "./permissions.mjs";
import { normalizeProjectKey } from "./projects.mjs";

const ANIMALS = [
  "fox", "owl", "bear", "wolf", "lynx", "otter", "badger", "falcon", "heron", "panda",
  "koala", "tiger", "raven", "bison", "moose", "whale", "shark", "crab", "gecko", "ibex",
  "jackal", "kiwi", "lemur", "marten", "newt", "oryx", "puffin", "quail", "robin", "seal",
  "tapir", "urchin", "viper", "walrus", "yak", "zebra", "beaver", "condor", "dingo", "eagle",
  "ferret", "gopher", "hare", "iguana", "jaguar", "kestrel", "lobster", "marmot", "narwhal", "osprey",
];

function pickAnimal(stateDir, slotId) {
  const existing = readWorkplaceState(stateDir, slotId);
  if (existing?.animal) return existing.animal;
  let used = new Set();
  try {
    for (const f of readdirSync(join(stateDir, "workplaces"))) {
      if (!f.endsWith(".json")) continue;
      try {
        const st = JSON.parse(readFileSync(join(stateDir, "workplaces", f), "utf8"));
        if (st.animal) used.add(st.animal);
      } catch {
        /* ignore */
      }
    }
  } catch {
    /* state dir may not exist yet */
  }
  for (const a of ANIMALS) if (!used.has(a)) return a;
  return `animal${used.size + 1}`;
}

function sessionTitle(animal, slot) {
  return `${animal}-${slot.position}`;
}

export function buildInstructions(slot, { projectKey = null } = {}) {
  const out = {
    "factory.role": JSON.stringify({
      slot: slot.id,
      position: slot.position,
      department: slot.department,
      board: slot.board,
      specialization: slot.specialization,
      frame: slot.frame,
      model: slot.model,
    }),
    "factory.frame": slot.frame,
    "factory.model-alias": slot.model,
    "factory.teach-sources": JSON.stringify(slot.teach?.sources || []),
  };
  if (slot.position === "product-manager") out["factory.intake-skill"] = "team/skills/intake.md";
  if (projectKey) out["factory.project"] = normalizeProjectKey(projectKey);
  return out;
}

export function teachPrompt(slot, resolved, workspace) {
  const skillRel = `.opencode/skills/${slot.id}/SKILL.md`;
  const sources = (slot.teach?.sources || []).map((s) => `- ${s}`).join("\n");
  return [
    `FACTORY-TEACH slot="${slot.id}"`,
    `Ты на этапе Sprint Teach: позиция ${slot.position} (${slot.department}), специализация ${slot.specialization}.`,
    `Модель: ${slot.model} -> ${resolved.model}. Фрейм: ${slot.frame}.`,
    "",
    "Задача Teach (продуктовые тикеты пока не бери):",
    "1. Найди в интернете 3–5 актуальных источников по своему домену (только твои темы):",
    sources || "- профильные источники",
    "2. Создай или обнови свой навык в файле `" + skillRel + "` (относительно корня проекта `" + workspace + "`):",
    "   заголовок, когда применять, ключевые правила/чек-лист, источники с URL и датой обращения (2026-12-26 и новее).",
    "   Переиспользуй существующие скилы, если тема уже покрыта; меняй, а не плоди дубли.",
    "3. Верни короткий отчёт: что изучил, что изменил в скилах, какие источники.",
    "Ничего в тикетах не меняй. Это onboarding-задание, а не продуктовый тикет.",
  ].join("\n");
}

export function installAgentFiles(root, workspace, agentFiles) {
  const out = [];
  for (const { source, target } of agentFiles) {
    const src = resolve(root, source);
    const dst = resolve(workspace, target);
    mkdirSync(dirname(dst), { recursive: true });
    const before = existsSync(dst) ? readFileSync(dst, "utf8") : null;
    const content = readFileSync(src, "utf8");
    const changed = before !== content;
    if (changed) writeFileSync(dst, content, "utf8");
    out.push({ source: src, target: dst, changed });
  }
  return out;
}

function statePath(stateDir, slotId) {
  return join(stateDir, "workplaces", `${slotId}.json`);
}

export function readWorkplaceState(stateDir, slotId) {
  const f = statePath(stateDir, slotId);
  if (!existsSync(f)) return null;
  try {
    return JSON.parse(readFileSync(f, "utf8"));
  } catch {
    return null;
  }
}

export function writeWorkplaceState(stateDir, state) {
  const f = statePath(stateDir, state.slot);
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(f, JSON.stringify(state, null, 2) + "\n", "utf8");
  return f;
}

export function scaffoldSkill(slot, workspace) {
  const dir = join(workspace, ".opencode", "skills", slot.id);
  const file = join(dir, "SKILL.md");
  if (existsSync(file)) return false;
  mkdirSync(dir, { recursive: true });
  const text = [
    `# SKILL — ${slot.id}`,
    "",
    `Роль: ${slot.position} / ${slot.specialization}; доска: ${slot.board}; фрейм: ${slot.frame}.`,
    `MCP: ${(slot.mcp || []).join(", ") || "нет"}; shell: ${(slot.shell || []).join(", ") || "нет"}.`,
    `Источники Teach: ${(slot.teach?.sources || []).join("; ")}.`,
    "",
    "## Назначение",
    `Рабочий слот ${slot.id} в фабрике Flexale: действует строго по своему фрейму ${slot.frame},`,
    "team/protocol.md и тикету; не меняет state тикета, не выходит за границы visibility.",
    "",
    "## Чек-лист",
    "- [ ] прочитан фрейм и протокол",
    "- [ ] план проверен слепым companion-ом",
    "- [ ] шаги STAR и доказательства приложены",
    "- [ ] ADR/принципы учтены для архитектурных решений",
    "",
  ].join("\n");
  writeFileSync(file, text, "utf8");
  return true;
}

export async function hireSlot({ slot, resolved, workspace, root, client, config, knownMcp, globalDenyRules, apply, teach = true, stateDir: stateDirOverride = null, projectKey = null }) {
  const stateDir = resolve(root, stateDirOverride || config.stateDir || "state");
  const agent = slot.toolsDenied ? config.agents.verifier : config.agents.worker;
  const existing = readWorkplaceState(stateDir, slot.id);
  const now = new Date().toISOString();
  const animal = pickAnimal(stateDir, slot.id);
  const baseTitle = sessionTitle(animal, slot);
  const title = existing?.title || (projectKey ? `${normalizeProjectKey(projectKey)}: ${baseTitle}` : baseTitle);

  if (!apply) {
    return {
      action: existing?.sessionID ? "keep" : "create",
      slot: slot.id,
      agent,
      model: resolved.model,
      animal,
      title,
      instructions: Object.keys(buildInstructions(slot, { projectKey })).length,
      permissions: buildPermissions(slot, { knownMcp, globalDenyRules }).length,
    };
  }

  if (existing?.sessionID) {
    const alive = await client.getSession(existing.sessionID);
    const aliveModel = alive?.model || {};
    const modelMatches = aliveModel.providerID === resolved.providerID && aliveModel.id === resolved.id;
    const agentMatches = !alive?.agent || alive.agent === agent;
    if (alive && modelMatches && agentMatches) {
      for (const [key, value] of Object.entries(buildInstructions(slot, { projectKey }))) {
        await client.putInstruction(existing.sessionID, key, value);
      }
      if (!existing.animal || existing.title !== title || existing.board !== slot.board) {
        if (typeof client.updateSession === "function") await client.updateSession(existing.sessionID, { title });
        writeWorkplaceState(stateDir, { ...existing, animal, title, board: slot.board, updatedAt: now });
      }
      return { action: "keep", slot: slot.id, sessionID: existing.sessionID, status: existing.status, animal, title };
    }
    if (alive && typeof client.updateSession === "function") {
      // Сессия привязана к запрещённой/старой модели или другому агенту — архивируем и создаём заново.
      try {
        await client.updateSession(existing.sessionID, { archived: true });
      } catch {
        /* архив не критичен */
      }
    }
  }

  const permissions = buildPermissions(slot, { knownMcp, globalDenyRules });
  const session = await client.createSession({
    title,
    agent,
    model: { providerID: resolved.providerID, id: resolved.id },
    location: { directory: workspace },
    permissions,
    metadata: { factory: { slot: slot.id, position: slot.position, specialization: slot.specialization, animal, ...(projectKey ? { project: normalizeProjectKey(projectKey) } : {}) } },
  });
  for (const [key, value] of Object.entries(buildInstructions(slot, { projectKey }))) {
    await client.putInstruction(session.id, key, value);
  }
  const needsTeach = !slot.toolsDenied && teach !== false;
  const prompt = needsTeach ? teachPrompt(slot, resolved, workspace) : null;
  if (prompt) await client.prompt(session.id, prompt);

  const state = {
    slot: slot.id,
    position: slot.position,
    department: slot.department,
    board: slot.board,
    specialization: slot.specialization,
    animal,
    title,
    modelAlias: slot.model,
    model: resolved.model,
    providerID: resolved.providerID,
    modelID: resolved.id,
    sessionID: session.id,
    agent,
    status: needsTeach ? "teach" : slot.toolsDenied ? "active" : "initialized",
    permissions,
    createdAt: now,
    updatedAt: now,
  };
  writeWorkplaceState(stateDir, state);
  return { action: "hired", slot: slot.id, sessionID: session.id, status: state.status, animal, title };
}

export function teachCheck({ slot, workspace, root, config, apply, minBytes = 200, stateDir: stateDirOverride = null }) {
  const stateDir = resolve(root, stateDirOverride || config.stateDir || "state");
  const st = readWorkplaceState(stateDir, slot.id);
  if (!st) return { slot: slot.id, ok: false, reason: "слот ещё не нанят" };
  if (st.status === "active") return { slot: slot.id, ok: true, reason: "уже active" };
  if (slot.toolsDenied) {
    if (apply) {
      const updated = { ...st, status: "active", updatedAt: new Date().toISOString() };
      writeWorkplaceState(stateDir, updated);
    }
    return { slot: slot.id, ok: true, reason: "tools_denied: Teach-скил не требуется, рубрика в инструкции" };
  }
  const skill = join(workspace, ".opencode", "skills", slot.id, "SKILL.md");
  if (!existsSync(skill)) return { slot: slot.id, ok: false, reason: `нет ${skill}` };
  const size = statSync(skill).size;
  if (size < minBytes) return { slot: slot.id, ok: false, reason: `SKILL.md слишком мал (${size} B < ${minBytes})` };
  if (apply) {
    const updated = { ...st, status: "active", teachCompletedAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
    writeWorkplaceState(stateDir, updated);
    return { slot: slot.id, ok: true, reason: "Teach принят -> active" };
  }
  return { slot: slot.id, ok: true, reason: `SKILL.md на месте (${size} B), можно active` };
}
