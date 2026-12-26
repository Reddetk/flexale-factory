import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { markdownLite, renderHomeDoc, renderTicketDoc, renderAdrDoc } from "../src/docs-sync.mjs";

test("docs-sync: markdownLite escapes HTML, renders headings/pre, ticket/plan/ADR/home", () => {
  assert.match(markdownLite("# H1\n\n<script>x</script>"), /<h1>H1<\/h1>/);
  assert.match(markdownLite("```\nconst a = 1 < 2;\n```"), /<pre><code>const a = 1 &lt; 2;<\/code><\/pre>/);
  assert.doesNotMatch(markdownLite("<script>alert(1)</script>"), /<script>/);
  const dir = mkdtempSync(join(tmpdir(), "factory-docs-"));
  try {
    mkdirSync(join(dir, "team", "tickets"), { recursive: true });
    mkdirSync(join(dir, "team", "plans"), { recursive: true });
    mkdirSync(join(dir, "team", "adr"), { recursive: true });
    writeFileSync(
      join(dir, "team", "tickets", "T-9001.md"),
      '---\nticket: T-9001\ntitle: "Тест документации"\nstate: Done\nowner: backend-dev\nplan_ref: "team/plans/P-0001.md"\n---\n## Что\n\nСделано <ok>.\n',
      "utf8",
    );
    writeFileSync(join(dir, "team", "plans", "P-0001.md"), "---\nplan: P-0001\n---\n# План\n\n- шаг 1\n", "utf8");
    writeFileSync(
      join(dir, "team", "adr", "ADR-0001.md"),
      '---\nadr: ADR-0001\ntitle: "Решение"\nstatus: Accepted\nauthor: architect-solution\nreviewer: architect-review\n---\n## Контекст\n\nТекст.\n',
      "utf8",
    );
    const t = renderTicketDoc(dir, "T-9001");
    assert.equal(t.name, "T-9001 — Тест документации");
    assert.match(t.descriptionHtml, /<h1>T-9001 — Тест документации<\/h1>/);
    assert.match(t.descriptionHtml, /Сделано &lt;ok&gt;/);
    assert.match(t.descriptionHtml, /План \(team\/plans\/P-0001\.md\)/);
    const a = renderAdrDoc(dir, "ADR-0001");
    assert.equal(a.name, "ADR-0001 — Решение");
    assert.match(a.descriptionHtml, /status:<\/b> Accepted/);
    assert.match(renderHomeDoc("Factory").descriptionHtml, /Factory — Project Home/);
    assert.throws(() => renderTicketDoc(dir, "T-9999"), /нет тикета/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
