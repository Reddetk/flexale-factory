import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pollGitlab } from "../src/gitlab-poll.mjs";

test("gitlab poller sends advisory FACTORY-REVIEW for auto-MR opened when ticket already In Review; once", async () => {
  const dir = mkdtempSync(join(tmpdir(), "factory-glpoll-"));
  const oldEnv = { ...process.env };
  const oldFetch = globalThis.fetch;
  try {
    mkdirSync(join(dir, "team", "tickets"), { recursive: true });
    writeFileSync(
      join(dir, "team", "tickets", "T-9001.md"),
      '---\nticket: T-9001\ntype: task\ntitle: "Auto MR smoke"\nstate: In Review\nowner: architect\narea: arch-solution\ndispatch: auto\n---\n## Что\nSmoke.\n',
      "utf8",
    );
    process.env.GITLAB_BASE_URL = "https://gl.test";
    process.env.GITLAB_PROJECT_ID = "P1";
    process.env.GITLAB_TOKEN = "tok";
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => [
        { iid: 9, state: "opened", title: "T-9001: auto", description: "", source_branch: "T-9001-auto", target_branch: "main", web_url: "https://gl.test/mr/9" },
      ],
      text: async () => "",
    });
    const calls = [];
    const logs = [];
    const slots = [
      { id: "arch-solution", position: "architect" },
      { id: "arch-review", position: "architect" },
    ];
    const dispatcher = {
      root: dir,
      workspace: dir,
      slots,
      client: {
        async prompt(sessionID, text) {
          calls.push({ sessionID, text });
        },
      },
      requireActiveSlot: (id) => ({ sessionID: `ses_${id}`, status: "active" }),
      resolveWorkerSlot: (fm) => slots.find((s) => s.id === fm.area),
      async currentState() {
        return "In Review";
      },
      async applyState() {
        throw new Error("state не должен меняться при open, если тикет уже In Review");
      },
      readRun() {
        return { ticket: "T-9001", phases: {} };
      },
      writeRun() {
        throw new Error("run не должен писаться");
      },
      async refreshMapped() {
        return new Map();
      },
    };
    const r = await pollGitlab({ dispatcher, workspace: dir, factory: {}, log: (m) => logs.push(m) });
    assert.equal(r.ok, true);
    assert.equal(calls.length, 1, "одно advisory-ревью");
    assert.equal(calls[0].sessionID, "ses_arch-review");
    assert.match(calls[0].text, /^FACTORY-REVIEW/);
    assert.match(calls[0].text, /"ticket":"T-9001"/);
    assert.match(calls[0].text, /"reviewer":"arch-review"/);
    assert.match(logs.join("\n"), /T-9001: advisory review -> 1 reviewer/);
    // повторный poll не шлёт ревью дважды
    await pollGitlab({ dispatcher, workspace: dir, factory: {}, log: (m) => logs.push(m) });
    assert.equal(calls.length, 1);
    assert.equal(logs.filter((l) => /advisory review -> 1 reviewer/.test(l)).length, 1);
  } finally {
    for (const k of ["GITLAB_BASE_URL", "GITLAB_PROJECT_ID", "GITLAB_TOKEN"]) {
      if (oldEnv[k] === undefined) delete process.env[k];
      else process.env[k] = oldEnv[k];
    }
    globalThis.fetch = oldFetch;
    rmSync(dir, { recursive: true, force: true });
  }
});
