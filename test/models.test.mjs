import { test } from "node:test";
import assert from "node:assert/strict";
import { parseAlias, resolveAlias, checkModelsConfig } from "../src/models.mjs";

const cfg = {
  tiers: ["free", "low", "mid", "high"],
  aliases: {
    "llm:mid:text+tools": {
      min_context: 200000,
      chain: ["x/small", "x/no-tools", "go/ok", "go/spare"],
    },
    "llm:free:cv": {
      chain: ["x/novision", "local/qwen4"],
    },
  },
};

const model = (providerID, id, extra = {}) => ({
  providerID,
  id,
  status: "active",
  enabled: true,
  capabilities: { input: ["text"], tools: true },
  limit: { context: 1000000 },
  ...extra,
});

const catalog = [
  model("x", "small", { limit: { context: 1000 } }),
  model("x", "no-tools", { capabilities: { input: ["text"], tools: false } }),
  model("go", "ok"),
  model("go", "spare"),
  model("x", "novision"),
  model("local", "qwen4", { capabilities: { input: ["text", "image"], tools: true }, limit: { context: 32768 } }),
];

test("parseAlias: tier + capabilities", () => {
  const a = parseAlias("llm:mid:text+cv+tools", cfg.tiers);
  assert.equal(a.tier, "mid");
  assert.equal(a.requireTools, true);
  assert.deepEqual(a.requireInput.sort(), ["image", "text"]);
  assert.throws(() => parseAlias("gpt:high:text", cfg.tiers));
  assert.throws(() => parseAlias("llm:mid:smell", cfg.tiers));
  assert.throws(() => parseAlias("llm:ultra:text", cfg.tiers));
});

test("resolveAlias: goes down the chain and skips unfit models", () => {
  const r = resolveAlias(catalog, cfg, "llm:mid:text+tools");
  assert.equal(r.model, "go/ok");
  assert.equal(r.skipped.length, 2);
  assert.equal(r.skipped[0].id, "x/small");
  assert.equal(r.skipped[1].id, "x/no-tools");
});

test("resolveAlias: vision alias picks image-capable model", () => {
  const r = resolveAlias(catalog, cfg, "llm:free:cv");
  assert.equal(r.model, "local/qwen4");
  assert.equal(r.skipped[0].id, "x/novision");
});

test("resolveAlias: throws when nothing fits, listing why", () => {
  assert.throws(
    () => resolveAlias(catalog.filter((m) => m.id !== "ok" && m.id !== "spare"), cfg, "llm:mid:text+tools"),
    /не разрешился.*x\/small.*x\/no-tools/,
  );
  assert.throws(() => resolveAlias(catalog, cfg, "llm:free:text"), /не описан/);
});

test("named alias: custom name with capability and user assignment override", () => {
  const cfg2 = {
    tiers: ["free", "low", "mid", "high"],
    aliases: {
      "ba-llm": { capability: "llm:mid:text+tools", chain: ["go/ok"] },
      "llm:free:cv": { chain: ["local/qwen4"] },
    },
    assignments: {},
  };
  assert.equal(resolveAlias(catalog, cfg2, "ba-llm").model, "go/ok");
  cfg2.assignments["ba-llm"] = "go/spare";
  const r = resolveAlias(catalog, cfg2, "ba-llm");
  assert.equal(r.model, "go/spare");
  assert.equal(r.assigned, true);
  cfg2.assignments["ba-llm"] = "x/no-tools";
  assert.throws(() => resolveAlias(catalog, cfg2, "ba-llm"), /не разрешился/);
  const chk = checkModelsConfig(cfg2, catalog);
  assert.equal(chk.ok, false);
  delete cfg2.assignments["ba-llm"];
  assert.equal(checkModelsConfig(cfg2, catalog).ok, true);
});

test("checkModelsConfig: collects all aliases or errors", () => {
  const ok = checkModelsConfig(cfg, catalog);
  assert.equal(ok.ok, true);
  assert.equal(ok.results.length, 2);
  const bad = checkModelsConfig(cfg, catalog.filter((m) => m.id !== "ok" && m.id !== "spare"));
  assert.equal(bad.ok, false);
  assert.equal(bad.errors.length, 1);
});
