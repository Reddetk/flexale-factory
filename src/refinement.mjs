const DEFAULT_STATE = {
  new: "New",
  refining: "Refining",
  ready: "Ready",
  in_sprint: "Ready",
  done: "Ready",
};
const ALLOWED_BY_STATUS = {
  new: ["New"],
  refining: ["Refining", "Review", "Blocked"],
  ready: ["Ready"],
  in_sprint: ["Ready"],
  done: ["Ready"],
};

export function refinementState(item) {
  return item.refinement || DEFAULT_STATE[item.status] || null;
}

export function validateRefinement(cfg, backlogCfg, workplacesCfg) {
  const errors = [];
  const columns = cfg.columns || [];
  const colSet = new Set(columns);
  if (!columns.length) errors.push("refinement: пуст columns");
  for (const [from, tos] of Object.entries(cfg.transitions || {})) {
    if (!colSet.has(from)) errors.push(`refinement: переход из неизвестной колонки ${from}`);
    for (const to of tos || []) if (!colSet.has(to)) errors.push(`refinement: переход в неизвестную колонку ${to}`);
  }
  for (const col of columns) if (!(cfg.transitions || {})[col]) errors.push(`refinement: нет переходов из ${col}`);
  const pos = new Map((workplacesCfg.positions || []).map((p) => [p.id, p]));
  for (const role of Object.keys(cfg.roles || {})) {
    if (!pos.has(role)) errors.push(`refinement: роль ${role} не найдена в workplaces.json`);
    else if (pos.get(role).board !== "kanban") errors.push(`refinement: роль ${role} должна быть на kanban-доске`);
  }
  for (const must of ["product-manager", "business-analyst", "system-analyst", "architect"]) {
    if (!cfg.roles?.[must]) errors.push(`refinement: нет роли ${must} в потоке рефинмента`);
  }
  const byState = Object.fromEntries(columns.map((c) => [c, []]));
  for (const it of backlogCfg.items || []) {
    const id = it.id || "<без id>";
    const st = refinementState(it);
    if (!colSet.has(st)) {
      errors.push(`${id}: состояние рефинмента ${st} не входит в колонки`);
      continue;
    }
    const allowed = ALLOWED_BY_STATUS[it.status] || [];
    if (!allowed.includes(st)) errors.push(`${id}: refinement=${st} несовместим со status=${it.status}`);
    if (st === "Blocked" && !it.blockedReason) errors.push(`${id}: Blocked требует blockedReason`);
    byState[st].push(it);
  }
  return { ok: errors.length === 0, errors, stats: { items: (backlogCfg.items || []).length, byState: Object.fromEntries(columns.map((c) => [c, byState[c].length])) } };
}

export function refinementBoard(cfg, backlogCfg) {
  const board = Object.fromEntries((cfg.columns || []).map((c) => [c, []]));
  for (const it of [...(backlogCfg.items || [])].sort((a, b) => (a.order || 0) - (b.order || 0))) {
    const st = refinementState(it);
    if (!board[st]) board[st] = [];
    board[st].push({
      id: it.id,
      order: it.order,
      status: it.status,
      title: it.title,
      type: it.type,
      role: it.role,
      area: it.area,
      blockedReason: it.blockedReason || null,
    });
  }
  return board;
}
