#!/usr/bin/env node
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import { existsSync } from "node:fs";
import { loadJson, checkModelsConfig, loadLiveCatalog } from "./models.mjs";
import { loadJsonFile, validateWorkplaces, loadKnownMcp } from "./workplaces.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith("--")) {
        flags[key] = next;
        i++;
      } else flags[key] = true;
    } else positional.push(a);
  }
  return { positional, flags };
}

function catalogFromFlags(flags) {
  if (flags.catalog) return loadJson(resolve(flags.catalog));
  return loadLiveCatalog();
}

function fmtModel(r) {
  const cost = r.cost ? `${r.cost.input}/${r.cost.output} $/1M` : "локальная/бесплатная";
  const ctx = r.context ? `${Math.round(r.context / 1000)}k ctx` : "ctx ?";
  return `${r.alias} -> ${r.model} (${r.input.join("+")}${r.tools ? ", tools" : ""}, ${ctx}, ${cost})` +
    (r.skipped.length ? ` [fallback: ${r.skipped.map((s) => s.id).join(", ")}]` : "");
}

function cmdModelsCheck(flags) {
  const cfg = loadJson(resolve(flags.config || join(ROOT, "config", "models.json")));
  const res = checkModelsConfig(cfg, catalogFromFlags(flags));
  for (const r of res.results) console.log(`[ok] ${fmtModel(r)}`);
  for (const e of res.errors) console.log(`[FAIL] ${e}`);
  console.log(`\n${res.results.length} алиас(ов), ошибок: ${res.errors.length}`);
  return res.ok ? 0 : 1;
}

function cmdWorkplacesCheck(flags) {
  const cfg = loadJsonFile(resolve(flags.config || join(ROOT, "config", "workplaces.json")));
  const modelsCfg = loadJson(resolve(flags.models || join(ROOT, "config", "models.json")));
  const ocPath = resolve(flags["opencode-config"] || join(process.env.USERPROFILE || process.env.HOME || "", ".config", "opencode", "opencode.json"));
  const knownMcp = existsSync(ocPath) ? loadKnownMcp(ocPath) : null;
  if (!knownMcp) console.log(`[warn] не прочитан конфиг OpenCode ${ocPath}; MCP не проверялись`);
  const res = validateWorkplaces(cfg, { aliases: Object.keys(modelsCfg.aliases || {}), knownMcp });
  const byDept = {};
  for (const s of res.slots) byDept[s.department] = (byDept[s.department] || 0) + 1;
  console.log(`[${res.ok ? "ok" : "FAIL"}] штат: ${cfg.positions.length} позиций, ${res.slots.length} слотов; по отделам: ${Object.entries(byDept).map(([d, n]) => `${d}=${n}`).join(", ")}`);
  if (knownMcp) console.log(`[ok] известные MCP: ${knownMcp.join(", ")}`);
  for (const e of res.errors) console.log(`[FAIL] ${e}`);
  return res.ok ? 0 : 1;
}

function cmdWorkplacesList(flags) {
  const cfg = loadJsonFile(resolve(flags.config || join(ROOT, "config", "workplaces.json")));
  const res = validateWorkplaces(cfg);
  for (const s of res.slots) {
    console.log(`${s.id}\t${s.department}\t${s.model}\tmcp=[${s.mcp.join(",")}]\tshell=${s.shell.length}\tTeach`);
  }
  return res.ok ? 0 : 1;
}

const { positional, flags } = parseArgs(process.argv.slice(2));
const cmd = positional[0] || "check";
let code = 0;
if (cmd === "models:check") code = cmdModelsCheck(flags);
else if (cmd === "workplaces:check") code = cmdWorkplacesCheck(flags);
else if (cmd === "workplaces:list") code = cmdWorkplacesList(flags);
else if (cmd === "check") {
  code = cmdModelsCheck(flags);
  const w = cmdWorkplacesCheck(flags);
  code = code || w;
} else {
  console.error("Команды: check | models:check | workplaces:check | workplaces:list");
  code = 2;
}
process.exit(code);
