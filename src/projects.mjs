import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

export function normalizeProjectKey(key) {
  return String(key || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export function projectsRoot(root) {
  return join(resolve(root), "state", "projects");
}

export function projectMetaPath(root, key) {
  return join(projectsRoot(root), `${normalizeProjectKey(key)}.json`);
}

export function projectStateDir(root, key) {
  return join(projectsRoot(root), normalizeProjectKey(key));
}

export function projectStatePaths(root, key) {
  const stateDir = projectStateDir(root, key);
  return {
    key: normalizeProjectKey(key),
    stateDir,
    workplacesDir: join(stateDir, "workplaces"),
    runsDir: join(stateDir, "runs"),
    mapPath: join(stateDir, "plane-tickets.json"),
    formalDir: join(stateDir, "formal"),
    seenPath: join(stateDir, "runner-seen.json"),
  };
}

export function readProjectMeta(root, key) {
  const p = projectMetaPath(root, key);
  if (!existsSync(p)) return null;
  try {
    const j = JSON.parse(readFileSync(p, "utf8").replace(/^\uFEFF/, ""));
    return { ...j, key: j.identifier || normalizeProjectKey(key) };
  } catch {
    return null;
  }
}

export function writeProjectMeta(root, key, meta) {
  const p = projectMetaPath(root, key);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify(meta, null, 2) + "\n", "utf8");
  return p;
}

export function listProjects(root) {
  const dir = projectsRoot(root);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => readProjectMeta(root, f.slice(0, -5)))
    .filter(Boolean)
    .sort((a, b) => String(a.identifier || a.key).localeCompare(String(b.identifier || b.key)));
}

export function resolveProjectWorkspace(root, key, meta = null) {
  const m = meta || readProjectMeta(root, key);
  if (!m?.workspace) throw new Error(`project ${normalizeProjectKey(key)}: в state/projects/${normalizeProjectKey(key)}.json нет workspace`);
  return isAbsolute(m.workspace) ? resolve(m.workspace) : resolve(root, m.workspace);
}

function mergeTemplate(templateDir, targetDir) {
  let copied = 0;
  let createdDirs = 0;
  const walk = (src, dst, rel = "") => {
    if (!existsSync(dst)) {
      mkdirSync(dst, { recursive: true });
      createdDirs++;
    }
    for (const ent of readdirSync(src, { withFileTypes: true })) {
      if (ent.name === ".git" || ent.name === "node_modules" || ent.name === "__pycache__") continue;
      const s = join(src, ent.name);
      const d = join(dst, ent.name);
      if (ent.isDirectory()) walk(s, d, rel ? `${rel}/${ent.name}` : ent.name);
      else if (ent.isFile() && !existsSync(d)) {
        copyFileSync(s, d);
        copied++;
      }
    }
  };
  walk(templateDir, targetDir);
  return { copied, createdDirs };
}

export function ensureProjectWorkspace({
  root,
  workspace,
  key = "PROJECT",
  template = "workspace-template",
  apply = false,
  gitInit = true,
  log = () => {},
}) {
  if (!workspace) throw new Error(`project ${key}: не задан workspace`);
  const ws = isAbsolute(workspace) ? resolve(workspace) : resolve(root, workspace);
  const tpl = resolve(root, template);
  const already = existsSync(ws);
  const empty = !already || readdirSync(ws).length === 0;
  const plan = { workspace: ws, exists: already, empty, template: tpl, copied: 0, createdDirs: 0, gitInitialized: false, apply };
  if (!apply) return plan;
  mkdirSync(ws, { recursive: true });
  if (existsSync(tpl)) {
    const r = mergeTemplate(tpl, ws);
    plan.copied = r.copied;
    plan.createdDirs = r.createdDirs;
  }
  if (gitInit && !existsSync(join(ws, ".git"))) {
    const r = spawnSync("git", ["init"], { cwd: ws, encoding: "utf8" });
    plan.gitInitialized = r.status === 0;
    if (r.status !== 0) log(`[warn] git init в ${ws} не выполнен: ${(r.stderr || r.stdout || "").trim().slice(0, 200)}`);
  }
  return plan;
}

export function projectPm(meta) {
  const team = Array.isArray(meta?.team) ? meta.team : [];
  const pm =
    team.find((t) => t.slot === "product-manager-product-owner") ||
    team.find((t) => /product owner|product manager/i.test(String(t.role || ""))) ||
    null;
  if (!pm) return null;
  return {
    slot: pm.slot,
    role: pm.role,
    sessionID: pm.sessionID || null,
    sessionLink: pm.sessionLink || null,
    title: pm.displayName || null,
  };
}

export function formatProjectSummary(meta) {
  const id = meta.identifier || meta.key;
  const pm = projectPm(meta);
  const ws = meta.workspace || "(workspace не задан)";
  const planeId = meta.plane?.projectId || "(plane не создан)";
  return `${id}\t${meta.name || ""}\tworkspace=${ws}\tplane=${planeId}\tPM=${pm?.sessionLink || pm?.sessionID || "не создана"}`;
}

export function listProjectSessionLinks(meta) {
  const out = [];
  for (const t of meta.team || []) {
    if (!t.sessionID && !t.sessionLink) continue;
    out.push({ role: t.role, slot: t.slot, sessionID: t.sessionID, sessionLink: t.sessionLink || null, title: t.displayName || null });
  }
  return out;
}

export function relProjectPath(root, abs) {
  const r = relative(resolve(root), resolve(abs));
  return r.startsWith("..") || isAbsolute(r) ? resolve(abs) : r.replace(/\\/g, "/");
}
