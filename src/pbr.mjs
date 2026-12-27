import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { refinementState, validateRefinement } from "./refinement.mjs";

export const PBR_COLUMN_ROLES = {
  New: ["discovery-researcher"],
  Refining: ["business-analyst"],
  Review: ["system-analyst", "architect"],
  Ready: ["product-manager"],
  Blocked: [],
};
const PRIMARY_SPEC = {
  "discovery-researcher": "market-science",
  "business-analyst": "bpmn-processes",
  "system-analyst": "api-contracts",
  architect: "solution",
  "product-manager": "product-owner",
};

export function pbrSlotsForColumn(slots, column) {
  const roles = PBR_COLUMN_ROLES[column] || [];
  const out = [];
  for (const role of roles) {
    const matches = (slots || []).filter((s) => s.position === role);
    const pref = matches.find((s) => s.specialization === PRIMARY_SPEC[role]) || matches.find((s) => s.board === "kanban") || matches[0];
    if (pref) out.push(pref);
  }
  return out;
}

export function buildPbrPrompt({ item, column, slot, refinement = {} }) {
  const allowed = refinement?.transitions?.[column] || [];
  const itemJson = JSON.stringify(item);
  return [
    `FACTORY-TICKET {"ticket":"${item.id}","slot":"${slot.id}","stage":"pbr"}`,
    `PBR-этап: ты отвечаешь за колонку ${column} элемента Product Backlog ${item.id} («${item.title || ""}»).`,
    `Разрешённые переходы из ${column}: ${allowed.join(", ") || "нет"}.`,
    `Данные элемента (весь доступный контекст, файлы в рабочем дереве искать не нужно): ${itemJson}`,
    "Задача: реши, можно ли перевести элемент в следующий столбец (New → Refining → Review → Ready), или нужен Blocked с причиной. Не меняй state Plane-тикета и не запускай код.",
    "Верни короткий JSON без лишнего текста:",
    '{"refinement":"Refining|Review|Ready|Blocked|New","status":"new|refining|ready","blockedReason":"если Blocked","note":"что сделано/чего не хватает"}',
  ].join("\n");
}

export function extractJsonObjectLoose(text) {
  const candidates = [...String(text || "").matchAll(/```(?:json)?\s*([\s\S]*?)```/g)].map((m) => m[1].trim());
  candidates.push(String(text || ""));
  for (const c of candidates) {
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
              if (j && typeof j === "object" && (j.refinement || j.column || j.status || j.blockedReason)) return j;
            } catch {
              /* try next */
            }
            break;
          }
        }
      }
    }
  }
  return null;
}

export function parsePbrDecision(reply) {
  const j = extractJsonObjectLoose(reply);
  if (!j) return null;
  return {
    refinement: j.refinement || j.column || null,
    status: j.status || null,
    blockedReason: j.blockedReason || null,
    note: j.note || "",
  };
}

export async function pbrTick({
  dispatcher,
  backlogPath = join(dispatcher.root, "config", "backlog.json"),
  refinementPath = join(dispatcher.root, "config", "refinement.json"),
  workplacesCfg = null,
  statePath = join(dispatcher.root, "state", "pbr.json"),
  apply = true,
  log = () => {},
}) {
  const readJson = (path, fallback = null) => {
    if (!existsSync(path)) return fallback;
    return JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
  };
  if (!existsSync(backlogPath) || !existsSync(refinementPath)) return { ok: true, items: 0, processed: 0, updated: 0, skipped: 0 };
  const backlog = readJson(backlogPath);
  const refinement = readJson(refinementPath);
  const wfPath = join(dispatcher.root, "config", "workplaces.json");
  const workplaces = workplacesCfg || readJson(wfPath, { positions: [] });
  let seen = {};
  if (existsSync(statePath)) {
    try {
      seen = JSON.parse(readFileSync(statePath, "utf8").replace(/^\uFEFF/, ""));
    } catch {
      seen = {};
    }
  }
  let processed = 0;
  let updated = 0;
  let skipped = 0;
  let changedSeen = false;
  for (const item of backlog.items || []) {
    const column = refinementState(item);
    const roles = PBR_COLUMN_ROLES[column] || [];
    if (!item.id || !roles.length) continue;
    // Элементы спринта/закрытые уже прошли рефинмент — PBR их не будит.
    if (["in_sprint", "done"].includes(item.status)) continue;
    const sig = `${column}:${item.status}`;
    if (seen[item.id]?.sig === sig) continue;
    const slots = pbrSlotsForColumn(dispatcher.slots, column);
    const active = [];
    for (const s of slots) {
      try {
        active.push({ slot: s, state: dispatcher.requireActiveSlot(s.id) });
      } catch {
        /* слот не active — попробуем позже */
      }
    }
    if (!active.length) {
      skipped++;
      log(`[pbr] ${item.id} (${column}): нет active-слота (${slots.map((s) => s.id).join(", ") || "роль не найдена"})`);
      continue;
    }
    processed++;
    const decisions = [];
    const replies = {};
    for (const { slot, state } of active) {
      try {
        if (!apply) {
          log(`[pbr] dry ${item.id} (${column}) -> ${slot.id}`);
          continue;
        }
        const reply = await dispatcher.ask(state.sessionID, buildPbrPrompt({ item, column, slot, refinement }));
        replies[slot.id] = String(reply).slice(0, 600);
        const d = parsePbrDecision(reply);
        if (d) decisions.push({ slot: slot.id, ...d });
        log(`[pbr] ${item.id} (${column}) <- ${slot.id}: ${d ? JSON.stringify(d) : "без JSON-решения"}`);
      } catch (e) {
        log(`[pbr] ${item.id} (${column}) ${slot.id}: ошибка ${e.message}`);
      }
    }
    if (apply && decisions.length) {
      const first = decisions[0];
      const allSame = decisions.every((d) => (d.refinement || d.status) === (first.refinement || first.status));
      if (!allSame) {
        log(`[pbr] ${item.id}: решения ролей расходятся — авто-переход не применён`);
      } else {
        const from = column;
        const to = first.refinement || column;
        const allowed = (refinement.transitions?.[from] || []).includes(to);
        if (!allowed) {
          log(`[pbr] ${item.id}: переход ${from} -> ${to} запрещён refinement.json`);
        } else {
          const next = structuredClone(backlog);
          const target = next.items.find((x) => x.id === item.id);
          target.refinement = to;
          if (first.status) target.status = first.status;
          if (to === "Blocked") target.blockedReason = first.blockedReason || target.blockedReason || "PBR: agent reported blocked";
          else delete target.blockedReason;
          const check = validateRefinement(refinement, next, workplaces);
          if (!check.ok) {
            log(`[pbr] ${item.id}: обновление отклонено валидатором (${check.errors.slice(0, 2).join("; ")})`);
          } else {
            Object.assign(item, target);
            backlog.items = next.items;
            if (apply) writeFileSync(backlogPath, JSON.stringify(backlog, null, 2) + "\n", "utf8");
            updated++;
            log(`[pbr] ${item.id}: ${from} -> ${to}${first.status ? ` (status=${first.status})` : ""}`);
          }
        }
      }
    }
    seen[item.id] = { sig, column, status: item.status, at: new Date().toISOString(), replies };
    changedSeen = true;
  }
  if (apply && changedSeen) {
    mkdirSync(join(dispatcher.root, "state"), { recursive: true });
    writeFileSync(statePath, JSON.stringify(seen, null, 2) + "\n", "utf8");
  }
  return { ok: true, items: (backlog.items || []).length, processed, updated, skipped };
}
