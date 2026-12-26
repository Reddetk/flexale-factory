import { test } from "node:test";
import assert from "node:assert/strict";
import { validateDocsConfig, validateProjectDocs } from "../src/docs.mjs";

const cfg = { provider: "plane-pages", requiredPages: ["Project Home"], createOnInit: true };

test("docs: config requires plane-pages provider and Project Home", () => {
  assert.equal(validateDocsConfig(cfg).ok, true);
  assert.equal(validateDocsConfig({ ...cfg, provider: "docmost" }).ok, false);
  assert.equal(validateDocsConfig({ ...cfg, requiredPages: [] }).ok, false);
  assert.equal(validateDocsConfig({ ...cfg, createOnInit: false }).ok, false);
});

test("docs: live project pages must include required pages", () => {
  assert.equal(validateProjectDocs([{ name: "Idea — Project Home" }], cfg).ok, true);
  assert.equal(validateProjectDocs([{ name: "Kanban" }], cfg).ok, false);
  assert.equal(validateProjectDocs([], cfg).ok, false);
});
