import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ensureProjectWorkspace,
  formatProjectSummary,
  listProjects,
  projectMetaPath,
  projectPm,
  projectStateDir,
  projectStatePaths,
  readProjectMeta,
  resolveProjectWorkspace,
  writeProjectMeta,
} from "../src/projects.mjs";
import { hireSlot, readWorkplaceState } from "../src/hire.mjs";
import { Dispatcher } from "../src/dispatch.mjs";
import { PlaneBoard } from "../src/plane-board.mjs";

function tmp(prefix = "factory-projects-") {
  return mkdtempSync(join(tmpdir(), prefix));
}

test("project registry: meta roundtrip, state paths, PM extraction", () => {
  const root = tmp();
  try {
    const meta = {
      name: "Idea",
      identifier: "IDEA",
      workspace: join(root, "projects", "IDEA"),
      plane: { projectId: "plane-idea" },
      team: [
        { slot: "product-manager-product-owner", role: "Product Owner", sessionID: "ses_pm", sessionLink: "http://oc/session/ses_pm", displayName: "badger-product-manager" },
        { slot: "qa-manual-explorer-1", role: "QA Engineer", sessionID: "ses_qa", sessionLink: "http://oc/session/ses_qa" },
      ],
    };
    writeProjectMeta(root, "idea", meta);
    assert.equal(existsSync(projectMetaPath(root, "IDEA")), true);
    const read = readProjectMeta(root, "idea");
    assert.equal(read.key, "IDEA");
    assert.equal(resolveProjectWorkspace(root, "IDEA"), join(root, "projects", "IDEA"));
    assert.equal(projectStateDir(root, "idea"), join(root, "state", "projects", "IDEA"));
    const paths = projectStatePaths(root, "IDEA");
    assert.equal(paths.mapPath, join(root, "state", "projects", "IDEA", "plane-tickets.json"));
    assert.equal(projectPm(meta).sessionID, "ses_pm");
    assert.match(formatProjectSummary(meta), /IDEA\tIdea\tworkspace=.*plane=plane-idea\tPM=http:\/\/oc\/session\/ses_pm/);
    assert.equal(listProjects(root).length, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("ensureProjectWorkspace: dry-run no side effects; apply copies template, keeps existing, git init", () => {
  const root = tmp();
  try {
    const tpl = join(root, "workspace-template");
    mkdirSync(join(tpl, "team"), { recursive: true });
    writeFileSync(join(tpl, "team", "protocol.md"), "protocol v1", "utf8");
    writeFileSync(join(tpl, "README.md"), "tpl readme", "utf8");
    const ws = join(root, "projects", "DEMO");
    const dry = ensureProjectWorkspace({ root, workspace: ws, key: "DEMO", apply: false });
    assert.equal(existsSync(ws), false);
    assert.equal(dry.apply, false);
    const applied = ensureProjectWorkspace({ root, workspace: ws, key: "DEMO", apply: true });
    assert.equal(applied.apply, true);
    assert.equal(existsSync(join(ws, "team", "protocol.md")), true);
    assert.equal(existsSync(join(ws, ".git")), true, "git init выполнен");
    // повторный запуск не перезаписывает существующий файл и не падает
    writeFileSync(join(ws, "README.md"), "my custom readme", "utf8");
    const again = ensureProjectWorkspace({ root, workspace: ws, key: "DEMO", apply: true });
    assert.equal(readFileSync(join(ws, "README.md"), "utf8"), "my custom readme");
    assert.equal(again.gitInitialized, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

class FakeClient {
  constructor() {
    this.created = [];
  }
  async createSession(input) {
    this.created.push(input);
    return { id: `ses_p${this.created.length}` };
  }
  async putInstruction() {}
  async prompt() {}
}

test("hireSlot supports project-scoped stateDir and workspace, without polluting global state", async () => {
  const root = tmp();
  try {
    const ws = join(root, "projects", "DEMO");
    mkdirSync(ws, { recursive: true });
    const stateDir = projectStatePaths(root, "DEMO").stateDir;
    const slot = {
      id: "product-manager-product-owner",
      position: "product-manager",
      department: "product",
      board: "kanban",
      specialization: "product-owner",
      frame: "team/frames/po.md",
      model: "llm:mid:text+tools",
      mcp: [],
      shell: [],
      skills: [],
      teach: { enabled: true, sources: ["Scrum"] },
      toolsDenied: false,
    };
    const client = new FakeClient();
    const r = await hireSlot({
      slot,
      resolved: { providerID: "opencode-go", id: "deepseek-v4.1-flash", model: "opencode-go/deepseek-v4.1-flash" },
      workspace: ws,
      root,
      client,
      config: { stateDir: "state", agents: { worker: "factory-worker", verifier: "factory-verifier" } },
      knownMcp: [],
      globalDenyRules: [],
      apply: true,
      teach: false,
      stateDir,
      projectKey: "DEMO",
    });
    assert.equal(r.action, "hired");
    assert.match(r.title, /^DEMO: /);
    assert.equal(client.created[0].location.directory, ws);
    assert.equal(client.created[0].metadata.factory.project, "DEMO");
    const st = readWorkplaceState(stateDir, slot.id);
    assert.equal(st.sessionID, r.sessionID);
    assert.equal(readWorkplaceState(join(root, "state"), slot.id), null, "глобальный state не тронут");
    // инструкция intake добавлена только PM-слоту через buildInstructions при найме
    assert.equal(existsSync(join(root, "state", "workplaces")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Dispatcher uses project stateDir for workplaces, runs and PlaneBoard mapping", async () => {
  const root = tmp();
  try {
    const ws = join(root, "projects", "IDEATEST");
    mkdirSync(join(ws, "team", "tickets"), { recursive: true });
    writeFileSync(join(ws, "team", "tickets", "T-9001.md"), "---\nticket: T-9001\nstate: In Dev\n---\nbody\n", "utf8");
    const stateDir = projectStatePaths(root, "IDEATEST").stateDir;
    mkdirSync(join(stateDir, "workplaces"), { recursive: true });
    writeFileSync(join(stateDir, "workplaces", "backend-dev-auth.json"), JSON.stringify({ slot: "backend-dev-auth", status: "active", sessionID: "ses_w" }), "utf8");
    const d = new Dispatcher({
      root,
      workspace: ws,
      slots: [{ id: "backend-dev-auth", position: "backend-dev", board: "sprint" }],
      factory: { stateDir: "state" },
      client: {},
      stateDir,
      projectKey: "IDEATEST",
    });
    assert.equal(d.stateDir, stateDir);
    assert.equal(d.projectKey, "IDEATEST");
    assert.equal(d.requireActiveSlot("backend-dev-auth").sessionID, "ses_w");
    d.writeRun({ ticket: "T-9001", phases: {} });
    assert.equal(existsSync(join(stateDir, "runs", "T-9001.json")), true);
    assert.equal(existsSync(join(root, "state", "runs", "T-9001.json")), false);
    const mapPath = join(stateDir, "plane-tickets.json");
    writeFileSync(mapPath, JSON.stringify({ tickets: { "T-9001": { issueId: "i1", projectId: "p1", board: "sprint", state: "In Dev" } } }), "utf8");
    const pb = new PlaneBoard({ root, client: {}, cfg: { workspace: "w" }, stateDir });
    assert.equal(pb.mapPath, mapPath);
    assert.equal(pb.findByIssueId("i1").ticketId, "T-9001");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("PM intake skill and po frame document intake and confirmation rule", () => {
  const root = new URL("..", import.meta.url);
  const skill = readFileSync(new URL("../workspace-template/team/skills/intake.md", import.meta.url), "utf8");
  const po = readFileSync(new URL("../workspace-template/team/frames/po.md", import.meta.url), "utf8");
  assert.match(skill, /Intake/);
  assert.match(skill, /запускай/i);
  assert.match(skill, /дубл/);
  assert.match(po, /intake/i);
});
