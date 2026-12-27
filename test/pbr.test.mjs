import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PBR_COLUMN_ROLES, buildPbrPrompt, parsePbrDecision, pbrSlotsForColumn, pbrTick } from "../src/pbr.mjs";

const slots = [
  { id: "discovery-researcher-market-science", position: "discovery-researcher", specialization: "market-science", board: "kanban" },
  { id: "business-analyst-bpmn-processes", position: "business-analyst", specialization: "bpmn-processes", board: "kanban" },
  { id: "system-analyst-api-contracts", position: "system-analyst", specialization: "api-contracts", board: "kanban" },
  { id: "architect-solution", position: "architect", specialization: "solution", board: "kanban" },
  { id: "product-manager-product-owner", position: "product-manager", specialization: "product-owner", board: "kanban" },
];
const workplaces = {
  positions: [
    { id: "discovery-researcher", board: "kanban", specializations: ["market-science"] },
    { id: "business-analyst", board: "kanban", specializations: ["bpmn-processes"] },
    { id: "system-analyst", board: "kanban", specializations: ["api-contracts"] },
    { id: "architect", board: "kanban", specializations: ["solution"] },
    { id: "product-manager", board: "kanban", specializations: ["product-owner"] },
  ],
};
const refinement = {
  columns: ["New", "Refining", "Review", "Blocked", "Ready"],
  transitions: { New: ["Refining", "Blocked"], Refining: ["Review", "Blocked"], Review: ["Ready", "Refining", "Blocked"], Blocked: ["Refining", "Review"], Ready: ["Refining"] },
  roles: {
    "discovery-researcher": { feeds: "New" },
    "business-analyst": { stage: "Refining" },
    "system-analyst": { stage: "Review" },
    architect: { stage: "Review" },
    "product-manager": { stage: "Ready" },
  },
};

test("PBR roles map columns to BA/SA+architect/PM and decision parser", () => {
  assert.deepEqual(PBR_COLUMN_ROLES.Review, ["system-analyst", "architect"]);
  assert.deepEqual(pbrSlotsForColumn(slots, "Review").map((s) => s.id), ["system-analyst-api-contracts", "architect-solution"]);
  assert.equal(pbrSlotsForColumn(slots, "Refining")[0].id, "business-analyst-bpmn-processes");
  assert.deepEqual(parsePbrDecision('```json\n{"refinement":"Review","status":"refining","note":"AC готовы"}\n```'), { refinement: "Review", status: "refining", blockedReason: null, note: "AC готовы" });
  assert.equal(parsePbrDecision("no json"), null);
  assert.match(buildPbrPrompt({ item: { id: "PB-001", title: "x", status: "refining", type: "task" }, column: "Refining", slot: slots[1], refinement }), /FACTORY-TICKET.*PB-001/);
  assert.match(buildPbrPrompt({ item: { id: "PB-001", title: "x" }, column: "Refining", slot: slots[1], refinement }), /Разрешённые переходы из Refining: Review, Blocked/);
});

test("PBR tick skips items already in sprint/done (refinement finished)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "factory-pbr-skip-"));
  try {
    mkdirSync(join(dir, "config"), { recursive: true });
    mkdirSync(join(dir, "state"), { recursive: true });
    writeFileSync(join(dir, "config", "workplaces.json"), JSON.stringify(workplaces));
    writeFileSync(join(dir, "config", "refinement.json"), JSON.stringify(refinement));
    writeFileSync(join(dir, "config", "backlog.json"), JSON.stringify({ items: [{ id: "PB-001", order: 1, title: "in sprint", type: "task", status: "in_sprint", refinement: "Ready", points: 5, sprint: "S-01", priority: { method: "wsjf", costOfDelay: 2, jobSize: 1 }, role: "business-analyst", area: "business-analyst-bpmn-processes" }] }));
    let calls = 0;
    const dispatcher = {
      root: dir,
      slots,
      requireActiveSlot: () => ({ sessionID: "ses_ba" }),
      async ask() {
        calls++;
        return '{"refinement":"Review"}';
      },
    };
    const r = await pbrTick({ dispatcher, apply: true, log: () => {} });
    assert.equal(r.items, 1);
    assert.equal(r.processed, 0);
    assert.equal(calls, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("PBR tick wakes BA in Refining, applies decision, persists seen, second tick is no-op", async () => {
  const dir = mkdtempSync(join(tmpdir(), "factory-pbr-"));
  try {
    mkdirSync(join(dir, "config"), { recursive: true });
    mkdirSync(join(dir, "state"), { recursive: true });
    writeFileSync(join(dir, "config", "workplaces.json"), JSON.stringify(workplaces));
    writeFileSync(join(dir, "config", "refinement.json"), JSON.stringify(refinement));
    writeFileSync(join(dir, "config", "backlog.json"), JSON.stringify({ items: [{ id: "PB-001", order: 1, title: "PBR test", type: "task", status: "refining", refinement: "Refining", points: 1, priority: { method: "wsjf", costOfDelay: 2, jobSize: 1 }, role: "business-analyst", area: "business-analyst-bpmn-processes" }] }));
    const calls = [];
    const dispatcher = {
      root: dir,
      slots,
      slotState: () => ({ status: "active" }),
      requireActiveSlot: (id) => {
        if (id !== "business-analyst-bpmn-processes") throw new Error("not active");
        return { sessionID: "ses_ba" };
      },
      async ask(sessionID, prompt) {
        calls.push([sessionID, prompt]);
        return '```json\n{"refinement":"Review","status":"refining","note":"AC GWT готовы"}\n```';
      },
    };
    const r = await pbrTick({ dispatcher, log: () => {} });
    assert.equal(r.processed, 1);
    assert.equal(r.updated, 1);
    assert.equal(calls.length, 1);
    assert.match(calls[0][1], /FACTORY-TICKET.*PB-001/);
    const updated = JSON.parse(readFileSync(join(dir, "config", "backlog.json"), "utf8"));
    assert.equal(updated.items[0].refinement, "Review");
    assert.equal(updated.items[0].status, "refining");
    const seen = JSON.parse(readFileSync(join(dir, "state", "pbr.json"), "utf8"));
    assert.ok(seen["PB-001"]);
    const r2 = await pbrTick({ dispatcher, log: () => {} });
    assert.equal(r2.processed, 0);
    assert.equal(calls.length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
