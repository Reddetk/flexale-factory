#!/usr/bin/env node
// Поднимает локальный контур фабрики после перезагрузки/на новой машине:
// Docker Desktop -> Plane (restart=always) -> OpenCode service -> dispatcher serve (:4310).
// Использование: node scripts/start-factory.mjs [--status]
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
try {
  if (existsSync(join(ROOT, ".env"))) process.loadEnvFile(join(ROOT, ".env"));
} catch {
  /* .env опционален для status/offline */
}

const statusOnly = process.argv.includes("--status");
const factoryCfg = JSON.parse(readFileSync(join(ROOT, "config", "factory.json"), "utf8"));
const planeCfg = JSON.parse(readFileSync(join(ROOT, "config", "plane.json"), "utf8"));
const planeBase = String(process.env.PLANE_BASE_URL || planeCfg.baseUrl || "http://localhost:8088").replace(/\/$/, "");
const port = String(process.env.FACTORY_PORT || "4310");
const host = process.env.FACTORY_HOST || "0.0.0.0";
const workspace = resolve(ROOT, process.env.FACTORY_WORKSPACE || factoryCfg.workspace || "../Diplom");
const stateDir = resolve(ROOT, factoryCfg.stateDir || "state");
const logFile = join(stateDir, "startup.log");
mkdirSync(stateDir, { recursive: true });
const isWin = process.platform === "win32";

function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  try {
    appendFileSync(logFile, line + "\n");
  } catch {
    /* лог не критичен */
  }
  console.log(line);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function ok(url, timeout = 3000) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(timeout) });
    return r.ok || r.status === 302 || r.status === 401;
  } catch {
    return false;
  }
}

function opencodeStatus() {
  if (process.env.OPENCODE_SERVER) return { url: process.env.OPENCODE_SERVER.replace(/\/$/, ""), raw: "" };
  const res = isWin
    ? spawnSync("cmd", ["/c", "opencode", "service", "status"], { encoding: "utf8", timeout: 15000 })
    : spawnSync("opencode", ["service", "status"], { encoding: "utf8", timeout: 15000 });
  const raw = `${res.stdout || ""}${res.stderr || ""}`.trim();
  const m = /https?:\/\/[^\s]+/.exec(raw);
  return { url: m ? m[0].replace(/\/$/, "") : null, raw };
}
function startOpencode() {
  const args = isWin ? ["/c", "opencode", "service", "start"] : ["service", "start"];
  const res = isWin ? spawnSync("cmd", args, { encoding: "utf8", timeout: 30000 }) : spawnSync("opencode", args, { encoding: "utf8", timeout: 30000 });
  log(`opencode service start: exit=${res.status} ${(res.stderr || "").trim().slice(0, 160)}`);
}
function launchDockerDesktop() {
  if (!isWin) return false;
  const exe = join(process.env.LOCALAPPDATA || "", "Programs", "DockerDesktop", "Docker Desktop.exe");
  if (!existsSync(exe)) return false;
  const child = spawn(exe, [], { detached: true, stdio: "ignore", windowsHide: true });
  child.unref();
  log(`Docker Desktop запускается: ${exe}`);
  return true;
}
function startDispatcher() {
  const out = openSync(join(stateDir, "serve.log"), "a");
  const err = openSync(join(stateDir, "serve.err.log"), "a");
  const child = spawn(process.execPath, ["src/cli.mjs", "serve", "--workspace", workspace, "--port", port, "--host", host], {
    cwd: ROOT,
    detached: true,
    windowsHide: true,
    stdio: ["ignore", out, err],
  });
  child.unref();
  closeSync(out);
  closeSync(err);
  log(`dispatcher запущен pid=${child.pid} http://${host}:${port} workspace=${workspace}`);
}

async function waitFor(name, url, timeoutMs, intervalMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  let last = Date.now();
  while (Date.now() < deadline) {
    if (await ok(url)) return true;
    if (Date.now() - last >= 15000) {
      log(`[wait] ${name} ещё не готов (${url})`);
      last = Date.now();
    }
    await sleep(intervalMs);
  }
  return false;
}

const result = { plane: false, opencode: false, dispatcher: false };
const timeoutMs = Number(process.env.FACTORY_START_TIMEOUT_MS || 180000);

// 1. Plane (Docker Desktop + контейнеры plane-app с restart=always)
result.plane = await ok(planeBase + "/");
if (!result.plane && !statusOnly) {
  log(`Plane недоступен (${planeBase}) — ждём Docker Desktop/контейнеры`);
  result.plane = await waitFor("Plane", planeBase + "/", Math.min(timeoutMs, 20000), 2000);
  if (!result.plane) {
    if (!launchDockerDesktop()) await sleep(2000);
    result.plane = await waitFor("Plane", planeBase + "/", timeoutMs);
  }
}
log(`Plane ${result.plane ? "ok" : "DOWN"}: ${planeBase}`);
if (!result.plane && !statusOnly) log("[warn] Plane не поднялся — serve запустится с fallback на файлы, проверь Docker Desktop");

// 2. OpenCode service
let oc = opencodeStatus();
if (oc.url) result.opencode = await ok(oc.url + "/");
if (!result.opencode && !statusOnly) {
  log(`OpenCode server недоступен — запускаем opencode service start`);
  startOpencode();
  for (let i = 0; i < 10 && !result.opencode; i++) {
    await sleep(2000);
    oc = opencodeStatus();
    if (oc.url) result.opencode = await ok(oc.url + "/");
  }
}
log(`OpenCode ${result.opencode ? "ok" : "DOWN"}${oc.url ? ": " + oc.url : " (opencode service status не дал URL)"}`);

// 3. Dispatcher /health
const healthUrl = `http://127.0.0.1:${port}/health`;
result.dispatcher = await ok(healthUrl);
if (!result.dispatcher && !statusOnly) {
  if (!result.opencode) log("[warn] OpenCode не готов — dispatcher может упасть при старте; смотри state/serve.err.log");
  startDispatcher();
  result.dispatcher = await waitFor("dispatcher", healthUrl, 30000, 1000);
}
log(`Dispatcher ${result.dispatcher ? "ok" : "DOWN"}: ${healthUrl}`);

if (result.plane && result.opencode && result.dispatcher) {
  log("Всё поднято.");
  process.exit(0);
} else if (statusOnly) {
  process.exit(result.plane && result.opencode && result.dispatcher ? 0 : 1);
} else {
  log("Не всё поднято; смотри state/startup.log, state/serve.err.log.");
  process.exit(1);
}
