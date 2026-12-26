import { test } from "node:test";
import assert from "node:assert/strict";
import { validateAdrs } from "../src/adr.mjs";

const workplaces = {
  positions: [
    { id: "architect", board: "kanban", specializations: ["solution", "review"] },
  ],
};
const adr = () => ({
  id: "ADR-0001",
  title: "Хранить ADR в git и публиковать в Plane Project Pages",
  status: "Accepted",
  date: "2026-12-27",
  ticket: "T-0231",
  author: "architect-solution",
  reviewer: "architect-review",
  principles: ["P-01", "P-06"],
  doc: "team/adr/ADR-0001.md",
  supersedes: null,
  superseded_by: null,
});

test("ADR registry: valid accepted ADR and empty registry pass", () => {
  assert.equal(validateAdrs({ adrs: [] }, workplaces).ok, true);
  const res = validateAdrs({ adrs: [adr()] }, workplaces);
  assert.equal(res.ok, true, res.errors.join("; "));
  assert.equal(res.stats.accepted, 1);
});

test("ADR registry: rejects bad ids, self-review, unknown slot, missing principles, bad links", () => {
  const cases = [
    (a) => { a.id = "ADR-1"; a.doc = "team/adr/ADR-1.md"; },
    (a) => { a.id = "ADR-0001"; a.doc = "docs/adr/1.md"; },
    (a) => { a.status = "Ghost"; },
    (a) => { a.principles = []; },
    (a) => { a.principles = ["architecture"]; },
    (a) => { a.author = "architect-ghost"; },
    (a) => { a.reviewer = "architect-solution"; },
    (a) => { a.date = "27.12.2026"; },
    (a) => { a.ticket = "T-1"; },
  ];
  for (const mutate of cases) {
    const a = adr();
    mutate(a);
    assert.equal(validateAdrs({ adrs: [a] }, workplaces).ok, false);
  }
  const old = { ...adr(), status: "Superseded", superseded_by: "ADR-0002" };
  const next = { ...adr(), id: "ADR-0002", doc: "team/adr/ADR-0002.md", supersedes: "ADR-0001", superseded_by: null };
  assert.equal(validateAdrs({ adrs: [old, next] }, workplaces).ok, true);
  next.supersedes = null;
  assert.equal(validateAdrs({ adrs: [{ ...old, superseded_by: "ADR-0002" }, next] }, workplaces).ok, false);
  assert.equal(validateAdrs({ adrs: [{ ...old, superseded_by: null }] }, workplaces).ok, false);
  assert.equal(validateAdrs({}, workplaces).ok, false);
});
