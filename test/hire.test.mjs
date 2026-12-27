import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildPermissions } from "../src/permissions.mjs";
import { hireSlot, teachCheck, readWorkplaceState } from "../src/hire.mjs";
import { autoFinishTeach } from "../src/runner.mjs";

const slot = {
  id: "dev-auth",
  position: "dev",
  department: "delivery",
  specialization: "auth",
  frame: "team/frames/dev.md",
  model: "llm:mid:text+tools",
  mcp: ["goca"],
  shell: ["go test *"],
  skills: ["tdd"],
  teach: { enabled: true, sources: ["Go"] },
  toolsDenied: false,
};
const verifierSlot = { ...slot, id: "verifier-step", toolsDenied: true, mcp: [], shell: [] };
const resolved = { providerID: "opencode-go", id: "deepseek-v4.1-flash", model: "opencode-go/deepseek-v4.1-flash" };
const config = { stateDir: "state", agents: { worker: "factory-worker", verifier: "factory-verifier" } };

class FakeClient {
  constructor() {
    this.created = [];
    this.instructions = [];
    this.prompts = [];
    this.sessions = new Map();
  }
  async createSession(input) {
    const id = `ses_test${this.created.length + 1}`;
    this.created.push({ id, input });
    this.sessions.set(id, { id, ...input });
    return { id };
  }
  async getSession(id) {
    return this.sessions.get(id) || null;
  }
  async putInstruction(sessionID, key, value) {
    this.instructions.push({ sessionID, key, value });
  }
  async prompt(sessionID, text) {
    this.prompts.push({ sessionID, text });
  }
}

test("permissions: worker gets allow rules, shell allowlist, mcp scope, global denies last", () => {
  const rules = buildPermissions(slot, {
    knownMcp: ["goca", "github"],
    globalDenyRules: [{ action: "shell", resource: "go test -run Dangerous", effect: "deny" }],
  });
  const has = (a, r, e) => rules.some((x) => x.action === a && x.resource === r && x.effect === e);
  assert.ok(has("read", "*", "allow"));
  assert.ok(has("subagent", "*", "deny"));
  assert.ok(has("shell", "*", "deny"));
  assert.ok(has("shell", "go test *", "allow"));
  assert.ok(has("goca_*", "*", "allow"));
  assert.ok(has("github_*", "*", "deny"));
  assert.deepEqual(rules.at(-1), { action: "shell", resource: "go test -run Dangerous", effect: "deny" });
});

test("permissions: verifier gets no allow rules at all", () => {
  const rules = buildPermissions(verifierSlot, { knownMcp: ["goca", "playwright"] });
  assert.equal(rules.some((r) => r.effect === "allow"), false);
  assert.ok(rules.some((r) => r.action === "edit" && r.effect === "deny"));
  assert.ok(rules.some((r) => r.action === "shell" && r.effect === "deny"));
  assert.ok(rules.some((r) => r.action === "goca_*" && r.effect === "deny"));
  assert.equal(rules.some((r) => r.action === "shell" && r.effect === "allow"), false);
});

test("hireSlot dry-run plans and has no side effects", async () => {
  const dir = mkdtempSync(join(tmpdir(), "factory-hire-"));
  try {
    const r = await hireSlot({
      slot,
      resolved,
      workspace: dir,
      root: dir,
      client: null,
      config,
      knownMcp: ["goca"],
      globalDenyRules: [],
      apply: false,
    });
    assert.equal(r.action, "create");
    assert.equal(r.agent, "factory-worker");
    assert.equal(existsSync(join(dir, "state", "workplaces", "dev-auth.json")), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("hireSlot apply creates session, instructions, Teach prompt and state; second pass keeps", async () => {
  const dir = mkdtempSync(join(tmpdir(), "factory-hire-"));
  try {
    const client = new FakeClient();
    const args = {
      slot,
      resolved,
      workspace: dir,
      root: dir,
      client,
      config,
      knownMcp: ["goca"],
      globalDenyRules: [],
      apply: true,
    };
    const r = await hireSlot(args);
    assert.equal(r.action, "hired");
    assert.equal(client.created.length, 1);
    assert.equal(client.created[0].input.agent, "factory-worker");
    assert.match(client.created[0].input.title, /^[a-z]+-dev$/);
    assert.deepEqual(client.created[0].input.model, { providerID: resolved.providerID, id: resolved.id });
    assert.equal(client.created[0].input.location.directory, dir);
    assert.ok(client.created[0].input.permissions.length > 0);
    assert.equal(client.instructions.length, 4);
    assert.match(client.prompts[0].text, /^FACTORY-TEACH slot="dev-auth"/);

    const st = readWorkplaceState(join(dir, "state"), "dev-auth");
    assert.equal(st.sessionID, "ses_test1");
    assert.equal(st.status, "teach");

    const again = await hireSlot(args);
    assert.equal(again.action, "keep");
    assert.equal(client.created.length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("hireSlot recreates session when live model differs from resolved (stale forbidden model)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "factory-hire-model-"));
  try {
    const client = new FakeClient();
    const args = {
      slot,
      resolved,
      workspace: dir,
      root: dir,
      client,
      config,
      knownMcp: ["goca"],
      globalDenyRules: [],
      apply: true,
      teach: false,
    };
    const r1 = await hireSlot(args);
    assert.equal(r1.action, "hired");
    assert.equal(client.created.length, 1);
    // подменяем модель живой сессии на запрещённую (как у dod-agent)
    client.sessions.get("ses_test1").model = { providerID: "openrouter", id: "anthropic/claude-sonnet-5.6" };
    client.archived = [];
    client.updateSession = async (id, patch) => client.archived.push({ id, patch });
    const r2 = await hireSlot(args);
    assert.equal(r2.action, "hired");
    assert.equal(client.created.length, 2);
    assert.notEqual(r2.sessionID, "ses_test1");
    assert.deepEqual(client.archived[0], { id: "ses_test1", patch: { archived: true } });
    assert.equal(client.created[1].input.model.providerID, "opencode-go");
    assert.equal(client.created[1].input.model.id, "deepseek-v4.1-flash");
    const st = readWorkplaceState(join(dir, "state"), slot.id);
    assert.equal(st.sessionID, r2.sessionID);
    assert.equal(st.model, "opencode-go/deepseek-v4.1-flash");
    assert.equal(st.status, "initialized");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("autoFinishTeach activates slot automatically once SKILL.md exists", () => {
  const dir = mkdtempSync(join(tmpdir(), "factory-autoteach-"));
  try {
    mkdirSync(join(dir, "state", "workplaces"), { recursive: true });
    writeFileSync(join(dir, "state", "workplaces", "dev-auth.json"), JSON.stringify({ slot: "dev-auth", status: "teach", sessionID: "ses_x" }), "utf8");
    const skill = join(dir, ".opencode", "skills", "dev-auth", "SKILL.md");
    mkdirSync(join(skill, ".."), { recursive: true });
    writeFileSync(skill, "# Skill\n" + "контент ".repeat(40), "utf8");
    const logs = [];
    const done = autoFinishTeach({
      dispatcher: { root: dir, workspace: dir, slots: [slot] },
      factory: config,
      log: (m) => logs.push(m),
    });
    assert.deepEqual(done, ["dev-auth"]);
    assert.equal(readWorkplaceState(join(dir, "state"), "dev-auth").status, "active");
    assert.match(logs[0], /теперь active|Teach принят/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("teachCheck: waits for SKILL.md, then marks active", () => {
  const dir = mkdtempSync(join(tmpdir(), "factory-teach-"));
  try {
    const client = new FakeClient();
    const args = {
      slot,
      resolved,
      workspace: dir,
      root: dir,
      client,
      config,
      knownMcp: ["goca"],
      globalDenyRules: [],
      apply: true,
    };
    return (async () => {
      await hireSlot(args);
      assert.equal(teachCheck({ slot, workspace: dir, root: dir, config, apply: false }).ok, false);
      const skill = join(dir, ".opencode", "skills", slot.id, "SKILL.md");
      mkdirSync(join(skill, ".."), { recursive: true });
      writeFileSync(skill, "# Skill\n" + "проверенный контент ".repeat(20), "utf8");
      const dry = teachCheck({ slot, workspace: dir, root: dir, config, apply: false });
      assert.equal(dry.ok, true);
      assert.equal(readWorkplaceState(join(dir, "state"), slot.id).status, "teach");
      const applied = teachCheck({ slot, workspace: dir, root: dir, config, apply: true });
      assert.equal(applied.ok, true);
      assert.equal(readWorkplaceState(join(dir, "state"), slot.id).status, "active");
    })();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
