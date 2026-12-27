#!/usr/bin/env python3
"""Render a simple BPMN/state-machine JSON diagram to SVG or PNG (Pillow for PNG).

    python vision_render.py diagram.json out.svg|out.png

Spec: {"diagram":"bpmn|state-machine","title":"...","lanes":[{"id","name"}],
"nodes":[{"id","name","type":"start|end|task|gateway|state","lane"}],
"edges":[{"from","to","label"}]}
"""
from __future__ import annotations

import json
import sys
from pathlib import Path


def esc(s: str) -> str:
    return str(s or "").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace('"', "&quot;")


def layout(spec: dict) -> tuple[dict, dict, int, int]:
    nodes = spec.get("nodes") or []
    lanes = spec.get("lanes") or []
    pos = {}
    cols = max(1, min(4, len(nodes)))
    lane_names = {l.get("id"): l.get("name") or l.get("id") for l in lanes}
    rows_by_lane: dict[str, list] = {}
    for n in nodes:
        rows_by_lane.setdefault(str(n.get("lane") or ""), []).append(n)
    row_keys = list(rows_by_lane.keys()) if lanes else [""]
    if lanes:
        for l in lanes:
            lid = str(l.get("id") or "")
            if lid not in row_keys:
                row_keys.append(lid)
    else:
        for k in rows_by_lane:
            if k and k not in row_keys:
                row_keys.append(k)
    max_cols = 1
    for r, key in enumerate(row_keys):
        group = rows_by_lane.get(key, [])
        max_cols = max(max_cols, len(group))
        for c, n in enumerate(group):
            pos[str(n.get("id"))] = (40 + c * 230, 70 + r * 135, 170, 60)
    for n in nodes:
        if str(n.get("id")) not in pos:
            r = len(row_keys)
            pos[str(n.get("id"))] = (40, 70 + r * 135, 170, 60)
            row_keys.append("")
    width = max(720, 80 + max_cols * 230)
    height = 110 + max(1, len(row_keys)) * 135
    return pos, lane_names, width, height


def render_svg(spec: dict) -> str:
    pos, lane_names, width, height = layout(spec)
    lanes = spec.get("lanes") or []
    nodes = spec.get("nodes") or []
    edges = spec.get("edges") or []
    out = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="0 0 {width} {height}" font-family="Arial, sans-serif">']
    out.append('<defs><marker id="arrow" markerWidth="10" markerHeight="10" refX="8" refY="3" orient="auto"><path d="M0,0 L0,6 L9,3 z" fill="#334155"/></marker></defs>')
    out.append(f'<rect width="{width}" height="{height}" fill="#ffffff"/>')
    out.append(f'<text x="24" y="30" font-size="18" font-weight="bold" fill="#0f172a">{esc(spec.get("title") or spec.get("diagram") or "diagram")}</text>')
    if lanes:
        row_keys = [str(l.get("id") or "") for l in lanes]
        for r, lid in enumerate(row_keys):
            y = 50 + r * 135
            out.append(f'<rect x="10" y="{y}" width="{width-20}" height="120" fill="#f8fafc" stroke="#cbd5e1"/>')
            out.append(f'<text x="18" y="{y+20}" font-size="12" fill="#475569">{esc(lane_names.get(lid, lid))}</text>')
    for n in nodes:
        nid = str(n.get("id"))
        x, y, w, h = pos.get(nid, (40, 70, 170, 60))
        typ = str(n.get("type") or "task")
        if typ == "gateway":
            pts = f"{x+w/2},{y} {x+w},{y+h/2} {x+w/2},{y+h} {x},{y+h/2}"
            out.append(f'<polygon points="{pts}" fill="#fef3c7" stroke="#b45309" stroke-width="2"/>')
        elif typ in ("start", "end"):
            out.append(f'<circle cx="{x+w/2}" cy="{y+h/2}" r="26" fill="#dcfce7" stroke="#15803d" stroke-width="2"/>')
        else:
            rx = 10 if typ == "state" else 4
            out.append(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{rx}" fill="#e0f2fe" stroke="#0369a1" stroke-width="2"/>')
        label = str(n.get("name") or nid)
        out.append(f'<text x="{x+w/2}" y="{y+h/2+4}" text-anchor="middle" font-size="12" fill="#0f172a">{esc(label)}</text>')
        out.append(f'<text x="{x+w/2}" y="{y-4}" text-anchor="middle" font-size="10" fill="#64748b">{esc(nid)}</text>')
    for e in edges:
        a = pos.get(str(e.get("from")))
        b = pos.get(str(e.get("to")))
        if not a or not b:
            continue
        x1, y1 = a[0] + a[2] / 2, a[1] + a[3] / 2
        x2, y2 = b[0] + b[2] / 2, b[1] + b[3] / 2
        out.append(f'<line x1="{x1}" y1="{y1}" x2="{x2}" y2="{y2}" stroke="#334155" stroke-width="2" marker-end="url(#arrow)"/>')
        if e.get("label"):
            mx, my = (x1 + x2) / 2, (y1 + y2) / 2 - 6
            out.append(f'<text x="{mx}" y="{my}" text-anchor="middle" font-size="11" fill="#be123c">{esc(e.get("label"))}</text>')
    out.append("</svg>")
    return "\n".join(out) + "\n"


def render_png(spec: dict, out_path: str) -> None:
    from PIL import Image, ImageDraw, ImageFont

    pos, lane_names, width, height = layout(spec)
    img = Image.new("RGB", (width, height), "white")
    d = ImageDraw.Draw(img)
    try:
        font = ImageFont.load_default()
    except Exception:
        font = None

    def text(xy, t, fill="black"):
        d.text(xy, str(t), fill=fill, font=font)

    text((24, 16), spec.get("title") or spec.get("diagram") or "diagram", "#0f172a")
    lanes = spec.get("lanes") or []
    if lanes:
        for r, l in enumerate(lanes):
            y = 50 + r * 135
            d.rectangle([10, y, width - 10, y + 120], fill="#f8fafc", outline="#cbd5e1")
            text((18, y + 6), lane_names.get(str(l.get("id")), str(l.get("id"))), "#475569")
    for n in spec.get("nodes") or []:
        nid = str(n.get("id"))
        x, y, w, h = pos.get(nid, (40, 70, 170, 60))
        typ = str(n.get("type") or "task")
        if typ == "gateway":
            d.polygon([(x + w / 2, y), (x + w, y + h / 2), (x + w / 2, y + h), (x, y + h / 2)], fill="#fef3c7", outline="#b45309")
        elif typ in ("start", "end"):
            d.ellipse([x + w / 2 - 26, y + h / 2 - 26, x + w / 2 + 26, y + h / 2 + 26], fill="#dcfce7", outline="#15803d", width=2)
        else:
            d.rounded_rectangle([x, y, x + w, y + h], radius=10 if typ == "state" else 4, fill="#e0f2fe", outline="#0369a1", width=2)
        label = str(n.get("name") or nid)
        text((x + 8, y + h / 2 - 6), label, "#0f172a")
        text((x + 8, y - 14), nid, "#64748b")
    for e in spec.get("edges") or []:
        a = pos.get(str(e.get("from")))
        b = pos.get(str(e.get("to")))
        if not a or not b:
            continue
        x1, y1 = a[0] + a[2] / 2, a[1] + a[3] / 2
        x2, y2 = b[0] + b[2] / 2, b[1] + b[3] / 2
        d.line([x1, y1, x2, y2], fill="#334155", width=2)
        if e.get("label"):
            text(((x1 + x2) / 2 - 20, (y1 + y2) / 2 - 12), e.get("label"), "#be123c")
    img.save(out_path)


def main() -> int:
    if len(sys.argv) < 3:
        print("usage: vision_render.py diagram.json out.svg|out.png", file=sys.stderr)
        return 2
    spec = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8-sig"))
    out = sys.argv[2]
    if out.lower().endswith(".svg"):
        Path(out).write_text(render_svg(spec), encoding="utf-8")
    elif out.lower().endswith(".png"):
        render_png(spec, out)
    else:
        print("output must be .svg or .png", file=sys.stderr)
        return 2
    print(out)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
