"""Pure Python vector SVG fallback renderer for ``airframe-ir-1`` geometry IR."""

from __future__ import annotations

import hashlib
from html import escape
from math import cos, radians, sin
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import threading
import uuid
from typing import Any, Mapping, Sequence

Row = Mapping[str, Any]


def _fmt(val: float) -> str:
    """Format a coordinate concisely for SVG path strings."""
    return f"{val:.2f}"


def _poly_d(points: Sequence[Sequence[float]], closed: bool = False) -> str:
    """Convert 2D ``[(x, y), ...]`` coordinates into an SVG path data string."""
    if not points:
        return ""
    cmds = [f"M{_fmt(points[0][0])},{_fmt(points[0][1])}"]
    for pt in points[1:]:
        cmds.append(f"L{_fmt(pt[0])},{_fmt(pt[1])}")
    if closed:
        cmds.append("Z")
    return "".join(cmds)


def _shell_side_envelope(shell: Row) -> tuple[list[tuple[float, float]], list[tuple[float, float]]]:
    """Extract upper and lower XZ silhouette curves from a shell's loft rings."""
    upper: list[tuple[float, float]] = []
    lower: list[tuple[float, float]] = []
    for ring in shell.get("rings") or []:
        if not ring:
            continue
        x = float(ring[0][0])
        zs = [float(p[2]) for p in ring]
        upper.append((x, max(zs)))
        lower.append((x, min(zs)))
    return upper, lower


def _mat4_mul(a: Sequence[Sequence[float]], b: Sequence[Sequence[float]]) -> list[list[float]]:
    """Multiply two 4x4 row-major matrices."""
    return [
        [sum(a[i][k] * b[k][j] for k in range(4)) for j in range(4)]
        for i in range(4)
    ]


def _mat4_transform(m: Sequence[Sequence[float]], p: Sequence[float]) -> tuple[float, float, float]:
    """Apply a 4x4 affine/projection matrix to a 3D point."""
    x, y, z = float(p[0]), float(p[1]), float(p[2])
    ox = m[0][0] * x + m[0][1] * y + m[0][2] * z + m[0][3]
    oy = m[1][0] * x + m[1][1] * y + m[1][2] * z + m[1][3]
    oz = m[2][0] * x + m[2][1] * y + m[2][2] * z + m[2][3]
    ow = m[3][0] * x + m[3][1] * y + m[3][2] * z + m[3][3]
    if abs(ow) > 1e-9 and ow != 1.0:
        return ox / ow, oy / ow, oz / ow
    return ox, oy, oz


def _iso_matrix(yaw_deg: float = -32.0, pitch_deg: float = 20.0) -> list[list[float]]:
    """Build a 4x4 isometric orthographic rotation matrix around Z then X."""
    yr = radians(yaw_deg)
    pr = radians(pitch_deg)
    cy, sy = cos(yr), sin(yr)
    cp, sp = cos(pr), sin(pr)
    rot_z = [
        [cy, -sy, 0.0, 0.0],
        [sy, cy, 0.0, 0.0],
        [0.0, 0.0, 1.0, 0.0],
        [0.0, 0.0, 0.0, 1.0],
    ]
    rot_x = [
        [1.0, 0.0, 0.0, 0.0],
        [0.0, cp, -sp, 0.0],
        [0.0, sp, cp, 0.0],
        [0.0, 0.0, 0.0, 1.0],
    ]
    # Project (X_rot, Z_rot) onto screen with Y_rot acting as depth.
    swap = [
        [1.0, 0.0, 0.0, 0.0],
        [0.0, 0.0, 1.0, 0.0],
        [0.0, 1.0, 0.0, 0.0],
        [0.0, 0.0, 0.0, 1.0],
    ]
    return _mat4_mul(swap, _mat4_mul(rot_x, rot_z))


def _svg_defs() -> str:
    """Return shared self-contained CAD SVG patterns and styles (no external links)."""
    return (
        "<defs>"
        '<pattern id="bp-hatch" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">'
        '<line x1="0" y1="0" x2="0" y2="8" stroke="#7a8b9d" stroke-width="0.85" stroke-opacity="0.55"/>'
        "</pattern>"
        '<pattern id="bp-wing-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)">'
        '<line x1="0" y1="0" x2="0" y2="6" stroke="#2c5f8a" stroke-width="0.7" stroke-opacity="0.35"/>'
        "</pattern>"
        '<style>'
        '.bp-bg{fill:#f8f9fb}'
        '.bp-grid{stroke:#e4e9ef;stroke-width:0.6}'
        '.bp-axis{stroke:#8fa0b2;stroke-width:0.8;stroke-dasharray:8 4 2 4}'
        '.bp-shell{fill:#eef2f6;stroke:#1e293b;stroke-width:1.45}'
        '.bp-nonpress{fill:url(#bp-hatch);stroke:#475569;stroke-width:1.15;stroke-dasharray:5 3}'
        '.bp-frame{stroke:#64748b;stroke-width:0.75}'
        '.bp-frame-sel{stroke:#b91c1c;stroke-width:1.8}'
        '.bp-bulkhead{fill:none;stroke:#0f766e;stroke-width:1.75}'
        '.bp-stringer{fill:none;stroke:#94a3b8;stroke-width:0.55;stroke-opacity:0.75}'
        '.bp-floor{stroke:#b45309;stroke-width:1.6}'
        '.bp-wingbox{fill:url(#bp-wing-hatch);stroke:#1d4ed8;stroke-width:1.25}'
        '.bp-cargo{fill:#cbd5e1;fill-opacity:0.28;stroke:#475569;stroke-width:0.9;stroke-dasharray:3 2}'
        '.bp-window{fill:#dbeafe;stroke:#1e40af;stroke-width:0.9}'
        '.bp-empennage{fill:#e2e8f0;stroke:#1e293b;stroke-width:1.25}'
        '.bp-label{font-family:"Consolas","Segoe UI",monospace;font-size:10px;fill:#334155}'
        '.bp-dim{stroke:#64748b;stroke-width:0.7}'
        '.bp-title{font-family:"Consolas","Segoe UI",sans-serif;font-size:11px;font-weight:600;fill:#0f172a}'
        '</style>'
        "</defs>"
    )


def _render_side(ir: Row, frame_id: str | None, width: int, height: int) -> str:
    """Render an orthographic XZ side-elevation engineering blueprint SVG."""
    bounds = ir["bounds"]
    components = ir.get("components") or {}
    emp = components.get("empennage") or {}
    vt = emp.get("vertical_tail") or {}
    ht = emp.get("horizontal_tail") or {}

    xmin = float(bounds["min"][0])
    xmax = float(bounds["max"][0])
    zmin = float(bounds["min"][2])
    zmax = max(float(bounds["max"][2]), float(vt.get("z_tip_m", bounds["max"][2])))

    pad_x = max(0.8, (xmax - xmin) * 0.06)
    pad_z = max(0.5, (zmax - zmin) * 0.14)
    wx0, wx1 = xmin - pad_x, xmax + pad_x
    wz0, wz1 = zmin - pad_z, zmax + pad_z

    margin_l, margin_r, margin_t, margin_b = 42.0, 28.0, 34.0, 44.0
    draw_w = max(100.0, width - margin_l - margin_r)
    draw_h = max(80.0, height - margin_t - margin_b)
    scale = min(draw_w / max(wx1 - wx0, 1e-6), draw_h / max(wz1 - wz0, 1e-6))
    cx = margin_l + 0.5 * draw_w
    cy = margin_t + 0.5 * draw_h
    wcx = 0.5 * (wx0 + wx1)
    wcz = 0.5 * (wz0 + wz1)

    def tx(x: float) -> float:
        return cx + (x - wcx) * scale

    def tz(z: float) -> float:
        return cy - (z - wcz) * scale

    parts: list[str] = [
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}" '
        f'width="{width}" height="{height}" data-view="side" data-digest="{escape(str(ir.get("model_digest", "")))}">',
        _svg_defs(),
        f'<rect class="bp-bg" x="0" y="0" width="{width}" height="{height}"/>',
    ]

    # Subtle engineering grid.
    grid_step = 1.0 if (wx1 - wx0) <= 22.0 else 2.0
    gx = float(int(wx0 / grid_step) * grid_step)
    while gx <= wx1:
        sx = tx(gx)
        if margin_l <= sx <= width - margin_r:
            parts.append(f'<line class="bp-grid" x1="{_fmt(sx)}" y1="{_fmt(margin_t)}" x2="{_fmt(sx)}" y2="{_fmt(height - margin_b)}"/>')
        gx += grid_step
    gz = float(int(wz0 / grid_step) * grid_step)
    while gz <= wz1:
        sy = tz(gz)
        if margin_t <= sy <= height - margin_b:
            parts.append(f'<line class="bp-grid" x1="{_fmt(margin_l)}" y1="{_fmt(sy)}" x2="{_fmt(width - margin_r)}" y2="{_fmt(sy)}"/>')
        gz += grid_step

    # Centerline axis.
    parts.append(f'<line class="bp-axis" x1="{_fmt(tx(wx0))}" y1="{_fmt(tz(0.0))}" x2="{_fmt(tx(wx1))}" y2="{_fmt(tz(0.0))}"/>')

    # Empennage behind tail cone.
    if vt.get("quad_xz"):
        pts = [(tx(p[0]), tz(p[1])) for p in vt["quad_xz"]]
        parts.append(
            f'<g data-layer="empennage"><path class="bp-empennage" data-pick-group="empennage" '
            f'data-pick-id="{escape(str(vt.get("id", "vt")))}" d="{_poly_d(pts, closed=True)}"/></g>'
        )
    if ht.get("quad_xz"):
        pts = [(tx(p[0]), tz(p[1])) for p in ht["quad_xz"]]
        parts.append(
            f'<g data-layer="empennage"><path class="bp-empennage" data-pick-group="empennage" '
            f'data-pick-id="{escape(str(ht.get("id", "ht")))}" d="{_poly_d(pts, closed=True)}"/></g>'
        )

    # Loft shells (pressurized & non-pressurized hatched).
    for shell in ir.get("loft_shells") or []:
        upper, lower = _shell_side_envelope(shell)
        if not upper or not lower:
            continue
        poly = [(tx(x), tz(z)) for x, z in upper] + [(tx(x), tz(z)) for x, z in reversed(lower)]
        is_press = bool(shell.get("pressurized", True))
        cls = "bp-shell" if is_press else "bp-nonpress"
        layer = "skin_shell" if is_press else "non_pressurized"
        pick_id = escape(str(shell.get("segment_id") or shell.get("id") or ""))
        parts.append(
            f'<g data-layer="{layer}"><path class="{cls}" data-pick-group="shell" '
            f'data-pick-id="{pick_id}" d="{_poly_d(poly, closed=True)}"/></g>'
        )

    # Stringer longitudinal traces.
    for stg in components.get("stringers") or []:
        pts = [(tx(p[0]), tz(p[2])) for p in stg.get("points") or []]
        if len(pts) >= 2:
            parts.append(
                f'<path data-layer="stringers" class="bp-stringer" d="{_poly_d(pts)}"/>'
            )

    # Underfloor cargo bays.
    for bay in components.get("cargo_bays") or []:
        x0, x1 = tx(float(bay["x_start_m"])), tx(float(bay["x_end_m"]))
        y0, y1 = tz(float(bay["z_top_m"])), tz(float(bay["z_bottom_m"]))
        parts.append(
            f'<rect data-layer="cargo_bays" class="bp-cargo" x="{_fmt(min(x0, x1))}" y="{_fmt(min(y0, y1))}" '
            f'width="{_fmt(abs(x1 - x0))}" height="{_fmt(abs(y1 - y0))}"/>'
        )

    # Wing box carry-through airfoil.
    wing = components.get("wing_box") or {}
    if wing.get("active") and wing.get("airfoil_xz"):
        pts = [(tx(p[0]), tz(p[1])) for p in wing["airfoil_xz"]]
        parts.append(
            f'<path data-layer="wing_box" class="bp-wingbox" data-pick-group="wing_box" '
            f'data-pick-id="wing_box" d="{_poly_d(pts, closed=True)}"/>'
        )

    # Floors.
    for fl in components.get("floors") or []:
        x0, x1 = tx(float(fl["x_start_m"])), tx(float(fl["x_end_m"]))
        yz = tz(float(fl["z_m"]))
        parts.append(
            f'<line data-layer="floors" class="bp-floor" data-pick-group="floor" '
            f'data-pick-id="{escape(str(fl.get("id", "")))}" x1="{_fmt(x0)}" y1="{_fmt(yz)}" x2="{_fmt(x1)}" y2="{_fmt(yz)}"/>'
        )

    # Station frames.
    stations = ir.get("stations") or []
    label_stride = max(1, len(stations) // 16)
    for idx, st in enumerate(stations):
        sx = tx(float(st["x_m"]))
        zc = float(st["z_center_m"])
        hh = float(st["height_m"]) * 0.5
        selected = frame_id is not None and str(st["id"]) == str(frame_id)
        cls = "bp-frame-sel" if selected else "bp-frame"
        parts.append(
            f'<line data-layer="frames" class="{cls}" data-pick-group="frame" '
            f'data-pick-id="{escape(str(st["id"]))}" x1="{_fmt(sx)}" y1="{_fmt(tz(zc + hh))}" '
            f'x2="{_fmt(sx)}" y2="{_fmt(tz(zc - hh))}"/>'
        )
        if selected or idx == 0 or idx == len(stations) - 1 or idx % label_stride == 0:
            parts.append(
                f'<text class="bp-label" x="{_fmt(sx)}" y="{_fmt(height - margin_b + 14)}" text-anchor="middle">'
                f'{escape(str(st["label"]))}</text>'
            )

    # Pressure bulkheads / dome arcs.
    for bh in components.get("bulkheads") or []:
        arc = bh.get("dome_arc_xz") or []
        if len(arc) >= 2:
            pts = [(tx(p[0]), tz(p[1])) for p in arc]
            parts.append(
                f'<path data-layer="bulkheads" class="bp-bulkhead" data-pick-group="bulkhead" '
                f'data-pick-id="{escape(str(bh.get("id", "")))}" d="{_poly_d(pts)}"/>'
            )

    # Windows (render starboard/center in side view to avoid duplicate strokes).
    for win in components.get("windows") or []:
        if win.get("side") == "left":
            continue
        pos = win["position"]
        wx = tx(float(pos[0]))
        wz = tz(float(pos[2]))
        rw = max(4.0, float(win.get("width_m", 0.25)) * scale)
        rh = max(4.0, float(win.get("height_m", 0.30)) * scale)
        parts.append(
            f'<rect data-layer="windows" class="bp-window" data-pick-group="window" '
            f'data-pick-id="{escape(str(win.get("window_id", "")))}" '
            f'x="{_fmt(wx - rw * 0.5)}" y="{_fmt(wz - rh * 0.5)}" width="{_fmt(rw)}" height="{_fmt(rh)}" rx="2"/>'
        )

    # Overall length dimension bar & title block.
    dim_y = height - 12.0
    x_left, x_right = tx(xmin), tx(xmax)
    parts.append(f'<line class="bp-dim" x1="{_fmt(x_left)}" y1="{_fmt(dim_y)}" x2="{_fmt(x_right)}" y2="{_fmt(dim_y)}"/>')
    parts.append(f'<line class="bp-dim" x1="{_fmt(x_left)}" y1="{_fmt(dim_y - 5)}" x2="{_fmt(x_left)}" y2="{_fmt(dim_y + 5)}"/>')
    parts.append(f'<line class="bp-dim" x1="{_fmt(x_right)}" y1="{_fmt(dim_y - 5)}" x2="{_fmt(x_right)}" y2="{_fmt(dim_y + 5)}"/>')
    parts.append(
        f'<text class="bp-label" x="{_fmt(0.5 * (x_left + x_right))}" y="{_fmt(dim_y - 3)}" text-anchor="middle">'
        f'L = {float(bounds["length_m"]):.3f} m  |  Dmax = {float(bounds["diameter_m"]):.3f} m  |  '
        f'F/D = {float(bounds["fineness"]):.2f}</text>'
    )
    meta = ir.get("envelope_meta") or {}
    parts.append(
        f'<text class="bp-title" x="18" y="20">SIDE ELEVATION  [{escape(str(meta.get("layout_class", "")))} / '
        f'{escape(str(meta.get("tail_config", "")))}]  #{escape(str(ir.get("model_digest", "")))}</text>'
    )
    parts.append("</svg>")
    return "".join(parts)


def _render_section(ir: Row, frame_id: str | None, width: int, height: int) -> str:
    """Render an orthographic YZ cross-section SVG for the selected frame station."""
    stations = ir.get("stations") or []
    if not stations:
        return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}"></svg>'
    target = next((s for s in stations if frame_id is not None and str(s["id"]) == str(frame_id)), stations[len(stations) // 2])
    ring = target["profile_ring"]
    inner = target["inner_ring"]
    max_span = max(float(target["width_m"]), float(target["height_m"]), 0.5)
    pad = max_span * 0.28
    scale = min((width - 80.0) / (max_span + 2.0 * pad), (height - 80.0) / (max_span + 2.0 * pad))
    cx, cy = width * 0.5, height * 0.52
    zc = float(target["z_center_m"])

    def ty(y: float) -> float:
        return cx + y * scale

    def tz(z: float) -> float:
        return cy - (z - zc) * scale

    outer_pts = [(ty(p[1]), tz(p[2])) for p in ring]
    inner_pts = [(ty(p[1]), tz(p[2])) for p in inner]

    parts = [
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}" '
        f'width="{width}" height="{height}" data-view="section" data-frame-id="{escape(str(target["id"]))}">',
        _svg_defs(),
        f'<rect class="bp-bg" x="0" y="0" width="{width}" height="{height}"/>',
        f'<line class="bp-axis" x1="{_fmt(cx)}" y1="30" x2="{_fmt(cx)}" y2="{_fmt(height - 30)}"/>',
        f'<line class="bp-axis" x1="40" y1="{_fmt(cy)}" x2="{_fmt(width - 40)}" y2="{_fmt(cy)}"/>',
        f'<path class="bp-shell" d="{_poly_d(outer_pts, closed=True)}"/>',
        f'<path fill="#ffffff" stroke="#64748b" stroke-width="1.0" stroke-dasharray="4 2" d="{_poly_d(inner_pts, closed=True)}"/>',
    ]

    # Intersecting floor line & wingbox if station x falls within their spans.
    x_st = float(target["x_m"])
    components = ir.get("components") or {}
    for fl in components.get("floors") or []:
        if float(fl["x_start_m"]) - 1e-6 <= x_st <= float(fl["x_end_m"]) + 1e-6:
            hw = float(fl["half_width_m"])
            fz = tz(float(fl["z_m"]))
            parts.append(f'<line class="bp-floor" x1="{_fmt(ty(-hw))}" y1="{_fmt(fz)}" x2="{_fmt(ty(hw))}" y2="{_fmt(fz)}"/>')
    wing = components.get("wing_box") or {}
    if wing.get("active") and float(wing["x_start_m"]) - 1e-6 <= x_st <= float(wing["x_end_m"]) + 1e-6:
        hw = float(wing["half_width_m"])
        zt, zb = tz(float(wing["z_top_m"])), tz(float(wing["z_bottom_m"]))
        parts.append(
            f'<rect class="bp-wingbox" x="{_fmt(ty(-hw))}" y="{_fmt(min(zt, zb))}" '
            f'width="{_fmt(2.0 * hw * scale)}" height="{_fmt(abs(zb - zt))}"/>'
        )

    parts.append(
        f'<text class="bp-title" x="18" y="22">SECTION STA {escape(str(target["label"]))} '
        f'(x = {x_st:.3f} m, {escape(str(target["shape"]))})  '
        f'W={float(target["width_m"]):.3f} m × H={float(target["height_m"]):.3f} m</text>'
    )
    parts.append("</svg>")
    return "".join(parts)


def _render_iso(ir: Row, frame_id: str | None, width: int, height: int) -> str:
    """Render an isometric 3D wireframe SVG using a 4x4 projection matrix."""
    mat = _iso_matrix(-34.0, 22.0)
    components = ir.get("components") or {}

    def proj(p: Sequence[float]) -> tuple[float, float, float]:
        return _mat4_transform(mat, p)

    all_proj: list[tuple[float, float, float]] = []
    for sh in ir.get("loft_shells") or []:
        for ring in sh.get("rings") or []:
            all_proj.extend(proj(pt) for pt in ring[::4])
    emp = components.get("empennage") or {}
    for key in ("vertical_tail", "horizontal_tail"):
        obj = emp.get(key) or {}
        for qkey in ("quad_3d", "quad_starboard_3d", "quad_port_3d"):
            all_proj.extend(proj(pt) for pt in obj.get(qkey) or [])
    if not all_proj:
        return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}"></svg>'

    xs = [p[0] for p in all_proj]
    ys = [p[1] for p in all_proj]
    ux0, ux1 = min(xs), max(xs)
    uy0, uy1 = min(ys), max(ys)
    scale = min((width - 80.0) / max(ux1 - ux0, 1e-6), (height - 76.0) / max(uy1 - uy0, 1e-6))
    cx, cy = width * 0.5, height * 0.53
    mcx, mcy = 0.5 * (ux0 + ux1), 0.5 * (uy0 + uy1)

    def screen(p: Sequence[float]) -> tuple[float, float]:
        px, py, _ = proj(p)
        return cx + (px - mcx) * scale, cy - (py - mcy) * scale

    parts = [
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}" '
        f'width="{width}" height="{height}" data-view="iso" data-digest="{escape(str(ir.get("model_digest", "")))}">',
        _svg_defs(),
        f'<rect class="bp-bg" x="0" y="0" width="{width}" height="{height}"/>',
    ]

    # Loft shell rings and longitudinal generators.
    for sh in ir.get("loft_shells") or []:
        rings = sh.get("rings") or []
        is_press = bool(sh.get("pressurized", True))
        stroke = "#334155" if is_press else "#64748b"
        dash = "" if is_press else ' stroke-dasharray="4 3"'
        for ring in rings:
            pts = [screen(pt) for pt in ring]
            parts.append(f'<path fill="none" stroke="{stroke}" stroke-width="0.65" stroke-opacity="0.55"{dash} d="{_poly_d(pts, closed=True)}"/>')
        if len(rings) >= 2:
            for idx in range(0, len(rings[0]), 6):
                pts = [screen(r[idx]) for r in rings if idx < len(r)]
                parts.append(f'<path fill="none" stroke="{stroke}" stroke-width="0.7" stroke-opacity="0.7"{dash} d="{_poly_d(pts)}"/>')

    # Selected frame highlight.
    if frame_id is not None:
        target = next((s for s in ir.get("stations") or [] if str(s["id"]) == str(frame_id)), None)
        if target:
            pts = [screen(pt) for pt in target["profile_ring"]]
            parts.append(f'<path fill="none" class="bp-frame-sel" d="{_poly_d(pts, closed=True)}"/>')

    # Bulkheads.
    for bh in components.get("bulkheads") or []:
        pts = [screen(pt) for pt in bh.get("ring") or []]
        if pts:
            parts.append(f'<path fill="none" class="bp-bulkhead" d="{_poly_d(pts, closed=True)}"/>')

    # Floors.
    for fl in components.get("floors") or []:
        x0, x1, z, hw = float(fl["x_start_m"]), float(fl["x_end_m"]), float(fl["z_m"]), float(fl["half_width_m"])
        quad = [[x0, -hw, z], [x1, -hw, z], [x1, hw, z], [x0, hw, z]]
        parts.append(f'<path fill="#f59e0b" fill-opacity="0.16" stroke="#b45309" stroke-width="1.1" d="{_poly_d([screen(q) for q in quad], closed=True)}"/>')

    # Empennage.
    vt = emp.get("vertical_tail") or {}
    if vt.get("quad_3d"):
        parts.append(f'<path class="bp-empennage" fill-opacity="0.65" d="{_poly_d([screen(q) for q in vt["quad_3d"]], closed=True)}"/>')
    ht = emp.get("horizontal_tail") or {}
    for qkey in ("quad_starboard_3d", "quad_port_3d"):
        if ht.get(qkey):
            parts.append(f'<path class="bp-empennage" fill-opacity="0.65" d="{_poly_d([screen(q) for q in ht[qkey]], closed=True)}"/>')

    parts.append(f'<text class="bp-title" x="18" y="22">ISOMETRIC 3D  #{escape(str(ir.get("model_digest", "")))}</text>')
    parts.append("</svg>")
    return "".join(parts)


def _compact_segment_name(name: str) -> str:
    """Strip parenthetical frame spans so segment callouts stay crisp above the blueprint."""
    cleaned = re.sub(r"\s*[（(][^）)]*[）)]\s*", "", str(name or "")).strip()
    return cleaned or str(name or "")


def _seg_frame_ids(seg: Mapping[str, Any]) -> tuple[str, str]:
    """Read segment boundary frame IDs across both vnext-1 (`bounds.*`) and native v3 (`start_frame_id`)."""
    b = seg.get("bounds") if isinstance(seg.get("bounds"), Mapping) else {}
    s_id = str(b.get("start_frame_id") or seg.get("start_frame_id") or "")
    e_id = str(b.get("end_frame_id") or seg.get("end_frame_id") or "")
    return s_id, e_id


_ANNOTATED_CACHE_LOCKS: dict[str, threading.Lock] = {}
_ANNOTATED_CACHE_GUARD = threading.Lock()


def _get_annotated_lock(key: str) -> threading.Lock:
    """Return a per-content-key lock for annotated blueprint PNG rasterization."""
    with _ANNOTATED_CACHE_GUARD:
        lock = _ANNOTATED_CACHE_LOCKS.get(key)
        if lock is None:
            lock = threading.Lock()
            _ANNOTATED_CACHE_LOCKS[key] = lock
        return lock


def _render_annotated_side(ir: Row, project: Row, frame_id: str | None, width: int, height: int) -> str:
    """Render a publication-grade Chinese annotated CAD station side-elevation SVG."""
    bounds = ir["bounds"]
    components = ir.get("components") or {}
    emp = components.get("empennage") or {}
    vt = emp.get("vertical_tail") or {}
    ht = emp.get("horizontal_tail") or {}
    stations = ir.get("stations") or []
    model = project.get("model") if isinstance(project.get("model"), Mapping) else (project.get("aircraft") or {})
    zones_by_id = {
        str(z["id"]): str(z.get("name") or z["id"])
        for z in (model.get("zones") or [])
        if isinstance(z, Mapping) and z.get("id")
    }
    st_by_id = {str(s["id"]): s for s in stations if isinstance(s, Mapping) and s.get("id")}

    xmin = float(bounds["min"][0])
    xmax = float(bounds["max"][0])
    zmin = float(bounds["min"][2])
    zmax = max(float(bounds["max"][2]), float(vt.get("z_tip_m", bounds["max"][2])))

    pad_x = max(0.7, (xmax - xmin) * 0.05)
    pad_z_top = max(0.55, (zmax - zmin) * 0.16)
    pad_z_bot = max(0.55, (zmax - zmin) * 0.18)
    wx0, wx1 = xmin - pad_x, xmax + pad_x
    wz0, wz1 = zmin - pad_z_bot, zmax + pad_z_top

    margin_l, margin_r, margin_t, margin_b = 34.0, 30.0, 56.0, 62.0
    draw_w = max(120.0, width - margin_l - margin_r)
    draw_h = max(90.0, height - margin_t - margin_b)
    scale = min(draw_w / max(wx1 - wx0, 1e-6), draw_h / max(wz1 - wz0, 1e-6))
    cx = margin_l + 0.5 * draw_w
    cy = margin_t + 0.54 * draw_h
    wcx = 0.5 * (wx0 + wx1)
    wcz = 0.5 * (wz0 + wz1)

    def tx(x: float) -> float:
        return cx + (x - wcx) * scale

    def tz(z: float) -> float:
        return cy - (z - wcz) * scale

    def station_top_y(x_mid: float) -> float:
        nearest = min(stations, key=lambda s: abs(float(s["x_m"]) - x_mid)) if stations else None
        if not nearest:
            return tz(0.0)
        return tz(float(nearest["z_center_m"]) + float(nearest["height_m"]) * 0.5)

    def station_bot_y(x_mid: float) -> float:
        nearest = min(stations, key=lambda s: abs(float(s["x_m"]) - x_mid)) if stations else None
        if not nearest:
            return tz(0.0)
        return tz(float(nearest["z_center_m"]) - float(nearest["height_m"]) * 0.5)

    press_shells = [s for s in (ir.get("loft_shells") or []) if s.get("pressurized", True)]
    press_meta = (ir.get("envelope_meta") or {}).get("pressurized_span") or {}
    press_stations = [s for s in stations if s.get("pressurized", True)] or stations
    fwd_st = st_by_id.get(str(press_meta.get("fwd_frame_id") or "")) or (press_stations[0] if press_stations else None)
    aft_st = st_by_id.get(str(press_meta.get("aft_frame_id") or "")) or (press_stations[-1] if press_stations else None)
    press_x0 = float(press_meta["start_x_m"]) if press_meta.get("start_x_m") is not None else (float(fwd_st["x_m"]) if fwd_st else xmin)
    press_x1 = float(press_meta["end_x_m"]) if press_meta.get("end_x_m") is not None else (float(aft_st["x_m"]) if aft_st else xmax)
    press_len = max(0.0, press_x1 - press_x0)
    fwd_lbl = str(fwd_st["label"]) if fwd_st else "—"
    aft_lbl = str(aft_st["label"]) if aft_st else "—"

    parts: list[str] = [
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}" '
        f'width="{width}" height="{height}" data-view="side" data-annotated="true" '
        f'data-digest="{escape(str(ir.get("model_digest", "")))}">',
        "<defs>",
        '<pattern id="bp-hatch" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">'
        '<line x1="0" y1="0" x2="0" y2="8" stroke="#8595a6" stroke-width="0.9" stroke-opacity="0.58"/>'
        "</pattern>",
        '<pattern id="bp-wing-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)">'
        '<line x1="0" y1="0" x2="0" y2="6" stroke="#1d4ed8" stroke-width="0.75" stroke-opacity="0.40"/>'
        "</pattern>",
        "<style>"
        '.bp-sheet{fill:#ffffff;stroke:#cbd5e1;stroke-width:1.1}'
        '.bp-grid{stroke:#eef2f6;stroke-width:0.65}'
        '.bp-axis{stroke:#94a3b8;stroke-width:0.85;stroke-dasharray:10 4 2 4}'
        '.bp-shell{fill:#f1f5f9;stroke:#1e293b;stroke-width:1.55;stroke-linejoin:round}'
        '.bp-shell-cockpit{fill:#e8f2fc;stroke:#1e293b;stroke-width:1.55;stroke-linejoin:round}'
        '.bp-shell-cargo{fill:#e6ecf2;stroke:#1e293b;stroke-width:1.55;stroke-linejoin:round}'
        '.bp-nonpress{fill:url(#bp-hatch);stroke:#475569;stroke-width:1.2;stroke-dasharray:5 3;stroke-linejoin:round}'
        '.bp-frame{stroke:#64748b;stroke-width:0.75}'
        '.bp-frame-major{stroke:#334155;stroke-width:1.25}'
        '.bp-frame-sel{stroke:#b91c1c;stroke-width:1.8}'
        '.bp-bulkhead{fill:none;stroke:#0f766e;stroke-width:1.9}'
        '.bp-stringer{fill:none;stroke:#94a3b8;stroke-width:0.55;stroke-opacity:0.68}'
        '.bp-floor{stroke:#c2410c;stroke-width:1.9}'
        '.bp-wingbox{fill:url(#bp-wing-hatch);stroke:#1d4ed8;stroke-width:1.35}'
        '.bp-cargo{fill:#cbd5e1;fill-opacity:0.32;stroke:#475569;stroke-width:1.0;stroke-dasharray:4 2}'
        '.bp-window{fill:#dbeafe;stroke:#1e40af;stroke-width:0.9}'
        '.bp-empennage{fill:#e2e8f0;stroke:#1e293b;stroke-width:1.3;stroke-linejoin:round}'
        '.bp-bracket{fill:none;stroke:#475569;stroke-width:0.9}'
        '.bp-leader{fill:none;stroke:#64748b;stroke-width:0.8;stroke-dasharray:2 2}'
        '.bp-dim{stroke:#475569;stroke-width:0.85}'
        '.bp-title{font-family:"Microsoft YaHei","SimHei","Segoe UI",sans-serif;font-size:13px;font-weight:700;fill:#0f172a}'
        '.bp-subtitle{font-family:"Consolas","Microsoft YaHei",sans-serif;font-size:11px;fill:#475569}'
        '.bp-seg-txt{font-family:"Microsoft YaHei","SimHei","Segoe UI",sans-serif;font-size:11px;font-weight:600;fill:#0f172a}'
        '.bp-zone-txt{font-family:"Microsoft YaHei","SimHei","Segoe UI",sans-serif;font-size:9.5px;fill:#0f766e}'
        '.bp-note-txt{font-family:"Microsoft YaHei","SimHei","Segoe UI",sans-serif;font-size:10px;fill:#475569}'
        '.bp-tick-txt{font-family:"Consolas","Microsoft YaHei",monospace;font-size:10px;fill:#334155}'
        '.bp-pill{fill:#ffffff;fill-opacity:0.92;stroke:#cbd5e1;stroke-width:0.8}'
        '.bp-wing-txt{font-family:"Microsoft YaHei","SimHei",sans-serif;font-size:9.5px;font-weight:600;fill:#1d4ed8}'
        "</style>",
        "</defs>",
        f'<rect class="bp-sheet" x="1" y="1" width="{width - 2}" height="{height - 2}" rx="3"/>',
    ]

    # Engineering grid.
    grid_step = 1.0 if (wx1 - wx0) <= 22.0 else 2.0
    gx = float(int(wx0 / grid_step) * grid_step)
    while gx <= wx1:
        sx = tx(gx)
        if margin_l <= sx <= width - margin_r:
            parts.append(f'<line class="bp-grid" x1="{_fmt(sx)}" y1="{_fmt(margin_t - 6)}" x2="{_fmt(sx)}" y2="{_fmt(height - margin_b + 4)}"/>')
        gx += grid_step
    gz = float(int(wz0 / grid_step) * grid_step)
    while gz <= wz1:
        sy = tz(gz)
        if margin_t - 6 <= sy <= height - margin_b + 4:
            parts.append(f'<line class="bp-grid" x1="{_fmt(margin_l)}" y1="{_fmt(sy)}" x2="{_fmt(width - margin_r)}" y2="{_fmt(sy)}"/>')
        gz += grid_step

    # Centerline datum.
    parts.append(f'<line class="bp-axis" x1="{_fmt(tx(wx0))}" y1="{_fmt(tz(0.0))}" x2="{_fmt(tx(wx1))}" y2="{_fmt(tz(0.0))}"/>')
    parts.append(f'<text class="bp-tick-txt" x="{_fmt(margin_l + 4)}" y="{_fmt(tz(0.0) - 4)}">CL</text>')

    # Empennage behind tailcone.
    if vt.get("quad_xz"):
        pts = [(tx(p[0]), tz(p[1])) for p in vt["quad_xz"]]
        parts.append(
            f'<g data-layer="empennage"><path class="bp-empennage" data-pick-group="empennage" '
            f'data-pick-id="{escape(str(vt.get("id", "vt")))}" d="{_poly_d(pts, closed=True)}"/></g>'
        )
    if ht.get("quad_xz"):
        pts = [(tx(p[0]), tz(p[1])) for p in ht["quad_xz"]]
        parts.append(
            f'<g data-layer="empennage"><path class="bp-empennage" data-pick-group="empennage" '
            f'data-pick-id="{escape(str(ht.get("id", "ht")))}" d="{_poly_d(pts, closed=True)}"/></g>'
        )

    # Loft shells (pressurized zone-tinted + non-pressurized hatched).
    nonpress_shells: list[tuple[str, float, float, float]] = []
    for shell in ir.get("loft_shells") or []:
        upper, lower = _shell_side_envelope(shell)
        if not upper or not lower:
            continue
        poly = [(tx(x), tz(z)) for x, z in upper] + [(tx(x), tz(z)) for x, z in reversed(lower)]
        is_press = bool(shell.get("pressurized", True))
        role = str(shell.get("role") or "")
        if not is_press:
            cls = "bp-nonpress"
            layer = "non_pressurized"
            xs = [x for x, _ in upper]
            nonpress_shells.append((role, min(xs), max(xs), min(z for _, z in lower)))
        else:
            layer = "skin_shell"
            if role == "cockpit" or "cockpit" in str(shell.get("zone_id") or "").lower():
                cls = "bp-shell-cockpit"
            elif "cargo" in role or "cargo" in str(shell.get("zone_id") or "").lower():
                cls = "bp-shell-cargo"
            else:
                cls = "bp-shell"
        pick_id = escape(str(shell.get("segment_id") or shell.get("id") or ""))
        parts.append(
            f'<g data-layer="{layer}"><path class="{cls}" data-pick-group="shell" '
            f'data-pick-id="{pick_id}" d="{_poly_d(poly, closed=True)}"/></g>'
        )

    # Stringers, cargo bays, wingbox, floors.
    for stg in components.get("stringers") or []:
        pts = [(tx(p[0]), tz(p[2])) for p in stg.get("points") or []]
        if len(pts) >= 2:
            parts.append(f'<path data-layer="stringers" class="bp-stringer" d="{_poly_d(pts)}"/>')

    for bay in components.get("cargo_bays") or []:
        x0, x1 = tx(float(bay["x_start_m"])), tx(float(bay["x_end_m"]))
        y0, y1 = tz(float(bay["z_top_m"])), tz(float(bay["z_bottom_m"]))
        parts.append(
            f'<rect data-layer="cargo_bays" class="bp-cargo" x="{_fmt(min(x0, x1))}" y="{_fmt(min(y0, y1))}" '
            f'width="{_fmt(abs(x1 - x0))}" height="{_fmt(abs(y1 - y0))}"/>'
        )

    wing = components.get("wing_box") or {}
    if wing.get("active") and wing.get("airfoil_xz"):
        pts = [(tx(p[0]), tz(p[1])) for p in wing["airfoil_xz"]]
        parts.append(
            f'<path data-layer="wing_box" class="bp-wingbox" data-pick-group="wing_box" '
            f'data-pick-id="wing_box" d="{_poly_d(pts, closed=True)}"/>'
        )

    for fl in components.get("floors") or []:
        x0, x1 = tx(float(fl["x_start_m"])), tx(float(fl["x_end_m"]))
        yz = tz(float(fl["z_m"]))
        parts.append(
            f'<line data-layer="floors" class="bp-floor" data-pick-group="floor" '
            f'data-pick-id="{escape(str(fl.get("id", "")))}" x1="{_fmt(x0)}" y1="{_fmt(yz)}" x2="{_fmt(x1)}" y2="{_fmt(yz)}"/>'
        )

    # Identify segment boundary stations so they always get emphasized ticks & labels.
    seg_list = [s for s in (model.get("segments") or []) if isinstance(s, Mapping)]
    seg_sides = (model.get("metadata") or {}).get("segment_sides") if isinstance(model.get("metadata"), Mapping) else {}
    if not isinstance(seg_sides, Mapping):
        seg_sides = {}
    boundary_frame_ids: set[str] = set()
    for seg in seg_list:
        s_fid, e_fid = _seg_frame_ids(seg)
        if s_fid:
            boundary_frame_ids.add(s_fid)
        if e_fid:
            boundary_frame_ids.add(e_fid)

    # Station frames.
    for idx, st in enumerate(stations):
        sx = tx(float(st["x_m"]))
        zc = float(st["z_center_m"])
        hh = float(st["height_m"]) * 0.5
        sid = str(st["id"])
        selected = frame_id is not None and sid == str(frame_id)
        is_major = selected or idx == 0 or idx == len(stations) - 1 or sid in boundary_frame_ids
        cls = "bp-frame-sel" if selected else ("bp-frame-major" if is_major else "bp-frame")
        parts.append(
            f'<line data-layer="frames" class="{cls}" data-pick-group="frame" '
            f'data-pick-id="{escape(sid)}" x1="{_fmt(sx)}" y1="{_fmt(tz(zc + hh))}" '
            f'x2="{_fmt(sx)}" y2="{_fmt(tz(zc - hh))}"/>'
        )

    # Pressure & interzone bulkheads.
    for bh in components.get("bulkheads") or []:
        arc = bh.get("dome_arc_xz") or []
        if len(arc) >= 2:
            pts = [(tx(p[0]), tz(p[1])) for p in arc]
            parts.append(
                f'<path data-layer="bulkheads" class="bp-bulkhead" data-pick-group="bulkhead" '
                f'data-pick-id="{escape(str(bh.get("id", "")))}" d="{_poly_d(pts)}"/>'
            )

    # Windows (clamped neatly inside local fuselage contour).
    for win in components.get("windows") or []:
        if win.get("side") == "left":
            continue
        pos = win["position"]
        x_m, z_m = float(pos[0]), float(pos[2])
        nearest = min(stations, key=lambda s: abs(float(s["x_m"]) - x_m)) if stations else None
        local_h_px = float(nearest["height_m"]) * scale if nearest else 48.0
        wx = tx(x_m)
        wz = tz(z_m)
        rw = max(4.5, min(float(win.get("width_m", 0.25)) * scale, local_h_px * 0.26))
        rh = max(5.0, min(float(win.get("height_m", 0.30)) * scale, local_h_px * 0.24))
        parts.append(
            f'<rect data-layer="windows" class="bp-window" data-pick-group="window" '
            f'data-pick-id="{escape(str(win.get("window_id", "")))}" '
            f'x="{_fmt(wx - rw * 0.5)}" y="{_fmt(wz - rh * 0.5)}" width="{_fmt(rw)}" height="{_fmt(rh)}" rx="2"/>'
        )

    # Segment brackets + Chinese segment & zone annotations (2-tier collision-aware above/below fuselage).
    top_label_boxes: list[tuple[float, float, float, float]] = []
    bot_label_boxes: list[tuple[float, float, float, float]] = []

    # Wingbox callout pill (registered into bot_label_boxes so lower-deck cargo labels never overlap it).
    if wing.get("active") and wing.get("airfoil_xz"):
        w_cx = tx(0.5 * (float(wing["x_start_m"]) + float(wing["x_end_m"])))
        w_bot = tz(float(wing["z_bottom_m"]))
        parts.append(f'<rect class="bp-pill" x="{_fmt(w_cx - 26)}" y="{_fmt(w_bot + 4)}" width="52" height="15" rx="3"/>')
        parts.append(f'<text class="bp-wing-txt" x="{_fmt(w_cx)}" y="{_fmt(w_bot + 14.5)}" text-anchor="middle">中央翼盒</text>')
        bot_label_boxes.append((w_cx - 28.0, w_bot + 2.0, w_cx + 28.0, w_bot + 21.0))

    def _overlaps(boxes: list[tuple[float, float, float, float]], x0: float, y0: float, x1: float, y1: float) -> bool:
        return any(x0 < bx1 + 6 and x1 + 6 > bx0 and y0 < by1 + 2 and y1 + 2 > by0 for bx0, by0, bx1, by1 in boxes)

    # Guard vertical tail region on the top so segment labels never cross the fin.
    vt_min_x: float | None = None
    if vt.get("quad_xz"):
        vt_xs = [tx(p[0]) for p in vt["quad_xz"]]
        vt_ys = [tz(p[1]) for p in vt["quad_xz"]]
        vt_min_x = min(vt_xs) - 8.0
        top_label_boxes.append((min(vt_xs) - 6, min(vt_ys) - 4, max(vt_xs) + 6, max(vt_ys) + 4))

    multi_zone = len(zones_by_id) > 1
    for seg in seg_list:
        s_fid, e_fid = _seg_frame_ids(seg)
        s0 = st_by_id.get(s_fid)
        s1 = st_by_id.get(e_fid)
        if not s0 or not s1:
            continue
        sx0, sx1 = tx(float(s0["x_m"])), tx(float(s1["x_m"]))
        if sx1 < sx0:
            sx0, sx1 = sx1, sx0
        if sx1 - sx0 < 12.0:
            continue
        mid_x_m = 0.5 * (float(s0["x_m"]) + float(s1["x_m"]))
        mid_sx = 0.5 * (sx0 + sx1)
        seg_name = _compact_segment_name(str(seg.get("name") or seg.get("id") or ""))
        zone_name = zones_by_id.get(str(seg.get("zone_id") or ""), "")
        show_zone_tag = multi_zone and bool(zone_name) and zone_name not in seg_name
        tag_text = f"{seg_name} [{zone_name}]" if show_zone_tag else seg_name
        est_w = max(56.0, len(tag_text) * 10.2)
        seg_side = str(seg.get("side") or seg_sides.get(str(seg.get("id") or "")) or "full")
        is_lower = seg_side == "right" or "货舱" in seg_name or str(seg.get("role") or "") in ("cargo_fwd", "cargo_aft")

        if is_lower:
            hull_bot = station_bot_y(mid_x_m)
            bracket_y = hull_bot + 10.0
            base_y = bracket_y + 15.0
            chosen_y = base_y
            for tier in range(3):
                cand_y = base_y + tier * 17.0
                if not _overlaps(bot_label_boxes, mid_sx - est_w * 0.5, cand_y - 11, mid_sx + est_w * 0.5, cand_y + 3):
                    chosen_y = cand_y
                    break
            bot_label_boxes.append((mid_sx - est_w * 0.5, chosen_y - 11, mid_sx + est_w * 0.5, chosen_y + 3))
            parts.append(
                f'<path class="bp-bracket" d="M{_fmt(sx0 + 2)},{_fmt(hull_bot + 5)} L{_fmt(sx0 + 2)},{_fmt(bracket_y)} '
                f'L{_fmt(sx1 - 2)},{_fmt(bracket_y)} L{_fmt(sx1 - 2)},{_fmt(hull_bot + 5)}"/>'
            )
            if chosen_y > base_y + 2:
                parts.append(f'<line class="bp-leader" x1="{_fmt(mid_sx)}" y1="{_fmt(bracket_y)}" x2="{_fmt(mid_sx)}" y2="{_fmt(chosen_y - 11)}"/>')
            zone_tspan = f'<tspan class="bp-zone-txt"> {escape("[" + zone_name + "]")}</tspan>' if show_zone_tag else ""
            parts.append(
                f'<text class="bp-seg-txt" x="{_fmt(mid_sx)}" y="{_fmt(chosen_y)}" text-anchor="middle">'
                f'{escape(seg_name)}{zone_tspan}</text>'
            )
        else:
            hull_top = station_top_y(mid_x_m)
            base_y = hull_top - 16.0
            chosen_x = mid_sx
            chosen_y = base_y
            placed = False
            for tier in range(3):
                cand_y = max(44.0, base_y - tier * 18.0)
                if not _overlaps(top_label_boxes, mid_sx - est_w * 0.5, cand_y - 11, mid_sx + est_w * 0.5, cand_y + 3):
                    chosen_y = cand_y
                    placed = True
                    break
            if not placed and vt_min_x is not None and mid_sx + est_w * 0.5 > vt_min_x:
                # Shift label safely clear of the vertical stabilizer leading edge with an angled leader.
                shifted_x = min(mid_sx, vt_min_x - est_w * 0.5 - 4.0)
                for tier in range(3):
                    cand_y = max(44.0, base_y - (tier + 1) * 18.0)
                    if not _overlaps(top_label_boxes, shifted_x - est_w * 0.5, cand_y - 11, shifted_x + est_w * 0.5, cand_y + 3):
                        chosen_x = shifted_x
                        chosen_y = cand_y
                        break
            top_label_boxes.append((chosen_x - est_w * 0.5, chosen_y - 11, chosen_x + est_w * 0.5, chosen_y + 3))
            parts.append(
                f'<path class="bp-bracket" d="M{_fmt(sx0 + 2)},{_fmt(hull_top - 4)} L{_fmt(sx0 + 2)},{_fmt(hull_top - 9)} '
                f'L{_fmt(sx1 - 2)},{_fmt(hull_top - 9)} L{_fmt(sx1 - 2)},{_fmt(hull_top - 4)}"/>'
            )
            if chosen_y < base_y - 2 or abs(chosen_x - mid_sx) > 2.0:
                parts.append(f'<line class="bp-leader" x1="{_fmt(mid_sx)}" y1="{_fmt(hull_top - 9)}" x2="{_fmt(chosen_x)}" y2="{_fmt(chosen_y + 3)}"/>')
            zone_tspan = f'<tspan class="bp-zone-txt"> {escape("[" + zone_name + "]")}</tspan>' if show_zone_tag else ""
            parts.append(
                f'<text class="bp-seg-txt" x="{_fmt(chosen_x)}" y="{_fmt(chosen_y)}" text-anchor="middle">'
                f'{escape(seg_name)}{zone_tspan}</text>'
            )

    # Non-pressurized radome / tailcone annotations.
    for role, rx0, rx1, r_zmin in nonpress_shells:
        cx_np = tx(0.5 * (rx0 + rx1))
        if role == "radome" and tx(rx1) - tx(rx0) >= 32:
            parts.append(f'<text class="bp-note-txt" x="{_fmt(cx_np)}" y="{_fmt(tz(r_zmin) + 16)}" text-anchor="middle">非气密雷达罩</text>')
        elif role == "tail_cone" and tx(rx1) - tx(rx0) >= 48:
            parts.append(f'<text class="bp-note-txt" x="{_fmt(cx_np + 6)}" y="{_fmt(tz(r_zmin) + 16)}" text-anchor="middle">非气密尾锥</text>')

    # Station tick ruler below fuselage (prioritize boundary stations, strictly avoid label overlap).
    ruler_y = height - 38.0
    parts.append(f'<line class="bp-dim" x1="{_fmt(tx(press_x0))}" y1="{_fmt(ruler_y)}" x2="{_fmt(tx(press_x1))}" y2="{_fmt(ruler_y)}"/>')
    prioritized: list[tuple[int, int, Row]] = []
    stride = max(1, len(stations) // 10)
    for idx, st in enumerate(stations):
        sid = str(st["id"])
        if idx == 0 or idx == len(stations) - 1 or sid in boundary_frame_ids or (frame_id and sid == str(frame_id)):
            prio = 0
        elif idx % stride == 0:
            prio = 1
        else:
            continue
        prioritized.append((prio, idx, st))
    prioritized.sort(key=lambda item: (item[0], item[1]))
    placed_tick_xs: list[float] = []
    chosen_ticks: list[tuple[float, str]] = []
    for _, _, st in prioritized:
        sx = tx(float(st["x_m"]))
        if all(abs(sx - px_old) >= 36.0 for px_old in placed_tick_xs):
            placed_tick_xs.append(sx)
            chosen_ticks.append((sx, f"FR.{st['label']}"))
    for sx, lbl in sorted(chosen_ticks, key=lambda item: item[0]):
        parts.append(f'<line class="bp-dim" x1="{_fmt(sx)}" y1="{_fmt(ruler_y - 4)}" x2="{_fmt(sx)}" y2="{_fmt(ruler_y + 4)}"/>')
        parts.append(f'<text class="bp-tick-txt" x="{_fmt(sx)}" y="{_fmt(ruler_y + 15)}" text-anchor="middle">{escape(lbl)}</text>')

    # Overall length dimension bar.
    dim_y = height - 11.0
    x_left, x_right = tx(xmin), tx(xmax)
    parts.append(f'<line class="bp-dim" x1="{_fmt(x_left)}" y1="{_fmt(dim_y)}" x2="{_fmt(x_right)}" y2="{_fmt(dim_y)}"/>')
    parts.append(f'<line class="bp-dim" x1="{_fmt(x_left)}" y1="{_fmt(dim_y - 4)}" x2="{_fmt(x_left)}" y2="{_fmt(dim_y + 4)}"/>')
    parts.append(f'<line class="bp-dim" x1="{_fmt(x_right)}" y1="{_fmt(dim_y - 4)}" x2="{_fmt(x_right)}" y2="{_fmt(dim_y + 4)}"/>')
    dim_text = f'全长 L = {float(bounds["length_m"]):.2f} m    增压段 = {press_len:.2f} m    最大截面高 D = {float(bounds["diameter_m"]):.2f} m'
    dim_pill_w = max(280.0, len(dim_text) * 6.4)
    mid_dim = 0.5 * (x_left + x_right)
    parts.append(f'<rect class="bp-pill" x="{_fmt(mid_dim - dim_pill_w * 0.5)}" y="{_fmt(dim_y - 8)}" width="{_fmt(dim_pill_w)}" height="14" rx="2"/>')
    parts.append(f'<text class="bp-tick-txt" x="{_fmt(mid_dim)}" y="{_fmt(dim_y + 2.5)}" text-anchor="middle">{escape(dim_text)}</text>')

    # Title strip.
    parts.append('<text class="bp-title" x="18" y="22">机体站位侧视蓝图</text>')
    subtitle = f'增压段 FR.{fwd_lbl}–FR.{aft_lbl}（{press_len:.2f} m）  共 {len(stations)} 框  全长 {float(bounds["length_m"]):.2f} m'
    parts.append(f'<text class="bp-subtitle" x="{width - 18}" y="22" text-anchor="end">{escape(subtitle)}</text>')
    parts.append("</svg>")
    return "".join(parts)


def _find_chromium_executable() -> str | None:
    """Locate an installed Chrome/Edge/Chromium binary for headless SVG rasterization."""
    env_path = os.environ.get("CHROME_PATH")
    if env_path and Path(env_path).is_file():
        return env_path
    candidates: list[str] = []
    if os.name == "nt":
        for root in (os.environ.get("ProgramFiles"), os.environ.get("ProgramFiles(x86)"), os.environ.get("LOCALAPPDATA")):
            if not root:
                continue
            candidates.extend([
                str(Path(root) / "Google" / "Chrome" / "Application" / "chrome.exe"),
                str(Path(root) / "Microsoft" / "Edge" / "Application" / "msedge.exe"),
            ])
        for exe in ("chrome.exe", "msedge.exe", "chromium.exe"):
            found = shutil.which(exe)
            if found:
                candidates.append(found)
    else:
        for exe in ("google-chrome", "chromium", "chromium-browser", "microsoft-edge"):
            found = shutil.which(exe)
            if found:
                candidates.append(found)
    return next((c for c in candidates if Path(c).is_file()), None)


def render_annotated_blueprint_png(
    ir: Row,
    *,
    project: Row | None = None,
    width: int = 1280,
    height: int = 480,
    scale: int = 2,
) -> bytes | None:
    """Rasterize the Chinese annotated side-elevation CAD SVG into a cached retina PNG.

    Returns ``None`` cleanly when no headless Chromium/Edge binary is installed so callers
    can fall back gracefully without adding external Python dependencies.
    """
    if project is None:
        return None
    svg = render_ir_svg(ir, view="side", width=width, height=height, project=project)
    digest = str(ir.get("model_digest") or "unknown")
    svg_hash = hashlib.sha256(svg.encode("utf-8")).hexdigest()[:12]

    from .blender_generator import CACHE_ROOT

    cache_dir = CACHE_ROOT / digest / "cad_annotated"
    cache_file = cache_dir / f"side_{svg_hash}_{width}x{height}x{scale}.png"
    lock_key = f"{digest}/side_{svg_hash}_{width}x{height}x{scale}"
    with _get_annotated_lock(lock_key):
        if cache_file.is_file():
            try:
                data = cache_file.read_bytes()
                if data.startswith(b"\x89PNG\r\n\x1a\n"):
                    return data
            except OSError:
                pass

        browser = _find_chromium_executable()
        if not browser:
            return None

        tmp_dir = Path(tempfile.mkdtemp(prefix="tlc-cad-svg-"))
        try:
            svg_path = tmp_dir / "blueprint.svg"
            png_path = tmp_dir / "blueprint.png"
            profile_dir = tmp_dir / "profile"
            svg_path.write_text(svg, encoding="utf-8")
            cmd = [
                browser,
                "--headless=new",
                "--disable-gpu",
                "--no-first-run",
                "--no-default-browser-check",
                "--hide-scrollbars",
                f"--window-size={int(width)},{int(height)}",
                f"--force-device-scale-factor={int(scale)}",
                f"--user-data-dir={profile_dir}",
                f"--screenshot={png_path}",
                svg_path.as_uri(),
            ]
            run_kwargs: dict[str, Any] = {
                "capture_output": True,
                "timeout": 25,
                "check": False,
            }
            if os.name == "nt":
                run_kwargs["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0)
            subprocess.run(cmd, **run_kwargs)
            if not png_path.is_file():
                return None
            data = png_path.read_bytes()
            if not data.startswith(b"\x89PNG\r\n\x1a\n"):
                return None
            cache_dir.mkdir(parents=True, exist_ok=True)
            tmp_out = cache_dir / f".tmp_{uuid.uuid4().hex}_{svg_hash}.png"
            try:
                tmp_out.write_bytes(data)
                tmp_out.replace(cache_file)
            finally:
                if tmp_out.exists():
                    try:
                        tmp_out.unlink()
                    except OSError:
                        pass
            return data
        except Exception:
            return None
        finally:
            shutil.rmtree(tmp_dir, ignore_errors=True)


def render_ir_svg(
    ir: Row,
    *,
    view: str = "side",
    frame_id: str | None = None,
    width: int = 1200,
    height: int = 420,
    project: Row | None = None,
) -> str:
    """Render a self-contained CAD vector SVG from an ``airframe-ir-1`` payload.

    Args:
        ir: Normalized ``airframe-ir-1`` geometry IR dictionary.
        view: Projection view: ``"side"``, ``"section"``, or ``"iso"``.
        frame_id: Optional station ID to highlight (or focus in ``"section"`` view).
        width: Output SVG viewport width in pixels.
        height: Output SVG viewport height in pixels.
        project: Optional project dict; when supplied on ``view="side"``, renders Chinese
            segment, zone, wingbox, and prioritized frame station annotations.

    Returns:
        Clean UTF-8 SVG markup with no external resource links.
    """
    w = max(240, int(width))
    h = max(160, int(height))
    if view == "section":
        return _render_section(ir, frame_id, w, h)
    if view == "iso":
        return _render_iso(ir, frame_id, w, h)
    if project is not None:
        return _render_annotated_side(ir, project, frame_id, w, h)
    return _render_side(ir, frame_id, w, h)
