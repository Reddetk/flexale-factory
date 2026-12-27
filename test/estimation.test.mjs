import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  selectReferenceTasks,
  aggregateEstimates,
  parseEstimateReply,
  buildEstimationPrompt,
  estimationTick,
} from "../src/estimation.mjs";

const items = [
  { id: "PB-001", title: "ref small", points: 1, status: "done", reference: true },
  { id: "PB-002", title: "done mid", points: 8, status: "done" },
  { id: "PB-003", title: "ref big", points: 34, status: "done", reference: true },
  { id: "PB-004", title: "ref huge", points: 89, status: "done", reference: true },
  { id: "PB-005", title: "target", status: "ready" },
];

const slots = [
  { id: "business-analyst-bpmn-processes", position: "business-analyst", specialization: "bpmn-processes" },
  { id: "system-analyst-api-contracts", position: "system-analyst", specialization: "api-contracts" },
  { id: "architect-solution", position: "architect", specialization: "solution" },
  { id: "product-manager-product-owner", position: "product-manager", specialization: "product-owner" },
  { id: "dev-auth", position: "backend-dev", specialization: "auth" },
];

test("selectReferenceTasks picks 3 anchors, aggregateEstimates takes median and snaps to Fibonacci", () => {
  const refs = selectReferenceTasks(items, 3);
  assert.equal(refs.length, 3);
  assert.deepEqual(refs.map((r) => r.points), [1, 34, 89]);
  assert.deepEqual(selectReferenceTasks([{ id: "a", points: 2, status: "ready" }, { id: "b", points: 5, status: "done" }, { id: "c", points: 13, status: "done" }], 3).map((r) => r.points), [2, 5, 13]);
  assert.equal(aggregateEstimates([3, 5, 8]), 5);
  assert.equal(aggregateEstimates([5, 8]), 5, "медиана 6.5 равноудалена от 5 и 8 — берётся меньшая точка шкалы");
  assert.equal(aggregateEstimates([2, 13]), 8);
  assert.equal(aggregateEstimates([]), null);
});

test("parseEstimateReply validates scale and target ids; prompt includes 3 anchors and stage", () => {
  const p = buildEstimationPrompt({
    slot: slots[0],
    sprintId: "S-99",
    references: [
      { id: "PB-001", title: "small", points: 1, status: "done" },
      { id: "PB-002", title: "mid", points: 8, status: "done" },
      { id: "PB-003", title: "big", points: 34, status: "done" },
    ],
    targets: [{ id: "PB-005", title: "target", type: "task", role: "business-analyst", description: "desc" }],
  });
  assert.match(p, /FACTORY-TICKET.*"stage":"estimation"/);
  assert.match(p, /PB-001 «small» = 1 SP/);
  assert.match(p, /PB-003 «big» = 34 SP/);
  assert.match(p, /PB-005 «target»/);
  assert.match(p, /1, 2, 3, 5, 8, 13, 21, 34, 55, 89/);
  const parsed = parseEstimateReply('```json\n{"stage":"estimation","estimates":{"PB-005":13,"PB-999":5},"note":"ok"}\n```', ["PB-005"]);
  assert.deepEqual(parsed.estimates, { "PB-005": 13 });
  assert.equal(parseEstimateReply('{"stage":"estimation","estimates":{"PB-005":7}}', ["PB-005"]).invalid.length, 1);
  assert.equal(parseEstimateReply("no json", ["PB-005"]), null);
});

test("estimationTick: dry-run no LLM, apply cross-estimates via active roles, median written to backlog+ledger", async () => {
  const dir = mkdtempSync(join(tmpdir(), "factory-est-"));
  try {
    mkdirSync(join(dir, "config"), { recursive: true });
    mkdirSync(join(dir, "state"), { recursive: true });
    const backlog = {
      capacity_per_sprint_sp: 2000,
      items: [
        { id: "PB-001", order: 1, type: "task", title: "ref small", status: "done", sprint: "S-01", points: 1, reference: true, priority: { method: "wsjf", costOfDelay: 1, jobSize: 1 }, role: "business-analyst", area: "business-analyst-bpmn-processes", tickets: [] },
        { id: "PB-002", order: 2, type: "task", title: "ref mid", status: "done", sprint: "S-01", points: 8, reference: true, priority: { method: "wsjf", costOfDelay: 1, jobSize: 1 }, role: "business-analyst", area: "business-analyst-bpmn-processes", tickets: [] },
        { id: "PB-003", order: 3, type: "task", title: "ref big", status: "done", sprint: "S-01", points: 34, reference: true, priority: { method: "wsjf", costOfDelay: 1, jobSize: 1 }, role: "business-analyst", area: "business-analyst-bpmn-processes", tickets: [] },
        { id: "PB-004", order: 4, type: "task", title: "target", status: "ready", priority: { method: "wsjf", costOfDelay: 2, jobSize: 1 }, role: "business-analyst", area: "business-analyst-bpmn-processes", tickets: [] },
      ],
    };
    writeFileSync(join(dir, "config", "backlog.json"), JSON.stringify(backlog), "utf8");
    writeFileSync(
      join(dir, "config", "estimation.json"),
      JSON.stringify({ scale: [1, 2, 3, 5, 8, 13, 21, 34, 55, 89], referenceCount: 3, minEstimators: 2, estimators: ["business-analyst", "system-analyst", "architect", "product-manager"] }),
      "utf8",
    );
    const calls = [];
    const votes = {
      "business-analyst-bpmn-processes": 13,
      "system-analyst-api-contracts": 21,
      "architect-solution": 8,
      "product-manager-product-owner": 13,
    };
    const dispatcher = {
      root: dir,
      workspace: dir,
      slots,
      requireActiveSlot: (id) => {
        if (id === "dev-auth") throw new Error("not estimator");
        return { sessionID: `ses_${id}`, status: "active" };
      },
      async ask(sessionID, prompt) {
        const id = sessionID.replace(/^ses_/, "");
        calls.push({ id, prompt });
        return JSON.stringify({ stage: "estimation", estimates: { "PB-004": votes[id] }, note: "ok" });
      },
    };
    const dry = await estimationTick({ dispatcher, apply: false });
    assert.equal(dry.ok, true);
    assert.equal(dry.dry, true);
    assert.equal(dry.targets, 1);
    assert.equal(calls.length, 0);
    const r = await estimationTick({ dispatcher, apply: true });
    assert.equal(r.ok, true);
    assert.equal(r.updated, 1);
    assert.equal(calls.length, 4, "спрашиваются только 4 роли-эксперта, не dev");
    assert.match(calls[0].prompt, /PB-001 «ref small» = 1 SP/);
    assert.match(calls[0].prompt, /PB-004 «target»/);
    const after = JSON.parse(readFileSync(join(dir, "config", "backlog.json"), "utf8"));
    assert.equal(after.items.find((x) => x.id === "PB-004").points, 13, "медиана 13,21,8,13 = 13");
    const ledger = JSON.parse(readFileSync(join(dir, "state", "estimation.json"), "utf8"));
    assert.equal(ledger["PB-004"].points, 13);
    assert.deepEqual(ledger["PB-004"].votes, { "business-analyst-bpmn-processes": 13, "system-analyst-api-contracts": 21, "architect-solution": 8, "product-manager-product-owner": 13 });
    assert.deepEqual(ledger["PB-004"].references.map((x) => x.points), [1, 8, 34]);
    // после оценки целей больше нет — повторный тик ничего не делает
    const r2 = await estimationTick({ dispatcher, apply: true });
    assert.equal(r2.targets, 0);
    assert.equal(calls.length, 4);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("estimationTick: no references or too few estimator votes leaves points unset and returns FAIL", async () => {
  const dir = mkdtempSync(join(tmpdir(), "factory-est2-"));
  try {
    mkdirSync(join(dir, "config"), { recursive: true });
    const backlog = { capacity_per_sprint_sp: 2000, items: [{ id: "PB-004", order: 1, type: "task", title: "target", status: "ready", priority: { method: "wsjf", costOfDelay: 2, jobSize: 1 }, role: "business-analyst", area: "business-analyst-bpmn-processes", tickets: [] }] };
    writeFileSync(join(dir, "config", "backlog.json"), JSON.stringify(backlog), "utf8");
    writeFileSync(join(dir, "config", "estimation.json"), JSON.stringify({ scale: [1, 2, 3, 5, 8, 13, 21, 34, 55, 89], referenceCount: 3, minEstimators: 2, estimators: ["business-analyst", "system-analyst"] }), "utf8");
    const onlyOne = { root: dir, workspace: dir, slots: [slots[0], slots[1]], requireActiveSlot: () => ({ sessionID: "ses_x" }), ask: async () => '{"stage":"estimation","estimates":{"PB-004":5}}' };
    // нет эталонов с points
    const noRef = await estimationTick({ dispatcher: onlyOne, apply: true });
    assert.equal(noRef.ok, false);
    assert.match(noRef.error, /эталонн/);
    // добавили эталон, но активен только один эксперт
    backlog.items.push({ id: "PB-001", order: 2, type: "task", title: "ref", status: "done", sprint: "S-01", points: 5, reference: true, priority: { method: "wsjf", costOfDelay: 1, jobSize: 1 }, role: "business-analyst", area: "business-analyst-bpmn-processes", tickets: [] });
    writeFileSync(join(dir, "config", "backlog.json"), JSON.stringify(backlog), "utf8");
    let n = 0;
    const inactive = { root: dir, workspace: dir, slots: [slots[0], slots[1]], requireActiveSlot: (id) => { if (id === slots[1].id) throw new Error("not active"); return { sessionID: "ses_1" }; }, ask: async () => { n++; return '{"stage":"estimation","estimates":{"PB-004":5}}'; } };
    const r = await estimationTick({ dispatcher: inactive, apply: true });
    assert.equal(r.ok, false);
    assert.equal(r.updated, 0);
    const after = JSON.parse(readFileSync(join(dir, "config", "backlog.json"), "utf8"));
    assert.equal(after.items.find((x) => x.id === "PB-004").points, undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
