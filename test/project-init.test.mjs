import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  PROJECT_STATES,
  STARTER_TICKET_DEFS,
  projectHomeHtml,
  sanitizeProjectName,
  sessionLink,
  makeTicketIdAllocator,
  starterIssuePayload,
  starterTicketBaseName,
} from "../src/project-init.mjs";
import { materializePlaneTicket } from "../src/runner.mjs";
import { expandSlots } from "../src/workplaces.mjs";

const readJson = (rel) => JSON.parse(readFileSync(new URL(rel, import.meta.url), "utf8"));

test("project-init helpers: name, session link, Plane project page HTML", () => {
  assert.equal(sanitizeProjectName("  Idea / v2!  "), "Idea v2");
  assert.equal(sessionLink("http://127.0.0.1:28894/", "ses_1"), "http://127.0.0.1:28894/session/ses_1");
  const html = projectHomeHtml({ projectName: "Idea", planeUrl: "http://localhost:8088/flexale/projects/x/", teamCount: 10 });
  assert.match(html, /<h1>Idea — Project Home<\/h1>/);
  assert.match(html, /10 accounts/);
  assert.match(html, /board:kanban/);
});

test("project-init: one project covers both board state sets without duplicates", () => {
  const boards = readJson("../config/boards.json").boards;
  const union = new Set([...boards.kanban.states, ...boards.sprint.states]);
  const names = PROJECT_STATES.map((s) => s.name);
  assert.equal(new Set(names).size, names.length);
  assert.deepEqual(new Set(names), union);
});

test("initial team follows Scrum Guide limit, uses real slots, unique accounts", () => {
  const team = readJson("../config/initial-team.json").members;
  const slots = new Map(expandSlots(readJson("../config/workplaces.json")).map((s) => [s.id, s]));
  assert.ok(team.length > 0 && team.length <= 10);
  assert.equal(new Set(team.map((m) => m.username)).size, team.length);
  for (const m of team) {
    const slot = slots.get(m.slot);
    assert.ok(slot, `слот ${m.slot} должен существовать`);
    assert.equal(m.board, slot.board);
  }
});

test("starter tickets: cover all starter modules + cycle S-01, valid owner/area slots, payload", () => {
  const slots = new Map(expandSlots(readJson("../config/workplaces.json")).map((s) => [s.id, s]));
  const modules = new Set(["Discovery & Requirements", "Architecture & ADR", "Implementation", "QA & Acceptance"]);
  assert.equal(STARTER_TICKET_DEFS.length, 4);
  assert.deepEqual(new Set(STARTER_TICKET_DEFS.map((d) => d.module)), modules);
  for (const d of STARTER_TICKET_DEFS) {
    assert.equal(d.cycle, "S-01");
    assert.ok(slots.has(d.area), `area ${d.area} должен быть слотом`);
    assert.equal(slots.get(d.area).position, d.owner, `owner ${d.owner} должен совпадать с позицией area`);
    assert.match(d.done_when, /IDEA /);
  }
  const p = starterIssuePayload({
    ticketId: "T-9001",
    projectName: "Idea",
    identifier: "IDEA",
    def: STARTER_TICKET_DEFS[2],
    stateId: "state-todo",
    labelIds: ["l1", "l2"],
  });
  assert.equal(p.name, "T-9001 Idea: Implementation: первый вертикальный срез");
  assert.equal(p.state, "state-todo");
  assert.equal(p.priority, "high");
  assert.deepEqual(p.labels, ["l1", "l2"]);
  assert.match(p.description_html, /owner: backend-dev/);
  assert.match(p.description_html, /area: backend-dev-auth/);
  assert.match(p.description_html, /done_when: docs\/idea-starter-implementation\.md/);
  assert.match(p.description_html, /mr_files: docs\/idea-starter-implementation\.md/);
  assert.equal(starterTicketBaseName("Idea", STARTER_TICKET_DEFS[0]), "Idea: Discovery: пользователи, проблема, AC");
});

test("ticket id allocator skips mapped/existing tickets", () => {
  const dir = mkdtempSync(join(tmpdir(), "factory-alloc-"));
  try {
    mkdirSync(join(dir, "state"), { recursive: true });
    mkdirSync(join(dir, "team", "tickets"), { recursive: true });
    writeFileSync(join(dir, "state", "plane-tickets.json"), JSON.stringify({ tickets: { "T-0100": {}, "T-0103": {} } }), "utf8");
    writeFileSync(join(dir, "team", "tickets", "T-0101.md"), "x", "utf8");
    const next = makeTicketIdAllocator({ root: dir, workspace: dir });
    assert.equal(next(), "T-0104");
    assert.equal(next(), "T-0105");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("materializePlaneTicket preserves starter meta lines (owner/area/sprint/done_when) from Plane issue", () => {
  const dir = mkdtempSync(join(tmpdir(), "factory-mat-"));
  try {
    const mapping = { tickets: {} };
    const planeBoard = { mapping, saveMapping: () => {} };
    const issue = {
      id: "issue-1",
      project: "proj-1",
      name: "T-9002 Idea: Implementation: первый вертикальный срез",
      state: { name: "In Dev" },
      labels: [{ name: "board:scrum" }, { name: "type:task" }, { name: "priority:P1" }, { name: "factory-auto" }],
      description_html: "<p>starter: implementation</p><p>owner: backend-dev</p><p>area: backend-dev-auth</p><p>sprint: S-01</p><p>done_when: docs/idea-starter-implementation.md содержит строку 'IDEA implementation ready'</p><p></p><p>Стартовый тикет.</p>",
    };
    const m = materializePlaneTicket({ workspace: dir, planeBoard, issue });
    assert.equal(m.ticketId, "T-9002");
    assert.equal(m.board, "sprint");
    assert.equal(m.state, "In Dev");
    const text = readFileSync(join(dir, "team", "tickets", "T-9002.md"), "utf8");
    assert.match(text, /owner: backend-dev/);
    assert.match(text, /area: backend-dev-auth/);
    assert.match(text, /sprint: S-01/);
    assert.match(text, /done_when: "docs\/idea-starter-implementation\.md/);
    assert.match(text, /## Что/);
    assert.equal(mapping.tickets["T-9002"].issueId, "issue-1");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
