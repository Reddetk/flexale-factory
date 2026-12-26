import { test } from "node:test";
import assert from "node:assert/strict";
import { validateWorkplaces, expandSlots } from "../src/workplaces.mjs";

const base = () => ({
  conveyors: { design: ["dev", "verifier"] },
  positions: [
    {
      id: "dev",
      department: "delivery",
      board: "sprint",
      count: 2,
      specializations: ["auth", "ai"],
      frame: "team/frames/dev.md",
      model: "llm:mid:text+tools",
      mcp: ["goca"],
      shell: ["go test *"],
      skills: ["tdd"],
      teach: { enabled: true, sources: ["Go"] },
    },
    {
      id: "verifier",
      department: "assurance",
      board: "sprint",
      count: 1,
      specializations: ["step-critic"],
      frame: "team/frames/qa.md",
      model: "llm:free:text",
      mcp: [],
      shell: [],
      tools_denied: true,
      skills: ["asd-ste100"],
      teach: { enabled: true, sources: ["protocol"] },
    },
  ],
});

const opts = { aliases: ["llm:mid:text+tools", "llm:free:text"], knownMcp: ["goca"] };

test("valid staff expands into deterministic slot ids", () => {
  const res = validateWorkplaces(base(), opts);
  assert.equal(res.ok, true, res.errors.join("; "));
  assert.deepEqual(res.slots.map((s) => s.id), ["dev-auth", "dev-ai", "verifier-step-critic"]);
  assert.equal(res.slots[0].toolsDenied, false);
  assert.equal(res.slots[2].toolsDenied, true);
});

test("expandSlots keeps workplace fields", () => {
  const slots = expandSlots(base());
  assert.equal(slots[0].mcp[0], "goca");
  assert.equal(slots[0].teach.enabled, true);
});

test("rejects a workplace without mcp, shell, skills or teach", () => {
  for (const mutate of [
    (c) => { c.positions[0].mcp = []; },
    (c) => { c.positions[0].shell = []; },
    (c) => { c.positions[0].skills = []; },
    (c) => { c.positions[0].teach.enabled = false; },
    (c) => { c.positions[0].teach.sources = []; },
  ]) {
    const c = base();
    mutate(c);
    assert.equal(validateWorkplaces(c, opts).ok, false);
  }
});

test("rejects unknown MCP / model / conveyor / count mismatch", () => {
  const cases = [
    (c) => { c.positions[0].mcp = ["nope"]; },
    (c) => { c.positions[0].model = "llm:ultra:text"; },
    (c) => { c.positions[0].count = 5; },
    (c) => { c.conveyors.design = ["dev", "ghost"]; },
    (c) => { c.positions[1].mcp = ["goca"]; },
  ];
  for (const mutate of cases) {
    const c = base();
    mutate(c);
    assert.equal(validateWorkplaces(c, opts).ok, false);
  }
});
