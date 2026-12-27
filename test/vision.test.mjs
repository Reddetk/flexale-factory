import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  validateDiagramSpec,
  listDiagramSpecs,
  renderDiagram,
  visionSlotFor,
  buildVisionPrompt,
  parseVisionVerdict,
  visionTick,
} from "../src/vision.mjs";

const bpmn = {
  diagram: "bpmn",
  title: "Заказ",
  lanes: [{ id: "client", name: "Клиент" }, { id: "shop", name: "Магазин" }],
  nodes: [
    { id: "s", name: "Заявка", type: "start", lane: "client" },
    { id: "t1", name: "Оформить", type: "task", lane: "client" },
    { id: "g1", name: "Оплачено?", type: "gateway", lane: "shop" },
    { id: "e", name: "Заказ", type: "end", lane: "shop" },
  ],
  edges: [
    { from: "s", to: "t1" },
    { from: "t1", to: "g1" },
    { from: "g1", to: "e", label: "да" },
  ],
};

const states = {
  diagram: "state-machine",
  title: "Жизненный цикл тикета",
  nodes: [
    { id: "start", name: "Новый", type: "start" },
    { id: "in_dev", name: "In Dev", type: "state" },
    { id: "in_qa", name: "In QA", type: "state" },
    { id: "done", name: "Done", type: "end" },
  ],
  edges: [
    { from: "start", to: "in_dev" },
    { from: "in_dev", to: "in_qa", label: "MR" },
    { from: "in_qa", to: "done", label: "DoD" },
    { from: "in_qa", to: "in_dev", label: "rework" },
  ],
};

test("validateDiagramSpec: bpmn/state-machine rules", () => {
  assert.equal(validateDiagramSpec(bpmn).ok, true);
  assert.equal(validateDiagramSpec(states).ok, true);
  assert.equal(validateDiagramSpec({ ...bpmn, diagram: "uml" }).ok, false);
  const bad = validateDiagramSpec({ ...bpmn, nodes: [{ id: "s", type: "start" }], edges: [{ from: "s", to: "nope" }] });
  assert.equal(bad.ok, false);
  assert.match(bad.errors.join(" "), /неизвестный to/);
  assert.match(bad.errors.join(" "), /нет end/);
  assert.equal(validateDiagramSpec({ ...bpmn, nodes: [...bpmn.nodes, { id: "s", type: "task" }] }).ok, false);
  assert.equal(validateDiagramSpec({ ...bpmn, nodes: [{ ...bpmn.nodes[0], lane: "ghost" }] }).ok, false);
});

test("render + slots + prompt + verdict parser", () => {
  const slots = [
    { id: "vision-verifier-bpmn-vision", position: "vision-verifier", specialization: "bpmn-vision" },
    { id: "vision-verifier-state-machine-vision", position: "vision-verifier", specialization: "state-machine-vision" },
  ];
  assert.equal(visionSlotFor(slots, "bpmn").id, "vision-verifier-bpmn-vision");
  assert.equal(visionSlotFor(slots, "state-machine").id, "vision-verifier-state-machine-vision");
  assert.equal(visionSlotFor([{ id: "x", position: "dev" }], "bpmn"), null);
  const prompt = buildVisionPrompt({ item: { rel: "diagrams/a.json", spec: { ...states, ticket: "T-9001" } }, slot: slots[1], ticketText: "## Что\nСделать", planText: "## 2. Plan", pngRel: "state/vision/a.png" });
  assert.match(prompt, /FACTORY-TICKET.*T-9001.*vision/);
  assert.match(prompt, /state\/vision\/a\.png/);
  assert.match(prompt, /Тикет:[\s\S]*Сделать/);
  assert.deepEqual(parseVisionVerdict('ok\n```json\n{"verdict":"pass","missing":[],"reasons":[]}\n```'), { verdict: "pass", diagram: "", missing: [], reasons: [] });
  assert.equal(parseVisionVerdict("без json"), null);
  assert.equal(parseVisionVerdict('{"verdict":"maybe"}'), null);
});

test("renderDiagram renders svg and png via workspace tool", () => {
  const dir = mkdtempSync(join(tmpdir(), "factory-vision-render-"));
  try {
    mkdirSync(join(dir, "tools"), { recursive: true });
    cpSync(new URL("../workspace-template/tools/vision_render.py", import.meta.url), join(dir, "tools", "vision_render.py"));
    const specPath = join(dir, "spec.json");
    writeFileSync(specPath, JSON.stringify(bpmn), "utf8");
    const svg = join(dir, "out", "d.svg");
    const png = join(dir, "out", "d.png");
    renderDiagram({ workspace: dir, specPath, outSvg: svg, outPng: png });
    assert.ok(existsSync(svg) && readFileSync(svg, "utf8").includes("Оформить"));
    assert.ok(existsSync(png) && readFileSync(png).length > 500);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("visionTick renders, sends PNG attachment to active verifier, stores ledger, idempotent", async () => {
  const dir = mkdtempSync(join(tmpdir(), "factory-vision-"));
  try {
    mkdirSync(join(dir, "tools"), { recursive: true });
    cpSync(new URL("../workspace-template/tools/vision_render.py", import.meta.url), join(dir, "tools", "vision_render.py"));
    mkdirSync(join(dir, "diagrams"), { recursive: true });
    mkdirSync(join(dir, "team", "tickets"), { recursive: true });
    mkdirSync(join(dir, "team", "plans"), { recursive: true });
    writeFileSync(join(dir, "diagrams", "ticket-lifecycle.json"), JSON.stringify({ ...states, ticket: "T-9001" }), "utf8");
    writeFileSync(join(dir, "diagrams", "order.json"), JSON.stringify(bpmn), "utf8");
    writeFileSync(join(dir, "diagrams", "broken.json"), JSON.stringify({ diagram: "bpmn", nodes: [], edges: [] }), "utf8");
    writeFileSync(join(dir, "team", "tickets", "T-9001.md"), "---\nticket: T-9001\nplan_ref: team/plans/P-9001.md\n---\n## Что\nЖизненный цикл тикета.\n", "utf8");
    writeFileSync(join(dir, "team", "plans", "P-9001.md"), "## 2. Plan\nIn Dev -> In QA -> Done\n", "utf8");
    const slots = [
      { id: "vision-verifier-bpmn-vision", position: "vision-verifier", specialization: "bpmn-vision" },
      { id: "vision-verifier-state-machine-vision", position: "vision-verifier", specialization: "state-machine-vision" },
    ];
    const calls = [];
    const dispatcher = {
      root: dir,
      workspace: dir,
      slots,
      requireActiveSlot: (id) => {
        if (!slots.some((s) => s.id === id)) throw new Error("unknown");
        return { sessionID: `ses_${id}`, status: "active" };
      },
      async ask(sessionID, prompt, files) {
        calls.push({ sessionID, prompt, files });
        return JSON.stringify({ verdict: "pass", diagram: sessionID, missing: [], reasons: [] });
      },
    };
    assert.equal(listDiagramSpecs(dir).length, 3);
    const dry = await visionTick({ dispatcher, apply: false });
    assert.equal(dry.items, 3);
    assert.equal(dry.errors, 1);
    assert.equal(dry.processed, 2);
    assert.equal(calls.length, 0);
    const r = await visionTick({ dispatcher, apply: true });
    assert.equal(r.items, 3);
    assert.equal(r.errors, 1);
    assert.equal(r.processed, 2);
    assert.equal(r.passed, 2);
    assert.equal(calls.length, 2);
    const smCall = calls.find((c) => c.sessionID === "ses_vision-verifier-state-machine-vision");
    assert.ok(smCall, "state-machine уходит в state-machine-vision");
    assert.match(smCall.prompt, /FACTORY-TICKET.*T-9001.*vision/);
    assert.match(smCall.prompt, /Жизненный цикл тикета/);
    assert.match(smCall.prompt, /In Dev -> In QA -> Done/);
    assert.match(smCall.files[0].uri, /^data:image\/png;base64,/);
    assert.ok(readFileSync(join(dir, "state", "vision", "ticket-lifecycle.png")).length > 500);
    const ledger = JSON.parse(readFileSync(join(dir, "state", "vision.json"), "utf8"));
    assert.equal(ledger["diagrams/ticket-lifecycle.json"].verdict, "pass");
    assert.equal(ledger["diagrams/order.json"].verdict, "pass");
    const again = await visionTick({ dispatcher, apply: true });
    assert.equal(again.unchanged, 2);
    assert.equal(again.processed, 0);
    assert.equal(calls.length, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("visionTick records fail verdict and skips inactive verifier", async () => {
  const dir = mkdtempSync(join(tmpdir(), "factory-vision2-"));
  try {
    mkdirSync(join(dir, "tools"), { recursive: true });
    cpSync(new URL("../workspace-template/tools/vision_render.py", import.meta.url), join(dir, "tools", "vision_render.py"));
    mkdirSync(join(dir, "diagrams"), { recursive: true });
    writeFileSync(join(dir, "diagrams", "s.json"), JSON.stringify(states), "utf8");
    const calls = [];
    const make = (active) => ({
      root: dir,
      workspace: dir,
      slots: [{ id: "vision-verifier-state-machine-vision", position: "vision-verifier", specialization: "state-machine-vision" }],
      requireActiveSlot: () => {
        if (!active) throw new Error("не active");
        return { sessionID: "ses_sm" };
      },
      async ask(sessionID, prompt, files) {
        calls.push({ sessionID, hasFile: files?.[0]?.uri?.startsWith("data:image/png;base64,") });
        return '```json\n{"verdict":"fail","missing":["нет перехода rework"],"reasons":["на картинке нет стрелки In QA -> In Dev"]}\n```';
      },
    });
    const inactive = await visionTick({ dispatcher: make(false), apply: true });
    assert.equal(inactive.skipped, 1);
    assert.equal(calls.length, 0);
    const r = await visionTick({ dispatcher: make(true), apply: true });
    assert.equal(r.failed, 1);
    const ledger = JSON.parse(readFileSync(join(dir, "state", "vision.json"), "utf8"));
    assert.equal(ledger["diagrams/s.json"].verdict, "fail");
    assert.deepEqual(ledger["diagrams/s.json"].missing, ["нет перехода rework"]);
    assert.equal(calls[0].hasFile, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
