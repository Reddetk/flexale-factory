import { spawnSync as nodeSpawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const SETUP_URL = "https://github.com/makeplane/plane/releases/latest/download/setup.sh";

export function parseEnvText(text) {
  const out = {};
  for (const line of String(text || "").split(/\r?\n/)) {
    if (!line || line.trim().startsWith("#")) continue;
    const i = line.indexOf("=");
    if (i < 0) continue;
    out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}

const GIT_BASH = ["C:\\Program Files\\Git\\bin\\bash.exe", "C:\\Program Files\\Git\\usr\\bin\\bash.exe"];

function resolveBash(env = process.env) {
  if (env.PLANE_BASH) return env.PLANE_BASH;
  if (process.platform === "win32") {
    const found = GIT_BASH.find((p) => existsSync(p));
    if (found) return found;
  }
  return "bash";
}

export function envUpdate(text, updates = {}) {
  const src = String(text || "");
  const eol = /\r\n/.test(src) ? "\r\n" : "\n";
  const lines = src.split(/\r?\n/);
  const pending = new Map(Object.entries(updates).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => [k, String(v)]));
  const out = lines.map((line) => {
    if (!line || line.trim().startsWith("#")) return line;
    const i = line.indexOf("=");
    if (i < 0) return line;
    const key = line.slice(0, i).trim();
    if (!pending.has(key)) return line;
    const val = pending.get(key);
    pending.delete(key);
    return `${key}=${val}`;
  });
  let last = out.length - 1;
  while (last >= 0 && out[last] === "") last--;
  for (const [k, v] of pending) out.splice(last + 1, 0, `${k}=${v}`), last++;
  let res = out.join(eol);
  if (!res.endsWith(eol)) res += eol;
  return res;
}

export function ensurePlaneEnv(text, { baseUrl = "http://localhost:8088", httpsPort = null } = {}) {
  const cur = parseEnvText(text);
  const u = new URL(baseUrl);
  const updates = {
    APP_DOMAIN: u.hostname,
    LISTEN_HTTP_PORT: u.port || (u.protocol === "https:" ? "443" : "80"),
    WEB_URL: baseUrl.replace(/\/$/, ""),
    CORS_ALLOWED_ORIGINS: baseUrl.replace(/\/$/, ""),
    API_KEY_RATE_LIMIT: "6000/minute",
    WEBHOOK_ALLOWED_HOSTS: "host.docker.internal",
  };
  if (httpsPort) updates.LISTEN_HTTPS_PORT = String(httpsPort);
  for (const key of ["SECRET_KEY", "LIVE_SERVER_SECRET_KEY"]) {
    const v = String(cur[key] || "").trim();
    if (!v || /(changeme|change[-_ ]?this|replace|placeholder|insecure)/i.test(v) || v === "secret") updates[key] = randomBytes(32).toString("hex");
  }
  const next = envUpdate(text, updates);
  return { text: next, changed: next !== String(text || "") };
}

function readJson(path, fallback = {}) {
  try {
    return JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return fallback;
  }
}

function generatePassword() {
  return `Fx-Plane-${randomBytes(9).toString("base64url")}!`;
}

function adminScript(data) {
  const payload = JSON.stringify(data).replace(/'''/g, "\\'\\'\\'");
  return `
import json
from plane.db.models import User, Workspace, WorkspaceMember, APIToken, Webhook
DATA = json.loads(r'''${payload}''')
email = DATA["adminEmail"].lower()
u = User.objects.filter(email__iexact=email).first()
created_user = False
if u is None:
    u = User(email=email, username=DATA["username"], first_name="Admin", last_name="Plane")
    created_user = True
u.email = email
if not u.username:
    u.username = DATA["username"]
if not u.first_name:
    u.first_name = "Admin"
if not u.last_name:
    u.last_name = "Plane"
u.is_active = True
u.is_superuser = True
u.is_staff = True
if not u.check_password(DATA["adminPassword"]):
    u.set_password(DATA["adminPassword"])
u.save()
ws = Workspace.objects.filter(slug=DATA["workspace"]).first()
created_ws = False
if ws is None:
    ws = Workspace(name=DATA["workspaceName"], slug=DATA["workspace"], owner=u, created_by=u, updated_by=u)
    ws.save()
    created_ws = True
elif ws.owner_id != u.id:
    ws.owner = u
    ws.updated_by = u
    ws.save()
wm, _ = WorkspaceMember.objects.get_or_create(workspace=ws, member=u, defaults={"role": 20, "is_active": True})
wm.role = 20
wm.is_active = True
wm.save()
token = None
if DATA.get("apiKey"):
    token = APIToken.objects.filter(token=DATA["apiKey"], user=u, is_active=True, deleted_at__isnull=True).first()
created_token = False
if token is None:
    token = APIToken.objects.filter(user=u, label="factory", is_active=True, deleted_at__isnull=True).order_by("-created_at").first()
if token is None:
    token = APIToken.objects.create(user=u, label="factory", created_by=u, updated_by=u)
    created_token = True
wh = Webhook.objects.filter(workspace=ws, url=DATA["webhookUrl"]).first()
created_wh = False
if wh is None:
    wh = Webhook(workspace=ws, url=DATA["webhookUrl"], created_by=u, updated_by=u)
    created_wh = True
wh.secret_key = DATA["webhookSecret"]
wh.issue = True
wh.is_active = True
wh.updated_by = u
wh.save()
print("RESULT_JSON=" + json.dumps({
    "adminEmail": u.email,
    "workspace": ws.slug,
    "createdUser": created_user,
    "createdWorkspace": created_ws,
    "apiKey": token.token,
    "apiKeyCreated": created_token,
    "webhookId": str(wh.id),
    "webhookCreated": created_wh,
}))
`;
}

function runPython(dockerSpawn, script, container = "plane-app-api-1", timeout = 120000) {
  const r = dockerSpawn("docker", ["exec", "-i", container, "python", "manage.py", "shell"], { input: script, encoding: "utf8", timeout, maxBuffer: 16 * 1024 * 1024 });
  if (r.error) throw new Error(`docker exec: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`plane shell failed: ${(r.stderr || r.stdout || "").slice(-600)}`);
  const m = /RESULT_JSON=(.*)/.exec(r.stdout || "");
  if (!m) throw new Error(`plane shell: нет RESULT_JSON (${(r.stdout || "").slice(-300)})`);
  return JSON.parse(m[1]);
}

async function waitForPlane({ baseUrl, fetchImpl, timeoutMs = 300000, log }) {
  const started = Date.now();
  let lastErr = "";
  let i = 0;
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetchImpl(`${String(baseUrl).replace(/\/$/, "")}/api/instances/`, { signal: typeof AbortSignal?.timeout === "function" ? AbortSignal.timeout(5000) : undefined });
      if (res.ok) return true;
      lastErr = `HTTP ${res.status}`;
    } catch (e) {
      lastErr = e.message;
    }
    if (typeof log === "function" && i % 10 === 0) log(`[plane-up] ожидание Plane (${lastErr})…`);
    i++;
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`Plane не ответил на ${baseUrl} за ${timeoutMs} мс: ${lastErr}`);
}

export async function bootstrapLocalPlane({
  root,
  apply = false,
  log = () => {},
  env = process.env,
  spawnSyncImpl = nodeSpawnSync,
  fetchImpl = fetch,
  sleep = null,
}) {
  const factory = readJson(join(root, "config", "factory.json"), {});
  const planeCfg = readJson(join(root, "config", "plane.json"), {});
  const dotenvPath = join(root, ".env");
  const dotenv = existsSync(dotenvPath) ? readFileSync(dotenvPath, "utf8") : "";
  const dotenvVals = parseEnvText(dotenv);
  const get = (k) => env[k] ?? dotenvVals[k] ?? "";
  const selfhost = resolve(root, env.PLANE_SELFHOST_DIR || factory.planeSelfhostDir || "../plane-selfhost");
  const appDir = join(selfhost, "plane-app");
  const setupSh = join(selfhost, "setup.sh");
  const planeEnvPath = join(appDir, "plane.env");
  const composePath = join(appDir, "docker-compose.yaml");
  const baseUrl = String(get("PLANE_BASE_URL") || planeCfg.baseUrl || "http://localhost:8088").replace(/\/$/, "");
  const workspace = String(get("PLANE_WORKSPACE") || planeCfg.workspace || "flexale");
  const apiContainer = String(env.PLANE_API_CONTAINER || "plane-app-api-1");
  const composeProject = String(env.PLANE_COMPOSE_PROJECT || "");
  const composeEnv = composeProject ? { ...process.env, COMPOSE_PROJECT_NAME: composeProject } : process.env;
  const bash = resolveBash(env);
  const workspaceName = planeCfg.project?.name || "Flexale";
  const webhookUrl = planeCfg.webhook?.url || "http://host.docker.internal:4310/hooks/plane";
  const adminEmail = get("PLANE_ADMIN_EMAIL") || "admin@flexale.local";
  const adminPassword = get("PLANE_ADMIN_PASSWORD") || generatePassword();
  const webhookSecret = get("PLANE_WEBHOOK_SECRET") || `plane_wh_${randomBytes(16).toString("hex")}`;
  const existingApiKey = get("PLANE_API_KEY") || "";

  if (!apply) {
    log(`[dry] selfhost: ${selfhost} (${existsSync(setupSh) ? "setup.sh есть" : "setup.sh нет — скачать"}; ${existsSync(composePath) ? "compose есть" : "compose нет — setup.sh install"})`);
    log(`[dry] контейнеры Plane: проверить docker ps; при отсутствии — bash setup.sh start`);
    log(`[dry] plane.env: привести ${planeEnvPath} к localhost:${new URL(baseUrl).port || "80"}, WEBHOOK_ALLOWED_HOSTS=host.docker.internal, секреты если пусты`);
    log(`[dry] Plane ORM: админ ${adminEmail}, workspace ${workspace}, API token ${existingApiKey ? "переиспользовать/проверить" : "создать"}, webhook ${webhookUrl} (issue=true)`);
    log(`[dry] .env: обновить PLANE_API_KEY, PLANE_WEBHOOK_SECRET, PLANE_ADMIN_EMAIL, PLANE_ADMIN_PASSWORD`);
    log(`[dry] затем: node src/cli.mjs plane:bootstrap --apply и plane:status`);
    return { ok: true, dry: true, selfhost, baseUrl, workspace, webhookUrl, envUpdates: ["PLANE_API_KEY", "PLANE_WEBHOOK_SECRET", "PLANE_ADMIN_EMAIL", "PLANE_ADMIN_PASSWORD"] };
  }

  const dockerCheck = spawnSyncImpl("docker", ["version", "--format", "{{.Server.Version}}"], { encoding: "utf8", timeout: 20000 });
  if (dockerCheck.error || dockerCheck.status !== 0) throw new Error(`Docker недоступен: ${dockerCheck.error?.message || (dockerCheck.stderr || "").slice(0, 200)}`);
  const ps = spawnSyncImpl("docker", ["ps", "--format", "{{.Names}}"], { encoding: "utf8", timeout: 30000 });
  if (ps.error || ps.status !== 0) throw new Error(`docker ps: ${ps.error?.message || (ps.stderr || "").slice(0, 200)}`);
  const running = String(ps.stdout || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  const apiRunning = running.includes(apiContainer);

  if (!existsSync(setupSh)) {
    log(`[plane-up] setup.sh отсутствует — скачиваю ${SETUP_URL}`);
    const res = await fetchImpl(SETUP_URL);
    if (!res.ok) throw new Error(`setup.shdownload HTTP ${res.status}`);
    mkdirSync(dirname(setupSh), { recursive: true });
    writeFileSync(setupSh, await res.text(), "utf8");
  }
  if (!existsSync(composePath) || !existsSync(planeEnvPath)) {
    log(`[plane-up] установка Plane (bash setup.sh install) в ${selfhost}`);
    const r = spawnSyncImpl(bash, ["setup.sh", "install"], { cwd: selfhost, encoding: "utf8", timeout: 900000, env: composeEnv });
    if (r.error) throw new Error(`bash setup.sh install: ${r.error.message}`);
    if (r.status !== 0) throw new Error(`bash setup.sh install failed: ${(r.stderr || r.stdout || "").slice(-500)}`);
  }
  if (existsSync(planeEnvPath)) {
    const before = readFileSync(planeEnvPath, "utf8");
    const ensured = ensurePlaneEnv(before, { baseUrl, httpsPort: env.PLANE_HTTPS_PORT || null });
    if (ensured.changed) {
      writeFileSync(planeEnvPath, ensured.text, "utf8");
      log(`[plane-up] plane.env обновлён: ${planeEnvPath}`);
    } else log(`[plane-up] plane.env уже соответствует (${planeEnvPath})`);
  }
  if (!apiRunning) {
    log(`[plane-up] запуск контейнеров Plane (bash setup.sh start${composeProject ? `, project=${composeProject}` : ""})`);
    const r = spawnSyncImpl(bash, ["setup.sh", "start"], { cwd: selfhost, encoding: "utf8", timeout: 900000, env: composeEnv });
    if (r.error) throw new Error(`bash setup.sh start: ${r.error.message}`);
    if (r.status !== 0) throw new Error(`bash setup.sh start failed: ${(r.stderr || r.stdout || "").slice(-500)}`);
  } else log(`[plane-up] контейнеры Plane уже запущены (${apiContainer})`);

  const waitLog = sleep ? () => {} : log;
  await waitForPlane({ baseUrl, fetchImpl, timeoutMs: Number(env.PLANE_WAIT_MS || 300000), log: waitLog });

  const py = adminScript({
    adminEmail,
    adminPassword,
    username: `${workspace}-admin`,
    workspace,
    workspaceName,
    webhookUrl,
    webhookSecret,
    apiKey: existingApiKey,
  });
  const res = runPython(spawnSyncImpl, py, apiContainer);
  log(`[plane-up] workspace=${res.workspace}, admin=${res.adminEmail}${res.createdWorkspace ? " (создан workspace)" : ""}; token=${res.apiKeyCreated ? "создан новый" : "существующий/переиспользован"}; webhook=${res.webhookId}${res.webhookCreated ? " (создан)" : " (обновлён)"}`);

  const updates = {
    PLANE_API_KEY: res.apiKey,
    PLANE_WEBHOOK_SECRET: webhookSecret,
    PLANE_ADMIN_EMAIL: res.adminEmail,
    PLANE_ADMIN_PASSWORD: adminPassword,
  };
  const nextDotenv = envUpdate(dotenv, updates);
  if (nextDotenv !== dotenv) {
    writeFileSync(dotenvPath, nextDotenv, "utf8");
    log(`[plane-up] .env обновлён: ${Object.keys(updates).join(", ")}`);
  } else log(`[plane-up] .env уже актуален (${dotenvPath})`);

  const boot = spawnSyncImpl(process.execPath, [join(root, "src", "cli.mjs"), "plane:bootstrap", "--apply"], {
    cwd: root,
    encoding: "utf8",
    timeout: 600000,
    env: { ...env, ...updates },
  });
  if (boot.error) throw new Error(`plane:bootstrap: ${boot.error.message}`);
  if (boot.status !== 0) throw new Error(`plane:bootstrap failed: ${(boot.stderr || boot.stdout || "").slice(-600)}`);
  for (const line of String(boot.stdout || "").split(/\r?\n/).filter((l) => /^\[(ok|plane)\]/.test(l)).slice(-4)) log(line);
  const status = spawnSyncImpl(process.execPath, [join(root, "src", "cli.mjs"), "plane:status"], {
    cwd: root,
    encoding: "utf8",
    timeout: 120000,
    env: { ...env, ...updates },
  });
  if (status.error || status.status !== 0) throw new Error(`plane:status failed: ${status.error?.message || (status.stderr || status.stdout || "").slice(-500)}`);
  for (const line of String(status.stdout || "").split(/\r?\n/).filter((l) => /^\[(ok|FAIL)\]/.test(l)).slice(-2)) log(line);

  return {
    ok: true,
    dry: false,
    baseUrl,
    workspace: res.workspace,
    project: planeCfg.project?.identifier || "FACTORY",
    adminEmail: res.adminEmail,
    webhookId: res.webhookId,
    webhookCreated: res.webhookCreated,
    workspaceCreated: res.createdWorkspace,
    userCreated: res.createdUser,
    apiKeyCreated: res.apiKeyCreated,
    apiKeyUpdated: existingApiKey !== res.apiKey,
    containersStarted: !apiRunning,
  };
}
