import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureBranchAndMr, mergeMr, getMrEvidence, ticketMrFiles } from "../src/gitlab-auto.mjs";
import { buildDodPrompt } from "../src/dispatch.mjs";

function fakeGitlab() {
  const branches = new Map([["main", { name: "main" }]]);
  const files = new Map([["main|README.md", "readme"]]);
  const mrs = new Map();
  const calls = [];
  let commitCalls = 0;
  let createMrCalls = 0;
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    const method = init.method || "GET";
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method, path: u.pathname, body });
    const p = u.pathname.replace(/^\/api\/v4\/projects\/P1/, "");
    const ok = (obj) => ({ ok: true, status: 200, text: async () => JSON.stringify(obj) });
    const err = (status, message) => ({ ok: false, status, statusText: "err", text: async () => JSON.stringify({ message }) });
    if (method === "GET" && /^\/repository\/branches\/.+/.test(p)) {
      const b = decodeURIComponent(p.split("/").pop());
      return branches.has(b) ? ok(branches.get(b)) : err(404, "Branch Not Found");
    }
    if (method === "POST" && p === "/repository/branches") {
      branches.set(body.branch, { name: body.branch, ref: body.ref });
      return ok({ name: body.branch });
    }
    if (method === "GET" && p.startsWith("/repository/files/")) {
      const fp = decodeURIComponent(p.slice("/repository/files/".length));
      const ref = u.searchParams.get("ref");
      const content = files.get(`${ref}|${fp}`);
      if (content === undefined) return err(404, "404 File Not Found");
      return ok({ content: Buffer.from(content, "utf8").toString("base64"), encoding: "base64" });
    }
    if (method === "POST" && p === "/repository/commits") {
      commitCalls++;
      for (const a of body.actions) files.set(`${body.branch}|${a.file_path}`, a.content);
      return ok({ id: "c" + commitCalls });
    }
    if (method === "GET" && p === "/merge_requests") {
      const sb = u.searchParams.get("source_branch");
      return ok([...mrs.values()].filter((m) => m.source_branch === sb && m.state === "opened"));
    }
    if (method === "POST" && p === "/merge_requests") {
      createMrCalls++;
      const mr = { iid: mrs.size + 1, state: "opened", source_branch: body.source_branch, target_branch: body.target_branch, title: body.title, description: body.description, web_url: `https://gitlab.test/mr/${mrs.size + 1}`, sha: "abc" };
      mrs.set(mr.iid, mr);
      return ok(mr);
    }
    if (method === "GET" && /^\/merge_requests\/\d+$/.test(p)) {
      const mr = mrs.get(Number(p.split("/").pop()));
      return mr ? ok(mr) : err(404, "not found");
    }
    if (method === "GET" && /^\/merge_requests\/\d+\/changes$/.test(p)) {
      return ok({ iid: Number(p.split("/")[2]), changes: [{ old_path: "docs/e2e.md", new_path: "docs/e2e.md", new_file: true, diff: "@@ -0,0 +1 @@\n+factory E2E OK" }] });
    }
    if (method === "PUT" && /^\/merge_requests\/\d+\/merge$/.test(p)) {
      const mr = mrs.get(Number(p.split("/")[2]));
      mr.state = "merged";
      return ok(mr);
    }
    return err(500, `unexpected ${method} ${p}`);
  };
  return { fetchImpl, calls, branches, files, mrs, counts: () => ({ commitCalls, createMrCalls }) };
}

const env = { GITLAB_BASE_URL: "https://gitlab.test", GITLAB_PROJECT_ID: "P1", GITLAB_TOKEN: "tok", GITLAB_TARGET_BRANCH: "main" };

test("ticketMrFiles parses mr_files list", () => {
  assert.deepEqual(ticketMrFiles({ mr_files: "docs/a.md, docs/b.md" }), ["docs/a.md", "docs/b.md"]);
  assert.deepEqual(ticketMrFiles({ mr_file: "x/y.md" }), ["x/y.md"]);
  assert.deepEqual(ticketMrFiles({}), []);
});

test("ensureBranchAndMr creates branch, commits deliverable, opens MR; idempotent; updates file", async () => {
  const dir = mkdtempSync(join(tmpdir(), "factory-glauto-"));
  try {
    mkdirSync(join(dir, "docs"), { recursive: true });
    writeFileSync(join(dir, "docs", "e2e.md"), "factory E2E OK\n", "utf8");
    const gl = fakeGitlab();
    const args = { ticketId: "T-9001", workspace: dir, title: "E2E smoke", files: ["docs/e2e.md"], description: "Тикет T-9001", env, fetchImpl: gl.fetchImpl };
    const r1 = await ensureBranchAndMr(args);
    assert.equal(r1.ok, true);
    assert.equal(r1.branch, "T-9001-auto");
    assert.equal(r1.createdBranch, true);
    assert.equal(r1.commits, 1);
    assert.equal(r1.createdMr, true);
    assert.equal(r1.iid, 1);
    assert.equal(gl.files.get("T-9001-auto|docs/e2e.md"), "factory E2E OK\n");
    // повторный запуск без изменений: ни нового коммита, ни нового MR
    const r2 = await ensureBranchAndMr(args);
    assert.equal(r2.iid, 1);
    assert.equal(r2.commits, 0);
    assert.equal(r2.createdMr, false);
    assert.equal(r2.createdBranch, false);
    assert.deepEqual(gl.counts(), { commitCalls: 1, createMrCalls: 1 });
    // изменили deliverable → update-коммит, MR тот же
    writeFileSync(join(dir, "docs", "e2e.md"), "factory E2E OK v2\n", "utf8");
    const r3 = await ensureBranchAndMr(args);
    assert.equal(r3.commits, 1);
    assert.equal(r3.createdMr, false);
    assert.equal(r3.iid, 1);
    assert.equal(gl.counts().commitCalls, 2);
    const commitCall = gl.calls.filter((c) => c.method === "POST" && c.path.endsWith("/repository/commits")).at(-1);
    assert.equal(commitCall.body.actions[0].action, "update");
    // merge идемпотентен
    const m1 = await mergeMr({ iid: 1, env, fetchImpl: gl.fetchImpl });
    assert.equal(m1.state, "merged");
    assert.equal(m1.already, false);
    const m2 = await mergeMr({ iid: 1, env, fetchImpl: gl.fetchImpl });
    assert.equal(m2.state, "merged");
    assert.equal(m2.already, true);
    // DoD evidence из GitLab: состояние merged + файл/дифф изменения
    const ev = await getMrEvidence({ iid: 1, env, fetchImpl: gl.fetchImpl });
    assert.equal(ev.iid, 1);
    assert.equal(ev.state, "merged");
    assert.equal(ev.source_branch, "T-9001-auto");
    assert.equal(ev.changes[0].path, "docs/e2e.md");
    assert.equal(ev.changes[0].action, "create");
    assert.match(ev.changes[0].diff, /factory E2E OK/);
    const dbg = buildDodPrompt({ ticketId: "T-9001", dodSlotId: "dod-agent-dod-criteria", mrEvidence: ev });
    assert.match(dbg, /FACTORY-DOD.*T-9001/);
    assert.match(dbg, /GitLab MR evidence:.*"state":"merged"/);
    assert.match(dbg, /D-09/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ensureBranchAndMr rejects empty files, missing file, path escape and missing env", async () => {
  const dir = mkdtempSync(join(tmpdir(), "factory-glauto2-"));
  try {
    mkdirSync(join(dir, "docs"), { recursive: true });
    writeFileSync(join(dir, "docs", "a.md"), "a\n", "utf8");
    const gl = fakeGitlab();
    const base = { ticketId: "T-9002", workspace: dir, env, fetchImpl: gl.fetchImpl };
    await assert.rejects(() => ensureBranchAndMr({ ...base, files: [] }), /нет файлов/);
    await assert.rejects(() => ensureBranchAndMr({ ...base, files: ["docs/nope.md"] }), /нет файла/);
    await assert.rejects(() => ensureBranchAndMr({ ...base, files: ["../outside.md"] }), /вне workspace/);
    await assert.rejects(() => ensureBranchAndMr({ ...base, files: ["docs/a.md"], env: { ...env, GITLAB_TOKEN: "" } }), /GITLAB_TOKEN/);
    await assert.rejects(() => mergeMr({ iid: 0, env, fetchImpl: gl.fetchImpl }), /номер MR/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
