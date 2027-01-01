import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createIntakeTicket, intakeIssuePayload } from "../src/ticket-intake.mjs";
import { writeProjectMeta, projectStatePaths } from "../src/projects.mjs";

test("intakeIssuePayload builds Plane payload with owner/area/AC/mr_files", () => {
  const p = intakeIssuePayload({
    ticketId: "T-0101",
    title: "CSV export",
    description: "Нужна выгрузка отчёта.\nВторая строка.",
    fields: { owner: "product-manager", area: "product-manager-product-owner", type: "story", priority: "P1", board: "sprint", done_when: "кнопка выгружает csv", mr_files: "docs/x.md", formal_verify: "tla" },
    stateId: "state-todo",
    labelIds: ["l1", "l2", "l3", "l4"],
  });
  assert.equal(p.name, "T-0101 CSV export");
  assert.equal(p.state, "state-todo");
  assert.equal(p.priority, "high");
  assert.deepEqual(p.labels, ["l1", "l2", "l3", "l4"]);
  assert.match(p.description_html, /owner: product-manager/);
  assert.match(p.description_html, /done_when: кнопка выгружает csv/);
  assert.match(p.description_html, /mr_files: docs\/x.md/);
  assert.match(p.description_html, /formal_verify: tla/);
  assert.match(p.description_html, /Нужна выгрузка отчёта/);
});

test("ticket:intake creates Plane issue and local ticket in project workspace", async () => {
  const root = mkdtempSync(join(tmpdir(), "factory-intake-"));
  try {
    const ws = join(root, "projects", "DEMO");
    mkdirSync(join(ws, "team", "tickets"), { recursive: true });
    mkdirSync(join(ws, "team", "requests"), { recursive: true });
    writeFileSync(join(ws, "team", "requests", "r1.md"), "Проблема: нет выгрузки CSV.", "utf8");
    writeProjectMeta(root, "DEMO", {
      name: "Demo",
      identifier: "DEMO",
      workspace: ws,
      plane: { projectId: "proj-demo" },
      team: [{ slot: "product-manager-product-owner", role: "Product Owner", sessionID: "ses_pm", sessionLink: "http://oc/session/ses_pm" }],
    });
    const created = [];
    const plane = {
      async listStates(pid) {
        assert.equal(pid, "proj-demo");
        return [{ id: "st-todo", name: "To Do" }, { id: "st-dev", name: "In Dev" }];
      },
      async listLabels() {
        return [
          { id: "l-auto", name: "factory-auto" },
          { id: "l-board", name: "board:kanban" },
          { id: "l-type", name: "type:story" },
          { id: "l-prio", name: "priority:P1" },
          { id: "l-type-task", name: "type:task" },
          { id: "l-prio-p2", name: "priority:P2" },
        ];
      },
      async createIssue(pid, payload) {
        created.push({ pid, payload });
        return { id: "issue-101", ...payload };
      },
    };
    const logs = [];
    const r = await createIntakeTicket({
      root,
      key: "DEMO",
      flags: {
        title: "CSV export",
        "description-file": "team/requests/r1.md",
        type: "story",
        priority: "P1",
        "done-when": "отчёт выгружается в CSV",
        owner: "product-manager",
        area: "product-manager-product-owner",
      },
      plane,
      planeCfg: { baseUrl: "http://plane.local", workspace: "ws" },
      log: (m) => logs.push(m),
    });
    assert.equal(r.ticketId, "T-0001");
    assert.equal(r.board, "kanban");
    assert.equal(created.length, 1);
    assert.equal(created[0].pid, "proj-demo");
    assert.equal(created[0].payload.name, "T-0001 CSV export");
    assert.equal(created[0].payload.state, "st-todo");
    assert.deepEqual(created[0].payload.labels, ["l-auto", "l-board", "l-type", "l-prio"]);
    assert.match(created[0].payload.description_html, /Проблема: нет выгрузки CSV/);
    const tf = join(ws, "team", "tickets", "T-0001.md");
    assert.equal(existsSync(tf), true);
    const text = readFileSync(tf, "utf8");
    assert.match(text, /ticket: T-0001/);
    assert.match(text, /owner: product-manager/);
    assert.match(text, /done_when: "отчёт выгружается в CSV"/);
    const mapping = JSON.parse(readFileSync(projectStatePaths(root, "DEMO").mapPath, "utf8"));
    assert.equal(mapping.tickets["T-0001"].issueId, "issue-101");
    assert.equal(mapping.tickets["T-0001"].projectId, "proj-demo");
    assert.match(logs.join("\n"), /T-0001 создан в Plane DEMO/);
    // повторный intake получает следующий ID и не затирает первый тикет
    const r2 = await createIntakeTicket({
      root,
      key: "DEMO",
      flags: { title: "Second", type: "task", board: "kanban" },
      plane: {
        ...plane,
        async createIssue(pid, payload) {
          return { id: "issue-102", ...payload };
        },
      },
      planeCfg: { baseUrl: "http://plane.local", workspace: "ws" },
    });
    assert.equal(r2.ticketId, "T-0002");
    assert.equal(existsSync(join(ws, "team", "tickets", "T-0002.md")), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("ticket:intake rejects invalid board / missing project / missing labels", async () => {
  const root = mkdtempSync(join(tmpdir(), "factory-intake-err-"));
  try {
    await assert.rejects(() => createIntakeTicket({ root, key: "NOPE", flags: { title: "x" } }), /не зарегистрирован/);
    const ws = join(root, "projects", "DEMO");
    mkdirSync(join(ws, "team", "tickets"), { recursive: true });
    writeProjectMeta(root, "DEMO", { name: "Demo", identifier: "DEMO", workspace: ws, plane: { projectId: "p1" } });
    const plane = {
      async listStates() {
        return [{ id: "s1", name: "To Do" }];
      },
      async listLabels() {
        return [{ id: "l1", name: "factory-auto" }];
      },
      async createIssue() {
        throw new Error("must not be called");
      },
    };
    await assert.rejects(
      () => createIntakeTicket({ root, key: "DEMO", flags: { title: "x", type: "task", priority: "P1", board: "kanban" }, plane, planeCfg: { baseUrl: "http://p", workspace: "w" } }),
      /нет меток/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
