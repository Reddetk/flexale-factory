import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureStaff } from "../src/staff-auto.mjs";
import { readWorkplaceState, writeWorkplaceState } from "../src/hire.mjs";

class FakeClient {
  constructor() {
    this.created = [];
    this.instructions = [];
    this.sessions = new Map();
  }
  async createSession(input) {
    const id = `ses_auto${this.created.length + 1}`;
    this.created.push({ id, input });
    this.sessions.set(id, { id, ...input });
    return { id };
  }
  async getSession(id) {
    return this.sessions.get(id) || null;
  }
  async putInstruction() {}
  async prompt() {}
}

const modelsCfg = {
  tiers: ["free", "low", "mid"],
  aliases: {
    "llm:mid:text+tools": { chain: ["go/ds"], min_context: 1000 },
    "llm:free:text+tools": { chain: ["go/free"] },
  },
};
const snapshot = [
  { providerID: "go", id: "ds", status: "active", enabled: true, capabilities: { input: ["text"], tools: true }, limit: { context: 200000 } },
  { providerID: "go", id: "free", status: "active", enabled: true, capabilities: { input: ["text"], tools: true }, limit: { context: 128000 } },
];
const slots = [
  { id: "s-active", position: "dev", department: "delivery", board: "sprint", specialization: "auth", frame: "team/frames/dev.md", model: "llm:mid:text+tools", mcp: [], shell: [], skills: [], teach: { enabled: true, sources: ["x"] }, toolsDenied: false },
  { id: "s-new", position: "pm", department: "product", board: "kanban", specialization: "owner", frame: "team/frames/pm.md", model: "llm:mid:text+tools", mcp: [], shell: [], skills: [], teach: { enabled: true, sources: ["y"] }, toolsDenied: false },
  { id: "s-verifier", position: "verifier", department: "assurance", board: "sprint", specialization: "plan", frame: "team/frames/gate.md", model: "llm:free:text+tools", mcp: [], shell: [], skills: [], teach: { enabled: true, sources: ["z"] }, toolsDenied: true },
  { id: "s-badmodel", position: "bad", department: "x", board: "sprint", specialization: "s", frame: "team/frames/dev.md", model: "llm:missing:alias", mcp: [], shell: [], skills: [], teach: { enabled: true, sources: [] }, toolsDenied: false },
];
const factory = { stateDir: "state", agents: { worker: "factory-worker", verifier: "factory-verifier" }, teach: { minSkillBytes: 200 } };

test("ensureStaff автономно нанимает отсутствующие, активирует teach и tools_denied, сохраняет active", async () => {
  const dir = mkdtempSync(join(tmpdir(), "factory-staffauto-"));
  try {
    mkdirSync(join(dir, "state", "workplaces"), { recursive: true });
    const client = new FakeClient();
    const activeSession = await client.createSession({ agent: "factory-worker", model: { providerID: "go", id: "ds" } });
    writeWorkplaceState(join(dir, "state"), {
      slot: "s-active",
      position: "dev",
      board: "sprint",
      modelAlias: "llm:mid:text+tools",
      model: "go/ds",
      providerID: "go",
      modelID: "ds",
      sessionID: activeSession.id,
      agent: "factory-worker",
      status: "active",
      animal: "fox",
      title: "fox-dev",
    });
    const logs = [];
    const r = await ensureStaff({
      root: dir,
      workspace: dir,
      factory,
      slots: slots.slice(0, 3),
      modelsCfg,
      snapshot,
      client,
      knownMcp: [],
      globalDenyRules: [],
      log: (m) => logs.push(m),
    });
    assert.equal(r.ok, true, r.errors.join("; "));
    assert.equal(r.total, 3);
    assert.equal(r.active, 3);
    assert.equal(r.hired, 2, "s-new + s-verifier наняты автоматически");
    assert.equal(r.failed, 0);
    assert.equal(client.created.length, 3, "active слот переиспользован, два новых созданы");
    const stNew = readWorkplaceState(join(dir, "state"), "s-new");
    assert.equal(stNew.status, "active");
    assert.equal(stNew.sessionID, "ses_auto2");
    assert.equal(existsSync(join(dir, ".opencode", "skills", "s-new", "SKILL.md")), true);
    const stVer = readWorkplaceState(join(dir, "state"), "s-verifier");
    assert.equal(stVer.status, "active");
    assert.equal(stVer.agent, "factory-verifier");
    assert.equal(existsSync(join(dir, ".opencode", "skills", "s-verifier", "SKILL.md")), false, "tools_denied без skill");
    assert.match(logs.join("\n"), /s-new: нанят/);
    // повторный запуск — всё active, ничего не создаётся
    const r2 = await ensureStaff({ root: dir, workspace: dir, factory, slots: slots.slice(0, 3), modelsCfg, snapshot, client, knownMcp: [], globalDenyRules: [], log: () => {} });
    assert.equal(r2.active, 3);
    assert.equal(r2.hired, 0);
    assert.equal(r2.activated, 0);
    assert.equal(client.created.length, 3);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ensureStaff: слот в статусе teach активируется, неразрешимый алиас даёт failed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "factory-staffauto2-"));
  try {
    const client = new FakeClient();
    const s = await client.createSession({ agent: "factory-worker", model: { providerID: "go", id: "ds" } });
    writeWorkplaceState(join(dir, "state"), {
      slot: "s-new",
      position: "pm",
      board: "kanban",
      modelAlias: "llm:mid:text+tools",
      model: "go/ds",
      providerID: "go",
      modelID: "ds",
      sessionID: s.id,
      agent: "factory-worker",
      status: "teach",
      animal: "owl",
      title: "owl-pm",
    });
    const logs = [];
    const r = await ensureStaff({
      root: dir,
      workspace: dir,
      factory,
      slots: [slots[1], slots[3]],
      modelsCfg,
      snapshot,
      client,
      knownMcp: [],
      globalDenyRules: [],
      log: (m) => logs.push(m),
    });
    assert.equal(r.ok, false);
    assert.equal(r.activated, 1);
    assert.equal(r.failed, 1);
    assert.match(r.errors.join(" "), /s-badmodel.*алиас/);
    assert.equal(readWorkplaceState(join(dir, "state"), "s-new").status, "active");
    assert.equal(client.created.length, 1, "teach-слот переиспользует сессию");
    assert.match(logs.join("\n"), /активирован/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
