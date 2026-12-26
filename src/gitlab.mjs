import { timingSafeEqual } from "node:crypto";

export function verifyGitlabToken(headerToken, secret) {
  if (!secret) return true;
  if (!headerToken) return false;
  const a = Buffer.from(String(headerToken));
  const b = Buffer.from(String(secret));
  return a.length === b.length && timingSafeEqual(a, b);
}

export function parseGitlabMrEvent(headers, payload) {
  const h = {};
  for (const [k, v] of Object.entries(headers || {})) h[k.toLowerCase()] = String(v);
  const event = (h["x-gitlab-event"] || "").toLowerCase();
  if (event && !event.includes("merge request")) return null;
  const attrs = payload?.object_attributes || {};
  const text = [attrs.title, attrs.description, attrs.source_branch, attrs.target_branch, attrs.url]
    .filter(Boolean)
    .join(" ");
  const ticket = /T-\d{4}/.exec(text)?.[0] || null;
  if (!ticket) return null;
  return {
    ticket,
    action: String(attrs.action || "").toLowerCase(),
    state: String(attrs.state || "").toLowerCase(),
    mrIid: attrs.iid ?? null,
    sourceBranch: attrs.source_branch || "",
    targetBranch: attrs.target_branch || "",
    url: attrs.url || "",
    author: payload?.user?.username || "",
  };
}

// MR open -> In Review; MR merged -> In QA; MR closed without merge -> back to In Dev.
export function mrEventTransition(evt) {
  if (!evt) return null;
  if (evt.action === "merge" || evt.state === "merged") {
    return { from: ["In Dev", "In Review"], to: "In QA", event: "merge" };
  }
  if (evt.action === "open" || evt.action === "reopen" || (evt.state === "opened" && evt.action === "update")) {
    return { from: ["In Dev"], to: "In Review", event: "open" };
  }
  if (evt.action === "close" || (evt.state === "closed" && evt.action !== "merge")) {
    return { from: ["In Review"], to: "In Dev", event: "close" };
  }
  return null;
}

export function colleagueSlots(slots, slotId) {
  const self = (slots || []).find((s) => s.id === slotId);
  if (!self) return [];
  return (slots || []).filter((s) => s.id !== slotId && s.position === self.position);
}

export function reviewPrompt(evt, reviewerSlot, mode = "advisory") {
  return [
    `FACTORY-REVIEW {"ticket":"${evt.ticket}","mr_iid":"${evt.mrIid ?? ""}","reviewer":"${reviewerSlot.id}","mode":"${mode}"}`,
    `Коллега из твоей должности (${reviewerSlot.position}) открыл merge request по тикету ${evt.ticket}.`,
    evt.url ? `MR: ${evt.url}` : "",
    evt.sourceBranch ? `Ветка: ${evt.sourceBranch} -> ${evt.targetBranch || "main"}.` : "",
    mode === "advisory"
      ? "Это advisory-ревью: замечания не блокируют мердж, но помогают качеству."
      : "Это обязательное ревью риск-изменения: без approve мердж не принимать.",
    "Отревьюй его код между делом (не бросай свой текущий тикет и не меняй state тикета).",
    "Проверь соответствие AC/DoD, тесты и риски; если всё ок — поставь approve в GitLab (или подтверди в ответе), если нет — перечисли, что исправить.",
    'Ответь коротким JSON: {"verdict":"approve|changes","reasons":[]}',
  ]
    .filter(Boolean)
    .join("\n");
}
