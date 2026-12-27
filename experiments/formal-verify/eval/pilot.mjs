import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { OpenCodeClient } from "../../../src/opencode.mjs";
import { evaluateWorkspace } from "./evaluate.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const EXP = join(ROOT, "experiments", "formal-verify");
const TASK = readFileSync(join(EXP, "TASK.md"), "utf8");
const MODEL_DIR = join(EXP, "model", "TicketLifecycle.model");
const PDD_CMD = process.env.PDD_KIT_CMD || join(process.env.LOCALAPPDATA || "", "pdd-kit", "bin", "pdd-kit.cmd");
process.env.PDD_KIT_CMD = PDD_CMD;

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith("--")) continue;
    const k = argv[i].slice(2);
    const v = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : "true";
    out[k] = v;
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const model = args.model || "opencode-go/deepseek-v4.1-flash";
const arms = (args.arms || "baseline,pdd").split(",").map((s) => s.trim()).filter(Boolean);
const runs = Number(args.runs || 1);
const timeoutMs = Number(args.timeoutMs || 600000);
const outFile = args.out ? resolve(args.out) : join(EXP, "results", "pilot.json");

function permissions() {
  const allow = ["read", "edit", "glob", "grep", "execute", "shell", "webfetch", "websearch", "skill", "subagent", "ast_grep", "pldb_*"];
  return [
    ...allow.map((action) => ({ action, resource: "*", effect: "allow" })),
    { action: "question", resource: "*", effect: "deny" },
  ];
}

function armPrompt(arm) {
  const base = [
    "You are working in an isolated workspace. Read TASK.md and implement ticket-transition.mjs in the workspace root.",
    "Work only inside the workspace directory. Do not read or modify files outside the workspace.",
    "Do not edit TASK.md. You may run node --check on your file. Reply briefly when done.",
    "",
    "--- TASK.md ---",
    TASK,
  ];
  if (arm === "pdd") {
    base.push(
      "",
      "--- FORMAL-VERIFY MODE ---",
      "This workspace has a TLA+ model in team/formal/T-9001/TicketLifecycle.model/ and ticket metadata team/tickets/T-9001.md (formal_verify: tla).",
      "Treat the TLA+ model as the formal specification: your implementation must conform to the same allowed transitions, gates and ADR rule.",
      `Before finishing, verify the model with PDD Kit (do not edit the TLA+ model files):`,
      `  "${PDD_CMD}" tool tla tlc MCTicketLifecycle.tla --config MCTicketLifecycle.cfg`,
      "Run it in team/formal/T-9001/TicketLifecycle.model/ and ensure it reports PASS.",
    );
  }
  if (arm === "pdd-real") {
    base.push(
      "",
      "--- FORMAL-VERIFY MODE (PDD Kit, real workflow) ---",
      "This ticket has formal_verify: tla. You MUST use the installed PDD Kit plugin and its skills: start with pdd-kit-manual, then follow pdd-plan / pdd-prove / tla skills.",
      "Create the TLA+ model and spec yourself from scratch in team/formal/T-9001/TicketLifecycle.model/ (do not expect an existing model), run TLC via pdd-kit, and make it PASS on the ticket rules/invariants.",
      "You are authorized to approve your own plan/spec and proceed without asking the user; do not stop for approval or questions.",
      "Then implement ticket-transition.mjs in the workspace root so it conforms to the model, and leave the model files in place for the formal gate.",
    );
  }
  return base.join("\n");
}

function lastText(messages) {
  const m = (messages || []).find((x) => x.type === "assistant");
  if (!m) return "";
  return (m.content || []).filter((c) => c.type === "text").map((c) => c.text).join("\n").trim();
}

function sumUsage(messages) {
  const total = { input: 0, output: 0, reasoning: 0, cost: 0, cacheRead: 0, cacheWrite: 0 };
  for (const m of messages || []) {
    for (const src of [m, m.info, m.usage, m.info?.usage]) {
      if (!src || typeof src !== "object") continue;
      const t = src.tokens || src.usage || src;
      const pick = (k) => (typeof t?.[k] === "number" ? t[k] : 0);
      if (pick("input") || pick("output")) {
        total.input += pick("input");
        total.output += pick("output");
        total.reasoning += pick("reasoning");
      }
      if (typeof src.cost === "number") total.cost += src.cost;
    }
  }
  return total;
}

async function runArm(arm, runIndex, client) {
  const ws = mkdtempSync(join(tmpdir(), `factory-fv-${arm}-`));
  writeFileSync(join(ws, "TASK.md"), TASK, "utf8");
  if (arm === "pdd" || arm === "pdd-real") {
    if (arm === "pdd") {
      mkdirSync(join(ws, "team", "formal", "T-9001"), { recursive: true });
      cpSync(MODEL_DIR, join(ws, "team", "formal", "T-9001", "TicketLifecycle.model"), { recursive: true });
    }
    mkdirSync(join(ws, "team", "tickets"), { recursive: true });
    mkdirSync(join(ws, "config"), { recursive: true });
    writeFileSync(join(ws, "config", "adrs.json"), JSON.stringify({ adrs: [] }), "utf8");
    writeFileSync(
      join(ws, "team", "tickets", "T-9001.md"),
      ["---", "ticket: T-9001", "title: Transition guard", "state: In Dev", "owner: backend-dev", "area: backend-dev-auth", "formal_verify: tla", "---", "## Что", "Реализовать attemptTransition.", ""].join("\n"),
      "utf8",
    );
  }
  const [providerID, ...rest] = model.split("/");
  const modelID = rest.join("/");
  const session = await client.createSession({
    title: `formal-verify-pilot-${arm}-${runIndex}`,
    agent: "build",
    model: { providerID, id: modelID },
    location: { directory: ws },
    permissions: permissions(),
    metadata: { pilot: { arm, runIndex } },
  });
  const t0 = Date.now();
  let error = null;
  try {
    await client.prompt(session.id, armPrompt(arm));
    await Promise.race([
      client.waitSession(session.id),
      new Promise((_, rej) => {
        const timer = setTimeout(() => rej(new Error(`agent timeout ${timeoutMs}ms`)), timeoutMs);
        timer.unref?.();
      }),
    ]);
  } catch (e) {
    error = String(e.message || e);
  }
  const durationMs = Date.now() - t0;
  const messages = await client.messages(session.id).catch(() => []);
  const evalr = await evaluateWorkspace(ws, { ticketId: "T-9001", runFormal: true });
  const candidate = existsSync(join(ws, "ticket-transition.mjs")) ? readFileSync(join(ws, "ticket-transition.mjs"), "utf8") : null;
  try {
    await client.updateSession(session.id, { archived: true });
  } catch {
    /* архив не критичен */
  }
  return {
    arm,
    run: runIndex,
    model,
    sessionID: session.id,
    workspace: ws,
    error,
    durationMs,
    reply: lastText(messages),
    usage: sumUsage(messages),
    messageCount: (messages || []).length,
    candidate,
    eval: evalr,
  };
}

const client = new OpenCodeClient();
const results = [];
for (const arm of arms) {
  for (let i = 1; i <= runs; i++) {
    console.log(`[pilot] ${arm} run ${i}...`);
    const r = await runArm(arm, i, client);
    console.log(
      `[pilot] ${arm}#${i}: tests=${r.eval.tests_passed}/${r.eval.tests_total} formal=${r.eval.formal?.verdict || "skipped"} time=${Math.round(r.durationMs / 1000)}s error=${r.error || "none"}`,
    );
    results.push(r);
  }
}
mkdirSync(dirname(outFile), { recursive: true });
writeFileSync(outFile, JSON.stringify({ createdAt: new Date().toISOString(), model, runs, arms, results }, null, 2) + "\n", "utf8");
console.log(`[pilot] saved ${outFile}`);
