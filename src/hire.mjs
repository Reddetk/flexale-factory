import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { buildPermissions } from "./permissions.mjs";

const ALLOW_BASE = ["read", "edit", "glob", "grep", "webfetch", "websearch", "skill", "execute"];
const DENY_BASE = ["subagent", "question"];

export function buildInstructions(slot) {
  return {
    "factory.role": JSON.stringify({
      slot: slot.id,
      position: slot.position,
      department: slot.department,
      specialization: slot.specialization,
      frame: slot.frame,
      model: slot.model,
    }),
    "factory.frame": slot.frame,
    "factory.model-alias": slot.model,
    "factory.teach-sources": JSON.stringify(slot.teach?.sources || []),
  };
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

export async function hireSlot({ slot, resolved, workspace, root, client, config, knownMcp, globalDenyRules, apply }) {
  const stateDir = resolve(root, config.stateDir || "state");
  const agent = slot.toolsDenied ? config.agents.verifier : config.agents.worker;
  const existing = readWorkplaceState(stateDir, slot.id);
  const now = new Date().toISOString();

  if (!apply) {
    return {
      action: existing?.sessionID ? "keep" : "create",
      slot: slot.id,
      agent,
      model: resolved.model,
      title: `factory:${slot.id}`,
      instructions: Object.keys(buildInstructions(slot)).length,
      permissions: buildPermissions(slot, { knownMcp, globalDenyRules }).length,
    };
  }

  if (existing?.sessionID) {
    const alive = await client.getSession(existing.sessionID);
    if (alive) return { action: "keep", slot: slot.id, sessionID: existing.sessionID, status: existing.status };
  }

  const permissions = buildPermissions(slot, { knownMcp, globalDenyRules });
  const session = await client.createSession({
    title: `factory:${slot.id}`,
    agent,
    model: { providerID: resolved.providerID, id: resolved.id },
    location: { directory: workspace },
    permissions,
    metadata: { factory: { slot: slot.id, position: slot.position, specialization: slot.specialization } },
  });
  for (const [key, value] of Object.entries(buildInstructions(slot))) {
    await client.putInstruction(session.id, key, value);
  }
  const needsTeach = !slot.toolsDenied;
  const prompt = needsTeach ? teachPrompt(slot, resolved, workspace) : null;
  if (prompt) await client.prompt(session.id, prompt);

  const state = {
    slot: slot.id,
    position: slot.position,
    department: slot.department,
    specialization: slot.specialization,
    modelAlias: slot.model,
    model: resolved.model,
    providerID: resolved.providerID,
    modelID: resolved.id,
    sessionID: session.id,
    agent,
    status: needsTeach ? "teach" : "active",
    permissions,
    createdAt: now,
    updatedAt: now,
  };
  writeWorkplaceState(stateDir, state);
  return { action: "hired", slot: slot.id, sessionID: session.id, status: state.status };
}

export function teachCheck({ slot, workspace, root, config, apply, minBytes = 200 }) {
  const stateDir = resolve(root, config.stateDir || "state");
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
