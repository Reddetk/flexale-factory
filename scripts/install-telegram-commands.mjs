import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dry = process.argv.includes("--dry-run");

export function telegramBotHome(env = process.env) {
  if (env.OPENCODE_TELEGRAM_HOME) return env.OPENCODE_TELEGRAM_HOME;
  if (process.platform === "win32") return join(env.APPDATA || join(homedir(), "AppData", "Roaming"), "opencode-telegram-bot");
  if (process.platform === "darwin") return join(homedir(), "Library", "Application Support", "opencode-telegram-bot");
  return join(homedir(), ".config", "opencode-telegram-bot");
}

const home = telegramBotHome();
const dir = join(home, "local-commands");
const file = join(dir, "factory_projects.json");
const cli = join(ROOT, "src", "cli.mjs");
const cmd = {
  description: "Flexale Factory: проекты, workspace и ссылки на PM",
  exec: `node "${cli}" projects:list`,
  allowWhenBusy: true,
};
if (dry) {
  console.log("[dry] local command:", file);
  console.log(JSON.stringify(cmd, null, 2));
} else {
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, JSON.stringify(cmd, null, 2) + "\n", "utf8");
  console.log(`[ok] local command /factory_projects -> ${file}`);
  console.log("Перезапусти бота (opencode-telegram restart / watchdog), чтобы команда появилась в меню.");
}
console.log(existsSync(join(home, ".env")) ? `[ok] bot home найден: ${home}` : `[warn] bot home не найден: ${home} (установи/запусти @grinev/opencode-telegram-bot)`);
