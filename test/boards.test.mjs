import { test } from "node:test";
import assert from "node:assert/strict";
import { validateBoards } from "../src/boards.mjs";
import { validateEpics } from "../src/epics.mjs";

const workplaces = {
  positions: [
    { id: "business-analyst", board: "kanban", specializations: ["bpmn-processes"] },
    { id: "dev", board: "sprint", specializations: ["auth", "ai"] },
  ],
};
const boards = {
  boards: {
    kanban: { states: ["To Do", "In Progress", "In Review", "Done"], positions: ["business-analyst"] },
    sprint: { states: ["To Do", "In Progress", "In Review", "To Test", "Done"], phases: ["Sprint Planning", "Execution"], positions: ["dev"] },
  },
};

test("boards: roles match workplaces exactly", () => {
  const res = validateBoards(boards, workplaces);
  assert.equal(res.ok, true, res.errors.join("; "));
  assert.deepEqual(res.byBoard, { kanban: ["business-analyst"], sprint: ["dev"] });
  const bad = structuredClone(workplaces);
  bad.positions[1].board = "qa";
  assert.equal(validateBoards(boards, bad).ok, false);
  const mismatch = structuredClone(workplaces);
  mismatch.positions[0].board = "sprint";
  assert.equal(validateBoards(boards, mismatch).ok, false);
  const noBoard = structuredClone(workplaces);
  delete noBoard.positions[0].board;
  assert.equal(validateBoards(boards, noBoard).ok, false);
});

const goodEpics = {
  epics: [
    {
      id: "E-01",
      title: "Прайс-листы",
      goal: "Импорт и проверка прайс-листов",
      stories: [
        {
          id: "US-01.1",
          as: "владелец бизнеса",
          iWant: "загрузить прайс-лист CSV",
          soThat: "увидеть таблицу",
          ac: ["Given открыт импорт, when загружен CSV, then показана таблица"],
          role: "business-analyst",
          area: "business-analyst-bpmn-processes",
          sprint: "S-114",
          tickets: ["T-0231"],
        },
      ],
    },
  ],
};

test("epics: valid epic matrix with user story passes", () => {
  const res = validateEpics(goodEpics, workplaces);
  assert.equal(res.ok, true, res.errors.join("; "));
  assert.deepEqual(res.stats, { epics: 1, stories: 1, planned: 1 });
});

test("epics: catches bad ids, AC, role/area mismatch, sprint, duplicate ticket", () => {
  const cases = [
    (c) => { c.epics[0].stories[0].id = "US-1"; },
    (c) => { c.epics[0].stories[0].ac = ["работает"]; },
    (c) => { c.epics[0].stories[0].role = "dev"; },
    (c) => { c.epics[0].stories[0].area = "dev-ai"; },
    (c) => { c.epics[0].stories[0].sprint = "114"; },
    (c) => { c.epics[0].stories[0].tickets = ["T-1"]; },
    (c) => {
      c.epics[0].stories.push({ ...c.epics[0].stories[0], id: "US-01.2" });
    },
  ];
  for (const mutate of cases) {
    const c = structuredClone(goodEpics);
    mutate(c);
    assert.equal(validateEpics(c, workplaces).ok, false);
  }
});
