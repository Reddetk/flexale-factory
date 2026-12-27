#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Гейт протокола фабрики (team/protocol.md).

Проверяет этапы тикета по артефактам: конверт, план, вердикты проверяющих,
декомпозиция с DoD-критериями, шаги и приёмка.

    python tools/protocol_gate.py team/tickets/T-0007.md --stage plan
    python tools/protocol_gate.py --self-test

Код возврата 0 — этап пройден, 1 — переход запрещён.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from ticket_lint import lint as lint_ticket, parse_front_matter as parse_ticket  # noqa: E402
from plan_lint import lint as lint_plan  # noqa: E402

STAGES = ["dor", "plan", "decompose", "steps", "done"]
FREE_MODEL = "opencode-go/iceman-contributor-free"
WEAK = {"сделано", "готово", "done", "работает", "исправлено", "проверено", "ок", "ok", "выполнено"}
CMD_RE = re.compile(
    r"`|\.(?:py|ps1|mjs|js|go|sh|cmd|json|ya?ml)\b|^(?:python|node|npm|npx|go|git|pytest|grep|rg|curl|act)\b",
    re.I,
)


def _plan_fm(text: str) -> tuple[dict, str]:
    import yaml

    text = text.lstrip("\ufeff")
    if not text.startswith("---"):
        return {}, text
    end = text.find("\n---", 3)
    if end < 0:
        return {}, text
    return (yaml.safe_load(text[3:end]) or {}), text[end + 4:]


def _sec(text: str, num: int) -> str:
    m = re.search(rf"^##\s+{num}\.", text, re.M)
    if not m:
        return ""
    rest = text[m.end():]
    nxt = re.search(r"^##\s+\d+\.", rest, re.M)
    return rest[: nxt.start()] if nxt else rest


def _verdicts(text: str) -> list[dict]:
    out = []
    for raw in re.findall(r"```json\s*(\{.*?\})\s*```", text, re.S):
        try:
            data = json.loads(raw)
        except json.JSONDecodeError:
            continue
        if isinstance(data, dict):
            out.append(data)
    return out


def _verdict_errors(verdicts: list[dict], stage: str, author: str) -> list[str]:
    found = [v for v in verdicts if v.get("stage") == stage]
    if not found:
        return [f"нет вердикта проверяющего stage={stage}"]
    v = found[-1]
    if v.get("verdict") != "pass":
        errs = [f"stage={stage}: вердикт {v.get('verdict')!r}, нужен pass"]
        if v.get("missing"):
            errs.append("missing: " + ", ".join(map(str, v["missing"])))
        return errs
    errs = []
    model = str(v.get("verifier_model") or "").strip()
    if not model:
        errs.append(f"stage={stage}: нет verifier_model")
    elif model == author:
        errs.append(f"stage={stage}: проверяющий совпадает с автором ({model})")
    elif model != FREE_MODEL and not (v.get("fallback") is True and str(v.get("fallback_reason") or "").strip()):
        errs.append(f"stage={stage}: модель {model} не {FREE_MODEL} без fallback=true и fallback_reason")
    return errs


def _critique_errors(sec3: str) -> list[str]:
    errs = []
    rows = [l for l in sec3.splitlines() if re.match(r"^\|\s*\d+\s*\|", l)]
    if len(rows) < 4:
        errs.append("критика: меньше 4 критериев")
    if re.search(r"\|\s*fail\s*\|", sec3, re.I):
        errs.append("критика содержит fail — план не исполняется")
    if not re.search(r"\|\s*pass\s*\|", sec3, re.I):
        errs.append("критика: нет ни одного pass")
    return errs


def _plan_rows(sec2: str) -> list[list[str]]:
    head = re.split(r"^###\s+2\.1", sec2, maxsplit=1, flags=re.M)[0]
    rows = []
    for line in head.splitlines():
        if re.match(r"^\|\s*\d+\s*\|", line):
            rows.append([c.strip() for c in line.strip().strip("|").split("|")])
    return rows


def _decomp_errors(sec2: str, step_nums: list[int]) -> list[str]:
    m = re.search(r"^###\s+2\.1.*$", sec2, re.M)
    if not m:
        return ["нет раздела 2.1 «Декомпозиция»"]
    rest = sec2[m.end():]
    nxt = re.search(r"^(?:##|###)\s", rest, re.M)
    block = rest[: nxt.start()] if nxt else rest
    rows = []
    for line in block.splitlines():
        mm = re.match(r"^\|\s*(\d+(?:\.\d+)?)\s*\|", line)
        if mm:
            rows.append((mm.group(1), [c.strip() for c in line.strip().strip("|").split("|")]))
    if not rows:
        return ["декомпозиция пуста: нужна таблица 2.1"]
    errs, covered = [], set()
    for num, cells in rows:
        covered.add(int(num.split(".")[0]))
        if len(cells) < 4:
            errs.append(f"строка {num}: нужны 4 колонки (#, Подзадача, DoD-критерий, Проверка)")
            continue
        sub, crit, cmd = cells[1], cells[2], cells[3]
        if not sub:
            errs.append(f"{num}: пустая подзадача")
        c = crit.strip(" `«»\"'.-*").lower()
        if len(c) < 8 or c in WEAK:
            errs.append(f"{num}: DoD-критерий пустой или недоказательный ({crit!r})")
        if not cmd or not CMD_RE.search(cmd):
            errs.append(f"{num}: нет команды проверки ({cmd!r})")
    missing = sorted(set(step_nums) - covered)
    if missing:
        errs.append("шаги без декомпозиции: " + ", ".join(map(str, missing)))
    return errs


def _evidence_errors(body: str) -> list[str]:
    m = re.search(r"^##\s+(?:Доказательства|Evidence)\b.*$", body, re.M | re.I)
    if not m:
        return ["нет раздела «## Доказательства»"]
    rest = body[m.end():]
    nxt = re.search(r"^##\s", rest, re.M)
    block = rest[: nxt.start()] if nxt else rest
    good = 0
    for line in block.splitlines():
        if not line.strip().startswith("|"):
            continue
        cells = [c.strip() for c in line.strip().strip("|").split("|")]
        if len(cells) >= 3 and all(cells[:3]) and not set(cells[0]) <= set("-: ") and CMD_RE.search(cells[0]):
            good += 1
    return [] if good else ["в §Доказательства нет строки: команда | результат | дата"]


def _criteria_errors(kind: str) -> list[str]:
    path = Path("team/criteria") / f"{kind}.json"
    if not path.is_file():
        return [f"нет {path} (критерии {kind.upper()} из config/criteria/{kind}.json)"]
    try:
        import json
        data = json.loads(path.read_text(encoding="utf-8"))
    except Exception as e:
        return [f"{path}: битый JSON ({e})"]
    errs = []
    if data.get("id") != kind:
        errs.append(f"{path}: id={data.get('id')!r}, ожидалось {kind!r}")
    if not isinstance(data.get("items"), list) or not data["items"]:
        errs.append(f"{path}: пуст items")
    else:
        for it in data["items"]:
            if not isinstance(it, dict) or not it.get("id") or not it.get("check") or not it.get("proof"):
                errs.append(f"{path}: пункт без id/check/proof")
    return errs


R07_TRIGGER_RE = re.compile(
    r"(?:нов\w*\s+модул|new\s+module|контракт\w*\s+api|api[-\s]?contract|смен\w*\s+хранилищ|хранилищ\w*|"
    r"схем\w*\s+данных|миграц\w*|migration|аутентификац\w*|(?<![-\w])auth(?![-\w])|безопасност\w*|"
    r"(?<![-\w])security(?![-\w])|\bпдн\b|персональн\w*\s+данн|инфраструктур\w*|(?<![-\w])infra(?![-\w])|"
    r"(?<![-\w])deploy(?![-\w])|разв[её]рт\w*|(?<![-\w])bootstrap(?![-\w])|(?<![-\w])nfr(?![-\w])|"
    r"(?<![-\w])sla(?![-\w])|отклонени\w*\s+от\s+принцип)",
    re.I,
)


def _r07_errors(fields: dict, body: str, plan_text: str) -> list[str]:
    """R-07: архитектурный триггер требует Accepted ADR со ссылкой в тикете/плане."""
    if str(fields.get("type") or "").lower() == "adr":
        return []
    reasons = []
    raw_triggers = fields.get("arch_triggers") or fields.get("arch_trigger")
    if isinstance(raw_triggers, list) and raw_triggers:
        reasons.append("arch_triggers=" + ",".join(map(str, raw_triggers)))
    elif isinstance(raw_triggers, str) and raw_triggers.strip() and raw_triggers.strip() != "[]":
        reasons.append(f"arch_triggers={raw_triggers}")
    for key in ("arch_required", "adr_required", "architecture", "r07_required"):
        val = fields.get(key)
        if val is True or str(val or "").strip().lower() in {"true", "yes", "1", "да"}:
            reasons.append(f"{key}=true")
    hay = "\n".join(str(x) for x in [fields.get("title"), fields.get("scope"), fields.get("done_when"), body] if x)
    m = R07_TRIGGER_RE.search(hay)
    if m:
        reasons.append(f"совпадение «{m.group(0)}»")
    if not reasons:
        return []
    env_path = os.environ.get("FACTORY_ADRS_FILE")
    candidates = []
    if env_path:
        candidates.append(Path(env_path))
    candidates += [Path("config/adrs.json"), Path("../flexale-factory/config/adrs.json")]
    reg_path = next((p for p in candidates if p.is_file()), None)
    ticket_text = body + "\n" + plan_text + "\n" + " ".join(str(v) for v in fields.values())
    refs = sorted(set(re.findall(r"ADR-\d{4}", ticket_text)))
    if not reg_path:
        return ["R-07: не найден реестр ADR (config/adrs.json / FACTORY_ADRS_FILE)"]
    try:
        data = json.loads(reg_path.read_text(encoding="utf-8-sig"))
    except Exception as e:
        return [f"R-07: битый реестр ADR {reg_path}: {e}"]
    entries = {str(a.get("id")): a for a in (data.get("adrs") or []) if isinstance(a, dict)}
    accepted = [r for r in refs if entries.get(r, {}).get("status") == "Accepted"]
    if accepted:
        return []
    detail = " (" + ", ".join(f"{r}={entries.get(r, {}).get('status', 'не найден')}" for r in refs) + ")" if refs else ""
    return [
        "R-07: архитектурный триггер (" + "; ".join(reasons) + "), нужен Accepted ADR: "
        "добавь поле adr: ADR-NNNN в шапку тикета или ссылку ADR-NNNN в тикете/плане" + detail
    ]


def check(ticket_path: str | Path) -> dict[str, list[str] | None]:
    """Пустой список — этап пройден, список ошибок — провал, None — заблокирован."""
    out: dict[str, list[str] | None] = {s: None for s in STAGES}
    path = Path(ticket_path)
    if not path.is_file():
        out["dor"] = [f"нет тикета: {ticket_path}"]
        return out

    # --- dor: конверт, план-черновик (S0–S1)
    errs, _ = lint_ticket(path)
    errs += _criteria_errors("dor")
    tfm, _body = parse_ticket(path.read_text(encoding="utf-8"))
    pref = str(tfm.get("plan_ref") or "").strip()
    if not pref:
        errs.append("нет plan_ref")
    plan_path = Path(pref) if pref else None
    if plan_path and not plan_path.is_file():
        errs.append(f"plan_ref не существует: {pref}")
        plan_path = None
    text, pfm, author, sec2 = "", {}, "", ""
    if plan_path:
        text = plan_path.read_text(encoding="utf-8")
        pfm, _ = _plan_fm(text)
        author = str(pfm.get("author_model") or "").strip()
        for key in ("plan", "ticket", "role", "skill", "author_model"):
            if not str(pfm.get(key) or "").strip():
                errs.append(f"шапка плана: нет {key}")
        if pfm and str(pfm.get("ticket", "")).strip() != str(tfm.get("ticket", "")).strip():
            errs.append(f"шапка плана: ticket {pfm.get('ticket')!r} ≠ тикет {tfm.get('ticket')!r}")
        for n in range(1, 7):
            if not _sec(text, n).strip():
                errs.append(f"в плане нет раздела {n} (§{n})")
        sec2 = _sec(text, 2)
        rows = _plan_rows(sec2)
        if not rows:
            errs.append("в плане нет шагов (строки | N | Task | Action | Result | Est |)")
        for i, cells in enumerate(rows, 1):
            if len(cells) < 5 or not all(cells[1:4]):
                errs.append(f"шаг {cells[0] if cells else i}: пустые Task/Action/Result")
        if _sec(text, 3).strip():
            errs += _critique_errors(_sec(text, 3))
        errs += _r07_errors(tfm, _body, text)
    out["dor"] = errs
    if errs:
        return out

    # --- plan: структура по plan_lint + слепой вердикт плана (S2)
    e = [x for x in lint_plan(plan_path)[0]]
    step_nums = [int(c[0]) for c in _plan_rows(sec2)]
    verdicts = _verdicts(text)
    e += _verdict_errors(verdicts, "plan", author)
    e += _r07_errors(tfm, _body, text)
    out["plan"] = e
    if e:
        return out

    # --- decompose: покрытие шагов, критерий и команда на строку, вердикт (S4)
    e = _decomp_errors(sec2, step_nums)
    e += _verdict_errors(verdicts, "decompose", author)
    out["decompose"] = e
    if e:
        return out

    # --- steps: вердикт на каждый шаг (S5)
    e = []
    for n in step_nums:
        e += _verdict_errors(verdicts, f"step-{n}", author)
    out["steps"] = e
    if e:
        return out

    # --- done: приёмка не автором и evidence (S6)
    e, _ = lint_ticket(path)
    tfm2, body2 = parse_ticket(path.read_text(encoding="utf-8"))
    reviewer = str(tfm2.get("reviewed_by") or "").strip()
    owner = str(tfm2.get("owner") or "").strip()
    if not reviewer:
        e.append("нет reviewed_by — приёмка не автором")
    elif reviewer == owner:
        e.append("reviewed_by совпадает с owner: автор не проверяет себя")
    if not tfm2.get("verifier"):
        e.append("нет поля verifier")
    e += _evidence_errors(body2)
    e += _criteria_errors("dod")
    out["done"] = e
    return out


def _self_test() -> int:
    ticket = """---
ticket: T-9000
type: task
title: "тест гейта"
state: To Do
producer: po
consumer: dev
owner: dev
parent: E-00
plan_ref: "team/plans/P-9000.md"
priority: P2
created: 2026-12-26
due: 2026-12-27
estimate_h: 2
done_when: "go test ./... exit 0"
gates: {152-fz: pass}
visibility: [po, dev, auditor]
reviewed_by: qa
verifier: pass
---
## Что
Тестовая задача.
## Доказательства

| Команда | Результат | Дата |
|---|---|---|
| `go test ./...` | ok | 2026-12-26 |
"""
    plan = """---
plan: P-9000
ticket: T-9000
role: dev
skill: нет (тест)
author_model: opencode-go/deepseek-v4.1-flash
---
# P-9000 — тестовый план

## 1. Situation
Дано: тестовый тикет.

## 2. Plan
| # | Task | Action | Result | Est |
|---|---|---|---|---|
| 1 | тест | правка | go test ok | 1 ч |

### 2.1. Декомпозиция
| # | Подзадача | DoD-критерий | Проверка (команда) |
|---|---|---|---|
| 1.1 | unit-тест | go test ./... exit 0, ok | `go test ./...` |

## 3. Critique
| # | Критерий | Стандарт | Вердикт | Что поменять |
|---|---|---|---|---|
| 1 | AC покрыты | GWT | pass | — |
| 2 | Result проверяем | DoD | pass | — |
| 3 | риски | ISO 31000 | pass | — |
| 4 | WIP | Kanban | pass | — |

## 4. Verify
```json
{"stage":"plan","verdict":"pass","verifier_model":"opencode-go/iceman-contributor-free","reasons":[],"missing":[]}
```
```json
{"stage":"decompose","verdict":"pass","verifier_model":"opencode-go/iceman-contributor-free","reasons":[],"missing":[]}
```

## 5. Шаги
### Шаг 1
- **S:** тикет в To Do.
- **T:** шаг 1 плана.
- **A:** правка файла.
- **R:** go test ok.
```json
{"stage":"step-1","verdict":"pass","verifier_model":"opencode-go/iceman-contributor-free","reasons":[],"missing":[]}
```

## 6. Handoff
```yaml
plan_ref: "team/plans/P-9000.md"
critique: pass
```
"""
    cases = 0
    old = os.getcwd()
    with tempfile.TemporaryDirectory() as td:
        os.chdir(td)
        try:
            tp = Path("team/tickets/T-9000.md")
            pp = Path("team/plans/P-9000.md")
            cp = Path("team/criteria")
            tp.parent.mkdir(parents=True)
            pp.parent.mkdir(parents=True)
            cp.mkdir(parents=True)
            for k in ("dor", "dod"):
                (cp / f"{k}.json").write_text(
                    '{"id":"%s","items":[{"id":"X-01","check":"тест","proof":"тест"}]}' % k,
                    encoding="utf-8",
                )

            def run(t=ticket, p=plan):
                tp.write_text(t, encoding="utf-8")
                pp.write_text(p, encoding="utf-8")
                return check(tp)

            r = run()
            assert all(r[s] == [] for s in STAGES), r
            cases += 1

            # R-07: архитектурный триггер требует Accepted ADR со ссылкой в тикете
            (Path("config")).mkdir(exist_ok=True)
            Path("config/adrs.json").write_text(
                '{"adrs":[{"id":"ADR-9001","status":"Accepted"},{"id":"ADR-9002","status":"Proposed"}]}',
                encoding="utf-8",
            )
            arch_ticket = ticket.replace("type: task", "type: task\narch_triggers: new-module\nadr: ADR-9001")
            r = run(t=arch_ticket)
            assert all(r[s] == [] for s in STAGES), r
            cases += 1
            r = run(t=arch_ticket.replace("adr: ADR-9001", ""))
            assert r["dor"] and any("R-07" in x for x in r["dor"]), r
            cases += 1
            r = run(t=arch_ticket.replace("adr: ADR-9001", "adr: ADR-9002"))
            assert r["dor"] and any("R-07" in x for x in r["dor"]), r
            cases += 1

            r = run(p=plan.replace('"stage":"plan","verdict":"pass","verifier_model":"opencode-go/iceman-contributor-free"',
                                    '"stage":"plan","verdict":"pass","verifier_model":"opencode-go/deepseek-v4.1-flash"'))
            assert r["plan"] and r["decompose"] is None, r
            cases += 1

            r = run(p=plan.replace("go test ./... exit 0, ok", "сделано"))
            assert r["decompose"], r
            cases += 1

            r = run(p="\n".join(l for l in plan.splitlines() if not l.startswith("| 1.1 |")))
            assert r["decompose"], r
            cases += 1

            r = run(p=plan.replace('"stage":"decompose","verdict":"pass"', '"stage":"decompose","verdict":"fail"'))
            assert r["decompose"], r
            cases += 1

            r = run(p=plan.replace('"stage":"step-1","verdict":"pass"', '"stage":"step-1","verdict":"fail"'))
            assert r["steps"], r
            cases += 1

            r = run(t=ticket.replace("reviewed_by: qa", "reviewed_by: dev"))
            assert r["done"], r
            cases += 1
        finally:
            os.chdir(old)
    print(f"SELF-TEST ok ({cases} cases)")
    return 0


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(description="Гейт протокола фабрики (team/protocol.md)")
    ap.add_argument("ticket", nargs="?", help="team/tickets/T-NNNN.md")
    ap.add_argument("--stage", choices=STAGES)
    ap.add_argument("--self-test", action="store_true")
    ns = ap.parse_args(argv)
    if ns.self_test:
        return _self_test()
    if not ns.ticket:
        ap.error("укажи тикет или --self-test")

    res = check(ns.ticket)
    if ns.stage:
        errs = res[ns.stage]
        if errs is None:
            print(f"[BLOCKED] {ns.ticket} {ns.stage}: предыдущий этап не пройден")
            return 1
        if errs:
            print(f"[FAIL] {ns.ticket} {ns.stage}")
            for x in errs:
                print("  - " + x)
            return 1
        print(f"[ok] {ns.ticket} {ns.stage}")
        return 0

    ok = all(res[s] == [] for s in STAGES)
    for s in STAGES:
        errs = res[s]
        if errs is None:
            print(f"[blocked] {s}")
        elif errs:
            print(f"[FAIL] {s}")
            for x in errs:
                print("  - " + x)
        else:
            print(f"[ok] {s}")
    print("ИТОГ: " + ("этапы пройдены до done" if ok else "переход запрещён"))
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
