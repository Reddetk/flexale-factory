const KINDS = ["business-logic", "contract-api", "data", "process"];
const STATUSES = ["proposed", "approved", "rejected", "implemented"];

export function validateChangeRequests(cfg) {
  const errors = [];
  const ids = new Set();
  const reqs = cfg.requests || [];
  for (const r of reqs) {
    const id = r.id || "<без id>";
    if (!r.id || !/^CR-\d{2,3}$/.test(r.id)) errors.push(`${id}: id должен быть CR-NNN`);
    else if (ids.has(r.id)) errors.push(`${id}: дубль CR`);
    else ids.add(r.id);
    for (const f of ["title", "description", "rationale", "impact"]) {
      if (!r[f] || typeof r[f] !== "string") errors.push(`${id}: нет поля ${f}`);
    }
    if (!KINDS.includes(r.kind)) errors.push(`${id}: kind ${r.kind} (нужно ${KINDS.join("|")})`);
    if (!STATUSES.includes(r.status)) errors.push(`${id}: status ${r.status}`);
    if (["approved", "implemented"].includes(r.status) && !r.approvedBy) errors.push(`${id}: status ${r.status} требует approvedBy`);
    if (r.status === "implemented" && (!Array.isArray(r.tickets) || !r.tickets.length)) errors.push(`${id}: implemented требует хотя бы один ticket T-NNNN`);
    for (const t of r.tickets || []) if (!/^T-\d{4}$/.test(String(t))) errors.push(`${id}: ticket ${t} не T-NNNN`);
  }
  const byStatus = {};
  for (const r of reqs) byStatus[r.status] = (byStatus[r.status] || 0) + 1;
  return { ok: errors.length === 0, errors, stats: { requests: reqs.length, byStatus } };
}
