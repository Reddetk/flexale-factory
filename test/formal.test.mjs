import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_FORMAL_CONFIG,
  discoverFormalSpecs,
  formatFormalEvidence,
  loadFormalConfig,
  parseFormalVerdict,
  requestedFormalBackend,
  runFormalCheck,
  validateFormalConfig,
} from "../src/formal.mjs";
import { Dispatcher, parseFrontMatter, setFrontMatterField } from "../src/dispatch.mjs";
import { materializePlaneTicket } from "../src/runner.mjs";

function tmp(prefix = "factory-formal-") {
  return mkdtempSync(join(tmpdir(), prefix));
}

function writeModel(dir, ticketId = "T-9001") {
  const modelDir = join(dir, "team", "formal", ticketId, "Ticket.model");
  mkdirSync(modelDir, { recursive: true });
  writeFileSync(join(modelDir, "MCTicket.tla"), "---- MODULE MCTicket ----\n====\n", "utf8");
  writeFileSync(join(modelDir, "MCTicket.cfg"), "SPECIFICATION Spec\nINVARIANT Inv\n", "utf8");
  writeFileSync(join(modelDir, "TicketSpec.tla"), "---- MODULE TicketSpec ----\n====\n", "utf8");
  return modelDir;
}

test("formal config: defaults, validation, ticket field parsing", () => {
  const dir = tmp();
  try {
    const cfg = loadFormalConfig(dir);
    assert.equal(cfg.enabled, true);
    assert.equal(cfg.backend, "tla");
    assert.equal(cfg.ticketField, "formal_verify");
    assert.deepEqual(validateFormalConfig(cfg), []);
    assert.match(validateFormalConfig({ ...cfg, backend: "lean" }).join(" "), /только tla/);
    assert.match(validateFormalConfig({ ...cfg, modelRoot: "../outside" }).join(" "), /относительным путём/);
    assert.deepEqual(validateFormalConfig({ ...cfg, timeoutMs: 0 }), ["formal.timeoutMs должен быть > 0"]);
    const custom = JSON.parse(JSON.stringify(cfg));
    assert.equal(requestedFormalBackend({ formal_verify: "tla" }, custom), "tla");
    assert.equal(requestedFormalBackend({ formal_verify: " true " }, custom), "tla");
    assert.equal(requestedFormalBackend({ formal_verify: "off" }, custom), null);
    assert.equal(requestedFormalBackend({}, custom), null);
    assert.equal(requestedFormalBackend({ custom_field: "tla" }, { ...custom, ticketField: "custom_field" }), "tla");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("formal spec discovery: ticket folder and explicit model", () => {
  const dir = tmp();
  try {
    writeModel(dir);
    const found = discoverFormalSpecs({ workspace: dir, ticketId: "T-9001", fields: {}, cfg: DEFAULT_FORMAL_CONFIG });
    assert.deepEqual(found.errors, []);
    assert.equal(found.specs.length, 1);
    assert.equal(found.specs[0].spec, "team/formal/T-9001/Ticket.model/MCTicket.tla");
    assert.equal(found.specs[0].config, "team/formal/T-9001/Ticket.model/MCTicket.cfg");
    const explicit = discoverFormalSpecs({
      workspace: dir,
      ticketId: "T-9001",
      fields: { formal_model: "team/formal/T-9001/Ticket.model/MCTicket.tla" },
      cfg: DEFAULT_FORMAL_CONFIG,
    });
    assert.equal(explicit.errors.length, 0);
    assert.equal(explicit.specs[0].config, "team/formal/T-9001/Ticket.model/MCTicket.cfg");
    const missing = discoverFormalSpecs({ workspace: dir, ticketId: "T-9999", fields: {}, cfg: DEFAULT_FORMAL_CONFIG });
    assert.equal(missing.specs.length, 0);
    assert.match(missing.errors.join(" "), /нет каталога/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("formal check: skip, PASS, COUNTEREXAMPLE, UNCHECKED, missing spec", () => {
  const dir = tmp();
  try {
    writeModel(dir);
    const skipped = runFormalCheck({ root: dir, workspace: dir, ticketId: "T-9001", fields: {}, run: () => ({ status: 0, stdout: "PASS" }) });
    assert.equal(skipped.required, false);
    assert.equal(skipped.skipped, true);

    const calls = [];
    const savedPddCmd = process.env.PDD_KIT_CMD;
    delete process.env.PDD_KIT_CMD;
    const pass = runFormalCheck({
      root: dir,
      workspace: dir,
      ticketId: "T-9001",
      fields: { formal_verify: "tla" },
      run: (opts) => {
        calls.push(opts);
        return { status: 0, stdout: "PASS: TLC explored all 12 states\n" };
      },
    });
    if (savedPddCmd !== undefined) process.env.PDD_KIT_CMD = savedPddCmd;
    assert.equal(pass.ok, true);
    assert.equal(pass.verdict, "pass");
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].command, "pdd-kit");
    assert.deepEqual(calls[0].spec.endsWith("MCTicket.tla"), true);
    assert.equal(existsSync(join(dir, "state", "formal", "T-9001.json")), true);
    const ledger = JSON.parse(readFileSync(join(dir, "state", "formal", "T-9001.json"), "utf8"));
    assert.equal(ledger.verdict, "pass");
    assert.equal(ledger.required, true);
    assert.match(formatFormalEvidence(pass), /verdict=pass/);

    const cex = runFormalCheck({
      root: dir,
      workspace: dir,
      ticketId: "T-9001",
      fields: { formal_verify: "tla" },
      run: () => ({ status: 1, stdout: "COUNTEREXAMPLE: Inv violated\nState 1: ..." }),
    });
    assert.equal(cex.ok, false);
    assert.equal(cex.verdict, "counterexample");

    const unchecked = runFormalCheck({
      root: dir,
      workspace: dir,
      ticketId: "T-9001",
      fields: { formal_verify: "tla" },
      run: () => ({ status: 1, stdout: "UNCHECKED: simulation, states left on queue" }),
    });
    assert.equal(unchecked.ok, false);
    assert.equal(unchecked.verdict, "unchecked");

    const missing = runFormalCheck({
      root: dir,
      workspace: dir,
      ticketId: "T-4040",
      fields: { formal_verify: "tla" },
      run: () => ({ status: 0, stdout: "PASS" }),
    });
    assert.equal(missing.ok, false);
    assert.equal(missing.verdict, "missing-spec");

    const disabled = runFormalCheck({
      root: dir,
      workspace: dir,
      ticketId: "T-9001",
      fields: { formal_verify: "tla" },
      config: { ...DEFAULT_FORMAL_CONFIG, enabled: false },
      run: () => ({ status: 0, stdout: "PASS" }),
      write: false,
    });
    assert.equal(disabled.verdict, "disabled");
    assert.equal(disabled.ok, false);
    assert.equal(parseFormalVerdict("PASS: ok", 0), "pass");
    assert.equal(parseFormalVerdict("ERROR: TLC failed", 1), "error");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("materializePlaneTicket copies formal_verify/formal_model from Plane description", () => {
  const dir = tmp();
  try {
    const mapping = { tickets: {} };
    const issue = {
      id: "i-1",
      project: "p-1",
      name: "T-9003 formal ticket",
      labels: ["board:scrum"],
      state: { name: "In Dev" },
      description_html: "<p>owner: backend-dev</p><p>area: backend-dev-auth</p><p>formal_verify: tla</p><p>formal_model: team/formal/T-9003/T.model/MCT.tla</p>",
    };
    const r = materializePlaneTicket({ workspace: dir, planeBoard: { mapping, saveMapping() {} }, issue });
    assert.equal(r.ticketId, "T-9003");
    const fields = parseFrontMatter(readFileSync(join(dir, "team", "tickets", "T-9003.md"), "utf8")).fields;
    assert.equal(fields.formal_verify, "tla");
    assert.equal(fields.formal_model, "team/formal/T-9003/T.model/MCT.tla");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("dispatcher: formal gate passes build, blocks failure, reruns accept and resets on rework", async () => {
  const dir = tmp();
  try {
    mkdirSync(join(dir, "team", "tickets"), { recursive: true });
    mkdirSync(join(dir, "config"), { recursive: true });
    writeFileSync(join(dir, "config", "formal.json"), JSON.stringify({ ...DEFAULT_FORMAL_CONFIG, command: "fake-pdd" }), "utf8");
    writeFileSync(join(dir, "config", "adrs.json"), JSON.stringify({ adrs: [] }), "utf8");
    const ticketPath = join(dir, "team", "tickets", "T-9002.md");
    writeFileSync(
      ticketPath,
      ["---", "ticket: T-9002", "title: Formal gate test", "state: In Dev", "owner: backend-dev", "area: backend-dev-auth", "formal_verify: tla", "---", "## Что", "Проверка формального гейта.", ""].join("\n"),
      "utf8",
    );
    mkdirSync(join(dir, "state", "workplaces"), { recursive: true });
    writeFileSync(join(dir, "state", "workplaces", "backend-dev-auth.json"), JSON.stringify({ slot: "backend-dev-auth", status: "active", sessionID: "ses_w", model: "m" }), "utf8");
    const factory = {
      stateDir: "state",
      qaSlot: "qa-manual-explorer-1",
      dodSlot: "dod-agent-dod-criteria",
      stateToPhase: { "In Dev": "build", "In QA": "accept", Done: "close" },
      advance: { build: "In Review", accept: "Done" },
      formal: true,
    };
    const slots = [{ id: "backend-dev-auth", position: "backend-dev", specialization: "auth", board: "sprint", frame: "team/frames/dev.md" }];
    const d = new Dispatcher({
      root: dir,
      workspace: dir,
      slots,
      factory,
      client: new FakeDispatcherClient(),
      gate: () => ({ ok: true, output: "" }),
      formalRunner: async () => ({ required: true, ok: true, verdict: "pass", backend: "tla", checks: [], ledger: "state/formal/T-9002.json" }),
    });
    d.phasePlan = async () => {};
    d.phaseExecute = async () => {};
    const build = await d.runPhase("T-9002", "build");
    assert.equal(build.ok, true);
    assert.equal(parseFrontMatter(readFileSync(ticketPath, "utf8")).fields.state, "In Review");
    assert.equal(d.readRun("T-9002").formal.verdict, "pass");
    assert.match(d.planPrompt({ ticketId: "T-9002", slot: slots[0], worker: { model: "m" }, planRel: "team/plans/P-0001.md", formalNote: d.formalInstruction("T-9002", { formal_verify: "tla" }) }), /TLA\+/);

    // accept использует закэшированный PASS и не вызывает формальный раннер повторно
    let calls = 0;
    d.formalRunner = async () => {
      calls++;
      return { required: true, ok: true, verdict: "pass", backend: "tla", checks: [] };
    };
    const run = d.readRun("T-9002");
    const cached = await d.runFormalGate("T-9002", "team/tickets/T-9002.md", run, { stage: "accept" });
    assert.equal(cached.verdict, "pass");
    assert.equal(calls, 0);

    // build с counterexample: state не двигается, фаза blocked
    writeFileSync(ticketPath, setFrontMatterField(readFileSync(ticketPath, "utf8"), "state", "In Dev"), "utf8");
    const d2 = new Dispatcher({
      root: dir,
      workspace: dir,
      slots,
      factory,
      client: new FakeDispatcherClient(),
      gate: () => ({ ok: true, output: "" }),
      formalRunner: async () => ({ required: true, ok: false, verdict: "counterexample", backend: "tla", checks: [], error: "Inv violated" }),
    });
    d2.phasePlan = async () => {};
    d2.phaseExecute = async () => {};
    await assert.rejects(() => d2.runPhase("T-9002", "build"), /formal verification.*counterexample/);
    assert.equal(parseFrontMatter(readFileSync(ticketPath, "utf8")).fields.state, "In Dev");
    assert.equal(d2.readRun("T-9002").phases.build.status, "blocked");

    // accept при провале formal возвращает In QA -> In Dev (rework) и очищает formal
    writeFileSync(ticketPath, setFrontMatterField(readFileSync(ticketPath, "utf8"), "state", "In QA"), "utf8");
    const d3 = new Dispatcher({
      root: dir,
      workspace: dir,
      slots,
      factory,
      client: new FakeDispatcherClient(),
      gate: () => ({ ok: true, output: "" }),
      formalRunner: async () => ({ required: true, ok: false, verdict: "counterexample", backend: "tla", checks: [], error: "bad transition" }),
    });
    const r = await d3.runPhase("T-9002", "accept");
    assert.equal(r.rework, true);
    assert.equal(r.target, "In Dev");
    assert.equal(parseFrontMatter(readFileSync(ticketPath, "utf8")).fields.state, "In Dev");
    assert.equal(d3.readRun("T-9002").formal, undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

class FakeDispatcherClient {
  async prompt() {}
  async waitSession() {}
  async messages() {
    return [];
  }
}
