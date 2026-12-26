import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export function loadJsonFile(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

export function expandSlots(config) {
  const slots = [];
  for (const pos of config.positions || []) {
    for (const spec of pos.specializations || []) {
      slots.push({
        id: `${pos.id}-${spec}`,
        position: pos.id,
        department: pos.department,
        board: pos.board,
        specialization: spec,
        frame: pos.frame,
        model: pos.model,
        mcp: pos.mcp,
        shell: pos.shell,
        skills: pos.skills,
        teach: pos.teach,
        toolsDenied: pos.tools_denied === true,
        status: "new",
      });
    }
  }
  return slots;
}

export function validateWorkplaces(config, { aliases = null, knownMcp = null } = {}) {
  const errors = [];
  const positions = config.positions || [];
  const slotIds = new Set();
  const positionIds = new Set();

  for (const pos of positions) {
    const p = pos.id || "<без id>";
    if (!pos.id) errors.push("позиция без id");
    else if (positionIds.has(pos.id)) errors.push(`дублируется позиция ${pos.id}`);
    else positionIds.add(pos.id);

    const specs = Array.isArray(pos.specializations) ? pos.specializations : [];
    if (!specs.length) errors.push(`${p}: пустой список специализаций`);
    if (new Set(specs).size !== specs.length) errors.push(`${p}: специализации повторяются`);
    if (pos.count !== specs.length) errors.push(`${p}: count=${pos.count} ≠ ${specs.length} специализаций`);

    if (!["kanban", "sprint"].includes(pos.board)) errors.push(`${p}: board должен быть kanban или sprint`);
    if (!pos.frame) errors.push(`${p}: нет frame`);
    if (!pos.model) errors.push(`${p}: нет model`);
    else if (aliases && !aliases.includes(pos.model)) errors.push(`${p}: модель ${pos.model} не описана в models.json`);

    for (const field of ["mcp", "shell", "skills"]) {
      if (!Array.isArray(pos[field])) errors.push(`${p}: поле ${field} должно быть массивом`);
    }
    const mcp = Array.isArray(pos.mcp) ? pos.mcp : [];
    const shell = Array.isArray(pos.shell) ? pos.shell : [];
    const skills = Array.isArray(pos.skills) ? pos.skills : [];
    const denied = pos.tools_denied === true;

    if (denied) {
      if (mcp.length || shell.length) errors.push(`${p}: tools_denied=true, но mcp/shell не пусты`);
    } else {
      if (!mcp.length) errors.push(`${p}: пустой mcp (рабочее место без MCP запрещено)`);
      if (!shell.length) errors.push(`${p}: пустой shell (рабочее место без shell-тулов запрещено)`);
    }
    if (!skills.length) errors.push(`${p}: пустой skills`);
    if (knownMcp) {
      for (const m of mcp) if (!knownMcp.includes(m)) errors.push(`${p}: MCP ${m} не настроен в OpenCode`);
    }
    const teach = pos.teach;
    if (!teach || teach.enabled !== true) errors.push(`${p}: teach не включён`);
    else if (!Array.isArray(teach.sources) || !teach.sources.length) errors.push(`${p}: teach без источников`);

    for (const spec of specs) {
      const id = `${pos.id}-${spec}`;
      if (slotIds.has(id)) errors.push(`дублируется слот ${id}`);
      else slotIds.add(id);
    }
  }

  for (const [name, chain] of Object.entries(config.conveyors || {})) {
    if (!Array.isArray(chain) || chain.length < 2) errors.push(`конвейер ${name}: нужно ≥2 позиций`);
    for (const role of chain || []) {
      if (!positionIds.has(role)) errors.push(`конвейер ${name}: неизвестная позиция ${role}`);
    }
  }

  return { ok: errors.length === 0, errors, slots: expandSlots(config) };
}

export function loadKnownMcp(configPath = join(homedir(), ".config", "opencode", "opencode.json")) {
  const cfg = JSON.parse(readFileSync(configPath, "utf8"));
  const mcp = cfg.mcp || {};
  const names = new Set();
  if (mcp.servers && typeof mcp.servers === "object") {
    for (const k of Object.keys(mcp.servers)) names.add(k);
  }
  for (const [k, v] of Object.entries(mcp)) {
    if (k !== "servers" && k !== "timeout" && v && typeof v === "object" && v.type) names.add(k);
  }
  return [...names];
}
