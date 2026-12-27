import { test } from "node:test";
import assert from "node:assert/strict";
import { validateChangeRequests } from "../src/change-requests.mjs";
import { validateSprintTypes, validateSprints } from "../src/sprints.mjs";
import { validateBacklog, planSprint } from "../src/backlog.mjs";

const workplaces = { positions: [{ id: "dev", board: "sprint", specializations: ["auth"] }] };
const types = {
  types: {
    feature: { title: "PBR", goal: "features", allowed_item_types: ["story", "change_request", "task", "spike"], ceremonies: ["Sprint Planning"] },
    "maintenance": { title: "MS", goal: "support", allowed_item_types: ["bug", "tech_debt", "task"], ceremonies: ["Sprint Planning"] },
  },
  ceremonies_common: ["Sprint Review"],
};
const epics = { epics: [{ id: "E-01", title: "A", goal: "B", stories: [] }] };
const crs = {
  requests: [
    { id: "CR-01", title: "Изменить контракт", description: "d", kind: "contract-api", rationale: "r", impact: "i", status: "approved", approvedBy: "product-manager" },
  ],
};
const item = (id, order, type, extra = {}) => ({
  id, order, type, title: id, status: "ready", points: 2,
  priority: { method: "wsjf", costOfDelay: 4, jobSize: 2 },
  role: "dev", area: "dev-auth", sprint: null, tickets: [], ...extra,
});
const backlog = () => ({
  capacity_per_sprint_sp: 4,
  items: [item("PB-001", 1, "story", { story: "US-01.1" }), item("PB-002", 2, "bug")],
});
const epicsWithStory = {
  epics: [{ ...epics.epics[0], stories: [{ id: "US-01.1", as: "a", iWant: "b", soThat: "c", ac: ["Given ..."], role: "dev", area: "dev-auth" }] }],
};

test("change request registry: valid approved CR, rejects bad kind/status/approval", () => {
  assert.equal(validateChangeRequests(crs).ok, true);
  for (const mutate of [
    (c) => { c.requests[0].id = "CR-1"; },
    (c) => { c.requests[0].kind = "magic"; },
    (c) => { c.requests[0].status = "approved"; delete c.requests[0].approvedBy; },
    (c) => { c.requests[0].status = "implemented"; },
    (c) => { c.requests[0].status = "done"; },
  ]) {
    const c = structuredClone(crs);
    mutate(c);
    assert.equal(validateChangeRequests(c).ok, false);
  }
});

test("sprint types and sprint registry: goal, type, allowed item types", () => {
  assert.equal(validateSprintTypes(types).ok, true);
  const sp = { sprints: [{ id: "S-114", type: "feature", goal: "Фичи", status: "planned", capacity_sp: 4, items: ["PB-001"] }] };
  const bl = { items: [{ ...item("PB-001", 1, "story", { story: "US-01.1", status: "in_sprint", sprint: "S-114" }) }] };
  assert.equal(validateSprints(sp, types, bl).ok, true);
  // bug in feature sprint is not allowed
  const badType = structuredClone(sp);
  badType.sprints[0].items = ["PB-002"];
  const blBug = { items: [{ ...item("PB-002", 2, "bug", { status: "in_sprint", sprint: "S-114" }) }] };
  assert.equal(validateSprints(badType, types, blBug).ok, false);
  // no goal
  const noGoal = structuredClone(sp);
  noGoal.sprints[0].goal = "";
  assert.equal(validateSprints(noGoal, types, bl).ok, false);
  // item not in sprint
  const notIn = structuredClone(sp);
  notIn.sprints[0].items = ["PB-001"];
  assert.equal(validateSprints(notIn, types, { items: [{ ...bl.items[0], sprint: null, status: "ready" }] }).ok, false);
  // sprint item without story points is rejected
  const noPoints = structuredClone(bl);
  delete noPoints.items[0].points;
  assert.match(validateSprints(sp, types, noPoints).errors.join(" "), /story points/);
});

test("change_request backlog item requires CR reference; planSprint filters by sprint type", () => {
  const bl = {
    capacity_per_sprint_sp: 10,
    items: [
      item("PB-001", 1, "story", { story: "US-01.1" }),
      item("PB-002", 2, "change_request", { changeRequest: "CR-01" }),
      item("PB-003", 3, "bug"),
    ],
  };
  assert.equal(validateBacklog(bl, epicsWithStory, workplaces, crs).ok, true);
  const bad = structuredClone(bl);
  bad.items[1].changeRequest = "CR-99";
  assert.equal(validateBacklog(bad, epicsWithStory, workplaces, crs).ok, false);
  const noRef = structuredClone(bl);
  delete noRef.items[1].changeRequest;
  assert.equal(validateBacklog(noRef, epicsWithStory, workplaces, crs).ok, false);
  // PBR sprint takes story + change_request, skips bug
  const feature = planSprint({ backlog: bl, epics: epicsWithStory, sprint: "S-114", allowedTypes: types.types.feature.allowed_item_types });
  assert.deepEqual(feature.selected.map((x) => x.id), ["PB-001", "PB-002"]);
  assert.equal(feature.skipped.some((x) => x.id === "PB-003"), true);
  // maintenance sprint takes bug only
  const ms = planSprint({ backlog: bl, epics: epicsWithStory, sprint: "S-115", allowedTypes: types.types["maintenance"].allowed_item_types });
  assert.deepEqual(ms.selected.map((x) => x.id), ["PB-003"]);
});
