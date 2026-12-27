import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseFormalVerdict, runPddKitTla } from "../../../src/formal.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const MODEL_DIR = join(ROOT, "experiments", "formal-verify", "model", "TicketLifecycle.model");
const PDD_CMD = process.env.PDD_KIT_CMD || join(process.env.LOCALAPPDATA || "", "pdd-kit", "bin", "pdd-kit.cmd");

const MUTANTS = [
  {
    id: "remove-build-gate",
    description: "BuildPass разрешён без gates[\"build\"]",
    apply(text) {
      return text.replace(/(BuildPass ==\n[\s\S]*?)(  \/\\ gates\["build"\]\n)([\s\S]*?AcceptPass)/, "$1$3");
    },
  },
  {
    id: "remove-merge-gate",
    description: "MergePass разрешён без gates[\"merge\"]",
    apply(text) {
      return text.replace(/(MergePass ==\n[\s\S]*?)(  \/\\ gates\["merge"\]\n)([\s\S]*?AcceptPass)/, "$1$3");
    },
  },
  {
    id: "remove-accept-gate",
    description: "AcceptPass разрешён без gates[\"accept\"]",
    apply(text) {
      return text.replace(/(AcceptPass ==\n[\s\S]*?)(  \/\\ gates\["accept"\]\n)([\s\S]*?Rework)/, "$1$3");
    },
  },
  {
    id: "remove-adr-guard",
    description: "BuildPass не проверяет (~arch \\/ adr)",
    apply(text) {
      return text.replace('  /\\ (~arch \\/ adr)\n  /\\ actor\' = "companion"\n  /\\ state\' = "In Review"', '  /\\ TRUE\n  /\\ actor\' = "companion"\n  /\\ state\' = "In Review"');
    },
  },
  {
    id: "worker-moves-start",
    description: "Start двигает To Do -> In Dev от имени worker",
    apply(text) {
      return text.replace(/(Start ==\n[\s\S]*?)  \/\\ actor' = "companion"([\s\S]*?BuildPass)/, '$1  /\\ actor\' = "worker"$2');
    },
  },
];

function runOne(dir) {
  return runPddKitTla({
    command: PDD_CMD,
    cwd: dir,
    spec: "MCTicketLifecycle.tla",
    config: "MCTicketLifecycle.cfg",
    timeoutMs: 120000,
  });
}

const results = [];
const baseDir = mkdtempSync(join(tmpdir(), "fv-mutants-base-"));
try {
  cpSync(MODEL_DIR, baseDir, { recursive: true });
  const baseRun = runOne(baseDir);
  results.push({
    id: "baseline-valid",
    description: "Исходная модель должна пройти TLC",
    changed: true,
    exitCode: baseRun.status ?? null,
    verdict: parseFormalVerdict(baseRun.stdout, baseRun.status),
    expected: "pass",
    ok: parseFormalVerdict(baseRun.stdout, baseRun.status) === "pass",
    output: baseRun.stdout.slice(0, 400),
  });
  for (const m of MUTANTS) {
    const dir = mkdtempSync(join(tmpdir(), `fv-mutant-${m.id}-`));
    try {
      cpSync(MODEL_DIR, dir, { recursive: true });
      const srcPath = join(dir, "TicketLifecycle.tla");
      const before = readFileSync(srcPath, "utf8");
      const after = m.apply(before);
      writeFileSync(srcPath, after, "utf8");
      const changed = after !== before;
      const t0 = Date.now();
      const r = runOne(dir);
      const verdict = changed ? parseFormalVerdict(r.stdout, r.status) : "not-mutated";
      results.push({
        id: m.id,
        description: m.description,
        changed,
        durationMs: Date.now() - t0,
        exitCode: r.status ?? null,
        verdict,
        expected: "counterexample",
        ok: verdict === "counterexample",
        output: r.stdout.slice(0, 500),
      });
      console.log(`[mutant] ${m.id}: changed=${changed} verdict=${verdict} exit=${r.status}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
} finally {
  rmSync(baseDir, { recursive: true, force: true });
}

const out = {
  createdAt: new Date().toISOString(),
  model: "experiments/formal-verify/model/TicketLifecycle.model",
  total: results.length - 1,
  caught: results.filter((r) => r.expected === "counterexample" && r.ok).length,
  results,
};
const outFile = join(ROOT, "experiments", "formal-verify", "results", "model-mutants.json");
writeFileSync(outFile, JSON.stringify(out, null, 2) + "\n", "utf8");
console.log(`[mutant] caught ${out.caught}/${out.total}; saved ${outFile}`);
