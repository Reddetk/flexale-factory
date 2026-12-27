import { BACKLOG_TYPES } from "./backlog.mjs";

const STATUSES = ["planned", "active", "closed"];

export function validateSprintTypes(cfg, ceremoniesCfg = null) {
  const errors = [];
  const types = cfg.types || {};
  if (!Object.keys(types).length) errors.push("sprint-types: нет ни одного типа спринта");
  for (const [id, t] of Object.entries(types)) {
    if (!t.title) errors.push(`${id}: нет title`);
    if (!t.goal) errors.push(`${id}: нет goal`);
    if (!Array.isArray(t.allowed_item_types) || !t.allowed_item_types.length) errors.push(`${id}: пуст allowed_item_types`);
    for (const itemType of t.allowed_item_types || []) {
      if (!BACKLOG_TYPES.includes(itemType)) errors.push(`${id}: неизвестный тип элемента ${itemType}`);
    }
    if (!Array.isArray(t.ceremonies) || !t.ceremonies.length) errors.push(`${id}: пуст список ceremonies`);
    if (ceremoniesCfg) {
      for (const c of t.ceremonies || []) {
        if (!ceremoniesCfg.ceremonies?.[c]) errors.push(`${id}: церемония ${c} не описана в ceremonies.json`);
      }
    }
  }
  if (!Array.isArray(cfg.ceremonies_common) || !cfg.ceremonies_common.length) errors.push("нет ceremonies_common");
  return { ok: errors.length === 0, errors, stats: { types: Object.keys(types).length } };
}

export function validateSprints(sprintsCfg, sprintTypesCfg, backlogCfg) {
  const errors = [];
  const types = sprintTypesCfg.types || {};
  const backlogItems = new Map((backlogCfg.items || []).map((it) => [it.id, it]));
  const ids = new Set();
  for (const sp of sprintsCfg.sprints || []) {
    const id = sp.id || "<без id>";
    if (!sp.id || !/^S-\d{2,3}$/.test(sp.id)) errors.push(`${id}: id должен быть S-NN`);
    else if (ids.has(sp.id)) errors.push(`${id}: дубль спринта`);
    else ids.add(sp.id);
    const t = types[sp.type];
    if (!sp.type || !t) errors.push(`${id}: неизвестный тип спринта ${sp.type}`);
    if (!sp.goal || typeof sp.goal !== "string") errors.push(`${id}: нет goal (у спринта должна быть цель)`);
    if (!STATUSES.includes(sp.status)) errors.push(`${id}: status ${sp.status} (planned|active|closed)`);
    if (typeof sp.capacity_sp !== "number" || !(sp.capacity_sp > 0)) errors.push(`${id}: capacity_sp должен быть >0 (ёмкость спринта в story points)`);
    const seen = new Set();
    for (const pbId of sp.items || []) {
      if (seen.has(pbId)) errors.push(`${id}: элемент ${pbId} дублируется`);
      seen.add(pbId);
      const it = backlogItems.get(pbId);
      if (!it) {
        errors.push(`${id}: item ${pbId} отсутствует в product backlog`);
        continue;
      }
      if (t && !t.allowed_item_types.includes(it.type)) errors.push(`${id}: тип ${it.type} (${pbId}) не разрешён для спринта ${sp.type}`);
      if (it.sprint !== sp.id || !["in_sprint", "done"].includes(it.status)) {
        errors.push(`${id}: ${pbId} в бэклоге должен иметь sprint=${sp.id} и status in_sprint|done`);
      }
      if (typeof it.points !== "number" || !(it.points > 0)) errors.push(`${id}: ${pbId} должен иметь story points (points)`);
    }
  }
  return { ok: errors.length === 0, errors, stats: { sprints: (sprintsCfg.sprints || []).length } };
}
