import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureStaff, validateTeachSkill } from "../src/staff-auto.mjs";
import { readWorkplaceState, writeWorkplaceState } from "../src/hire.mjs";

class FakeClient {
  constructor({ failTeach = false, writeSkill = true } = {}) {
    this.created = [];
    this.instructions = [];
    this.prompts = [];
    this.sessions = new Map();
    this.failTeach = failTeach;
    this.writeSkill = writeSkill;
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
  async prompt(sessionID, text) {
    this.prompts.push({ sessionID, text });
    if (!String(text).startsWith("FACTORY-TEACH")) return;
    if (this.failTeach) throw new Error("Teach model unavailable");
    this.lastReply = { type: "assistant", time: { created: Date.now() + 1000 }, content: [{ type: "text", text: "Teach завершён: SKILL.md обновлён, источники с URL." }] };
    if (!this.writeSkill) return;
    const s = this.sessions.get(sessionID);
    const slotId = s?.metadata?.factory?.slot;
    const ws = s?.location?.directory || process.cwd();
    const p = join(ws, ".opencode", "skills", slotId, "SKILL.md");
    mkdirSync(join(p, ".."), { recursive: true });
    writeFileSync(
      p,
      `# SKILL — ${slotId}\n\nРоль: ${s?.metadata?.factory?.position}. Источники:\n- https://example.org/source-1 (2026-12-27)\n- https://example.org/source-2 (2026-12-27)\n\n${"чек-лист и правила ".repeat(20)}\n`,
      "utf8",
    );
    this.lastReply = { type: "assistant", time: { created: Date.now() + 1000 }, content: [{ type: "text", text: "Teach завершён: SKILL.md обновлён, источники с URL." }] };
  }
  async waitSession() {}
  async messages() {
    return this.lastReply ? [this.lastReply] : [];
  }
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
    const s = await client.createSession({
      agent: "factory-worker",
      model: { providerID: "go", id: "ds" },
      location: { directory: dir },
      metadata: { factory: { slot: "s-new", position: "pm", specialization: "owner", animal: "owl" } },
    });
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
    assert.match(logs.join("\n"), /реального Teach|активирован/);
    // SKILL.md создан реальным Teach-ответом (с URL), а не scaffold-ом
    assert.match(readFileSync(join(dir, ".opencode", "skills", "s-new", "SKILL.md"), "utf8"), /https:\/\/example\.org/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ensureStaff: реальный Teach: ошибка/невалидный SKILL оставляет слот не active и даёт failed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "factory-staffauto3-"));
  try {
    const client = new FakeClient({ writeSkill: false });
    const r = await ensureStaff({
      root: dir,
      workspace: dir,
      factory: { ...factory, teach: { minSkillBytes: 200, timeoutMs: 200 } },
      slots: [slots[1]],
      modelsCfg,
      snapshot,
      client,
      knownMcp: [],
      globalDenyRules: [],
      log: () => {},
    });
    assert.equal(r.ok, false);
    assert.equal(r.failed, 1);
    assert.match(r.errors.join(" "), /Teach не оставил валидный SKILL\.md/);
    assert.equal(readWorkplaceState(join(dir, "state"), "s-new").status, "initialized");
    assert.equal(client.prompts.filter((p) => p.text.startsWith("FACTORY-TEACH")).length, 1);
    // validateTeachSkill отдельно: scaffold-текст без URL не проходит
    const v = validateTeachSkill({ slot: slots[1], workspace: dir, minBytes: 10 });
    assert.equal(v.ok, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
