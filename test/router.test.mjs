import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startProjectRouter } from "../src/router.mjs";

test("startProjectRouter routes /dispatch by project and ticket file, exposes /health", async () => {
  const root = mkdtempSync(join(tmpdir(), "factory-router-"));
  const wsA = join(root, "AAA");
  const wsB = join(root, "BBB");
  mkdirSync(join(wsA, "team", "tickets"), { recursive: true });
  mkdirSync(join(wsB, "team", "tickets"), { recursive: true });
  mkdirSync(join(root, "state", "AAA", "runs"), { recursive: true });
  mkdirSync(join(root, "state", "BBB", "runs"), { recursive: true });
  const calls = [];
  const factory = {
    staffAuto: false,
    planeWebhookPath: "/hooks/plane",
    gitlabWebhookPath: "/hooks/gitlab",
    planePollMs: 9999999,
    gitlabPollMs: 9999999,
    pbrAuto: false,
    ceremoniesAuto: false,
    visionAuto: false,
    estimationAuto: false,
  };
  const makeCtx = (key, ws) => ({
    key,
    isDefault: key === "AAA",
    workspace: ws,
    stateDir: join(root, "state", key),
    planeProjectId: key === "AAA" ? "plane-a" : "plane-b",
    dispatcher: {
      root: ws,
      workspace: ws,
      stateDir: join(root, "state", key),
      planeBoard: null,
      slots: [],
      client: null,
      async runPhase(ticket, phase) {
        calls.push([key, ticket, phase]);
        return { ok: true, ticket, phase };
      },
    },
  });
  let server;
  try {
    server = await startProjectRouter({
      contexts: [makeCtx("AAA", wsA), makeCtx("BBB", wsB)],
      factory,
      port: 0,
      host: "127.0.0.1",
      intervalMs: 600000,
      log: () => {},
    });
    await new Promise((resolve) => (server.listening ? resolve() : server.once("listening", resolve)));
    const base = `http://127.0.0.1:${server.address().port}`;
    const h = await (await fetch(`${base}/health`)).json();
    assert.equal(h.ok, true);
    assert.deepEqual(h.projects, ["AAA", "BBB"]);
    const r1 = await fetch(`${base}/dispatch`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ project: "BBB", ticket: "T-0001", phase: "build" }),
    });
    assert.equal(r1.status, 200);
    assert.deepEqual(await r1.json(), { ok: true, ticket: "T-0001", phase: "build" });
    assert.deepEqual(calls.at(-1), ["BBB", "T-0001", "build"]);
    // без project — ищем тикет по файлу workspace
    writeFileSync(join(wsB, "team", "tickets", "T-0007.md"), "---\nticket: T-0007\n---\n", "utf8");
    const r2 = await fetch(`${base}/dispatch`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ticket: "T-0007", phase: "accept" }),
    });
    assert.equal(r2.status, 200);
    assert.deepEqual(calls.at(-1), ["BBB", "T-0007", "accept"]);
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    rmSync(root, { recursive: true, force: true });
  }
});
