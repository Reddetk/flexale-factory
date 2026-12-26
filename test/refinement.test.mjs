import { test } from "node:test";
import assert from "node:assert/strict";
import { validateCeremonies } from "../src/ceremonies.mjs";
import { validateRefinement, refinementBoard, refinementState } from "../src/refinement.mjs";

const workplaces = {
  positions: [
    { id: "product-manager", board: "kanban", specializations: ["product-owner"] },
    { id: "business-analyst", board: "kanban", specializations: ["bpmn"] },
    { id: "system-analyst", board: "kanban", specializations: ["api"] },
    { id: "architect", board: "kanban", specializations: ["solution", "review"] },
    { id: "discovery-researcher", board: "kanban", specializations: ["market"] },
    { id: "dev", board: "sprint", specializations: ["auth"] },
  ],
};
const ceremonies = {
  required: ["sprint-planning", "product-backlog-refinement", "sprint-review", "retrospective"],
  ceremonies: {
    "sprint-planning": { title: "Sprint Planning", cadence: "start", owner: "product-manager", artifacts: ["config/sprints.json"] },
    "product-backlog-refinement": {
      title: "Product Backlog Refinement (PBR)",
      cadence: "continuous",
      owner: "product-manager",
      participants: ["business-analyst", "system-analyst", "discovery-researcher"],
      artifacts: ["config/refinement.json"],
    },
    "sprint-review": { title: "Sprint Review", cadence: "end", owner: "product-manager", artifacts: ["review.md"] },
    retrospective: { title: "Retrospective", cadence: "end", owner: "product-manager", artifacts: ["retro.md"] },
  },
};
const refinement = {
  columns: ["New", "Refining", "Review", "Blocked", "Ready"],
  transitions: {
    New: ["Refining", "Blocked"],
    Refining: ["Review", "Blocked"],
    Review: ["Ready", "Refining", "Blocked"],
    Blocked: ["Refining", "Review"],
    Ready: ["Refining"],
  },
  roles: {
    "discovery-researcher": { feeds: "New" },
    "business-analyst": { stage: "Refining" },
    "system-analyst": { stage: "Review" },
    "architect": { stage: "Review" },
    "product-manager": { stage: "Ready" },
  },
};

test("ceremonies: required Sprint Planning, PBR, Sprint Review, Retrospective exist", () => {
  assert.equal(validateCeremonies(ceremonies, workplaces).ok, true);
  const noPbr = structuredClone(ceremonies);
  delete noPbr.ceremonies["product-backlog-refinement"];
  assert.equal(validateCeremonies(noPbr, workplaces).ok, false);
  const badOwner = structuredClone(ceremonies);
  badOwner.ceremonies["sprint-review"].owner = "ghost";
  assert.equal(validateCeremonies(badOwner, workplaces).ok, false);
});

test("refinement Kanban: columns, transitions, roles only kanban; state derived from status", () => {
  const backlog = {
    items: [
      { id: "PB-001", order: 1, status: "new", title: "a", type: "story", role: "business-analyst", area: "business-analyst-bpmn" },
      { id: "PB-002", order: 2, status: "refining", refinement: "Review", title: "b", type: "story", role: "system-analyst", area: "system-analyst-api" },
      { id: "PB-003", order: 3, status: "ready", title: "c", type: "bug", role: "product-manager", area: "product-manager-product-owner" },
      { id: "PB-004", order: 4, status: "refining", refinement: "Blocked", blockedReason: "нет ответа от бизнеса", title: "d", type: "story", role: "business-analyst", area: "business-analyst-bpmn" },
    ],
  };
  assert.equal(refinementState(backlog.items[0]), "New");
  assert.equal(refinementState(backlog.items[1]), "Review");
  assert.equal(refinementState(backlog.items[2]), "Ready");
  const res = validateRefinement(refinement, backlog, workplaces);
  assert.equal(res.ok, true, res.errors.join("; "));
  assert.deepEqual(res.stats.byState, { New: 1, Refining: 0, Review: 1, Blocked: 1, Ready: 1 });
  const board = refinementBoard(refinement, backlog);
  assert.deepEqual(board.Review.map((x) => x.id), ["PB-002"]);
  assert.equal(board.Blocked[0].blockedReason, "нет ответа от бизнеса");

  const badCases = [
    (c, b) => { b.items[1].refinement = "Ghost"; },
    (c, b) => { b.items[1].refinement = "Review"; b.items[1].status = "ready"; },
    (c, b) => { delete b.items[3].blockedReason; },
    (c, b) => { c.roles.dev = { stage: "Review" }; },
    (c, b) => { delete c.roles["business-analyst"]; },
    (c, b) => { c.transitions.New = ["Ghost"]; },
  ];
  for (const mutate of badCases) {
    const c = structuredClone(refinement);
    const b = structuredClone(backlog);
    mutate(c, b);
    assert.equal(validateRefinement(c, b, workplaces).ok, false);
  }
});
