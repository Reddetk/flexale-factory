import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";

export function gitlabConfig(env = process.env) {
  return {
    baseUrl: (env.GITLAB_BASE_URL || "https://gitlab.com").replace(/\/$/, ""),
    projectId: env.GITLAB_PROJECT_ID || "",
    token: env.GITLAB_TOKEN || "",
    targetBranch: env.GITLAB_TARGET_BRANCH || "main",
  };
}

export function ticketMrFiles(fields = {}) {
  const raw = fields.mr_files || fields.mr_file || "";
  if (Array.isArray(raw)) return raw.map(String).map((s) => s.trim()).filter(Boolean);
  return String(raw)
    .split(/[,\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

async function gl(cfg, method, apiPath, body, fetchImpl = fetch) {
  const res = await fetchImpl(`${cfg.baseUrl}/api/v4${apiPath}`, {
    method,
    headers: { "PRIVATE-TOKEN": cfg.token, "content-type": "application/json", accept: "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: typeof AbortSignal?.timeout === "function" ? AbortSignal.timeout(30000) : undefined,
  });
  const text = await res.text();
  let j = null;
  try {
    j = text ? JSON.parse(text) : null;
  } catch {
    /* не JSON */
  }
  if (!res.ok) {
    const msg = String(j?.message || j?.error || text || res.statusText).slice(0, 300);
    const err = new Error(`GitLab ${method} ${apiPath} HTTP ${res.status}: ${msg}`);
    err.status = res.status;
    throw err;
  }
  return j;
}

function projectPath(cfg, rest) {
  return `/projects/${encodeURIComponent(cfg.projectId)}${rest}`;
}

async function getFileOnRef(cfg, branch, filePath, fetchImpl) {
  try {
    const j = await gl(cfg, "GET", projectPath(cfg, `/repository/files/${encodeURIComponent(filePath)}?ref=${encodeURIComponent(branch)}`), undefined, fetchImpl);
    return Buffer.from(String(j?.content || ""), "base64").toString("utf8");
  } catch (e) {
    if (e.status === 404) return null;
    throw e;
  }
}

// Идемпотентно: ветка T-NNNN из main, коммит изменённых файлов тикета, открытый MR.
export async function ensureBranchAndMr({
  ticketId,
  workspace,
  title = "",
  files = [],
  description = "",
  branch = null,
  env = process.env,
  fetchImpl = fetch,
  log = () => {},
}) {
  const cfg = gitlabConfig(env);
  if (!cfg.token || !cfg.projectId) throw new Error("GITLAB_TOKEN/GITLAB_PROJECT_ID не заданы");
  if (!/^T-\d{4}$/.test(String(ticketId || ""))) throw new Error("ticketId должен быть T-NNNN");
  const branchName = branch || `${ticketId}-auto`;
  const cleanFiles = [...new Set(files.map((f) => String(f).replace(/\\/g, "/").replace(/^\.?\//, "").trim()).filter(Boolean))];
  if (!cleanFiles.length) throw new Error("нет файлов для MR (mr_files в шапке тикета)");
  const ws = resolve(workspace);
  const contents = cleanFiles.map((rel) => {
    const abs = resolve(ws, rel);
    const back = relative(ws, abs);
    if (back.startsWith("..") || isAbsolute(back)) throw new Error(`файл вне workspace: ${rel}`);
    if (!existsSync(abs)) throw new Error(`нет файла для MR: ${rel}`);
    return { path: rel, content: readFileSync(abs, "utf8") };
  });

  let createdBranch = false;
  try {
    await gl(cfg, "GET", projectPath(cfg, `/repository/branches/${encodeURIComponent(branchName)}`), undefined, fetchImpl);
  } catch (e) {
    if (e.status !== 404) throw e;
    await gl(cfg, "POST", projectPath(cfg, "/repository/branches"), { branch: branchName, ref: cfg.targetBranch }, fetchImpl);
    createdBranch = true;
    log(`[gitlab-auto] ${ticketId}: ветка ${branchName} создана из ${cfg.targetBranch}`);
  }

  const actions = [];
  for (const f of contents) {
    const existing = await getFileOnRef(cfg, branchName, f.path, fetchImpl);
    if (existing === null) actions.push({ action: "create", file_path: f.path, content: f.content });
    else if (existing !== f.content) actions.push({ action: "update", file_path: f.path, content: f.content });
  }
  let commits = 0;
  if (actions.length) {
    await gl(
      cfg,
      "POST",
      projectPath(cfg, "/repository/commits"),
      { branch: branchName, commit_message: `${ticketId}: ${title || "work product"}`, actions },
      fetchImpl,
    );
    commits = actions.length;
    log(`[gitlab-auto] ${ticketId}: коммит ${actions.length} файл(ов) в ${branchName}`);
  }

  const list = await gl(
    cfg,
    "GET",
    projectPath(
      cfg,
      `/merge_requests?state=opened&source_branch=${encodeURIComponent(branchName)}&target_branch=${encodeURIComponent(cfg.targetBranch)}`,
    ),
    undefined,
    fetchImpl,
  );
  const existingMrs = Array.isArray(list) ? list : list?.data || [];
  let mr = existingMrs[0];
  let createdMr = false;
  if (!mr) {
    mr = await gl(
      cfg,
      "POST",
      projectPath(cfg, "/merge_requests"),
      {
        source_branch: branchName,
        target_branch: cfg.targetBranch,
        title: `${ticketId}: ${title || branchName}`,
        description: description || `Тикет ${ticketId}.`,
        remove_source_branch: true,
      },
      fetchImpl,
    );
    createdMr = true;
  }
  return {
    ok: true,
    branch: branchName,
    createdBranch,
    commits,
    iid: mr.iid,
    url: mr.web_url || mr.url || "",
    state: mr.state || "opened",
    createdMr,
  };
}

// Факты MR из GitLab API для DoD/приёмки: состояние, коммит, файлы/диффы.
export async function getMrEvidence({ iid, env = process.env, fetchImpl = fetch }) {
  const cfg = gitlabConfig(env);
  if (!cfg.token || !cfg.projectId) throw new Error("GITLAB_TOKEN/GITLAB_PROJECT_ID не заданы");
  const n = Number(iid);
  if (!Number.isInteger(n) || n < 1) throw new Error("нужен номер MR (iid)");
  const mr = await gl(cfg, "GET", projectPath(cfg, `/merge_requests/${n}`), undefined, fetchImpl);
  let changes = [];
  try {
    const ch = await gl(cfg, "GET", projectPath(cfg, `/merge_requests/${n}/changes`), undefined, fetchImpl);
    changes = (ch?.changes || []).map((c) => ({
      path: c.new_path,
      old_path: c.old_path,
      action: c.new_file ? "create" : c.deleted_file ? "delete" : c.renamed_file ? "rename" : "update",
      diff: String(c.diff || "").slice(0, 600),
    }));
  } catch {
    try {
      const diffs = await gl(cfg, "GET", projectPath(cfg, `/merge_requests/${n}/diffs?per_page=20`), undefined, fetchImpl);
      changes = (Array.isArray(diffs) ? diffs : []).map((d) => ({ path: d.new_path, old_path: d.old_path, diff: String(d.diff || "").slice(0, 600) }));
    } catch {
      /* список файлов не критичен для вердикта */
    }
  }
  return {
    iid: n,
    state: mr.state,
    title: mr.title,
    url: mr.web_url || mr.url || "",
    source_branch: mr.source_branch,
    target_branch: mr.target_branch,
    merged_at: mr.merged_at || null,
    merge_commit_sha: mr.merge_commit_sha || null,
    sha: mr.sha || null,
    changes,
  };
}

export async function mergeMr({ iid, env = process.env, fetchImpl = fetch }) {
  const cfg = gitlabConfig(env);
  if (!cfg.token || !cfg.projectId) throw new Error("GITLAB_TOKEN/GITLAB_PROJECT_ID не заданы");
  const n = Number(iid);
  if (!Number.isInteger(n) || n < 1) throw new Error("нужен номер MR (--mr N)");
  const mr = await gl(cfg, "GET", projectPath(cfg, `/merge_requests/${n}`), undefined, fetchImpl);
  if (["merged", "closed"].includes(String(mr.state || "").toLowerCase())) {
    return { ok: true, iid: n, state: mr.state, url: mr.web_url || mr.url || "", already: true };
  }
  const body = { should_remove_source_branch: false };
  if (mr.sha) body.sha = mr.sha;
  const merged = await gl(cfg, "PUT", projectPath(cfg, `/merge_requests/${n}/merge`), body, fetchImpl);
  return { ok: true, iid: n, state: merged?.state || "merged", url: merged?.web_url || merged?.url || mr.web_url || "", already: false };
}
