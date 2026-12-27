#!/usr/bin/env python3
"""Render a BPMN / state-machine JSON diagram to SVG or PNG (Pillow for PNG).

    python vision_render.py diagram.json out.svg|out.png

Spec: {"diagram":"bpmn|state-machine","title":"...","lanes":[{"id","name"}],
"nodes":[{"id","name","type":"start|end|task|gateway|state","lane"}],
"edges":[{"from","to","label"}]}
"""
from __future__ import annotations

import json
import math
import sys
from collections import Counter, defaultdict
from pathlib import Path

FONT_CANDIDATES = [
    "C:/Windows/Fonts/arial.ttf",
    "C:/Windows/Fonts/DejaVuSans.ttf",
    "C:/Windows/Fonts/segoeui.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
    "/System/Library/Fonts/Supplemental/Arial.ttf",
]
BOLD_CANDIDATES = [
    "C:/Windows/Fonts/arialbd.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
]


def esc(s: str) -> str:
    return str(s or "").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace('"', "&quot;")


def load_font(size: int, bold: bool = False):
    from PIL import ImageFont

    for p in (BOLD_CANDIDATES if bold else []) + FONT_CANDIDATES:
        if Path(p).exists():
            try:
                return ImageFont.truetype(p, size=size)
            except Exception:
                pass
    return ImageFont.load_default()


def wrap_text(text: str, max_chars: int = 22, max_lines: int = 2) -> list[str]:
    words = str(text or "").split()
    lines, cur = [], ""
    for w in words:
        cand = (cur + " " + w).strip()
        if len(cand) > max_chars and cur:
            lines.append(cur)
            cur = w
        else:
            cur = cand
    if cur:
        lines.append(cur)
    if len(lines) > max_lines:
        lines = lines[: max_lines - 1] + [" ".join(lines[max_lines - 1 :])[: max_chars + 3] + "…"]
    return lines or [""]


def layout(spec: dict):
    nodes = spec.get("nodes") or []
    lanes = spec.get("lanes") or []
    pos = {}
    lane_names = {str(l.get("id") or ""): str(l.get("name") or l.get("id") or "") for l in lanes}
    rows_by_lane: dict[str, list] = {}
    for n in nodes:
        rows_by_lane.setdefault(str(n.get("lane") or ""), []).append(n)
    if lanes:
        row_keys = [str(l.get("id") or "") for l in lanes]
        for k in rows_by_lane:
            if k not in row_keys:
                row_keys.append(k)
    else:
        row_keys = list(rows_by_lane.keys()) or [""]
    max_cols = 1
    step_x, step_y = 280, 185
    for r, key in enumerate(row_keys):
        group = rows_by_lane.get(key, [])
        max_cols = max(max_cols, len(group))
        for c, n in enumerate(group):
            pos[str(n.get("id"))] = (50 + c * step_x, 90 + r * step_y, 180, 60)
    for n in nodes:
        if str(n.get("id")) not in pos:
            pos[str(n.get("id"))] = (50, 90 + len(row_keys) * step_y, 180, 60)
    width = max(860, 100 + max_cols * step_x)
    height = max(300, 140 + len(row_keys) * step_y)
    return pos, lane_names, row_keys, width, height


def clip_to_box(ca, cb, w, h, pad=6.0):
    dx, dy = cb[0] - ca[0], cb[1] - ca[1]
    if dx == 0 and dy == 0:
        return ca
    hw, hh = w / 2 + pad, h / 2 + pad
    tx = hw / abs(dx) if dx else float("inf")
    ty = hh / abs(dy) if dy else float("inf")
    t = min(tx, ty)
    return (ca[0] + dx * t, ca[1] + dy * t)


def point_in_rect(pt, rect, pad=4.0):
    return rect[0] - pad <= pt[0] <= rect[0] + rect[2] + pad and rect[1] - pad <= pt[1] <= rect[1] + rect[3] + pad


def label_box(pt, text):
    tw = max(20.0, len(str(text)) * 7.4 + 12.0)
    return (pt[0] - tw / 2, pt[1] - 9.0, tw, 18.0), tw


def box_overlap(a, b):
    return not (a[0] + a[2] < b[0] or a[0] > b[0] + b[2] or a[1] + a[3] < b[1] or a[1] > b[1] + b[3])


def quad_point(p1, ctrl, p2, t):
    return (
        (1 - t) ** 2 * p1[0] + 2 * (1 - t) * t * ctrl[0] + t * t * p2[0],
        (1 - t) ** 2 * p1[1] + 2 * (1 - t) * t * ctrl[1] + t * t * p2[1],
    )


def build_edges(spec: dict, pos: dict):
    edges = spec.get("edges") or []
    dir_counts = Counter((str(e.get("from")), str(e.get("to"))) for e in edges)
    seen_dir = defaultdict(int)
    node_boxes = {nid: (x, y, w, h) for nid, (x, y, w, h) in pos.items()}
    used_labels: list[tuple] = []
    placed: list[dict] = []
    out = []
    for e in edges:
        frm, to = str(e.get("from")), str(e.get("to"))
        a, b = pos.get(frm), pos.get(to)
        if not a or not b:
            continue
        ca = (a[0] + a[2] / 2, a[1] + a[3] / 2)
        cb = (b[0] + b[2] / 2, b[1] + b[3] / 2)
        p1 = clip_to_box(ca, cb, a[2], a[3])
        p2 = clip_to_box(cb, ca, b[2], b[3])
        dx, dy = p2[0] - p1[0], p2[1] - p1[1]
        length = math.hypot(dx, dy) or 1.0
        nx, ny = -dy / length, dx / length
        same_idx = seen_dir[(frm, to)]
        seen_dir[(frm, to)] += 1
        label = str(e.get("label") or "")
        mx, my = (p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2
        # Выбираем сторону изгиба и точку подписи без наложений на чужие узлы и уже размещённые подписи.
        best = None
        for sign in (1, -1):
            bend = sign * (46.0 + same_idx * 22.0)
            if frm == to:
                bend = 70.0
            ctrl = (mx + nx * bend * 2, my + ny * bend * 2)
            score = 0.0
            for i in range(3, 18):
                pt = quad_point(p1, ctrl, p2, i / 20)
                for nid, box in node_boxes.items():
                    if nid not in (frm, to) and point_in_rect(pt, box):
                        score += 12
            for other in placed:
                if other["pair"] == tuple(sorted((frm, to))):
                    op = quad_point(p1, ctrl, p2, 0.5)
                    if math.hypot(op[0] - other["mid"][0], op[1] - other["mid"][1]) < 34:
                        score += 30
            lp = (mx + nx * bend, my + ny * bend)
            if label:
                lb, _ = label_box(lp, label)
                for nid, box in node_boxes.items():
                    if nid not in (frm, to) and box_overlap(lb, box):
                        score += 80
                for ul in used_labels:
                    if box_overlap(lb, ul):
                        score += 50
            if best is None or score < best[0]:
                best = (score, bend, ctrl)
        _, bend, ctrl = best
        label_pt = (mx + nx * bend, my + ny * bend)
        if label:
            for t in (0.5, 0.42, 0.58, 0.34, 0.66, 0.26, 0.74):
                cand = quad_point(p1, ctrl, p2, t)
                lb, _ = label_box(cand, label)
                if not any(box_overlap(lb, b) for nid, b in node_boxes.items() if nid not in (frm, to)) and not any(box_overlap(lb, ul) for ul in used_labels):
                    label_pt = cand
                    break
            else:
                # сдвигаем подпись по нормали от узла, если всё занято
                lb0, _ = label_box(label_pt, label)
                best_shift = (1e9, label_pt)
                for delta in (-26, 26, -42, 42):
                    cand = (label_pt[0] + nx * delta, label_pt[1] + ny * delta)
                    lb, _ = label_box(cand, label)
                    sc = sum(100 for nid, b in node_boxes.items() if nid not in (frm, to) and box_overlap(lb, b)) + sum(60 for ul in used_labels if box_overlap(lb, ul))
                    if sc < best_shift[0]:
                        best_shift = (sc, cand)
                label_pt = best_shift[1]
            lb, _ = label_box(label_pt, label)
            used_labels.append(lb)
        # Касательная в конце квадратичной кривой: p2 - ctrl.
        tdx, tdy = p2[0] - ctrl[0], p2[1] - ctrl[1]
        tl = math.hypot(tdx, tdy) or 1.0
        ux, uy = tdx / tl, tdy / tl
        tip = p2
        base = (tip[0] - ux * 12, tip[1] - uy * 12)
        left = (base[0] - uy * 5, base[1] + ux * 5)
        right = (base[0] + uy * 5, base[1] - ux * 5)
        mid_curve = quad_point(p1, ctrl, p2, 0.5)
        placed.append({"pair": tuple(sorted((frm, to))), "mid": mid_curve})
        out.append(
            {
                "id": f"{frm}->{to}",
                "from": frm,
                "to": to,
                "label": label,
                "p1": p1,
                "p2": p2,
                "ctrl": ctrl,
                "label_pt": label_pt,
                "arrow": [tip, left, right],
            }
        )
    return out


def build_scene(spec: dict):
    pos, lane_names, row_keys, width, height = layout(spec)
    return {
        "width": width,
        "height": height,
        "pos": pos,
        "lane_names": lane_names,
        "row_keys": row_keys,
        "lanes": spec.get("lanes") or [],
        "nodes": spec.get("nodes") or [],
        "edges": build_edges(spec, pos),
        "title": str(spec.get("title") or spec.get("diagram") or "diagram"),
    }


def render_svg(spec: dict) -> str:
    sc = build_scene(spec)
    w, h = sc["width"], sc["height"]
    out = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}" font-family="DejaVu Sans, Arial, sans-serif">'
    ]
    out.append(
        '<defs><marker id="arrow" markerWidth="12" markerHeight="12" refX="10" refY="4" orient="auto">'
        '<path d="M0,0 L0,8 L11,4 z" fill="#334155"/></marker></defs>'
    )
    out.append(f'<rect width="{w}" height="{h}" fill="#ffffff"/>')
    out.append(f'<text x="24" y="32" font-size="18" font-weight="bold" fill="#0f172a">{esc(sc["title"])}</text>')
    if sc["lanes"]:
        step_y = 165
        for r, lid in enumerate(sc["row_keys"]):
            y = 66 + r * 185
            out.append(f'<rect x="10" y="{y}" width="{w - 20}" height="{step_y}" fill="#f8fafc" stroke="#cbd5e1"/>')
            out.append(f'<text x="18" y="{y + 18}" font-size="12" fill="#475569">{esc(sc["lane_names"].get(lid, lid))}</text>')
    # Рёбра под узлами: стрелка и подпись с белой обводкой.
    for e in sc["edges"]:
        p1, p2, ctrl = e["p1"], e["p2"], e["ctrl"]
        d = f"M {p1[0]:.1f} {p1[1]:.1f} Q {ctrl[0]:.1f} {ctrl[1]:.1f} {p2[0]:.1f} {p2[1]:.1f}"
        out.append(f'<path d="{d}" fill="none" stroke="#334155" stroke-width="2" marker-end="url(#arrow)"/>')
        tip, left, right = e["arrow"]
        pts = f"{tip[0]:.1f},{tip[1]:.1f} {left[0]:.1f},{left[1]:.1f} {right[0]:.1f},{right[1]:.1f}"
        out.append(f'<polygon points="{pts}" fill="#334155"/>')
        if e["label"]:
            lx, ly = e["label_pt"]
            out.append(
                f'<text x="{lx:.1f}" y="{ly:.1f}" text-anchor="middle" font-size="12" fill="#9f1239" '
                f'paint-order="stroke" stroke="#ffffff" stroke-width="4" stroke-linejoin="round">{esc(e["label"])}</text>'
            )
    for n in sc["nodes"]:
        nid = str(n.get("id"))
        x, y, nw, nh = sc["pos"].get(nid, (50, 90, 180, 62))
        typ = str(n.get("type") or "task")
        if typ == "gateway":
            pts = f"{x + nw / 2},{y} {x + nw},{y + nh / 2} {x + nw / 2},{y + nh} {x},{y + nh / 2}"
            out.append(f'<polygon points="{pts}" fill="#fef3c7" stroke="#b45309" stroke-width="2"/>')
        elif typ in ("start", "end"):
            out.append(f'<rect x="{x}" y="{y}" width="{nw}" height="{nh}" rx="{nh / 2}" fill="#dcfce7" stroke="#15803d" stroke-width="2"/>')
        else:
            rx = 12 if typ == "state" else 5
            out.append(f'<rect x="{x}" y="{y}" width="{nw}" height="{nh}" rx="{rx}" fill="#e0f2fe" stroke="#0369a1" stroke-width="2"/>')
        out.append(f'<text x="{x + nw / 2}" y="{y - 5}" text-anchor="middle" font-size="10" fill="#64748b">{esc(nid)}</text>')
        lines = wrap_text(str(n.get("name") or nid), 24, 2)
        start_y = y + nh / 2 - (len(lines) - 1) * 7 + 4
        for i, line in enumerate(lines):
            out.append(
                f'<text x="{x + nw / 2}" y="{start_y + i * 14:.1f}" text-anchor="middle" font-size="12" font-weight="bold" fill="#0f172a">{esc(line)}</text>'
            )
    out.append("</svg>")
    return "\n".join(out) + "\n"


def render_png(spec: dict, out_path: str) -> None:
    from PIL import Image, ImageDraw

    sc = build_scene(spec)
    w, h = sc["width"], sc["height"]
    img = Image.new("RGB", (w, h), "white")
    d = ImageDraw.Draw(img)
    f_title = load_font(18, True)
    f_lane = load_font(12)
    f_node = load_font(13, True)
    f_id = load_font(10)
    f_edge = load_font(12, True)

    def center_text(cx, cy, text, font, fill):
        bb = d.textbbox((0, 0), str(text), font=font)
        d.text((cx - (bb[2] - bb[0]) / 2 - bb[0], cy - (bb[3] - bb[1]) / 2 - bb[1]), str(text), fill=fill, font=font)

    d.text((24, 14), sc["title"], fill="#0f172a", font=f_title)
    if sc["lanes"]:
        step_y = 165
        for r, lid in enumerate(sc["row_keys"]):
            y = 66 + r * 185
            d.rectangle([10, y, w - 10, y + step_y], fill="#f8fafc", outline="#cbd5e1")
            d.text((18, y + 4), sc["lane_names"].get(lid, lid), fill="#475569", font=f_lane)
    # Рёбра: кривые + наконечники + подписи на белой подложке.
    for e in sc["edges"]:
        p1, p2, ctrl = e["p1"], e["p2"], e["ctrl"]
        pts = []
        for i in range(25):
            t = i / 24
            x = (1 - t) ** 2 * p1[0] + 2 * (1 - t) * t * ctrl[0] + t**2 * p2[0]
            y = (1 - t) ** 2 * p1[1] + 2 * (1 - t) * t * ctrl[1] + t**2 * p2[1]
            pts.append((x, y))
        d.line(pts, fill="#334155", width=2, joint="curve")
        tip, left, right = e["arrow"]
        d.polygon([tip, left, right], fill="#334155")
        if e["label"]:
            lx, ly = e["label_pt"]
            bb = d.textbbox((0, 0), e["label"], font=f_edge)
            tw, th = bb[2] - bb[0], bb[3] - bb[1]
            d.rounded_rectangle([lx - tw / 2 - 4, ly - th / 2 - 3, lx + tw / 2 + 4, ly + th / 2 + 3], radius=3, fill="#ffffff", outline="#fecdd3")
            center_text(lx, ly, e["label"], f_edge, "#9f1239")
    for n in sc["nodes"]:
        nid = str(n.get("id"))
        x, y, nw, nh = sc["pos"].get(nid, (50, 90, 180, 62))
        typ = str(n.get("type") or "task")
        if typ == "gateway":
            d.polygon([(x + nw / 2, y), (x + nw, y + nh / 2), (x + nw / 2, y + nh), (x, y + nh / 2)], fill="#fef3c7", outline="#b45309", width=2)
        elif typ in ("start", "end"):
            d.rounded_rectangle([x, y, x + nw, y + nh], radius=nh // 2, fill="#dcfce7", outline="#15803d", width=2)
        else:
            d.rounded_rectangle([x, y, x + nw, y + nh], radius=12 if typ == "state" else 5, fill="#e0f2fe", outline="#0369a1", width=2)
        center_text(x + nw / 2, y - 10, nid, f_id, "#64748b")
        lines = wrap_text(str(n.get("name") or nid), 22, 2)
        for i, line in enumerate(lines):
            cy = y + nh / 2 + (i - (len(lines) - 1) / 2) * 17
            center_text(x + nw / 2, cy, line, f_node, "#0f172a")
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
