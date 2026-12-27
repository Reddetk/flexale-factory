import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { envUpdate, parseEnvText, ensurePlaneEnv, bootstrapLocalPlane } from "../src/plane-local.mjs";

test("envUpdate preserves other lines/eol and updates or appends keys", () => {
  const src = "# comment\r\nGITLAB_TOKEN=keep\r\nPLANE_API_KEY=old\r\n";
  const upd = envUpdate(src, { PLANE_API_KEY: "new", PLANE_ADMIN_EMAIL: "a@b.c" });
  assert.match(upd, /^# comment\r\nGITLAB_TOKEN=keep\r\nPLANE_API_KEY=new\r\nPLANE_ADMIN_EMAIL=a@b\.c\r\n$/);
  assert.deepEqual(parseEnvText(upd), { GITLAB_TOKEN: "keep", PLANE_API_KEY: "new", PLANE_ADMIN_EMAIL: "a@b.c" });
  assert.equal(envUpdate(upd, { PLANE_API_KEY: "new", PLANE_ADMIN_EMAIL: "a@b.c" }), upd, "идемпотентно");
});

test("ensurePlaneEnv sets localhost/webhook/rate/secrets and is idempotent", () => {
  const base = "APP_DOMAIN=example.com\nLISTEN_HTTP_PORT=3000\n";
  const r1 = ensurePlaneEnv(base, { baseUrl: "http://localhost:8088" });
  assert.equal(r1.changed, true);
  const env1 = parseEnvText(r1.text);
  assert.equal(env1.APP_DOMAIN, "localhost");
  assert.equal(env1.LISTEN_HTTP_PORT, "8088");
  assert.equal(env1.WEB_URL, "http://localhost:8088");
  assert.equal(env1.CORS_ALLOWED_ORIGINS, "http://localhost:8088");
  assert.equal(env1.WEBHOOK_ALLOWED_HOSTS, "host.docker.internal");
  assert.equal(env1.API_KEY_RATE_LIMIT, "6000/minute");
  assert.match(env1.SECRET_KEY, /^[0-9a-f]{64}$/);
  assert.match(env1.LIVE_SERVER_SECRET_KEY, /^[0-9a-f]{64}$/);
  // placeholder вида "change-this..." тоже заменяется
  const ph = ensurePlaneEnv("SECRET_KEY=change-this-in-production\nLIVE_SERVER_SECRET_KEY=change-this-in-production\n", { baseUrl: "http://localhost:8088" });
  assert.match(parseEnvText(ph.text).SECRET_KEY, /^[0-9a-f]{64}$/);
  const r2 = ensurePlaneEnv(r1.text, { baseUrl: "http://localhost:8088" });
  assert.equal(r2.changed, false);
  assert.equal(parseEnvText(r2.text).SECRET_KEY, env1.SECRET_KEY);
  const hp = ensurePlaneEnv(r1.text, { baseUrl: "http://localhost:18088", httpsPort: 18443 });
  assert.equal(parseEnvText(hp.text).LISTEN_HTTPS_PORT, "18443");
});

test("bootstrapLocalPlane dry-run plans without spawning or network", async () => {
  const dir = mkdtempSync(join(tmpdir(), "factory-planeup-dry-"));
  try {
    mkdirSync(join(dir, "config"), { recursive: true });
    writeFileSync(join(dir, "config", "plane.json"), JSON.stringify({ baseUrl: "http://localhost:8088", workspace: "flexale", project: { identifier: "FACTORY" }, webhook: { url: "http://host.docker.internal:4310/hooks/plane" } }), "utf8");
    writeFileSync(join(dir, ".env"), "GITLAB_TOKEN=keep\n", "utf8");
    let spawned = 0;
    const logs = [];
    const r = await bootstrapLocalPlane({
      root: dir,
      apply: false,
      env: { PLANE_SELFHOST_DIR: join(dir, "selfhost") },
      log: (m) => logs.push(m),
      spawnSyncImpl: () => {
        spawned++;
        return { status: 0, stdout: "", stderr: "" };
      },
      fetchImpl: async () => {
        throw new Error("no network in dry-run");
      },
    });
    assert.equal(r.ok, true);
    assert.equal(r.dry, true);
    assert.equal(spawned, 0);
    assert.match(logs.join("\n"), /контейнеры Plane/);
    assert.match(logs.join("\n"), /plane:bootstrap --apply/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("bootstrapLocalPlane apply (existing containers) updates env/plane.env, ensures admin/token/webhook, runs plane:bootstrap+status", async () => {
  const dir = mkdtempSync(join(tmpdir(), "factory-planeup-apply-"));
  try {
    mkdirSync(join(dir, "config"), { recursive: true });
    mkdirSync(join(dir, "src"), { recursive: true });
    mkdirSync(join(dir, "scripts"), { recursive: true });
    const selfhost = join(dir, "selfhost");
    mkdirSync(join(selfhost, "plane-app"), { recursive: true });
    writeFileSync(join(dir, "config", "plane.json"), JSON.stringify({ baseUrl: "http://localhost:8088", workspace: "flexale", project: { identifier: "FACTORY", name: "Factory" }, webhook: { url: "http://host.docker.internal:4310/hooks/plane" } }), "utf8");
    writeFileSync(join(dir, ".env"), "GITLAB_TOKEN=keep\nPLANE_API_KEY=\n", "utf8");
    writeFileSync(join(selfhost, "setup.sh"), "#!/bin/bash\n", "utf8");
    writeFileSync(join(selfhost, "plane-app", "docker-compose.yaml"), "services: {}\n", "utf8");
    writeFileSync(join(selfhost, "plane-app", "plane.env"), "APP_DOMAIN=old\nSECRET_KEY=abc\n", "utf8");
    const calls = [];
    const logs = [];
    const fakeSpawn = (cmd, args, opts = {}) => {
      calls.push({ cmd, args, opts });
      if (cmd === "docker" && args[0] === "version") return { status: 0, stdout: "27.0\n", stderr: "" };
      if (cmd === "docker" && args[0] === "ps") return { status: 0, stdout: "plane-app-api-1\nplane-app-web-1\n", stderr: "" };
      if (cmd === "docker" && args[0] === "exec") {
        assert.match(opts.input, /Webhook/);
        assert.match(opts.input, /APIToken/);
        assert.match(opts.input, /plane\.db\.models/);
        return { status: 0, stdout: 'RESULT_JSON={"adminEmail":"admin@test.local","workspace":"flexale","createdUser":false,"createdWorkspace":false,"apiKey":"plane_api_test_key","apiKeyCreated":false,"webhookId":"wh-1","webhookCreated":true}\n', stderr: "" };
      }
      if (cmd === process.execPath && args[0].endsWith("cli.mjs") && args[1] === "plane:bootstrap") return { status: 0, stdout: "[plane] ok\n[ok] Plane bootstrap: проект FACTORY\n", stderr: "" };
      if (cmd === process.execPath && args[0].endsWith("cli.mjs") && args[1] === "plane:status") return { status: 0, stdout: "[ok] Plane FACTORY: issues=4\n", stderr: "" };
      return { status: 0, stdout: "", stderr: "" };
    };
    const fetchCalls = [];
    const r = await bootstrapLocalPlane({
      root: dir,
      apply: true,
      env: { PLANE_SELFHOST_DIR: selfhost, PLANE_BASH: "bash" },
      log: (m) => logs.push(m),
      spawnSyncImpl: fakeSpawn,
      fetchImpl: async (url) => {
        fetchCalls.push(url);
        return { ok: true, status: 200, text: async () => "" };
      },
      sleep: async () => {},
    });
    assert.equal(r.ok, true);
    assert.equal(r.containersStarted, false);
    assert.equal(r.webhookCreated, true);
    assert.equal(r.apiKeyUpdated, true);
    assert.deepEqual(fetchCalls, ["http://localhost:8088/api/instances/"]);
    const dot = parseEnvText(readFileSync(join(dir, ".env"), "utf8"));
    assert.equal(dot.GITLAB_TOKEN, "keep");
    assert.equal(dot.PLANE_API_KEY, "plane_api_test_key");
    assert.match(dot.PLANE_WEBHOOK_SECRET, /^plane_wh_[0-9a-f]{32}$/);
    assert.match(dot.PLANE_ADMIN_EMAIL, /@/);
    assert.ok(dot.PLANE_ADMIN_PASSWORD.length >= 12);
    const penv = parseEnvText(readFileSync(join(selfhost, "plane-app", "plane.env"), "utf8"));
    assert.equal(penv.APP_DOMAIN, "localhost");
    assert.equal(penv.WEBHOOK_ALLOWED_HOSTS, "host.docker.internal");
    assert.equal(penv.SECRET_KEY, "abc", "существующий секрет не перезаписывается");
    assert.match(penv.LIVE_SERVER_SECRET_KEY, /^[0-9a-f]{64}$/);
    assert.ok(calls.some((c) => c.cmd === process.execPath && c.args[1] === "plane:bootstrap" && c.args[2] === "--apply"));
    assert.ok(calls.some((c) => c.cmd === process.execPath && c.args[1] === "plane:status"));
    assert.ok(!calls.some((c) => c.cmd === "bash"), "контейнеры уже запущены — setup.sh start не вызывается");
    const allLogs = logs.join("\n");
    assert.ok(!allLogs.includes(dot.PLANE_API_KEY) && !allLogs.includes(dot.PLANE_WEBHOOK_SECRET) && !allLogs.includes(dot.PLANE_ADMIN_PASSWORD), "секреты не логируются");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("bootstrapLocalPlane apply runs setup.sh start when containers are down", async () => {
  const dir = mkdtempSync(join(tmpdir(), "factory-planeup-start-"));
  try {
    mkdirSync(join(dir, "config"), { recursive: true });
    mkdirSync(join(dir, "src"), { recursive: true });
    const selfhost = join(dir, "selfhost");
    mkdirSync(join(selfhost, "plane-app"), { recursive: true });
    writeFileSync(join(dir, "config", "plane.json"), JSON.stringify({ baseUrl: "http://localhost:8088", workspace: "flexale", project: { identifier: "FACTORY" }, webhook: { url: "http://host.docker.internal:4310/hooks/plane" } }), "utf8");
    writeFileSync(join(dir, ".env"), "PLANE_API_KEY=plane_api_keep\nPLANE_ADMIN_EMAIL=adm@test.local\nPLANE_ADMIN_PASSWORD=SecretPass123!\nPLANE_WEBHOOK_SECRET=plane_wh_fixed\n", "utf8");
    writeFileSync(join(selfhost, "setup.sh"), "#!/bin/bash\n", "utf8");
    writeFileSync(join(selfhost, "plane-app", "docker-compose.yaml"), "services: {}\n", "utf8");
    writeFileSync(join(selfhost, "plane-app", "plane.env"), "APP_DOMAIN=localhost\nSECRET_KEY=abc\nLIVE_SERVER_SECRET_KEY=def\n", "utf8");
    const calls = [];
    const fakeSpawn = (cmd, args, opts = {}) => {
      calls.push({ cmd, args, cwd: opts.cwd });
      if (cmd === "docker" && args[0] === "version") return { status: 0, stdout: "27\n", stderr: "" };
      if (cmd === "docker" && args[0] === "ps") return { status: 0, stdout: "", stderr: "" };
      if (cmd === "bash" && args[0] === "setup.sh" && args[1] === "start") return { status: 0, stdout: "started\n", stderr: "" };
      if (cmd === "docker" && args[0] === "exec") return { status: 0, stdout: 'RESULT_JSON={"adminEmail":"adm@test.local","workspace":"flexale","createdUser":false,"createdWorkspace":false,"apiKey":"plane_api_keep","apiKeyCreated":false,"webhookId":"wh-1","webhookCreated":false}\n', stderr: "" };
      if (cmd === process.execPath) return { status: 0, stdout: "[ok] fake cli\n", stderr: "" };
      throw new Error(`unexpected ${cmd} ${args.join(" ")}`);
    };
    const r = await bootstrapLocalPlane({
      root: dir,
      apply: true,
      env: { PLANE_SELFHOST_DIR: selfhost, PLANE_BASH: "bash" },
      log: () => {},
      spawnSyncImpl: fakeSpawn,
      fetchImpl: async () => ({ ok: true, status: 200 }),
      sleep: async () => {},
    });
    assert.equal(r.containersStarted, true);
    assert.equal(r.apiKeyUpdated, false);
    assert.ok(calls.some((c) => c.cmd === "bash" && c.args[0] === "setup.sh" && c.args[1] === "start" && c.cwd === selfhost));
    const dot = parseEnvText(readFileSync(join(dir, ".env"), "utf8"));
    assert.equal(dot.PLANE_API_KEY, "plane_api_keep");
    assert.equal(dot.PLANE_ADMIN_PASSWORD, "SecretPass123!");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
