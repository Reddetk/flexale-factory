import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";

export const DEFAULT_FORMAL_CONFIG = {
  enabled: true,
  backend: "tla",
  command: "pdd-kit",
  ticketField: "formal_verify",
  modelRoot: "team/formal",
  timeoutMs: 300000,
};

function toPosix(p) {
  return String(p).replace(/\\/g, "/");
}

function insideWorkspace(workspace, rel, label = "path") {
  const root = resolve(workspace);
  const abs = resolve(root, rel);
  const r = relative(root, abs);
  if (!r || r.startsWith("..") || isAbsolute(r)) throw new Error(`${label} вне workspace: ${rel}`);
  return abs;
}

function walkFiles(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === ".git" || ent.name === "node_modules" || ent.name === "crosscheck") continue;
    const p = join(dir, ent.name);
    if (ent.isDirectory()) walkFiles(p, out);
    else if (ent.isFile()) out.push(p);
  }
  return out;
}

export function loadFormalConfig(root = process.cwd()) {
  const file = join(root, "config", "formal.json");
  let raw = {};
  if (existsSync(file)) {
    try {
      raw = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
    } catch {
      raw = {};
    }
  }
  const cfg = { ...DEFAULT_FORMAL_CONFIG, ...raw };
  if (process.env.PDD_KIT_CMD) cfg.command = process.env.PDD_KIT_CMD;
  if (process.env.FACTORY_FORMAL_ENABLED === "0") cfg.enabled = false;
  return cfg;
}

export function validateFormalConfig(cfg = DEFAULT_FORMAL_CONFIG) {
  const errors = [];
  if (typeof cfg.enabled !== "boolean") errors.push("formal.enabled должен быть boolean");
  if (cfg.backend !== "tla") errors.push(`formal.backend=${cfg.backend}: поддержан только tla`);
  if (!cfg.command || typeof cfg.command !== "string") errors.push("formal.command обязателен");
  if (!cfg.ticketField || !/^[a-z_]+$/i.test(cfg.ticketField)) errors.push("formal.ticketField должен быть именем поля YAML");
  if (!cfg.modelRoot || isAbsolute(cfg.modelRoot) || String(cfg.modelRoot).includes("..")) {
    errors.push("formal.modelRoot должен быть относительным путём внутри workspace");
  }
  if (!Number.isFinite(Number(cfg.timeoutMs)) || Number(cfg.timeoutMs) <= 0) errors.push("formal.timeoutMs должен быть > 0");
  return errors;
}

export function requestedFormalBackend(fields = {}, cfg = DEFAULT_FORMAL_CONFIG) {
  const key = cfg.ticketField || "formal_verify";
  const raw = fields[key];
  if (raw === undefined || raw === null) return null;
  const v = String(raw).trim().toLowerCase();
  if (!v || ["false", "off", "no", "0", "нет", "none", "skip"].includes(v)) return null;
  if (["true", "yes", "1", "on", "tla", "tla+"].includes(v)) return "tla";
  return v;
}

export function discoverFormalSpecs({ workspace, ticketId, fields = {}, cfg = DEFAULT_FORMAL_CONFIG }) {
  const specs = [];
  const errors = [];
  if (fields.formal_model) {
    try {
      const abs = insideWorkspace(workspace, String(fields.formal_model), "formal_model");
      if (!existsSync(abs)) {
        errors.push(`нет formal_model: ${fields.formal_model}`);
      } else {
        const cfgRel = fields.formal_config || String(fields.formal_model).replace(/\.tla$/i, "") + ".cfg";
        const cfgAbs = insideWorkspace(workspace, cfgRel, "formal_config");
        if (!existsSync(cfgAbs)) errors.push(`нет конфигурации TLC: ${cfgRel}`);
        else specs.push({ spec: toPosix(relative(resolve(workspace), abs)), config: toPosix(relative(resolve(workspace), cfgAbs)) });
      }
    } catch (e) {
      errors.push(e.message);
    }
    return { specs, errors };
  }
  const relDir = toPosix(join(cfg.modelRoot || "team/formal", ticketId));
  let dir;
  try {
    dir = insideWorkspace(workspace, relDir, "formal modelRoot");
  } catch (e) {
    return { specs, errors: [e.message] };
  }
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    return { specs, errors: [`нет каталога TLA+-модели: ${relDir}`] };
  }
  for (const file of walkFiles(dir).filter((f) => /\.tla$/i.test(f)).sort()) {
    const cfgPath = file.replace(/\.tla$/i, ".cfg");
    if (!existsSync(cfgPath)) continue;
    specs.push({
      spec: toPosix(relative(resolve(workspace), file)),
      config: toPosix(relative(resolve(workspace), cfgPath)),
    });
  }
  if (!specs.length) {
    errors.push(`в ${relDir} нет TLA+-спецификаций с .cfg (нужен MC*.tla + одноимённый MC*.cfg)`);
  }
  return { specs, errors };
}

export function parseFormalVerdict(output, exitCode) {
  const text = String(output || "");
  if (/\bCOUNTEREXAMPLE\b/i.test(text)) return "counterexample";
  if (/\bUNCHECKED\b/i.test(text)) return "unchecked";
  if (exitCode === 0 && /\bPASS\b/.test(text)) return "pass";
  return "error";
}

function quoteForCmd(value) {
  const s = String(value);
  return /[\s"&|<>^()%!]/.test(s) ? `"${s.replace(/"/g, '\\"')}"` : s;
}

function resolvePddCommand(command) {
  if (command !== "pdd-kit") return command;
  const local =
    process.platform === "win32"
      ? join(process.env.LOCALAPPDATA || "", "pdd-kit", "bin", "pdd-kit.cmd")
      : join(process.env.HOME || "", ".local", "bin", "pdd-kit");
  return existsSync(local) ? local : command;
}

export function runPddKitTla({ command: rawCommand, cwd, spec, config, timeoutMs }) {
  const command = resolvePddCommand(rawCommand);
  const args = ["tool", "tla", "tlc", spec, "--config", config];
  const opts = {
    cwd,
    encoding: "utf8",
    timeout: Number(timeoutMs) || 300000,
    windowsHide: true,
    env: { ...process.env, PDD_KIT_NO_UPDATE_CHECK: "1" },
  };
  // On Windows .cmd wrappers (pdd-kit.cmd) require cmd.exe; avoid DEP0190 from shell:true + args.
  const res =
    process.platform === "win32"
      ? spawnSync(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", [command, ...args].map(quoteForCmd).join(" ")], opts)
      : spawnSync(command, args, opts);
  const timeout = Boolean(res.error && (res.error.code === "ETIMEDOUT" || /timed?\s*out/i.test(String(res.error.message || ""))));
  const stdout = `${res.stdout || ""}${res.stderr || ""}`.trim();
  return {
    status: res.status,
    stdout,
    stderr: res.stderr || "",
    error: res.error ? String(res.error.message || res.error) : null,
    timedOut: timeout,
  };
}

export function writeFormalLedger({ root, stateDir = null, ticketId, result }) {
  const base = stateDir ? resolve(root, stateDir) : resolve(root, "state");
  const dir = join(base, "formal");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${ticketId}.json`);
  writeFileSync(file, JSON.stringify(result, null, 2) + "\n", "utf8");
  return file;
}

export function formatFormalEvidence(result) {
  if (!result || !result.required) return "";
  const checks = (result.checks || []).map((c) => `${c.spec}: ${c.verdict}`).join("; ");
  return `formal_verify=${result.backend} verdict=${result.verdict}${checks ? ` [${checks}]` : ""}${result.error ? ` error=${result.error}` : ""}`;
}

export function runFormalCheck({
  root,
  workspace,
  ticketId,
  fields = {},
  config = null,
  stateDir = null,
  run = runPddKitTla,
  write = true,
  log = () => {},
}) {
  const cfg = { ...DEFAULT_FORMAL_CONFIG, ...(config || loadFormalConfig(root)) };
  const backend = requestedFormalBackend(fields, cfg);
  if (!backend) {
    return { required: false, ok: true, skipped: true, verdict: "skipped", backend: null, ticket: ticketId, checks: [] };
  }
  const started = Date.now();
  const base = { required: true, backend, ticket: ticketId, checkedAt: new Date().toISOString() };
  const finish = (result) => {
    const full = { ...base, ...result, durationMs: Date.now() - started };
    if (write) {
      try {
        full.ledger = toPosix(relative(resolve(root), writeFormalLedger({ root, stateDir, ticketId, result: full })));
      } catch (e) {
        full.ledgerError = e.message;
      }
    }
    log(`[formal] ${ticketId}: ${full.backend} -> ${full.verdict}${full.error ? ` (${full.error})` : ""}`);
    return full;
  };
  const cfgErrors = validateFormalConfig(cfg);
  if (!cfg.enabled) return finish({ ok: false, verdict: "disabled", checks: [], error: "formal.enabled=false" });
  if (cfgErrors.length) return finish({ ok: false, verdict: "config-error", checks: [], error: cfgErrors.join("; ") });
  if (backend !== "tla") return finish({ ok: false, verdict: "unsupported-backend", checks: [], error: `backend ${backend} не поддержан (доступен tla)` });

  const found = discoverFormalSpecs({ workspace, ticketId, fields, cfg });
  if (found.errors.length || !found.specs.length) {
    return finish({ ok: false, verdict: "missing-spec", checks: [], error: found.errors.join("; ") || "TLA+ спеки не найдены" });
  }
  const checks = [];
  for (const sp of found.specs) {
    const t0 = Date.now();
    let r;
    try {
      r = run({ command: cfg.command, cwd: workspace, spec: sp.spec, config: sp.config, timeoutMs: Number(cfg.timeoutMs) });
    } catch (e) {
      r = { status: 1, stdout: String(e.message || e), stderr: "", error: String(e.message || e) };
    }
    const output = String(r.stdout || "").trim();
    const verdict = r.timedOut ? "error" : parseFormalVerdict(output, r.status);
    checks.push({
      spec: sp.spec,
      config: sp.config,
      verdict,
      exitCode: r.status ?? null,
      durationMs: Date.now() - t0,
      outputTail: output.slice(-2000),
      ...(r.timedOut ? { timedOut: true } : {}),
      ...(r.error ? { error: r.error } : {}),
    });
  }
  const failed = checks.find((c) => c.verdict !== "pass");
  const verdict = failed ? failed.verdict : "pass";
  return finish({
    ok: verdict === "pass",
    verdict,
    checks,
    ...(failed?.error ? { error: failed.error } : {}),
  });
}
