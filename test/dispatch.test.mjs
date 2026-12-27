import { createHmac } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  Dispatcher,
  parseFrontMatter,
  setFrontMatterField,
  extractJsonObject,
  appendVerdict,
  phaseForState,
  runGateCmd,
} from "../src/dispatch.mjs";
import { ingestInbox, planeEventToDispatch, verifyPlaneSignature } from "../src/runner.mjs";

test("front matter helpers and JSON extraction", () => {
  const t = "---\nticket: T-0001\nstate: To Do\nvisibility: [dev, qa]\n---\nbody\n";
  assert.equal(parseFrontMatter(t).fields.state, "To Do");
  const u = setFrontMatterField(t, "dispatch", "auto");
  assert.equal(parseFrontMatter(u).fields.dispatch, "auto");
  assert.equal(setFrontMatterField(u, "state", "Done").includes("state: Done"), true);
  assert.deepEqual(extractJsonObject('текст\n```json\n{"stage":"plan","verdict":"pass"}\n```'), {
    stage: "plan",
    verdict: "pass",
  });
  assert.equal(extractJsonObject("без json"), null);
  const p = appendVerdict("# plan\n", { stage: "plan", verdict: "pass", verifier_model: "m" });
  assert.match(p, /```json/);
  assert.equal(phaseForState("In Review"), null);
  assert.equal(phaseForState("In Dev"), "build");
  assert.equal(phaseForState("In QA"), "accept");
  assert.equal(phaseForState("In Progress"), null);
  assert.equal(phaseForState("To Do"), null);
});

function makeFixture() {
  const dir = mkdtempSync(join(tmpdir(), "factory-dispatch-"));
  mkdirSync(join(dir, "team", "tickets"), { recursive: true });
  mkdirSync(join(dir, "team", "plans"), { recursive: true });
  mkdirSync(join(dir, "state", "workplaces"), { recursive: true });
  const ticketText = [
    "---",
    "ticket: T-9001",
    "type: task",
    "title: Тест",
    "state: In Dev",
    "producer: po",
    "consumer: dev",
    "owner: developer",
    "area: dev-auth",
    "dispatch: auto",
    "priority: P2",
    "created: 2026-12-26",
    "due: 2026-12-27",
    "visibility: [po, dev, qa, auditor]",
    "---",
    "## Что",
    "Тест.",
    "## Доказательства",
    "| Команда | Результат | Дата |",
    "|---|---|---|",
    "",
  ].join("\n");
  writeFileSync(join(dir, "team", "tickets", "T-9001.md"), ticketText, "utf8");
  const slotsState = {
    "dev-auth": { slot: "dev-auth", status: "active", sessionID: "ses_w", model: "opencode-go/deepseek-v4.1-flash" },
    "verifier-plan-critic": { slot: "verifier-plan-critic", status: "active", sessionID: "ses_vp", model: "opencode-go/iceman-contributor-free" },
    "verifier-decompose-critic": { slot: "verifier-decompose-critic", status: "active", sessionID: "ses_vd", model: "opencode-go/iceman-contributor-free" },
    "verifier-step-critic": { slot: "verifier-step-critic", status: "active", sessionID: "ses_vs", model: "opencode-go/iceman-contributor-free" },
    "qa-manual-explorer-1": { slot: "qa-manual-explorer-1", status: "active", sessionID: "ses_qa", model: "opencode-go/deepseek-v4.1-flash" },
  };
  for (const [id, st] of Object.entries(slotsState)) {
    writeFileSync(join(dir, "state", "workplaces", `${id}.json`), JSON.stringify(st), "utf8");
  }
  const slots = [{ id: "dev-auth", position: "backend-dev", specialization: "auth", frame: "team/frames/dev.md" }];
  const factory = {
    stateDir: "state",
    verifiers: { plan: "verifier-plan-critic", decompose: "verifier-decompose-critic", step: "verifier-step-critic" },
    qaSlot: "qa-manual-explorer-1",
    stateToPhase: { "In Dev": "build", "In QA": "accept", Done: "close" },
    advance: { build: "In Review", accept: "Done" },
  };
  return { dir, ticketText, slots, factory };
}

class FakeClient {
  constructor(handler) {
    this.handler = handler;
    this.replies = new Map();
  }
  async prompt(id, text) {
    this.replies.set(id, this.handler(id, text));
  }
  async waitSession() {}
  async messages(id) {
    const text = this.replies.get(id) || "";
    return [{ type: "assistant", time: { created: Date.now() + 10000 }, content: [{ type: "text", text }] }];
  }
}

function fakeGate(workspace, ticketRel, stage) {
  const tpath = join(workspace, ticketRel);
  const t = readFileSync(tpath, "utf8");
  const tfm = parseFrontMatter(t).fields;
  const ppath = tfm.plan_ref ? join(workspace, tfm.plan_ref) : null;
  const plan = ppath && existsSync(ppath) ? readFileSync(ppath, "utf8") : "";
  const hasV = (st, pass = true) =>
    [...plan.matchAll(/```json\s*(\{[\s\S]*?\})\s*```/g)].some((m) => {
      const j = JSON.parse(m[1]);
      return j.stage === st && j.verdict === (pass ? "pass" : "fail");
    });
  const ok = (cond) => ({ ok: cond, output: cond ? "" : `fake gate ${stage} failed` });
  if (stage === "dor") return ok(!!tfm.plan_ref && plan.includes("### 2.1") && plan.includes("## 6. Handoff"));
  if (stage === "plan") return ok(hasV("plan"));
  if (stage === "decompose") return ok(hasV("decompose"));
  if (stage === "steps") return ok(hasV("step-1") && plan.includes("### Шаг 1"));
  if (stage === "done") return ok(!!tfm.reviewed_by && !!tfm.verifier && /\|.*\|.*\|/.test(t.split("## Доказательства")[1] || ""));
  return ok(false);
}

test("dispatcher runs plan -> execute -> accept; state is never modified by dispatcher", async () => {
  const fx = makeFixture();
  try {
    const verifierModels = { ses_vp: "opencode-go/iceman-contributor-free", ses_vd: "opencode-go/iceman-contributor-free", ses_vs: "opencode-go/iceman-contributor-free" };
    const client = new FakeClient((id, text) => {
      if (id === "ses_w" && text.includes('"stage":"plan"')) {
        const rel = /Создай план (team\/plans\/P-\d+\.md)/.exec(text)[1];
        const planId = /P-\d+\.md/.exec(rel)[0].replace(".md", "");
        writeFileSync(
          join(fx.dir, rel),
          [
            "---",
            `plan: ${planId}`,
            "ticket: T-9001",
            "role: backend-dev",
            "skill: нет (тест)",
            "author_model: opencode-go/deepseek-v4.1-flash",
            "---",
            "# план",
            "## 1. Situation",
            "Дано.",
            "## 2. Plan",
            "| # | Task | Action | Result | Est |",
            "|---|---|---|---|---|",
            "| 1 | шаг | сделать | ок | 1 ч |",
            "### 2.1. Декомпозиция",
            "| # | Подзадача | DoD-критерий | Проверка (команда) |",
            "|---|---|---|---|",
            "| 1.1 | тест | exit 0 | `echo ok` |",
            "## 6. Handoff",
            "ok",
          ].join("\n"),
          "utf8",
        );
        const tp = join(fx.dir, "team", "tickets", "T-9001.md");
        let ttext = readFileSync(tp, "utf8");
        ttext = setFrontMatterField(ttext, "plan_ref", `"${rel}"`);
        // воркер пытается сам двинуть тикет — диспетчер обязан откатить
        ttext = setFrontMatterField(ttext, "state", "In Review");
        writeFileSync(tp, ttext, "utf8");
        return "Handoff: план готов";
      }
      if (id === "ses_w" && text.includes('"stage":"step-1"')) {
        const tp = join(fx.dir, "team", "tickets", "T-9001.md");
        const rel = parseFrontMatter(readFileSync(tp, "utf8")).fields.plan_ref;
        const pp = join(fx.dir, rel);
        writeFileSync(pp, readFileSync(pp, "utf8") + "\n### Шаг 1\n- **S:** было\n- **T:** шаг 1\n- **A:** команда `echo ok`\n- **R:** ok\n", "utf8");
        return "Handoff: шаг 1 выполнен";
      }
      if (verifierModels[id]) {
        const stage = /"stage":"(plan|decompose|step-1)"/.exec(text)[1];
        return "```json\n" + JSON.stringify({ stage, verdict: "pass", verifier_model: verifierModels[id], reasons: [], missing: [] }) + "\n```";
      }
      if (id === "ses_qa") {
        const tp = join(fx.dir, "team", "tickets", "T-9001.md");
        let text2 = readFileSync(tp, "utf8");
        text2 = setFrontMatterField(text2, "reviewed_by", "qa-manual-explorer-1");
        text2 = setFrontMatterField(text2, "verifier", '"pass (DoD)"');
        text2 = text2.replace("|---|---|---|", "|---|---|---|\n| `echo ok` | ok | 2026-12-26 |");
        writeFileSync(tp, text2, "utf8");
        return "Handoff: DoD проверен";
      }
      throw new Error("неожиданный prompt " + id + " " + text.slice(0, 120));
    });
    const d = new Dispatcher({
      root: fx.dir,
      workspace: fx.dir,
      slots: fx.slots,
      factory: fx.factory,
      client,
      gate: fakeGate,
    });
    const r1 = await d.runPhase("T-9001", "plan");
    assert.equal(r1.ok, true);
    // воркер пытался сменить state, но companion-правило вернуло state обратно
    assert.equal(parseFrontMatter(readFileSync(join(fx.dir, "team", "tickets", "T-9001.md"), "utf8")).fields.state, "In Dev");
    assert.match(d.readRun("T-9001").stateGuard || "", /возвращён/);
    const r2 = await d.runPhase("T-9001", "execute");
    assert.equal(r2.ok, true);
    const ticketAbs = join(fx.dir, "team", "tickets", "T-9001.md");
    // воркер не двигал state; теперь человек/доска переводит в To Test -> фаза accept
    assert.equal(parseFrontMatter(readFileSync(ticketAbs, "utf8")).fields.state, "In Dev");
    writeFileSync(ticketAbs, setFrontMatterField(readFileSync(ticketAbs, "utf8"), "state", "In QA"), "utf8");
    const r3 = await d.runPhase("T-9001", "accept");
    assert.equal(r3.ok, true);
    // companion подтвердил критерии -> To Test -> Done
    assert.equal(parseFrontMatter(readFileSync(ticketAbs, "utf8")).fields.state, "Done");
    const run = d.readRun("T-9001");
    assert.equal(run.phases.plan.status, "done");
    assert.equal(run.phases.execute.status, "done");
    assert.equal(run.phases.accept.status, "done");
    assert.equal(run.transitions.at(-1).by, "companion");
    assert.equal(run.transitions.at(-1).to, "Done");
  } finally {
    rmSync(fx.dir, { recursive: true, force: true });
  }
});

test("QA reject: companion returns In QA -> In Dev/Blocked and clears phases for retry", async () => {
  for (const [reply, expected] of [["Нашёл баг: кнопка не работает", "In Dev"], ["Blocked: нет доступа к внешнему API", "Blocked"]]) {
    const fx = makeFixture();
    try {
      const ticketAbs = join(fx.dir, "team", "tickets", "T-9001.md");
      let text = readFileSync(ticketAbs, "utf8");
      text = setFrontMatterField(text, "state", "In QA");
      text = setFrontMatterField(text, "plan_ref", '"team/plans/P-0001.md"');
      writeFileSync(ticketAbs, text, "utf8");
      const d = new Dispatcher({
        root: fx.dir,
        workspace: fx.dir,
        slots: fx.slots,
        factory: fx.factory,
        client: new FakeClient((id) => (id === "ses_qa" ? reply : "")),
        gate: (ws, rel, stage) => (stage === "done" ? { ok: false, output: "gate done failed" } : { ok: true, output: "" }),
      });
      d.writeRun({ ticket: "T-9001", phases: { build: { status: "done", at: "x" } }, transitions: [] });
      const r = await d.runPhase("T-9001", "accept");
      assert.equal(r.rework, true);
      assert.equal(r.target, expected);
      assert.equal(parseFrontMatter(readFileSync(ticketAbs, "utf8")).fields.state, expected);
      const run = d.readRun("T-9001");
      assert.equal(run.transitions.at(-1).to, expected);
      assert.equal(run.transitions.at(-1).phase, "accept-rework");
      assert.equal(run.phases.build, undefined);
      assert.equal(run.phases.accept.status, "rework");
    } finally {
      rmSync(fx.dir, { recursive: true, force: true });
    }
  }
});

test("worker slot resolution: requires area for multi-slot position", () => {
  const fx = makeFixture();
  try {
    const d = new Dispatcher({
      root: fx.dir,
      workspace: fx.dir,
      slots: [
        { id: "backend-dev-auth", position: "backend-dev" },
        { id: "backend-dev-ai", position: "backend-dev" },
        { id: "verifier-plan-critic", position: "verifier" },
      ],
      factory: fx.factory,
      client: {},
    });
    assert.throws(() => d.resolveWorkerSlot({ owner: "backend-dev" }), /не выбран слот/);
    assert.equal(d.resolveWorkerSlot({ owner: "backend-dev", area: "backend-dev-ai" }).id, "backend-dev-ai");
    assert.equal(d.resolveWorkerSlot({ owner: "verifier-plan-critic" }).id, "verifier-plan-critic");
  } finally {
    rmSync(fx.dir, { recursive: true, force: true });
  }
});

test("createSerialLock serializes concurrent materialization", async () => {
  const { createSerialLock } = await import("../src/runner.mjs");
  const lock = createSerialLock();
  const order = [];
  let release;
  const gate = new Promise((r) => {
    release = r;
  });
  const p1 = lock.run(async () => {
    order.push("1-start");
    await gate;
    order.push("1-end");
    return 1;
  });
  const p2 = lock.run(async () => {
    order.push("2-start");
    return 2;
  });
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(order, ["1-start"], "вторая задача ждёт lock");
  release();
  assert.deepEqual(await Promise.all([p1, p2]), [1, 2]);
  assert.deepEqual(order, ["1-start", "1-end", "2-start"]);
  // ошибка в первой задаче не ломает очередь
  await assert.rejects(() => lock.run(async () => {
    throw new Error("boom");
  }), /boom/);
  assert.equal(await lock.run(async () => "ok"), "ok");
});

test("createEventQueue defers events for busy tickets and drains after release", async () => {
  const { createEventQueue } = await import("../src/runner.mjs");
  const busy = new Set(["T-9001"]);
  const done = [];
  const logs = [];
  const q = createEventQueue({
    isBusy: (t) => busy.has(t),
    onEvent: async (ev) => {
      done.push(ev.ticketId + ":" + ev.stateName);
    },
    log: (m) => logs.push(m),
  });
  assert.equal(q.put({ ticketId: "T-9001", stateName: "Done" }), false);
  assert.equal(q.pendingCount(), 1);
  assert.deepEqual(done, []);
  // пока busy — повторный drain не запускает
  q.drain();
  assert.deepEqual(done, []);
  busy.delete("T-9001");
  q.drain();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(done, ["T-9001:Done"]);
  assert.equal(q.pendingCount(), 0);
  assert.match(logs.join(" "), /отложен/);
  // свободный тикет выполняется сразу
  assert.equal(q.put({ ticketId: "T-9002", stateName: "In QA" }), true);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(done, ["T-9001:Done", "T-9002:In QA"]);
});

test("inbox ingestion moves ticket and stamps dispatch: auto", () => {
  const dir = mkdtempSync(join(tmpdir(), "factory-inbox-"));
  try {
    mkdirSync(join(dir, "inbox"), { recursive: true });
    mkdirSync(join(dir, "team", "tickets"), { recursive: true });
    writeFileSync(join(dir, "inbox", "T-9002.md"), "---\nticket: T-9002\nstate: In Progress\n---\nтело\n", "utf8");
    const moved = ingestInbox({ root: dir, workspace: dir, factory: { inboxDir: "inbox" } });
    assert.equal(moved.length, 1);
    const dst = readFileSync(join(dir, "team", "tickets", "T-9002.md"), "utf8");
    assert.match(dst, /dispatch: auto/);
    assert.equal(existsSync(join(dir, "inbox", "T-9002.md")), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("plane event maps ticket and phase; signature verify works", () => {
  const payload = { data: { name: "T-0123: fix", state: "In Progress" } };
  assert.deepEqual(planeEventToDispatch(payload, { stateToPhase: { "In Progress": "build" } }), { ticket: "T-0123", phase: "build" });
  assert.equal(planeEventToDispatch({ data: {} }, {}), null);
  const raw = '{"a":"T-0123"}';
  const secret = "s3";
  const sig = createHmac("sha256", secret).update(raw).digest("hex");
  assert.equal(verifyPlaneSignature(raw, sig, secret), true);
  assert.equal(verifyPlaneSignature(raw, "deadbeef", secret), false);
});

test("Dispatcher.ask fails fast on provider context overflow / compaction failure", async () => {
  const makeClient = (messages) => ({ prompt: async () => {}, waitSession: async () => {}, messages: async () => messages });
  const client = makeClient([
    { type: "assistant", time: { created: Date.now() }, finish: "error", content: [], error: { message: "request exceeds the context window: prompt (28025 tokens) + max tokens (5852)" } },
  ]);
  await assert.rejects(() => Dispatcher.prototype.ask.call({ client, sleep: async () => {} }, "ses_x", "hi"), /переполнение контекста/);
  const client2 = makeClient([
    { id: "m", type: "compaction", status: "failed", time: { created: Date.now() }, error: { message: "compaction.unavailable: Nothing to compact yet" } },
  ]);
  await assert.rejects(() => Dispatcher.prototype.ask.call({ client: client2, sleep: async () => {} }, "ses_y", "hi"), /компактация не удалась/);
  const client3 = makeClient([{ type: "assistant", time: { created: Date.now() }, content: [{ type: "text", text: '{"verdict":"pass"}' }] }]);
  assert.match(await Dispatcher.prototype.ask.call({ client: client3, sleep: async () => {} }, "ses_z", "hi"), /pass/);
});
