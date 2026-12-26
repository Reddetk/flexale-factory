export function validateCeremonies(cfg, workplacesCfg = null) {
  const errors = [];
  const positions = workplacesCfg ? new Set((workplacesCfg.positions || []).map((p) => p.id)) : null;
  const list = cfg.ceremonies || {};
  for (const req of cfg.required || []) {
    if (!list[req]) errors.push(`обязательная церемония отсутствует: ${req}`);
  }
  for (const [id, c] of Object.entries(list)) {
    if (!c.title) errors.push(`${id}: нет title`);
    if (!c.cadence) errors.push(`${id}: нет cadence`);
    if (!c.owner) errors.push(`${id}: нет owner`);
    else if (positions && !positions.has(c.owner)) errors.push(`${id}: owner ${c.owner} не найден в workplaces.json`);
    for (const p of c.participants || []) if (positions && !positions.has(p)) errors.push(`${id}: участник ${p} не найден`);
    if (!Array.isArray(c.artifacts) || !c.artifacts.length) errors.push(`${id}: пуст artifacts`);
  }
  return { ok: errors.length === 0, errors, stats: { ceremonies: Object.keys(list).length } };
}
