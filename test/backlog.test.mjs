import { test } from "node:test";
import assert from "node:assert/strict";
import { scoreItem, validateBacklog, planSprint } from "../src/backlog.mjs";

const workplaces = {
  positions: [
    { id: "dev", board: "sprint", specializations: ["auth", "ai"] },
    { id: "business-analyst", board: "kanban", specializations: ["bpmn"] },
  ],
};
const epics = {
  epics: [
    {
      id: "E-01",
      title: "Auth",
      goal: "Вход",
      stories: [{ id: "US-01.1", as: "user", iWant: "login", soThat: "access", ac: ["Given ..."], role: "dev", area: "dev-auth", sprint: null }],
    },
  ],
};
const baseBacklog = () => ({
  capacity_per_sprint_sp: 4,
  items: [
    {
      id: "PB-001",
      order: 1,
      type: "story",
      title: "Логин",
      status: "ready",
      points: 3,
      priority: { method: "wsjf", costOfDelay: 9, jobSize: 3 },
      epic: "E-01",
      story: "US-01.1",
      role: "dev",
      area: "dev-auth",
      sprint: null,
      tickets: [],
    },
    {
      id: "PB-002",
      order: 2,
      type: "bug",
      title: "Фикс",
      status: "ready",
      points: 2,
      priority: { method: "rice", reach: 100, impact: 3, confidence: 0.8, effort: 4 },
      role: "dev",
      area: "dev-auth",
      sprint: null,
      tickets: [],
    },
  ],
});

test("priority scores: WSJF and RICE", () => {
  assert.equal(scoreItem(baseBacklog().items[0]), 3);
  assert.equal(scoreItem(baseBacklog().items[1]), 60);
  assert.throws(() => scoreItem({ priority: { method: "wsjf", costOfDelay: 1, jobSize: 0 } }));
  assert.throws(() => scoreItem({ priority: { method: "magic" } }));
});

test("valid product backlog: order, priorities, epic/story links, roles", () => {
  const res = validateBacklog(baseBacklog(), epics, workplaces);
  assert.equal(res.ok, true, res.errors.join("; "));
  assert.equal(res.stats.items, 2);
  assert.equal(res.stats.top.id, "PB-001");
  assert.equal(res.stats.top.score, 3);
});

test("rejects non-contiguous order, duplicate story, unknown priority, unrefined top, missing DoR fields", () => {
  const cases = [
    (b) => { b.items[1].order = 3; },
    (b) => { b.items[0].order = 2; },
    (b) => { b.items[0].status = "new"; },
    (b) => { b.items[0].story = "US-99.9"; },
    (b) => { b.items[0].type = "story"; delete b.items[0].story; },
    (b) => { b.items[0].priority = { method: "magic" }; },
    (b) => { b.items[0].area = "business-analyst-bpmn"; },
    (b) => { b.items[0].status = "in_sprint"; },
    (b) => {
      b.items.push({ ...b.items[0], id: "PB-003", order: 3 });
    },
    (b) => { b.items[0].priority = { method: "rice", reach: 1, impact: 1, confidence: 1, effort: 0 }; },
  ];
  for (const mutate of cases) {
    const b = baseBacklog();
    mutate(b);
    assert.equal(validateBacklog(b, epics, workplaces).ok, false);
  }
});

test("story points: optional for ready, required for in_sprint/done, only Fibonacci scale", () => {
  const b = baseBacklog();
  delete b.items[0].points;
  assert.equal(validateBacklog(b, epics, workplaces).ok, true, "ready без points допустим до кросс-эстимации");
  const badScale = baseBacklog();
  badScale.items[0].points = 4;
  assert.match(validateBacklog(badScale, epics, workplaces).errors.join(" "), /шкалы story points/);
  const inSprint = baseBacklog();
  inSprint.items[0].status = "in_sprint";
  inSprint.items[0].sprint = "S-01";
  delete inSprint.items[0].points;
  assert.match(validateBacklog(inSprint, epics, workplaces).errors.join(" "), /требует points/);
  // unestimated ready items are skipped by planning with an explicit reason
  const unestimated = baseBacklog();
  delete unestimated.items[0].points;
  const plan = planSprint({ backlog: unestimated, epics, sprint: "S-114", capacity: 5, apply: false });
  assert.deepEqual(plan.selected.map((x) => x.id), ["PB-002"]);
  assert.match(plan.skipped.find((x) => x.id === "PB-001").reason, /нужна кросс-эстимация/);
  assert.equal(plan.used, 2);
});

test("sprint planning takes ready items in backlog order within capacity", () => {
  const plan = planSprint({ backlog: baseBacklog(), epics, sprint: "S-114", capacity: 3, apply: false });
  assert.deepEqual(plan.selected.map((x) => x.id), ["PB-001"]);
  assert.deepEqual(plan.skipped.map((x) => x.id), ["PB-002"]);
  assert.equal(plan.used, 3);
  assert.equal(plan.remaining, 0);
  // apply updates backlog item and epic story sprint
  const applied = planSprint({ backlog: baseBacklog(), epics, sprint: "S-114", capacity: 5, apply: true });
  assert.deepEqual(applied.selected.map((x) => x.id), ["PB-001", "PB-002"]);
  assert.equal(applied.backlog.items[0].status, "in_sprint");
  assert.equal(applied.backlog.items[0].sprint, "S-114");
  assert.equal(applied.epics.epics[0].stories[0].sprint, "S-114");
  assert.deepEqual(Object.keys(applied.bySlot), ["dev-auth"]);
  // default capacity comes from backlog.capacity_per_sprint_sp
  const big = planSprint({ backlog: baseBacklog(), epics, sprint: "S-114", apply: false });
  assert.equal(big.capacity, 4);
  assert.deepEqual(big.selected.map((x) => x.id), ["PB-001"]);
});
