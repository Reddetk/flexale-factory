import { test } from "node:test";
import assert from "node:assert/strict";
import { validateCriteria } from "../src/criteria.mjs";

const workplaces = {
  positions: [
    { id: "dor-agent", board: "sprint" },
    { id: "dod-agent", board: "sprint" },
  ],
};
const dor = { id: "dor", version: 1, ownerPosition: "dor-agent", gates: ["dor", "plan", "decompose"], items: [{ id: "R-01", check: "c", proof: "p" }] };
const dod = { id: "dod", version: 1, ownerPosition: "dod-agent", livingAgent: true, gates: ["steps", "done"], items: [{ id: "D-01", check: "c", proof: "p" }] };

test("DoR and DoD are separate entities with distinct owners and gates", () => {
  const r = validateCriteria(dor, dod, workplaces);
  assert.equal(r.ok, true, r.errors.join("; "));
  assert.notEqual(r.stats.dorOwner, r.stats.dodOwner);
  assert.equal(r.stats.dorGates.some((g) => r.stats.dodGates.includes(g)), false);
});

test("rejects merged owners, overlapping gates, duplicate item ids and non-living DoD", () => {
  const cases = [
    (d, a) => { a.ownerPosition = d.ownerPosition; },
    (d, a) => { a.gates = ["dor", "done"]; },
    (d, a) => { a.items = [{ id: "R-01", check: "c", proof: "p" }]; },
    (d, a) => { a.livingAgent = false; },
    (d, a) => { d.gates = []; },
    (d, a) => { a.ownerPosition = "ghost"; },
  ];
  for (const mutate of cases) {
    const d = structuredClone(dor);
    const a = structuredClone(dod);
    mutate(d, a);
    assert.equal(validateCriteria(d, a, workplaces).ok, false);
  }
});
