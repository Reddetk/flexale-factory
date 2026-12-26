#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Линтер плана: не даёт проскочить без критики и проверки.

Проверяет team/templates/plan.md-структуру:
- есть Situation, Plan, Critique, Verify, шаги STAR, Handoff;
- у каждого шага заполнены S/T/A/R;
- критика содержит вердикты pass/condition/fail;
- есть JSON-вердикт проверяющего;
- Handoff ссылается на план и модель.

    python tools/plan_lint.py team/plans/P-0000.md
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

REQUIRED_SECTIONS = ["## 1. Situation", "## 2. Plan", "## 3. Critique", "## 4. Verify", "## 5. Шаги", "## 6. Handoff"]
STAR = ["**S:**", "**T:**", "**A:**", "**R:**"]
VERDICTS = {"pass", "condition", "fail"}


def lint(path: Path) -> tuple[list[str], list[str]]:
    errors: list[str] = []
    warnings: list[str] = []
    text = path.read_text(encoding="utf-8-sig")

    for s in REQUIRED_SECTIONS:
        if s not in text:
            errors.append(f"нет раздела: {s}")

    plan_rows = [l for l in text.splitlines() if re.match(r"^\|\s*\d+\s*\|", l) and "Task" not in l]
    if not plan_rows:
        errors.append("в плане нет ни одного шага (строки таблицы с номером)")

    critique_start = text.find("## 3. Critique")
    critique_end = text.find("## 4. Verify")
    if critique_start > 0 and critique_end > critique_start:
        block = text[critique_start:critique_end]
        rows = [l for l in block.splitlines() if re.match(r"^\|\s*\d+\s*\|", l)]
        if len(rows) < 4:
            errors.append("критика содержит меньше 4 критериев")
        found = {v for v in VERDICTS for l in rows if re.search(rf"\|\s*{v}\s*\|", l)}
        if not found:
            errors.append("в критике нет вердиктов pass/condition/fail")
        if "fail" in found and "condition" not in found and "pass" not in found:
            warnings.append("критика только с fail: план не должен исполняться")

    steps_part = text[text.find("## 5. Шаги"):text.find("## 6. Handoff")] if "## 5. Шаги" in text else ""
    step_count = len(re.findall(r"^### Шаг \d+", steps_part, re.M))
    if step_count == 0:
        errors.append("нет шагов STAR")
    for field in STAR:
        got = steps_part.count(field)
        if got < step_count:
            errors.append(f"поле {field} заполнено не у всех шагов ({got} из {step_count})")

    verdicts = re.findall(r"```json\s*(\{.*?\})\s*```", text, re.S)
    if not verdicts:
        errors.append("нет JSON-вердикта проверяющего")
    else:
        for raw in verdicts:
            try:
                data = json.loads(raw)
            except json.JSONDecodeError:
                errors.append("JSON-вердикт не парсится")
                continue
            if data.get("verdict") not in VERDICTS:
                errors.append("в вердикте нет verdict=pass|condition|fail")
            if data.get("verdict") == "fail":
                warnings.append("проверяющий вернул fail: шаг не сдан")

    if "opencode-go/iceman-contributor-free" not in text and "model:" not in text:
        warnings.append("не указана модель проверяющего")

    return errors, warnings


def main(argv: list[str]) -> int:
    paths = [Path(a) for a in argv] or sorted(Path("team/plans").glob("*.md"))
    failed = 0
    for p in paths:
        errors, warnings = lint(p)
        print(f"[{'FAIL' if errors else 'ok'}] {p}")
        for e in errors:
            print(f"  error: {e}")
        for w in warnings:
            print(f"  warn:  {w}")
        failed += 1 if errors else 0
    print(f"\n{len(paths)} план(ов), провалено: {failed}")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
