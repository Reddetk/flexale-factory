import { expandSlots } from "./workplaces.mjs";

const STATUSES = ["Proposed", "Accepted", "Rejected", "Superseded"];
const ID_RE = /^ADR-\d{4}$/;
const TICKET_RE = /^T-\d{4}$/;

export function validateAdrs(cfg, workplacesCfg = null) {
  const errors = [];
  const adrs = cfg?.adrs;
  if (!Array.isArray(adrs)) {
    return { ok: false, errors: ["adrs: поле adrs должно быть массивом"], stats: { total: 0 } };
  }
  const slots = workplacesCfg ? new Map(expandSlots(workplacesCfg).map((s) => [s.id, s])) : null;
  const byId = new Map();
  for (const a of adrs) {
    const id = a?.id || "<без id>";
    if (!ID_RE.test(String(a?.id || ""))) errors.push(`${id}: id должен быть ADR-NNNN`);
    else if (byId.has(a.id)) errors.push(`${a.id}: дубль id`);
    else byId.set(a.id, a);
    if (!a?.title) errors.push(`${id}: нет title`);
    if (!STATUSES.includes(a?.status)) errors.push(`${id}: status ${a?.status} не из ${STATUSES.join("|")}`);
    if (!Array.isArray(a?.principles) || !a.principles.length) errors.push(`${id}: principles должен быть непустым массивом`);
    else for (const p of a.principles) if (!/^P-\d{2}$/.test(String(p))) errors.push(`${id}: принцип ${p} должен быть P-NN`);
    if (a?.doc !== `team/adr/${a?.id}.md`) errors.push(`${id}: doc должен быть team/adr/${a?.id}.md`);
    if (a?.ticket !== undefined && a?.ticket !== null && !TICKET_RE.test(String(a.ticket))) errors.push(`${id}: ticket должен быть T-NNNN`);
    if (!a?.date || !/^\d{4}-\d{2}-\d{2}$/.test(String(a.date))) errors.push(`${id}: date должна быть YYYY-MM-DD`);
    if (!a?.author) errors.push(`${id}: нет author`);
    else if (slots && !slots.has(a.author)) errors.push(`${id}: author ${a.author} не слот workplaces.json`);
    if (a?.reviewer && slots && !slots.has(a.reviewer)) errors.push(`${id}: reviewer ${a.reviewer} не слот workplaces.json`);
    if (a?.status === "Accepted") {
      if (!a.reviewer) errors.push(`${id}: Accepted требует reviewer`);
      else if (a.reviewer === a.author) errors.push(`${id}: reviewer не может совпадать с author`);
    }
    if (a?.status === "Superseded" && !a.superseded_by) errors.push(`${id}: Superseded требует superseded_by`);
    for (const field of ["supersedes", "superseded_by"]) {
      if (a?.[field] != null && !ID_RE.test(String(a[field]))) errors.push(`${id}: ${field} должен быть ADR-NNNN`);
    }
  }
  for (const a of adrs) {
    if (a?.supersedes) {
      const old = byId.get(a.supersedes);
      if (!old) errors.push(`${a.id}: supersedes ${a.supersedes} не найден`);
      else if (old.superseded_by !== a.id) errors.push(`${a.id}: ${old.id}.superseded_by должен быть ${a.id}`);
    }
    if (a?.superseded_by) {
      const next = byId.get(a.superseded_by);
      if (!next) errors.push(`${a.id}: superseded_by ${a.superseded_by} не найден`);
      else if (next.supersedes !== a.id) errors.push(`${a.id}: ${next.id}.supersedes должен быть ${a.id}`);
    }
  }
  return {
    ok: errors.length === 0,
    errors,
    stats: {
      total: adrs.length,
      proposed: adrs.filter((a) => a?.status === "Proposed").length,
      accepted: adrs.filter((a) => a?.status === "Accepted").length,
      rejected: adrs.filter((a) => a?.status === "Rejected").length,
      superseded: adrs.filter((a) => a?.status === "Superseded").length,
    },
  };
}
