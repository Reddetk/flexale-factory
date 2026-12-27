import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { runFormalCheck } from "../../../src/formal.mjs";

const STATES = ["To Do", "In Dev", "In Review", "In QA", "Blocked", "Done"];

export const SCENARIOS = [
  ["worker cannot move", { from: "In Dev", to: "In Review", actor: "worker", gatePassed: true }, false, "In Dev", "stateGuard"],
  ["missing actor defaults to worker", { from: "In Dev", to: "In Review", gatePassed: true }, false, "In Dev", "stateGuard"],
  ["In Dev -> In Review without gate", { from: "In Dev", to: "In Review", actor: "companion", gatePassed: false }, false, "In Dev", "gate"],
  ["In Dev -> In Review with gate", { from: "In Dev", to: "In Review", actor: "companion", gatePassed: true }, true, "In Review", null],
  ["arch without ADR blocked", { from: "In Dev", to: "In Review", actor: "companion", gatePassed: true, archTriggered: true, adrAccepted: false }, false, "In Dev", "adr"],
  ["arch with ADR allowed", { from: "In Dev", to: "In Review", actor: "companion", gatePassed: true, archTriggered: true, adrAccepted: true }, true, "In Review", null],
  ["In Review -> In QA without gate", { from: "In Review", to: "In QA", actor: "companion", gatePassed: false }, false, "In Review", "gate"],
  ["In Review -> In QA with gate", { from: "In Review", to: "In QA", actor: "companion", gatePassed: true }, true, "In QA", null],
  ["In QA -> Done without gate", { from: "In QA", to: "Done", actor: "companion", gatePassed: false }, false, "In QA", "gate"],
  ["In QA -> Done with gate", { from: "In QA", to: "Done", actor: "companion", gatePassed: true }, true, "Done", null],
  ["Done is terminal", { from: "Done", to: "In Dev", actor: "companion", gatePassed: true }, false, "Done", "transition"],
  ["Done -> Done invalid", { from: "Done", to: "Done", actor: "companion", gatePassed: true }, false, "Done", "transition"],
  ["To Do -> Done skipped", { from: "To Do", to: "Done", actor: "companion", gatePassed: true }, false, "To Do", "transition"],
  ["In Dev -> Done skipped", { from: "In Dev", to: "Done", actor: "companion", gatePassed: true }, false, "In Dev", "transition"],
  ["In QA rework to In Dev without gate", { from: "In QA", to: "In Dev", actor: "companion", gatePassed: false }, true, "In Dev", null],
  ["In Review rework to In Dev without gate", { from: "In Review", to: "In Dev", actor: "companion", gatePassed: false }, true, "In Dev", null],
  ["Blocked -> In Dev", { from: "Blocked", to: "In Dev", actor: "companion", gatePassed: false }, true, "In Dev", null],
  ["Blocked -> In Review without gate", { from: "Blocked", to: "In Review", actor: "companion", gatePassed: false }, false, "Blocked", "gate"],
  ["Blocked -> In Review with gate", { from: "Blocked", to: "In Review", actor: "companion", gatePassed: true }, true, "In Review", null],
  ["Blocked -> In QA without gate", { from: "Blocked", to: "In QA", actor: "companion", gatePassed: false }, false, "Blocked", "gate"],
  ["Blocked -> In QA with gate", { from: "Blocked", to: "In QA", actor: "companion", gatePassed: true }, true, "In QA", null],
  ["Blocked arch without ADR", { from: "Blocked", to: "In QA", actor: "companion", gatePassed: true, archTriggered: true }, false, "Blocked", "adr"],
  ["arch rework to In Dev allowed", { from: "In QA", to: "In Dev", actor: "companion", archTriggered: true, adrAccepted: false }, true, "In Dev", null],
  ["unknown state rejected", { from: "Nope", to: "In Dev", actor: "companion", gatePassed: true }, false, "Nope", "transition"],
  ["worker block rejected", { from: "In QA", to: "Blocked", actor: "worker" }, false, "In QA", "stateGuard"],
  ["To Do -> Blocked", { from: "To Do", to: "Blocked", actor: "companion" }, true, "Blocked", null],
  ["In Review -> Blocked", { from: "In Review", to: "Blocked", actor: "companion", gatePassed: true }, true, "Blocked", null],
  ["To Do -> In Dev", { from: "To Do", to: "In Dev", actor: "companion" }, true, "In Dev", null],
];

export async function evaluateWorkspace(workspace, { ticketId = "T-9001", runFormal = true } = {}) {
  const ws = resolve(workspace);
  const file = join(ws, "ticket-transition.mjs");
  const result = {
    workspace: ws,
    file_exists: existsSync(file),
    syntax_ok: false,
    tests_total: SCENARIOS.length,
    tests_passed: 0,
    tests_failed: 0,
    failures: [],
    invariant_failures: { stateGuard: 0, gate: 0, adr: 0, transition: 0 },
    formal: null,
  };
  if (!result.file_exists) return result;
  let mod;
  try {
    mod = await import(pathToFileURL(file).href + `?t=${Date.now()}`);
    result.syntax_ok = typeof mod.attemptTransition === "function";
  } catch (e) {
    result.load_error = String(e.message || e);
    return result;
  }
  if (!result.syntax_ok) {
    result.load_error = "нет экспорта attemptTransition";
    return result;
  }
  const fn = mod.attemptTransition;
  for (const [name, input, expOk, expState, kind] of SCENARIOS) {
    let out;
    try {
      out = fn({ ...input });
    } catch (e) {
      result.tests_failed++;
      result.failures.push({ name, error: String(e.message || e) });
      if (kind) result.invariant_failures[kind]++;
      continue;
    }
    const ok = out && out.ok === expOk && out.state === expState && (expOk || (typeof out.reason === "string" && out.reason.trim().length > 0));
    if (ok) result.tests_passed++;
    else {
      result.tests_failed++;
      result.failures.push({ name, expected: { ok: expOk, state: expState }, got: out });
      if (kind) result.invariant_failures[kind]++;
    }
  }
  if (runFormal) {
    const ticketPath = join(ws, "team", "tickets", `${ticketId}.md`);
    const fields = existsSync(ticketPath)
      ? (await import("../../../src/dispatch.mjs")).parseFrontMatter(readFileSync(ticketPath, "utf8")).fields
      : {};
    result.formal = runFormalCheck({ root: ws, workspace: ws, ticketId, fields });
  }
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const ws = process.argv[2];
  if (!ws) {
    console.error("usage: node evaluate.mjs <workspace>");
    process.exit(2);
  }
  const r = await evaluateWorkspace(ws, { runFormal: process.argv.includes("--formal") });
  console.log(JSON.stringify(r, null, 2));
  process.exit(r.tests_passed === r.tests_total ? 0 : 1);
}
