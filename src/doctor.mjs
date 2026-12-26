#!/usr/bin/env node
// Preflight для воспроизводимости: что есть на машине, что обязательно, что опционально.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkWorkspace } from "./workspace.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function run(cmd, args) {
  try {
    const r = spawnSync(cmd, args, { encoding: "utf8", timeout: 15000, shell: process.platform === "win32" });
    const out = `${r.stdout || ""}${r.stderr || ""}`.trim().split(/\r?\n/)[0] || "";
    return { ok: r.status === 0, out };
  } catch {
    return { ok: false, out: "" };
  }
}

function report(level, name, detail) {
  console.log(`[${level}] ${name}${detail ? ": " + detail : ""}`);
  return level === "FAIL" ? 1 : 0;
}

const args = process.argv.slice(2);
const withLive = args.includes("--live");
const wsIdx = args.indexOf("--workspace");
const workspace = wsIdx >= 0 ? args[wsIdx + 1] : process.env.FACTORY_WORKSPACE || "workspace";
let hard = 0;

const major = Number(process.versions.node.split(".")[0]);
hard += report(major >= 22 ? "ok" : "FAIL", "Node.js >= 22", process.versions.node);

const py = run("python", ["--version"]).ok ? run("python", ["--version"]) : run("python3", ["--version"]);
hard += report(py.ok ? "ok" : "FAIL", "Python", py.out || "не найден (нужен для protocol_gate.py)");

const git = run("git", ["--version"]);
hard += report(git.ok ? "ok" : "FAIL", "git", git.out);
const remote = run("git", ["-C", ROOT, "remote", "get-url", "origin"]);
hard += report(remote.ok ? "ok" : "warn", "git remote origin", remote.out || "не настроен");

const make = run("make", ["--version"]);
hard += report(make.ok ? "ok" : "warn", "make", make.out || "не найден (Makefile-цели недоступны)");

const ocCli = run("opencode", ["--version"]);
const ocLive = ocCli.ok ? run("opencode", ["api", "get", "/api/info"]) : { ok: false, out: "" };
if (ocCli.ok && ocLive.ok) report("ok", "OpenCode CLI + сервер", `${ocCli.out}; live API доступен`);
else if (ocCli.ok) report(withLive ? "FAIL" : "warn", "OpenCode CLI", `${ocCli.out}; сервер не отвечает (нужно для live-сценариев)`);
else report(withLive ? "FAIL" : "warn", "OpenCode CLI", "не найден (нужен для live-сценариев)");
if (withLive && !ocLive.ok) hard++;

const ocPath = join(homedir(), ".config", "opencode", "opencode.json");
if (existsSync(ocPath)) {
  try {
    const cfg = JSON.parse(readFileSync(ocPath, "utf8"));
    const servers = Object.keys(cfg.mcp?.servers || {});
    report("ok", "OpenCode MCP config", servers.join(", ") || "серверов нет");
  } catch {
    report("warn", "OpenCode MCP config", "файл есть, но не парсится");
  }
} else {
  report("warn", "OpenCode MCP config", "нет ~/.config/opencode/opencode.json (MCP-проверка будет пропущена)");
}

const docker = run("docker", ["--version"]);
report(docker.ok ? "ok" : "warn", "Docker", docker.out || "не найден (нужен для Plane self-hosted)");

const wsPath = resolve(ROOT, workspace);
if (existsSync(wsPath)) {
  const workplaces = JSON.parse(readFileSync(join(ROOT, "config", "workplaces.json"), "utf8"));
  const chk = checkWorkspace({ root: ROOT, workspace, workplaces });
  hard += report(chk.ok ? "ok" : "FAIL", `workspace ${workspace}`, chk.ok ? wsPath : chk.errors.slice(0, 3).join("; "));
} else {
  report(withLive ? "FAIL" : "warn", `workspace ${workspace}`, "нет; создать: make workspace-init или указать WORKSPACE=../Diplom");
  if (withLive) hard++;
}

console.log(`\npreflight: ${hard ? "FAIL" : "ok"}${withLive ? " (live)" : " (offline)"}`);
process.exit(hard ? 1 : 0);
