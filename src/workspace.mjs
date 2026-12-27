import { cpSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

export const REQUIRED_FILES = [
  "team/protocol.md",
  "team/dor.md",
  "team/dod.md",
  "team/dor-dod.md",
  "team/templates/plan.md",
  "team/adr/PRINCIPLES.md",
  "team/adr/ADR-0000-template.md",
  "team/estimation.md",
  "team/criteria/dor.json",
  "team/criteria/dod.json",
  "tools/protocol_gate.py",
  "tools/ticket_lint.py",
  "tools/plan_lint.py",
  "tools/vision_render.py",
];
export const REQUIRED_DIRS = ["team/tickets", "team/plans", "team/frames", "team/adr"];

export function initWorkspace({ root, workspace, template = "workspace-template", inbox = "inbox" }) {
  const tpl = resolve(root, template);
  if (!existsSync(tpl)) throw new Error(`нет шаблона workspace: ${tpl}`);
  const ws = resolve(root, workspace);
  if (existsSync(ws) && readdirSync(ws).length) {
    return { ok: false, skipped: true, workspace: ws, reason: `workspace уже существует и не пуст: ${ws}` };
  }
  mkdirSync(ws, { recursive: true });
  cpSync(tpl, ws, { recursive: true });
  mkdirSync(join(root, inbox), { recursive: true });
  return { ok: true, workspace: ws, template: tpl };
}

export function checkWorkspace({ root, workspace, workplaces }) {
  const ws = resolve(root, workspace);
  const errors = [];
  if (!existsSync(ws)) errors.push(`нет каталога workspace: ${ws}`);
  else {
    for (const rel of REQUIRED_FILES) if (!existsSync(join(ws, rel))) errors.push(`нет ${rel}`);
    for (const dir of REQUIRED_DIRS) if (!existsSync(join(ws, dir))) errors.push(`нет каталога ${dir}`);
    for (const p of workplaces?.positions || []) {
      if (p.frame && !existsSync(join(ws, p.frame))) errors.push(`фрейм ${p.frame} (позиция ${p.id}) отсутствует`);
    }
  }
  return { ok: errors.length === 0, workspace: ws, errors };
}
