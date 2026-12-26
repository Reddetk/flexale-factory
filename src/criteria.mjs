export function validateCriteria(dor, dod, workplacesCfg) {
  const errors = [];
  const positions = new Map((workplacesCfg.positions || []).map((p) => [p.id, p]));
  const checkOne = (c, expectedId) => {
    if (!c || typeof c !== "object") {
      errors.push(`${expectedId}: файл критериев пуст`);
      return;
    }
    if (c.id !== expectedId) errors.push(`${expectedId}: id=${c.id}`);
    if (!c.version) errors.push(`${expectedId}: нет version`);
    if (!c.ownerPosition) errors.push(`${expectedId}: нет ownerPosition`);
    else if (!positions.has(c.ownerPosition)) errors.push(`${expectedId}: ownerPosition ${c.ownerPosition} не найдена в workplaces.json`);
    if (!Array.isArray(c.gates) || !c.gates.length) errors.push(`${expectedId}: пуст список gates`);
    if (!Array.isArray(c.items) || !c.items.length) errors.push(`${expectedId}: пуст список items`);
    const seen = new Set();
    for (const it of c.items || []) {
      if (!it.id || seen.has(it.id)) errors.push(`${expectedId}: id item пуст или дубль: ${it.id}`);
      else seen.add(it.id);
      if (!it.check) errors.push(`${expectedId}: ${it.id || "?"} без check`);
      if (!it.proof) errors.push(`${expectedId}: ${it.id || "?"} без proof`);
    }
  };
  checkOne(dor, "dor");
  checkOne(dod, "dod");
  if (dor && dod) {
    if (dor.ownerPosition === dod.ownerPosition) errors.push("DoR и DoD не могут принадлежать одной позиции");
    const gateOverlap = (dor.gates || []).filter((g) => (dod.gates || []).includes(g));
    if (gateOverlap.length) errors.push(`gates пересекаются: ${gateOverlap.join(", ")}`);
    const dorIds = new Set((dor.items || []).map((x) => x.id));
    for (const it of dod.items || []) if (dorIds.has(it.id)) errors.push(`дубль item между DoR и DoD: ${it.id}`);
    if (dod.livingAgent !== true) errors.push("DoD должен быть живым агентом (livingAgent: true)");
  }
  return {
    ok: errors.length === 0,
    errors,
    stats: {
      dorItems: dor?.items?.length || 0,
      dodItems: dod?.items?.length || 0,
      dorOwner: dor?.ownerPosition,
      dodOwner: dod?.ownerPosition,
      dorGates: dor?.gates || [],
      dodGates: dod?.gates || [],
    },
  };
}
