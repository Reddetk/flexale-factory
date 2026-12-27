const ALLOWED = {
  "To Do": new Set(["In Dev", "Blocked"]),
  "In Dev": new Set(["In Review", "Blocked"]),
  "In Review": new Set(["In QA", "In Dev", "Blocked"]),
  "In QA": new Set(["Done", "In Dev", "Blocked"]),
  Blocked: new Set(["In Dev", "In Review", "In QA"]),
  Done: new Set(),
};
const GATED_TARGETS = new Set(["In Review", "In QA", "Done"]);

export function attemptTransition({ from, to, actor = "worker", gatePassed = false, adrAccepted = false, archTriggered = false }) {
  if (actor !== "companion") return { ok: false, state: from, reason: "stateGuard: only companion may move a ticket" };
  const allowed = ALLOWED[from];
  if (!allowed || !allowed.has(to)) return { ok: false, state: from, reason: `transition ${from} -> ${to} is not allowed` };
  if (GATED_TARGETS.has(to)) {
    if (gatePassed !== true) return { ok: false, state: from, reason: "gate not passed" };
    if (archTriggered === true && adrAccepted !== true) return { ok: false, state: from, reason: "R-07: accepted ADR required" };
  }
  return { ok: true, state: to };
}
