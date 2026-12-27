import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkR07, detectArchTriggers, referencedAdrs } from "../src/r07.mjs";
import { Dispatcher } from "../src/dispatch.mjs";

test("detectArchTriggers: keywords, explicit fields, ADR ticket exemption; referencedAdrs", () => {
  assert.equal(detectArchTriggers({ fields: { title: "Правка подписи" } }).triggered, false);
  assert.equal(detectArchTriggers({ fields: { title: "Сквозной bootstrap локального Plane" } }).triggered, true);
  assert.equal(detectArchTriggers({ fields: { title: "Новый модуль биллинга" } }).triggered, true);
  assert.equal(detectArchTriggers({ fields: { title: "Задача", arch_triggers: "new-module" } }).triggered, true);
  assert.equal(detectArchTriggers({ fields: { title: "Задача", adr_required: "true" } }).triggered, true);
  assert.equal(detectArchTriggers({ fields: { title: "Новый модуль", type: "adr" } }).triggered, false);
  assert.deepEqual(referencedAdrs({ ticketText: "см. ADR-0001 и ADR-0002", planText: "ADR-0002", fields: {} }).sort(), ["ADR-0001", "ADR-0002"]);
});

test("checkR07: requires Accepted ADR for architecture trigger; plan reference works; Proposed rejected", () => {
  const dir = mkdtempSync(join(tmpdir(), "factory-r07-"));
  try {
    mkdirSync(join(dir, "team", "tickets"), { recursive: true });
    mkdirSync(join(dir, "team", "plans"), { recursive: true });
    mkdirSync(join(dir, "config"), { recursive: true });
    const adrs = { adrs: [{ id: "ADR-9001", status: "Accepted" }, { id: "ADR-9002", status: "Proposed" }] };
    writeFileSync(join(dir, "config", "adrs.json"), JSON.stringify(adrs), "utf8");
    const writeTicket = (extra = "", body = "## Что\nОбычная правка.\n") => {
      writeFileSync(join(dir, "team", "tickets", "T-9001.md"), `---\nticket: T-9001\ntitle: "${extra ? "Новый модуль" : "Правка подписи"}"\nstate: In Dev\n${extra}---\n${body}`, "utf8");
    };
    writeTicket();
    let r = checkR07({ workspace: dir, ticketRel: "team/tickets/T-9001.md", adrsPath: join(dir, "config", "adrs.json") });
    assert.equal(r.triggered, false);
    assert.equal(r.ok, true);

    writeTicket("arch_triggers: new-module\n");
    writeFileSync(join(dir, "team", "plans", "P-9001.md"), "# plan\nобычный план\n", "utf8");
    writeTicket("arch_triggers: new-module\nplan_ref: team/plans/P-9001.md\n");
    r = checkR07({ workspace: dir, ticketRel: "team/tickets/T-9001.md", adrsPath: join(dir, "config", "adrs.json") });
    assert.equal(r.triggered, true);
    assert.equal(r.ok, false);
    assert.match(r.errors.join(" "), /R-07.*Accepted ADR/);

    writeTicket("arch_triggers: new-module\nadr: ADR-9002\nplan_ref: team/plans/P-9001.md\n");
    r = checkR07({ workspace: dir, ticketRel: "team/tickets/T-9001.md", adrsPath: join(dir, "config", "adrs.json") });
    assert.equal(r.ok, false);
    assert.match(r.errors.join(" "), /ADR-9002=Proposed/);

    writeTicket("arch_triggers: new-module\nadr: ADR-9001\nplan_ref: team/plans/P-9001.md\n");
    r = checkR07({ workspace: dir, ticketRel: "team/tickets/T-9001.md", adrsPath: join(dir, "config", "adrs.json") });
    assert.equal(r.ok, true);
    assert.deepEqual(r.accepted, ["ADR-9001"]);

    // ссылка ADR-9001 в плане тоже принимается
    writeTicket("adr_required: true\nplan_ref: team/plans/P-9001.md\n");
    writeFileSync(join(dir, "team", "plans", "P-9001.md"), "# plan\nРешение по ADR-9001\n", "utf8");
    r = checkR07({ workspace: dir, ticketRel: "team/tickets/T-9001.md", adrsPath: join(dir, "config", "adrs.json") });
    assert.equal(r.ok, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Dispatcher blocks phase when R-07 not satisfied (phase=blocked, state not advanced)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "factory-r07-disp-"));
  try {
    mkdirSync(join(dir, "team", "tickets"), { recursive: true });
    mkdirSync(join(dir, "config"), { recursive: true });
    writeFileSync(join(dir, "config", "adrs.json"), JSON.stringify({ adrs: [] }), "utf8");
    writeFileSync(
      join(dir, "team", "tickets", "T-9001.md"),
      '---\nticket: T-9001\ntitle: "Новый модуль оплаты"\nstate: In Dev\narch_triggers: new-module\n---\n## Что\nНовый модуль.\n',
      "utf8",
    );
    const dispatcher = new Dispatcher({
      root: dir,
      workspace: dir,
      slots: [],
      factory: { stateDir: "state", stateToPhase: { "In Dev": "build" }, advance: { build: "In Review" } },
      client: null,
      gate: () => ({ ok: true, output: "" }),
      log: () => {},
    });
    await assert.rejects(() => dispatcher.runPhase("T-9001", "build"), /R-07/);
    const run = JSON.parse(readFileSync(join(dir, "state", "runs", "T-9001.json"), "utf8"));
    assert.equal(run.phases.build.status, "blocked");
    assert.match(run.phases.build.error, /R-07/);
    const ticket = readFileSync(join(dir, "team", "tickets", "T-9001.md"), "utf8");
    assert.match(ticket, /state: In Dev/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("protocol_gate.py self-test passes including R-07 cases", () => {
  const r = spawnSync("python", ["workspace-template/tools/protocol_gate.py", "--self-test"], { encoding: "utf8" });
  assert.equal(r.status, 0, (r.stdout || "") + (r.stderr || ""));
  assert.match(r.stdout, /SELF-TEST ok/);
});
