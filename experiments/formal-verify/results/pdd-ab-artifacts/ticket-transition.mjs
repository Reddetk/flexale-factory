const ALLOWED = new Map([
  ["To Do", new Set(["In Dev", "Blocked"])],
  ["In Dev", new Set(["In Review", "Blocked"])],
  ["In Review", new Set(["In QA", "In Dev", "Blocked"])],
  ["In QA", new Set(["Done", "In Dev", "Blocked"])],
  ["Blocked", new Set(["In Dev", "In Review", "In QA"])],
]);

const GATED = new Set(["In Review", "In QA", "Done"]);

export function attemptTransition({ from, to, actor = "worker", gatePassed = false, adrAccepted = false, archTriggered = false }) {
  if (actor !== "companion") {
    return { ok: false, state: from, reason: "Only companion may move a ticket." };
  }

  if (!ALLOWED.get(from)?.has(to)) {
    return { ok: false, state: from, reason: "Transition is not allowed." };
  }

  if (GATED.has(to)) {
    if (gatePassed !== true) {
      return { ok: false, state: from, reason: "Gate approval is required." };
    }
    if (archTriggered === true && adrAccepted !== true) {
      return { ok: false, state: from, reason: "Accepted ADR is required." };
    }
  }

  return { ok: true, state: to };
}
