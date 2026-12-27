import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { mrEventTransition } from "./gitlab.mjs";

function gitlabCfg(env = process.env) {
  return {
    baseUrl: (env.GITLAB_BASE_URL || "https://gitlab.com").replace(/\/$/, ""),
    projectId: env.GITLAB_PROJECT_ID || "",
    token: env.GITLAB_TOKEN || "",
  };
}

async function notifyReview(dispatcher, evt, log) {
  try {
    const tf = join(dispatcher.workspace, "team", "tickets", `${evt.ticket}.md`);
    if (!existsSync(tf)) return;
    const { parseFrontMatter } = await import("./dispatch.mjs");
    const fm = parseFrontMatter(readFileSync(tf, "utf8")).fields;
    const slot = dispatcher.resolveWorkerSlot(fm);
    const colleagues = (dispatcher.slots || []).filter((s) => s.id !== slot.id && s.position === slot.position);
    let sent = 0;
    for (const col of colleagues) {
      if (sent >= 1) break;
      try {
        const st = dispatcher.requireActiveSlot(col.id);
        await dispatcher.client.prompt(
          st.sessionID,
          `FACTORY-REVIEW {"ticket":"${evt.ticket}","mr_iid":"${evt.mrIid ?? ""}","reviewer":"${col.id}","mode":"advisory"}\nMR: ${evt.url || ""}\nОтревьюй MR коллеги (advisory, state не менять).`,
        );
        sent++;
      } catch {
        /* коллега не active */
      }
    }
    if (sent) log(`[gitlab-poll] ${evt.ticket}: advisory review -> ${sent} reviewer`);
  } catch (e) {
    log(`[gitlab-poll] review skip: ${e.message}`);
  }
}

// Опрос GitLab API (fallback для GitLab.com, куда локальный webhook не достучится).
export async function pollGitlab({ dispatcher, workspace, factory, log = () => {} }) {
  const cfg = gitlabCfg();
  if (!cfg.token || !cfg.projectId) return { skipped: true, reason: "GITLAB_TOKEN/GITLAB_PROJECT_ID не заданы" };
  const res = await fetch(
    `${cfg.baseUrl}/api/v4/projects/${encodeURIComponent(cfg.projectId)}/merge_requests?state=all&order_by=updated_at&sort=desc&per_page=100`,
    { headers: { "PRIVATE-TOKEN": cfg.token, accept: "application/json" }, signal: AbortSignal.timeout(15000) },
  );
  if (!res.ok) throw new Error(`GitLab API HTTP ${res.status}`);
  const mrs = await res.json();
  const seenPath = join(dispatcher.root, "state", "gitlab-mrs.json");
  let seen = {};
  if (existsSync(seenPath)) {
    try {
      seen = JSON.parse(readFileSync(seenPath, "utf8"));
    } catch {
      seen = {};
    }
  }
  const reviewsPath = join(dispatcher.root, "state", "gitlab-reviews.json");
  let reviews = {};
  if (existsSync(reviewsPath)) {
    try {
      reviews = JSON.parse(readFileSync(reviewsPath, "utf8"));
    } catch {
      reviews = {};
    }
  }
  let changed = false;
  let reviewsChanged = false;
  let applied = 0;
  for (const mr of Array.isArray(mrs) ? mrs : []) {
    const text = [mr.title, mr.description, mr.source_branch, mr.target_branch, mr.web_url].filter(Boolean).join(" ");
    const ticket = /T-\d{4}/.exec(text)?.[0];
    if (!ticket) continue;
    const state = String(mr.state || "").toLowerCase();
    const key = String(mr.iid);
    if (seen[key] === state) continue;
    const prev = seen[key];
    seen[key] = state;
    changed = true;
    if (!existsSync(join(workspace, "team", "tickets", `${ticket}.md`))) continue;
    const evt = {
      ticket,
      action: state === "merged" ? "merge" : state === "closed" ? "close" : prev ? "update" : "open",
      state,
      mrIid: mr.iid ?? null,
      sourceBranch: mr.source_branch || "",
      targetBranch: mr.target_branch || "",
      url: mr.web_url || "",
    };
    const tr = mrEventTransition(evt);
    const current = await dispatcher.currentState(ticket);
    const reviewKey = `${ticket}:${mr.iid}`;
    // Авто-MR создаётся уже после перехода companion в In Review: шлём advisory review
    // по open-MR, даже если state уже In Review (переход не требуется).
    if (state === "opened" && current === "In Review" && !reviews[reviewKey]) {
      await notifyReview(dispatcher, evt, log);
      reviews[reviewKey] = new Date().toISOString();
      reviewsChanged = true;
    }
    if (!tr) continue;
    if (!tr.from.includes(current)) continue;
    await dispatcher.applyState(ticket, tr.to);
    const run = dispatcher.readRun(ticket);
    run.transitions = run.transitions || [];
    run.transitions.push({ from: current, to: tr.to, by: "gitlab-poll", event: tr.event, mr_iid: evt.mrIid, url: evt.url, at: new Date().toISOString() });
    dispatcher.writeRun(run);
    log(`[gitlab-poll] ${ticket}: MR !${evt.mrIid} ${tr.event}: ${current} -> ${tr.to}`);
    applied++;
    if (tr.event === "open" && !reviews[reviewKey]) {
      await notifyReview(dispatcher, evt, log);
      reviews[reviewKey] = new Date().toISOString();
      reviewsChanged = true;
    }
  }
  if (changed) {
    mkdirSync(join(dispatcher.root, "state"), { recursive: true });
    writeFileSync(seenPath, JSON.stringify(seen, null, 2) + "\n", "utf8");
  }
  if (reviewsChanged) {
    mkdirSync(join(dispatcher.root, "state"), { recursive: true });
    writeFileSync(reviewsPath, JSON.stringify(reviews, null, 2) + "\n", "utf8");
  }
  return { ok: true, mrCount: Array.isArray(mrs) ? mrs.length : 0, applied };
}
