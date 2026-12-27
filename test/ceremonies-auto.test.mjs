import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scheduleCeremonies, runCeremoniesTick, validateCeremonyArtifacts, buildSprintReview } from "../src/ceremonies-auto.mjs";

const backlog = {
  items: [
    { id: "PB-001", title: "Тест", type: "task", status: "in_sprint", sprint: "S-99", tickets: ["T-9001"], estimate: 2, role: "backend-dev", area: "backend-dev-auth" },
    { id: "PB-002", title: "В работе", type: "task", status: "in_sprint", sprint: "S-98", tickets: ["T-9002"], estimate: 1, role: "backend-dev", area: "backend-dev-auth" },
  ],
};

test("ceremony schedule: planned→planning, active→daily, closed→planning/review/retro", () => {
  const now = Date.parse("2026-12-27T10:00:00Z");
  assert.deepEqual(scheduleCeremonies({ status: "planned" }, now), ["sprint-planning"]);
  assert.deepEqual(scheduleCeremonies({ status: "active" }, now), ["daily-scrum"]);
  assert.deepEqual(scheduleCeremonies({ status: "active", end_date: "2026-12-26" }, now), ["daily-scrum", "sprint-review", "retrospective"]);
  assert.deepEqual(scheduleCeremonies({ status: "closed" }, now), ["sprint-planning", "sprint-review", "retrospective"]);
});

test("ceremonies run generates planning/review/retro for closed sprint and daily for active; idempotent", () => {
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
        { id: "S-99", type: "feature", goal: "Закрытый тестовый спринт", status: "closed", capacity_h: 10, items: ["PB-001"] },
        { id: "S-98", type: "feature", goal: "Активный тестовый спринт", status: "active", capacity_h: 10, items: ["PB-002"] },
      ],
    };
    const now = Date.parse("2026-12-27T10:00:00Z");
    const r = runCeremoniesTick({ sprintsCfg: sprints, backlogCfg: backlog, stateDir: dir, runsDir: join(dir, "runs"), now, apply: true });
    assert.equal(r.generated.length, 4);
    const planning = JSON.parse(readFileSync(join(dir, "planning", "S-99.json"), "utf8"));
    assert.equal(planning.goal, "Закрытый тестовый спринт");
    assert.equal(planning.within_capacity, true);
    const review = JSON.parse(readFileSync(join(dir, "reviews", "S-99.json"), "utf8"));
    assert.equal(review.metrics.done, 1);
    assert.equal(review.metrics.items, 1);
    assert.equal(review.decision, "accept");
    const retro = JSON.parse(readFileSync(join(dir, "retro", "S-99.json"), "utf8"));
    assert.ok(retro.whatWorked.length >= 1);
    const daily = JSON.parse(readFileSync(join(dir, "daily", "2026-12-27.json"), "utf8"));
    assert.equal(daily.sprint, "S-98");
    assert.ok(daily.blocked.includes("T-9002"));
    assert.equal(validateCeremonyArtifacts({ sprintsCfg: sprints, stateDir: dir, now }).ok, true);
    const r2 = runCeremoniesTick({ sprintsCfg: sprints, backlogCfg: backlog, stateDir: dir, runsDir: join(dir, "runs"), now, apply: true });
    assert.equal(r2.generated.length, 0);
    const bad = validateCeremonyArtifacts({ sprintsCfg: { sprints: [{ id: "S-97", status: "closed" }] }, stateDir: dir, now });
    assert.equal(bad.ok, false);
    assert.match(bad.errors.join(" "), /planning\/S-97\.json/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("review marks rework when blocked/rework present", () => {
  const dir = mkdtempSync(join(tmpdir(), "factory-cer2-"));
  try {
    mkdirSync(join(dir, "runs"), { recursive: true });
    writeFileSync(join(dir, "runs", "T-9002.json"), JSON.stringify({ phases: { accept: { status: "blocked" } }, transitions: [{ phase: "accept-rework", to: "In Dev" }] }), "utf8");
    const a = buildSprintReview({ sprint: { id: "S-98", goal: "g", items: ["PB-002"] }, backlog, runsDir: join(dir, "runs"), now: 0 });
    assert.equal(a.json.decision, "rework");
    assert.equal(a.json.metrics.rework, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
