import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  scheduleCeremonies,
  runCeremoniesTick,
  validateCeremonyArtifacts,
  buildSprintPlanning,
  buildSprintReview,
} from "../src/ceremonies-auto.mjs";

const backlog = {
  capacity_per_sprint_sp: 2000,
  items: [
    { id: "PB-001", title: "Тест", type: "task", status: "in_sprint", sprint: "S-99", tickets: ["T-9001"], points: 8, role: "dev", area: "dev-auth" },
    { id: "PB-002", title: "В работе", type: "task", status: "in_sprint", sprint: "S-98", tickets: ["T-9002"], points: 3, role: "dev", area: "dev-auth" },
    { id: "PB-003", title: "Эталон 1", type: "task", status: "done", sprint: "S-01", tickets: [], points: 1, reference: true, role: "dev", area: "dev-auth" },
    { id: "PB-004", title: "Эталон 2", type: "task", status: "done", sprint: "S-01", tickets: [], points: 8, reference: true, role: "dev", area: "dev-auth" },
    { id: "PB-005", title: "Эталон 3", type: "task", status: "done", sprint: "S-01", tickets: [], points: 34, reference: true, role: "dev", area: "dev-auth" },
  ],
};

test("ceremony schedule: no Daily Scrum; planned/active→planning, active→review/retro after end_date, closed→all three", () => {
  const now = Date.parse("2026-12-27T10:00:00Z");
  assert.deepEqual(scheduleCeremonies({ status: "planned" }, now), ["sprint-planning"]);
  assert.deepEqual(scheduleCeremonies({ status: "active" }, now), ["sprint-planning"]);
  assert.deepEqual(scheduleCeremonies({ status: "active", end_date: "2026-12-28" }, now), ["sprint-planning"]);
  assert.deepEqual(scheduleCeremonies({ status: "active", end_date: "2026-12-26" }, now), ["sprint-planning", "sprint-review", "retrospective"]);
  assert.deepEqual(scheduleCeremonies({ status: "closed" }, now), ["sprint-planning", "sprint-review", "retrospective"]);
});

test("ceremonies run generates planning/review/retro in story points, no daily; idempotent", () => {
  const dir = mkdtempSync(join(tmpdir(), "factory-cer-"));
  try {
    mkdirSync(join(dir, "runs"), { recursive: true });
    writeFileSync(
      join(dir, "runs", "T-9001.json"),
      JSON.stringify({
        ticket: "T-9001",
        phases: { build: { status: "done" }, accept: { status: "done" }, close: { status: "done" } },
        transitions: [{ from: "In Dev", to: "In Review", phase: "build" }, { from: "In QA", to: "Done", phase: "accept" }],
      }),
      "utf8",
    );
    writeFileSync(join(dir, "runs", "T-9002.json"), JSON.stringify({ ticket: "T-9002", phases: { build: { status: "blocked" } }, transitions: [] }), "utf8");
    const sprints = {
      sprints: [
        { id: "S-99", type: "feature", goal: "Закрытый тестовый спринт", status: "closed", capacity_sp: 20, items: ["PB-001"] },
        { id: "S-98", type: "feature", goal: "Активный тестовый спринт", status: "active", capacity_sp: 20, end_date: "2026-12-26", items: ["PB-002"] },
      ],
    };
    const now = Date.parse("2026-12-27T10:00:00Z");
    const r = runCeremoniesTick({ sprintsCfg: sprints, backlogCfg: backlog, stateDir: dir, runsDir: join(dir, "runs"), now, apply: true });
    assert.equal(r.generated.length, 6);
    assert.ok(existsSync(join(dir, "planning", "S-98.json")));
    const planning = JSON.parse(readFileSync(join(dir, "planning", "S-99.json"), "utf8"));
    assert.equal(planning.goal, "Закрытый тестовый спринт");
    assert.equal(planning.capacity_sp, 20);
    assert.equal(planning.planned_points, 8);
    assert.equal(planning.within_capacity, true);
    assert.deepEqual(planning.reference_tasks.map((x) => x.points), [1, 8, 34]);
    const review = JSON.parse(readFileSync(join(dir, "reviews", "S-99.json"), "utf8"));
    assert.equal(review.metrics.done, 1);
    assert.equal(review.metrics.items, 1);
    assert.equal(review.decision, "accept");
    assert.equal(review.points.planned, 8);
    assert.equal(review.points.done, 8);
    assert.equal(review.metrics.estimate_accuracy_pct, 100);
    const retro = JSON.parse(readFileSync(join(dir, "retro", "S-99.json"), "utf8"));
    assert.ok(retro.whatWorked.length >= 1);
    assert.equal(retro.points.planned, 8);
    assert.equal(retro.points.done, 8);
    assert.equal(existsSync(join(dir, "daily")), false, "Daily Scrum не генерируется для LLM-агентов");
    assert.equal(validateCeremonyArtifacts({ sprintsCfg: sprints, stateDir: dir, now }).ok, true);
    const r2 = runCeremoniesTick({ sprintsCfg: sprints, backlogCfg: backlog, stateDir: dir, runsDir: join(dir, "runs"), now, apply: true });
    assert.equal(r2.generated.length, 0);
    const bad = validateCeremonyArtifacts({ sprintsCfg: { sprints: [{ id: "S-97", status: "closed" }] }, stateDir: dir, now });
    assert.equal(bad.ok, false);
    assert.match(bad.errors.join(" "), /planning\/S-97\.json/);
    assert.match(bad.errors.join(" "), /reviews\/S-97\.json/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("planning marks items without story points unestimated; review marks rework", () => {
  const noPointsBacklog = { ...backlog, items: [{ ...backlog.items[1], points: undefined }] };
  const planning = buildSprintPlanning({ sprint: { id: "S-98", type: "feature", goal: "g", capacity_sp: 2000, items: ["PB-002"] }, backlog: noPointsBacklog, now: 0 });
  assert.deepEqual(planning.json.unestimated, ["PB-002"]);
  assert.equal(planning.json.within_capacity, false);
  assert.equal(planning.json.planned_points, 0);
  assert.match(planning.md, /Без оценки/);

  const dir = mkdtempSync(join(tmpdir(), "factory-cer2-"));
  try {
    mkdirSync(join(dir, "runs"), { recursive: true });
    writeFileSync(join(dir, "runs", "T-9002.json"), JSON.stringify({ phases: { accept: { status: "blocked" } }, transitions: [{ phase: "accept-rework", to: "In Dev" }] }), "utf8");
    const a = buildSprintReview({ sprint: { id: "S-98", goal: "g", items: ["PB-002"] }, backlog, runsDir: join(dir, "runs"), now: 0 });
    assert.equal(a.json.decision, "rework");
    assert.equal(a.json.metrics.rework, 1);
    assert.equal(a.json.points.planned, 3);
    assert.equal(a.json.points.done, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
