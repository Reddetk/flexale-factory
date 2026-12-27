import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../../../../..");
const { attemptTransition } = await import(
  pathToFileURL(path.join(root, "ticket-transition.mjs")).href
);

const states = ["To Do", "In Dev", "In Review", "In QA", "Blocked", "Done"];
const allStates = [...states, "Unknown"];
const actors = ["companion", "worker", "other"];
const flags = [true, false];
const cases = Number.parseInt(process.env.PDD_CASES ?? "100", 10);
const seedText = process.env.PDD_SEED ?? "ticket-lifecycle";
const jobs = Math.max(1, Math.min(8, os.cpus().length));

let seed = 2166136261;
for (const ch of seedText) {
  seed ^= ch.charCodeAt(0);
  seed = Math.imul(seed, 16777619);
}
function random() {
  seed ^= seed << 13;
  seed ^= seed >>> 17;
  seed ^= seed << 5;
  return (seed >>> 0) / 4294967296;
}
function pick(values) {
  return values[Math.floor(random() * values.length)];
}

function tlaValue(value) {
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  if (typeof value === "string") return JSON.stringify(value);
  throw new Error(`Unsupported TLA value: ${String(value)}`);
}

function normalizeReason(output) {
  if (output.ok) {
    if (Object.prototype.hasOwnProperty.call(output, "reason")) {
      return { error: "successful result contains reason" };
    }
    return { reason: "" };
  }
  if (typeof output.reason !== "string" || output.reason.length === 0) {
    return { error: "refused result has an empty reason" };
  }
  return { reason: "refused" };
}

function recordCall(input) {
  const output = attemptTransition(input);
  const normalized = normalizeReason(output);
  if (normalized.error) {
    return { input, output, error: normalized.error };
  }
  return {
    input,
    output,
    record: {
      from: input.from,
      to: input.to,
      actor: input.actor,
      gatePassed: input.gatePassed,
      adrAccepted: input.adrAccepted,
      archTriggered: input.archTriggered,
      ok: output.ok,
      state: output.state,
      reason: normalized.reason,
    },
  };
}

function generatedTrace() {
  const length = 1 + Math.floor(random() * 8);
  const trace = [];
  let current = pick(states);
  for (let i = 0; i < length; i += 1) {
    const input = {
      from: current,
      to: pick(states),
      actor: pick(actors),
      gatePassed: pick(flags),
      adrAccepted: pick(flags),
      archTriggered: pick(flags),
    };
    const call = recordCall(input);
    trace.push(call);
    if (states.includes(call.output.state)) {
      current = call.output.state;
    }
  }
  return trace;
}

function fixedCall(input) {
  return recordCall({
    actor: "worker",
    gatePassed: false,
    adrAccepted: false,
    archTriggered: false,
    ...input,
  });
}

const edgeCases = [
  [fixedCall({ from: "In Dev", to: "In Review", actor: "companion", gatePassed: true })],
  [fixedCall({ from: "In Dev", to: "In Review", actor: "worker", gatePassed: true })],
  [fixedCall({ from: "In Dev", to: "In Review", actor: "companion", gatePassed: false })],
  [fixedCall({ from: "In QA", to: "Done", actor: "companion", gatePassed: true, archTriggered: true, adrAccepted: false })],
  [fixedCall({ from: "In QA", to: "Done", actor: "companion", gatePassed: true, archTriggered: true, adrAccepted: true })],
  [fixedCall({ from: "In Review", to: "In Dev", actor: "companion", archTriggered: true, adrAccepted: false })],
  [fixedCall({ from: "In Dev", to: "Blocked", actor: "companion", archTriggered: true, adrAccepted: false })],
  [fixedCall({ from: "Blocked", to: "In QA", actor: "companion", gatePassed: false })],
  [fixedCall({ from: "Blocked", to: "In QA", actor: "companion", gatePassed: true })],
  [fixedCall({ from: "Blocked", to: "In Review", actor: "companion", gatePassed: true })],
  [fixedCall({ from: "Done", to: "In Dev", actor: "companion", gatePassed: true })],
  [fixedCall({ from: "In Dev", to: "In Dev", actor: "companion", gatePassed: true })],
  [fixedCall({ from: "Unknown", to: "In Dev", actor: "companion", gatePassed: true })],
  [fixedCall({ from: "In Dev", to: "Unknown", actor: "companion", gatePassed: true })],
  [fixedCall({ from: "To Do", to: "In Dev", actor: "companion" })],
  [fixedCall({ from: "To Do", to: "In Review", actor: "companion", gatePassed: true })],
  [
    fixedCall({ from: "To Do", to: "In Dev", actor: "companion" }),
    fixedCall({ from: "In Dev", to: "In Review", actor: "companion", gatePassed: true }),
    fixedCall({ from: "In Review", to: "In QA", actor: "companion", gatePassed: true, archTriggered: true, adrAccepted: true }),
    fixedCall({ from: "In QA", to: "Done", actor: "companion", gatePassed: true, archTriggered: true, adrAccepted: true }),
  ],
];

const traces = [...edgeCases];
for (let i = 0; i < cases; i += 1) traces.push(generatedTrace());

function traceModule(trace, index) {
  const records = trace.map((call) => {
    const r = call.record;
    return `    [from |-> ${tlaValue(r.from)}, to |-> ${tlaValue(r.to)}, actor |-> ${tlaValue(r.actor)}, gatePassed |-> ${tlaValue(r.gatePassed)}, adrAccepted |-> ${tlaValue(r.adrAccepted)}, archTriggered |-> ${tlaValue(r.archTriggered)}, ok |-> ${tlaValue(r.ok)}, state |-> ${tlaValue(r.state)}, reason |-> ${tlaValue(r.reason)}]`;
  });
  return `---- MODULE Trace${index} ----
EXTENDS TicketLifecycle, Naturals, Sequences

Trace == <<
${records.join(",\n")}
>>

VARIABLE traceIndex
vars2 == <<ticketState, last, traceIndex>>

TraceInit == Init /\\ traceIndex = 0

TraceStep ==
    IF traceIndex < Len(Trace)
    THEN
        /\\ \\E from \\in InputStates :
           \\E to \\in InputStates :
           \\E actor \\in Actors :
           \\E gatePassed \\in BOOLEAN :
           \\E adrAccepted \\in BOOLEAN :
           \\E archTriggered \\in BOOLEAN :
               AttemptTransition(from, to, actor, gatePassed,
                                 adrAccepted, archTriggered)
               /\\ last'.from = Trace[traceIndex + 1].from
               /\\ last'.to = Trace[traceIndex + 1].to
               /\\ last'.actor = Trace[traceIndex + 1].actor
               /\\ last'.gatePassed = Trace[traceIndex + 1].gatePassed
               /\\ last'.adrAccepted = Trace[traceIndex + 1].adrAccepted
               /\\ last'.archTriggered = Trace[traceIndex + 1].archTriggered
               /\\ last'.ok = Trace[traceIndex + 1].ok
               /\\ last'.resultState = Trace[traceIndex + 1].state
               /\\ ticketState' = Trace[traceIndex + 1].state
               /\\ last'.reason = Trace[traceIndex + 1].reason
        /\\ traceIndex' = traceIndex + 1
    ELSE FALSE

TraceSpec == TraceInit /\\ [][TraceStep]_vars2
TraceIncomplete == traceIndex < Len(Trace)
====
`;
}

function pddKitCommand() {
  const fromEnv = process.env.PDD_KIT_BIN;
  if (fromEnv && existsSync(fromEnv)) return { cmd: process.execPath, prefix: [fromEnv] };
  const installed = path.join(os.homedir(), ".pdd-kit", "app", "bin", "pdd-kit.mjs");
  if (existsSync(installed)) return { cmd: process.execPath, prefix: [installed] };
  return { cmd: "pdd-kit", prefix: [] };
}

function runTlc(workdir, index) {
  const { cmd, prefix } = pddKitCommand();
  const tlaPath = path.join(workdir, `Trace${index}.tla`);
  const cfgPath = path.join(workdir, `Trace${index}.cfg`);
  return new Promise((resolve) => {
    const child = spawn(
      cmd,
      [...prefix, "tool", "tla", "tlc", tlaPath, "--config", cfgPath],
      { cwd: here, env: process.env, stdio: ["ignore", "pipe", "pipe"] },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", (error) => {
      resolve({ verdict: "error", output: `${stdout}\n${stderr}\n${error.message}` });
    });
    child.on("close", (status) => {
      if (status === 0 && stdout.includes("PASS:")) {
        resolve({ verdict: "pass", output: stdout });
      } else if (status === 1 && stdout.includes("COUNTEREXAMPLE:")) {
        resolve({ verdict: "counterexample", output: stdout });
      } else {
        resolve({ verdict: "error", output: `${stdout}\n${stderr}` });
      }
    });
  });
}

const workdir = path.join(here, `.replay-${process.pid}`);
mkdirSync(workdir, { recursive: true });
copyFileSync(
  path.resolve(here, "..", "TicketLifecycle.tla"),
  path.join(workdir, "TicketLifecycle.tla"),
);

let next = 0;
let replayed = 0;
let disagreements = 0;
const examples = [];

async function worker() {
  while (true) {
    const index = next;
    next += 1;
    if (index >= traces.length) return;
    const trace = traces[index];
    const invalid = trace.find((call) => call.error);
    if (invalid) {
      disagreements += 1;
      if (examples.length < 5) examples.push({ index, error: invalid.error });
      continue;
    }
    const moduleName = `Trace${index}`;
    writeFileSync(path.join(workdir, `${moduleName}.tla`), traceModule(trace, index));
    writeFileSync(
      path.join(workdir, `${moduleName}.cfg`),
      `SPECIFICATION TraceSpec\nINVARIANT TraceIncomplete\nCHECK_DEADLOCK FALSE\n`,
    );
    const result = await runTlc(workdir, index);
    if (result.verdict === "counterexample") {
      replayed += 1;
    } else if (result.verdict === "pass") {
      replayed += 1;
      disagreements += 1;
      if (examples.length < 5) examples.push({ index, error: "model has no matching trace" });
    } else {
      disagreements += 1;
      if (examples.length < 5) examples.push({ index, error: result.output.slice(-500) });
    }
  }
}

try {
  await Promise.all(Array.from({ length: jobs }, () => worker()));
} finally {
  rmSync(workdir, { recursive: true, force: true });
}

console.log(`replayed ${replayed} of ${traces.length} traces with ${disagreements} disagreements`);
console.log(JSON.stringify({
  cases,
  edge_cases: edgeCases.length,
  disagreements,
  replayed,
  examples,
}));
