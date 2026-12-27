import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

// R-07: архитектурный триггер требует Accepted ADR со ссылкой в тикете или плане.
export const R07_TRIGGER_RE = /(нов[а-яё]*\s+модул|new\s+module|контракт[а-яё]*\s+api|api[-\s]?contract|смен[а-яё]*\s+хранилищ|хранилищ[а-яё]*|схем[а-яё]*\s+данных|миграц[а-яё]*|migration|аутентификац[а-яё]*|(?<![-\w])auth(?![-\w])|безопасност[а-яё]*|(?<![-\w])security(?![-\w])|\bпдн\b|персональн[а-яё]*\s+данн|инфраструктур[а-яё]*|(?<![-\w])infra(?![-\w])|(?<![-\w])deploy(?![-\w])|разв[её]рт[а-яё]*|(?<![-\w])bootstrap(?![-\w])|(?<![-\w])nfr(?![-\w])|(?<![-\w])sla(?![-\w])|отклонени[а-яё]*\s+от\s+принцип)/i;

function truthy(v) {
  if (v === true || v === 1) return true;
  return /^(true|yes|1|да)$/i.test(String(v ?? "").trim());
}

function parseFields(text) {
  const m = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!m) return { fields: {}, body: text };
  const fields = {};
  for (const line of m[1].split(/\r?\n/)) {
    if (!line || /^\s/.test(line) || line.trim().startsWith("#")) continue;
    const i = line.indexOf(":");
    if (i < 0) continue;
    const key = line.slice(0, i).trim();
    let val = line.slice(i + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1);
    fields[key] = val;
  }
  return { fields, body: text.slice(m[0].length) };
}

export function detectArchTriggers({ fields = {}, ticketText = "", planText = "" }) {
  if (String(fields.type || "").toLowerCase() === "adr") return { triggered: false, reasons: [] };
  const reasons = [];
  const rawTriggers = fields.arch_triggers ?? fields.arch_trigger;
  if (Array.isArray(rawTriggers) ? rawTriggers.length : typeof rawTriggers === "string" && rawTriggers.trim() && rawTriggers.trim() !== "[]") {
    reasons.push(`arch_triggers=${Array.isArray(rawTriggers) ? rawTriggers.join(",") : rawTriggers}`);
  }
  for (const k of ["arch_required", "adr_required", "architecture", "r07_required"]) {
    if (truthy(fields[k])) reasons.push(`${k}=true`);
  }
  const bodyOnly = String(ticketText || "").replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
  const hay = [fields.title, fields.scope, fields.done_when, bodyOnly].filter(Boolean).join("\n");
  const m = R07_TRIGGER_RE.exec(hay);
  if (m) reasons.push(`совпадение «${m[0]}»`);
  return { triggered: reasons.length > 0, reasons };
}

export function referencedAdrs({ fields = {}, ticketText = "", planText = "" }) {
  const all = `${ticketText}\n${planText}\n${JSON.stringify(fields)}`;
  return [...new Set([...all.matchAll(/ADR-\d{4}/g)].map((m) => m[0]))];
}

export function checkR07({ workspace, ticketRel, adrsPath = null, ticketText = null, planText = null }) {
  const ticketAbs = resolve(workspace, ticketRel);
  const tText = ticketText === null ? readFileSync(ticketAbs, "utf8").replace(/^\uFEFF/, "") : ticketText;
  const { fields, body } = parseFields(tText);
  const planRel = String(fields.plan_ref || "").replace(/^["']|["']$/g, "");
  let pText = planText;
  if (pText === null) {
    const pAbs = planRel ? resolve(workspace, planRel) : null;
    pText = pAbs && existsSync(pAbs) ? readFileSync(pAbs, "utf8").replace(/^\uFEFF/, "") : "";
  }
  const det = detectArchTriggers({ fields, ticketText: body, planText: pText });
  if (!det.triggered) return { ok: true, triggered: false, reasons: [], referenced: [], accepted: [], errors: [] };

  const regCandidates = [adrsPath, process.env.FACTORY_ADRS_FILE, join(workspace, "config", "adrs.json"), join(workspace, "..", "flexale-factory", "config", "adrs.json")].filter(Boolean);
  const regPath = regCandidates.find((p) => existsSync(p));
  const refs = referencedAdrs({ fields, ticketText: tText, planText: pText });
  if (!regPath) {
    return { ok: false, triggered: true, reasons: det.reasons, referenced: refs, accepted: [], errors: [`R-07: не найден реестр ADR (config/adrs.json / FACTORY_ADRS_FILE)`] };
  }
  let registry;
  try {
    registry = JSON.parse(readFileSync(regPath, "utf8").replace(/^\uFEFF/, ""));
  } catch (e) {
    return { ok: false, triggered: true, reasons: det.reasons, referenced: refs, accepted: [], errors: [`R-07: битый реестр ADR ${regPath}: ${e.message}`] };
  }
  const entries = Array.isArray(registry.adrs) ? registry.adrs : [];
  const byId = new Map(entries.map((a) => [String(a.id), a]));
  const accepted = refs.filter((id) => byId.get(id)?.status === "Accepted");
  if (accepted.length) return { ok: true, triggered: true, reasons: det.reasons, referenced: refs, accepted, errors: [] };
  const detail = refs.length ? ` (${refs.map((id) => `${id}=${byId.get(id)?.status || "не найден"}`).join(", ")})` : "";
  return {
    ok: false,
    triggered: true,
    reasons: det.reasons,
    referenced: refs,
    accepted: [],
    errors: [
      `R-07: архитектурный триггер (${det.reasons.join("; ")}), нужен Accepted ADR: добавь поле adr: ADR-NNNN в шапку тикета или ссылку ADR-NNNN в тикете/плане${detail}`,
    ],
  };
}
