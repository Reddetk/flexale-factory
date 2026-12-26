import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseFrontMatter } from "./dispatch.mjs";
import { PlanePagesClient, planePagesConfigFromEnv } from "./plane-pages.mjs";

export function escapeHtml(s) {
  return String(s || "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
}

export function markdownLite(md) {
  const text = String(md || "");
  const blocks = [];
  const lines = text.split(/\r?\n/);
  let inCode = false;
  let code = [];
  let buf = [];
  const flush = () => {
    if (buf.length) {
      blocks.push(`<p>${buf.map(escapeHtml).join("<br>")}</p>`);
      buf = [];
    }
  };
  for (const line of lines) {
    if (/^```/.test(line)) {
      if (inCode) {
        blocks.push(`<pre><code>${escapeHtml(code.join("\n"))}</code></pre>`);
        code = [];
        inCode = false;
      } else {
        flush();
        inCode = true;
      }
      continue;
    }
    if (inCode) {
      code.push(line);
      continue;
    }
    const h = /^(#{1,4})\s+(.*)$/.exec(line);
    if (h) {
      flush();
      const n = h[1].length;
      blocks.push(`<h${n}>${escapeHtml(h[2])}</h${n}>`);
      continue;
    }
    if (!line.trim()) {
      flush();
      continue;
    }
    buf.push(line);
  }
  if (inCode && code.length) blocks.push(`<pre><code>${escapeHtml(code.join("\n"))}</code></pre>`);
  flush();
  return blocks.join("\n");
}

export function renderTicketDoc(workspace, ticketId) {
  const file = join(workspace, "team", "tickets", `${ticketId}.md`);
  if (!existsSync(file)) throw new Error(`docs: нет тикета ${file}`);
  const raw = readFileSync(file, "utf8");
  const { fields, body } = parseFrontMatter(raw);
  let planHtml = "";
  let planRef = fields.plan_ref;
  if (planRef) {
    planRef = String(planRef).replace(/^"|"$/g, "");
    const p = join(workspace, planRef);
    if (existsSync(p)) planHtml = `<h2>План (${escapeHtml(planRef)})</h2>${markdownLite(readFileSync(p, "utf8").replace(/^---[\s\S]*?---\r?\n?/, ""))}`;
  }
  const title = String(fields.title || ticketId).replace(/^"|"$/g, "");
  const meta = ["ticket", "type", "owner", "area", "state", "priority", "reviewed_by", "verifier"]
    .filter((k) => fields[k])
    .map((k) => `<li><b>${escapeHtml(k)}:</b> ${escapeHtml(fields[k])}</li>`)
    .join("");
  return {
    name: `${ticketId} — ${title}`,
    ticketId,
    title,
    descriptionHtml: `<h1>${escapeHtml(ticketId)} — ${escapeHtml(title)}</h1><ul>${meta}</ul><h2>Тикет</h2>${markdownLite(body)}${planHtml}`,
  };
}

export function renderAdrDoc(workspace, adrId) {
  const file = join(workspace, "team", "adr", `${adrId}.md`);
  if (!existsSync(file)) throw new Error(`docs: нет ADR ${file}`);
  const raw = readFileSync(file, "utf8");
  const { fields, body } = parseFrontMatter(raw);
  const title = String(fields.title || adrId).replace(/^"|"$/g, "");
  return {
    name: `${adrId} — ${title}`,
    adrId,
    title,
    descriptionHtml: `<h1>${escapeHtml(adrId)} — ${escapeHtml(title)}</h1><p><b>status:</b> ${escapeHtml(fields.status || "")} · <b>author:</b> ${escapeHtml(fields.author || "")} · <b>reviewer:</b> ${escapeHtml(fields.reviewer || "")}</p>${markdownLite(body)}`,
  };
}

export function renderHomeDoc(projectName, extra = "") {
  return {
    name: `${projectName} — Project Home`,
    descriptionHtml: `<h1>${escapeHtml(projectName)} — Project Home</h1><p>Документация проекта ведётся в Plane Project Pages (генерируется docs:publish / project:init).</p>${extra ? markdownLite(extra) : ""}`,
  };
}

export async function publishDocs({ workspace, pagesCfg = planePagesConfigFromEnv(process.env), projectId, tickets = [], adrs = [], home = null }) {
  if (!pagesCfg.email || !pagesCfg.password) throw new Error("docs:publish: нужны PLANE_ADMIN_EMAIL/PLANE_ADMIN_PASSWORD");
  if (!projectId) throw new Error("docs:publish: нужен projectId");
  const pages = await new PlanePagesClient({ ...pagesCfg, baseUrl: pagesCfg.baseUrl }).login();
  const published = [];
  if (home) {
    const r = await pages.ensurePage(projectId, { name: home.name, descriptionHtml: home.descriptionHtml });
    published.push({ kind: "home", name: home.name, id: r.page?.id, created: r.created });
  }
  for (const id of tickets) {
    const doc = renderTicketDoc(workspace, id);
    const r = await pages.ensurePage(projectId, { name: doc.name, descriptionHtml: doc.descriptionHtml });
    published.push({ kind: "ticket", name: doc.name, id: r.page?.id, created: r.created });
  }
  for (const id of adrs) {
    const doc = renderAdrDoc(workspace, id);
    const r = await pages.ensurePage(projectId, { name: doc.name, descriptionHtml: doc.descriptionHtml });
    published.push({ kind: "adr", name: doc.name, id: r.page?.id, created: r.created });
  }
  return { ok: true, published };
}
