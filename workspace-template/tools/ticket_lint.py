#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Линтер тикетов: не даёт обойти шины.

Проверяет конверт (front-matter) по правилам team/bus.md:
обязательные поля, поля по типу, формат AC, состояния, доказательства на Done.

Код возврата 0 — тикет годен, 1 — есть ошибки. Предупреждения не блокируют.

    python tools/ticket_lint.py team/tickets/T-0000-template.md
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

COMMON = ["ticket", "type", "title", "state", "producer", "consumer", "owner", "created", "visibility"]
STATES = {
    "To Do", "In Progress", "In Dev", "In Review", "To Test", "In QA", "Blocked", "Done",
    "Open", "Verified", "Closed", "Reopened",
    "Draft", "Issued", "Accepted", "Disputed",
}
TYPES = {"story", "task", "bug", "spike", "adr", "audit", "verdict", "evidence"}
EXTRA = {
    "story": ["hypothesis", "epic", "ac", "invest", "nfr"],
    "task": ["parent", "done_when", "estimate_h"],
    "bug": ["steps", "expected", "actual", "env", "severity"],
    "spike": ["question", "timebox_h", "answer_format"],
    "adr": ["decision", "alternatives", "consequences", "sourcing_level"],
    "audit": ["scope", "sample", "criteria", "verdict"],
    "verdict": ["gate", "norm", "result", "reason"],
    "evidence": ["claim", "url", "accessed", "quote", "source_type"],
}
SCOPES = {"01", "02", "03", "04"}


def parse_front_matter(text: str) -> tuple[dict, str]:
    text = text.lstrip("\ufeff \t\r\n")
    if not text.startswith("---"):
        return {}, text
    end = text.find("\n---", 3)
    if end < 0:
        return {}, text
    raw = text[3:end]
    body = text[end + 4:]
    import yaml  # обязателен: без него разбор молча врёт

    return (yaml.safe_load(raw) or {}), body


def lint(path: Path) -> tuple[list[str], list[str]]:
    errors: list[str] = []
    warnings: list[str] = []
    text = path.read_text(encoding="utf-8")
    fm, body = parse_front_matter(text)

    if not fm:
        return ["нет YAML-конверта: тикет без конверта не читается"], []

    for f in COMMON:
        if fm.get(f) in (None, "", [], {}):
            errors.append(f"обязательное поле пустое: {f}")

    ttype = str(fm.get("type", ""))
    if ttype not in TYPES:
        errors.append(f"неизвестный type: {ttype!r} (допустимо: {', '.join(sorted(TYPES))})")
    else:
        for f in EXTRA.get(ttype, []):
            if fm.get(f) in (None, "", [], {}):
                errors.append(f"для type={ttype} обязательно поле: {f}")

    state = str(fm.get("state", ""))
    if state and state not in STATES:
        errors.append(f"неизвестное состояние: {state!r}")

    if fm.get("hypothesis") and not re.fullmatch(r"H-\d{2}\.\d+", str(fm["hypothesis"])):
        errors.append("hypothesis должна иметь вид H-NN.K")

    ac = fm.get("ac") or []
    if isinstance(ac, str):
        ac = [ac]
    for i, item in enumerate(ac, 1):
        if not re.match(r"Given .+, when .+, then .+", str(item), re.I):
            errors.append(f"AC-{i} не в формате Given-When-Then")

    gates = fm.get("gates") or {}
    if isinstance(gates, dict) and any(str(v).strip() == "block" for v in gates.values()):
        if state not in ("To Do", "Draft", "Open"):
            errors.append("гейт = block запрещает брать тикет в работу")

    if state in ("In Review", "To Test", "Done", "Verified", "Closed"):
        reviewer = str(fm.get("reviewed_by", "")).strip()
        if not reviewer:
            errors.append("переход в проверку требует поля reviewed_by")
        elif reviewer == str(fm.get("owner", "")).strip():
            errors.append("reviewed_by совпадает с owner: автор не проверяет себя")

    # Требование проверяется на входе в проверку, а не повторно в Done:
    # тикет, дошедший до Done до появления правила, не должен задним числом падать.
    if state in ("In Review", "To Test"):
        if not str(fm.get("plan_ref", "")).strip():
            errors.append(f"состояние {state} требует plan_ref (framework §7)")
        if not fm.get("verifier"):
            errors.append(f"состояние {state} требует verifier с verdict")

    if state in ("Done", "Closed"):
        if "evidence" not in body.lower() and "доказательств" not in body.lower():
            errors.append("Done/Closed требует блок evidence")
        if not re.search(r"\|\s*\S.*\|.*\S.*\|", body):
            warnings.append("таблица доказательств пустая или отсутствует")

    for key in ("created", "due"):
        val = str(fm.get(key, ""))
        if val and not re.fullmatch(r"\d{4}-\d{2}-\d{2}", val):
            errors.append(f"{key} должна быть датой ГГГГ-ММ-ДД")

    vis = fm.get("visibility")
    if isinstance(vis, list) and "auditor" not in [str(v) for v in vis]:
        warnings.append("в visibility нет auditor: аудит не сможет проверить тикет")

    if fm.get("wip_slot") is None and state == "In Progress":
        errors.append("In Progress требует wip_slot")

    return errors, warnings


def main(argv: list[str]) -> int:
    try:
        import yaml  # noqa: F401
    except ImportError:
        print("PyYAML не установлен: pip install pyyaml (иначе разбор конверта врёт)")
        return 2
    paths = [Path(a) for a in argv] or sorted(Path("team/tickets").glob("*.md"))
    failed = 0
    for p in paths:
        errors, warnings = lint(p)
        mark = "FAIL" if errors else "ok"
        print(f"[{mark}] {p}")
        for e in errors:
            print(f"  error: {e}")
        for w in warnings:
            print(f"  warn:  {w}")
        failed += 1 if errors else 0
    print(f"\n{len(paths)} тикет(ов), провалено: {failed}")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
