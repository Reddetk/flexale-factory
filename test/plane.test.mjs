import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { planeConfigFromFactory } from "../src/plane.mjs";
import { planeBoardForTicket, planeStateForTicket } from "../src/plane-bootstrap.mjs";
import { Dispatcher, parseFrontMatter } from "../src/dispatch.mjs";
import { PlaneBoard } from "../src/plane-board.mjs";

const boards = {
  boards: {
    kanban: { positions: ["product-manager", "business-analyst", "system-analyst", "devops", "discovery-researcher"] },
    sprint: { positions: ["backend-dev", "frontend-dev", "qa", "ux-designer"] },
  },
};
const slots = [
  { id: "backend-dev-auth", position: "backend-dev", board: "sprint" },
  { id: "business-analyst-bpmn-processes", position: "business-analyst", board: "kanban" },
];

test("plane config from env overrides factory config", () => {
  const c = planeConfigFromFactory({ plane: { baseUrl: "http://x", workspace: "ws", apiKeyEnv: "K", project: { identifier: "FACTORY" } } }, { K: "secret", PLANE_WEBHOOK_SECRET: "w" });
  assert.equal(c.apiKey, "secret");
  assert.equal(c.workspace, "ws");
  assert.equal(c.webhookSecret, "w");
  assert.equal(c.project.identifier, "FACTORY");
});

test("ticket routing to Plane projects and state mapping", () => {
  assert.equal(planeBoardForTicket({ owner: "backend-dev", area: "backend-dev-auth" }, slots, boards), "sprint");
  assert.equal(planeBoardForTicket({ owner: "business-analyst" }, slots, boards), "kanban");
  assert.equal(planeBoardForTicket({ owner: "product-owner" }, slots, boards), "kanban"); // alias orchestrator/product-owner
  assert.equal(planeBoardForTicket({ owner: "orchestrator" }, slots, boards), "kanban");
  assert.equal(planeBoardForTicket({ owner: "unknown-role" }, slots, boards), "sprint");
  assert.equal(planeStateForTicket("sprint", "To Test"), "In QA");
  assert.equal(planeStateForTicket("sprint", "In Progress"), "In Dev");
  assert.equal(planeStateForTicket("sprint", "Done"), "Done");
  assert.equal(planeStateForTicket("kanban", "In Progress"), "In Progress");
  assert.equal(planeStateForTicket("kanban", "To Test"), "In Review");
});

test("Dispatcher reads/writes ticket state through PlaneBoard when present", async () => {
  const dir = mkdtempSync(join(tmpdir(), "factory-plane-"));
  try {
    mkdirSync(join(dir, "team", "tickets"), { recursive: true });
    writeFileSync(join(dir, "team", "tickets", "T-9001.md"), "---\nticket: T-9001\nstate: In Dev\n---\nтело\n", "utf8");
    const sets = [];
    const planeBoard = {
      async getTicketState() {
        return "In Dev";
      },
      async setTicketState(id, state) {
        sets.push([id, state]);
      },
    };
    const d = new Dispatcher({
      root: dir,
      workspace: dir,
      slots: [],
      factory: { stateDir: "state" },
      client: {},
      planeBoard,
    });
    assert.equal(await d.currentState("T-9001"), "In Dev");
    await d.applyState("T-9001", "In Review");
    assert.deepEqual(sets, [["T-9001", "In Review"]]);
    assert.equal(parseFrontMatter(readFileSync(join(dir, "team", "tickets", "T-9001.md"), "utf8")).fields.state, "In Review");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("PlaneBoard.setTicketState refuses unknown state / missing ticket", async () => {
  const pb = new PlaneBoard({
    root: tmpdir(),
    client: { async updateIssue() {} },
    cfg: { workspace: "w", project: { identifier: "FACTORY" } },
  });
  pb.ticketCache.set("T-1", { ticketId: "T-1", issueId: "i1", projectId: "p1", board: "sprint", stateName: "In Dev" });
  pb.statesByName = { "In Dev": { id: "s1" } };
  await assert.rejects(() => pb.setTicketState("T-1", "Ghost"), /state "Ghost" не найден/);
  await assert.rejects(() => pb.setTicketState("T-9999", "In Dev"), /не найден среди work items/);
});

test("plane config: one project, two board labels, no legacy project split", () => {
  const cfg = JSON.parse(readFileSync(new URL("../config/plane.json", import.meta.url), "utf8"));
  assert.equal(typeof cfg.project.identifier, "string");
  assert.equal(cfg.projects, undefined);
  assert.deepEqual(cfg.labels.boards, { kanban: "board:kanban", sprint: "board:scrum" });
});

test("PlaneBoard.findByIssueId finds ticket mapping for webhook payload", () => {
  const dir = mkdtempSync(join(tmpdir(), "factory-map-"));
  try {
    mkdirSync(join(dir, "state"), { recursive: true });
    writeFileSync(
      join(dir, "state", "plane-tickets.json"),
      JSON.stringify({ tickets: { "T-7": { issueId: "issue-1", projectId: "p1", board: "sprint", state: "In Dev" } } }),
      "utf8",
    );
    const pb = new PlaneBoard({ root: dir, client: {}, cfg: { workspace: "w", project: { identifier: "FACTORY" } } });
    assert.deepEqual(pb.findByIssueId("issue-1"), { ticketId: "T-7", issueId: "issue-1", projectId: "p1", board: "sprint", state: "In Dev" });
    assert.equal(pb.findByIssueId("missing"), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
