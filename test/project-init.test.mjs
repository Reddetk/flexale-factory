import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PROJECT_STATES, projectHomeHtml, sanitizeProjectName, sessionLink } from "../src/project-init.mjs";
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
