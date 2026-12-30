"""First-principles unified airframe geometry intermediate representation (airframe-ir-1).

Coordinate convention (right-handed):
    +X: forward (nose) toward aft (tail)
    +Y: starboard (right side)
    +Z: upward

Only pure geometric quantities contribute to ``model_digest`` so thermal-only edits
(conductivity, emissivity, ambient temperature, solar irradiance, etc.) preserve cache hits.
"""

from __future__ import annotations

import hashlib
import json
from math import cos, floor, hypot, isfinite, pi, radians, sin, sqrt, tan
from typing import Any, Mapping, Sequence

from ..domains.thermal_cabin.vnext.adapter import project_to_vnext
from ..domains.thermal_cabin.vnext.resolver import resolve_vnext_model
from ..domains.thermal_cabin.vnext.schema import VERSION as VNEXT_VERSION, finite
from ..project_io import InputError

Row = dict[str, Any]

SCHEMA_VERSION = "airframe-ir-1"
RING_SAMPLES = 48
NON_PRESSURIZED_STATIONS = 8
RADOME_TIP_RADIUS_M = 0.008

LAYER_INDEX: tuple[dict[str, Any], ...] = (
    {"id": "skin_shell", "label": "外蒙皮壳体", "default_visible": True, "color_token": "--wb-bp-shell"},
    {"id": "non_pressurized", "label": "非气密舱段", "default_visible": True, "color_token": "--wb-bp-hatch"},
    {"id": "frames", "label": "隔框站位", "default_visible": True, "color_token": "--wb-bp-frame"},
    {"id": "stringers", "label": "沿程长桁", "default_visible": True, "color_token": "--wb-bp-stringer"},
    {"id": "bulkheads", "label": "压力隔框", "default_visible": True, "color_token": "--wb-bp-bulkhead"},
    {"id": "floors", "label": "气密地板与梁", "default_visible": True, "color_token": "--wb-bp-floor"},
    {"id": "wing_box", "label": "中央翼盒", "default_visible": True, "color_token": "--wb-bp-wingbox"},
    {"id": "cargo_bays", "label": "下舱货舱区", "default_visible": True, "color_token": "--wb-bp-cargo"},
    {"id": "windows", "label": "透明面与舷窗", "default_visible": True, "color_token": "--wb-bp-window"},
    {"id": "empennage", "label": "垂尾与平尾", "default_visible": True, "color_token": "--wb-bp-empennage"},
)


def _first_finite(*values: Any, default: float) -> float:
    """Return the first finite numeric value (preserving 0.0), or ``default``."""
    for value in values:
        if finite(value):
            return float(value)
    return float(default)


def _canonical_digest_value(value: Any) -> Any:
    """Round numbers to 4 decimals, normalize -0.0 -> 0 and integral floats -> int."""
    if isinstance(value, bool) or value is None or isinstance(value, str):
        return value
    if isinstance(value, (int, float)):
        rounded = floor(float(value) * 10000.0 + 0.5) / 10000.0
        if rounded == 0.0:
            return 0
        return int(rounded) if float(rounded).is_integer() else rounded
    if isinstance(value, Mapping):
        return {str(k): _canonical_digest_value(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [_canonical_digest_value(item) for item in value]
    return str(value)


def _normalize_to_vnext_model(project_or_model: Mapping[str, Any]) -> Row:
    """Accept vnext-1 models, v3 projects/ParametricCabinModel dicts, or v2 handoff projects."""
    if not isinstance(project_or_model, Mapping):
        raise InputError("几何 IR 输入必须为字典对象")
    raw = dict(project_or_model)
    if raw.get("model_version") == VNEXT_VERSION:
        return raw
    if isinstance(raw.get("model"), Mapping):
        model = raw["model"]
        if model.get("model_version") == VNEXT_VERSION:
            return dict(model)
        v3_project = {
            "schema_version": raw.get("schema_version", 3),
            "domain_id": raw.get("domain_id", "thermal_cabin"),
            "physics_profile": raw.get("physics_profile", "parametric_cabin_v1"),
            "model": dict(model),
            "workflow": raw.get("workflow"),
            "scenario_sets": raw.get("scenario_sets", []),
        }
        return project_to_vnext(v3_project)["model"]
    if raw.get("schema_version") == 2 or ("aircraft" in raw and "workflow" in raw):
        return project_to_vnext(raw)["model"]
    if "frames" in raw and "segments" in raw:
        v3_project = {
            "schema_version": 3,
            "domain_id": "thermal_cabin",
            "physics_profile": "parametric_cabin_v1",
            "model": raw,
            "scenario_sets": [],
        }
        return project_to_vnext(v3_project)["model"]
    raise InputError("无法识别的飞机工程或模型格式（支持 vnext-1、v3 与 v2 交接工程）")


def _extract_resolved(model: Row, resolved: Mapping[str, Any] | None) -> Row:
    """Resolve geometry from a caller-provided report or via ``resolve_vnext_model``."""
    if resolved is not None:
        if isinstance(resolved.get("resolved"), Mapping):
            return dict(resolved["resolved"])
        return dict(resolved)
    report = resolve_vnext_model(model)
    if report.get("resolved"):
        return dict(report["resolved"])
    raise InputError("模型缺少可解析的站位几何")


def _sample_ring(
    x_m: float,
    z_center_m: float,
    width_m: float,
    height_m: float,
    shape: str,
    *,
    crease_z_m: float | None = None,
    lower_radius_ratio: float = 0.86,
    count: int = RING_SAMPLES,
) -> list[list[float]]:
    """Sample a closed cross-section ring in right-handed ``[x, y, z]`` coordinates.

    Parameterization starts at crown (``+Z``), sweeps through starboard (``+Y``),
    belly (``-Z``), and port (``-Y``).
    """
    a = max(0.004, width_m * 0.5)
    b = max(0.004, height_m * 0.5)
    points: list[list[float]] = []

    if shape == "circle":
        r = 0.5 * (a + b)
        for i in range(count):
            theta = 2.0 * pi * i / count
            points.append([x_m, r * sin(theta), z_center_m + r * cos(theta)])
        return points

    if shape == "double_bubble":
        ratio = max(0.5, min(1.0, float(lower_radius_ratio)))
        crease_rel = (crease_z_m - z_center_m) if crease_z_m is not None else (-0.12 * height_m)
        crease_rel = max(-0.4 * height_m, min(0.25 * height_m, crease_rel))
        a_lo = a * ratio
        for i in range(count):
            theta = 2.0 * pi * i / count
            sy = sin(theta)
            cz = cos(theta)
            z_raw = b * cz
            # Smooth C1 transition from upper lobe width to slightly narrower lower lobe.
            span = max(0.08 * height_m, 1e-6)
            blend = 0.5 * (1.0 + max(-1.0, min(1.0, (crease_rel - z_raw) / span)))
            a_eff = a * (1.0 - blend) + a_lo * blend
            # Subtle waist pinch right at the double-bubble floor crease.
            pinch = 1.0 - 0.035 * max(0.0, 1.0 - abs(z_raw - crease_rel) / span)
            points.append([x_m, a_eff * pinch * sy, z_center_m + z_raw])
        return points

    # Default / ellipse
    for i in range(count):
        theta = 2.0 * pi * i / count
        points.append([x_m, a * sin(theta), z_center_m + b * cos(theta)])
    return points


def _inner_ring_from_outer(
    outer_ring: Sequence[Sequence[float]],
    x_m: float,
    z_center_m: float,
    offset_m: float,
) -> list[list[float]]:
    """Offset a cross-section ring radially inward toward its local axis."""
    inner: list[list[float]] = []
    for _, y, z in outer_ring:
        dy = y
        dz = z - z_center_m
        r = hypot(dy, dz)
        if r <= 1e-9:
            inner.append([x_m, 0.0, z_center_m])
        else:
            r_in = max(r * 0.05, r - max(0.0, offset_m))
            scale = r_in / r
            inner.append([x_m, dy * scale, z_center_m + dz * scale])
    return inner


def _infer_segment_role(seg: Mapping[str, Any], index: int, total: int, floor_active: bool) -> str:
    """Resolve a semantic airframe role for a segment when not explicitly specified."""
    explicit = seg.get("role")
    if explicit and explicit != "auto":
        return str(explicit)
    text = f"{seg.get('id', '')} {seg.get('name', '')} {seg.get('zone_id', '')}".lower()
    if any(tok in text for tok in ("cockpit", "驾驶", "风挡")):
        return "cockpit"
    if any(tok in text for tok in ("radome", "雷达")):
        return "radome"
    if any(tok in text for tok in ("tail", "尾锥")):
        return "tail_cone"
    if any(tok in text for tok in ("cargo", "货舱")):
        return "cargo_fwd" if index < total / 2 else "cargo_aft"
    if floor_active or any(tok in text for tok in ("翼盒", "mid", "中机身", "wing")):
        return "cabin_mid"
    if index == 0:
        return "cockpit"
    if index == total - 1:
        return "cabin_aft"
    return "cabin_fwd" if index <= 1 else "cabin_mid"


def _infer_underfloor(seg: Mapping[str, Any], floor_active: bool, role: str) -> str:
    """Resolve underfloor feature tag for a segment."""
    explicit = seg.get("underfloor_feature")
    if explicit and explicit != "none":
        return str(explicit)
    text = f"{seg.get('id', '')} {seg.get('name', '')}".lower()
    if role.startswith("cargo") or "cargo" in text or "货舱" in text:
        return "cargo_bay"
    if floor_active or "气密地板" in text or "翼盒" in text or "wing" in text:
        return "wingbox_carrythrough"
    return "none"


def _radome_scale(u: float, profile: str) -> float:
    """Return normalized radius ratio in [0, 1] at axial parameter u (0=tip, 1=base)."""
    u_clamped = max(0.0, min(1.0, u))
    if profile == "elliptic":
        return sqrt(max(0.0, 1.0 - (1.0 - u_clamped) ** 2))
    if profile == "parabolic":
        return sqrt(u_clamped)
    # Default tangent-ogive style nose profile.
    return max(0.0, (1.0 - (1.0 - u_clamped) ** 2)) ** 0.72


def _supercritical_airfoil_xz(
    x_start: float,
    chord_m: float,
    z_center: float,
    thickness_ratio: float = 0.115,
    samples_per_side: int = 16,
) -> list[list[float]]:
    """Generate a closed supercritical-style airfoil contour in the XZ plane."""
    upper: list[list[float]] = []
    lower: list[list[float]] = []
    for i in range(samples_per_side + 1):
        beta = pi * i / samples_per_side
        xc = 0.5 * (1.0 - cos(beta))
        # Classic thickness distribution tuned slightly fuller mid-chord for supercritical profile.
        yt = 5.0 * thickness_ratio * (
            0.2969 * sqrt(max(0.0, xc))
            - 0.1150 * xc
            - 0.3400 * (xc ** 2)
            + 0.2750 * (xc ** 3)
            - 0.1050 * (xc ** 4)
        )
        # Mild aft reflex camber characteristic of supercritical sections.
        yc = 0.018 * (4.0 * xc * (1.0 - xc)) - 0.012 * (xc ** 3) * (1.0 - xc)
        x = x_start + xc * chord_m
        upper.append([x, z_center + (yc + yt) * chord_m])
        lower.append([x, z_center + (yc - yt * 0.92) * chord_m])
    return upper + list(reversed(lower[1:-1]))


def _find_station_at_x(stations: Sequence[Row], x_m: float) -> Row:
    """Linearly interpolate width, height, and z_center between bounding stations."""
    if not stations:
        return {"x_m": x_m, "z_center_m": 0.0, "width_m": 2.0, "height_m": 2.0, "shape": "circle"}
    if x_m <= stations[0]["x_m"]:
        return stations[0]
    if x_m >= stations[-1]["x_m"]:
        return stations[-1]
    for a, b in zip(stations, stations[1:]):
        if a["x_m"] <= x_m <= b["x_m"]:
            span = b["x_m"] - a["x_m"]
            t = 0.0 if span <= 1e-12 else (x_m - a["x_m"]) / span
            return {
                "x_m": x_m,
                "z_center_m": a["z_center_m"] + t * (b["z_center_m"] - a["z_center_m"]),
                "width_m": a["width_m"] + t * (b["width_m"] - a["width_m"]),
                "height_m": a["height_m"] + t * (b["height_m"] - a["height_m"]),
                "shape": a["shape"],
            }
    return stations[-1]


def _surface_radius_at_z(width_m: float, height_m: float, z_rel: float) -> float:
    """Compute horizontal half-width of an ellipse section at vertical offset ``z_rel``."""
    a = max(0.01, width_m * 0.5)
    b = max(0.01, height_m * 0.5)
    ratio = max(-0.98, min(0.98, z_rel / b))
    return a * sqrt(max(0.0, 1.0 - ratio * ratio))


def _section_point_from_normal(
    x_m: float,
    station: Mapping[str, Any],
    normal: Sequence[float],
    side_sign: float = 1.0,
) -> tuple[list[float], list[float]]:
    """Project a window normal onto the fuselage outer contour."""
    nx, ny, nz = float(normal[0]), float(normal[1]) * side_sign, float(normal[2])
    mag = sqrt(nx * nx + ny * ny + nz * nz) or 1.0
    nx, ny, nz = nx / mag, ny / mag, nz / mag
    a = max(0.05, float(station["width_m"]) * 0.5)
    b = max(0.05, float(station["height_m"]) * 0.5)
    # Parameterize cross-section position along (ny, nz) projected to ellipse surface.
    yz_mag = hypot(ny, nz)
    if yz_mag < 1e-6:
        y, z = 0.0, float(station["z_center_m"]) + b * 0.65
    else:
        uy, uz = ny / yz_mag, nz / yz_mag
        # Elliptical polar projection keeps window seated on the outer mold line.
        scale = 1.0 / sqrt((uy / a) ** 2 + (uz / b) ** 2)
        y = uy * scale
        z = float(station["z_center_m"]) + uz * scale
    return [x_m, y, z], [nx, ny, nz]


def _compute_digest(canonical_payload: Mapping[str, Any]) -> str:
    """Hash the canonical pure-geometry subset (SHA-256 first 16 hex chars)."""
    canonical = json.dumps(
        _canonical_digest_value(canonical_payload),
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()[:16]


def _compute_smooth_oml_diameters(
    frames: Sequence[Mapping[str, Any]],
    fallback_diam: float,
) -> tuple[list[float], str]:
    """Compute a smooth, monotone, anti-pinch aerodynamic OML diameter per station.

    Thermal models frequently subtract cockpit windshields or door cutouts from a frame's
    ``perimeter_m`` (e.g., FR.4–FR.9 dropping from 4.77 m to 3.72 m before jumping +97% to
    7.36 m at FR.10). Mapping raw ``perimeter_m / pi`` directly to the outer mold line
    produces a pinched waist and sudden shoulder step. Thermal ``perimeter_m`` remains
    untouched for physics, while visual OML uses a smooth constant barrel with optional
    monotone quarter-ellipse nose/aft fairings (never pinching inward and keeping adjacent
    station diameter jumps <= 10%).
    """
    n = len(frames)
    if n == 0:
        return [], "envelope_default"

    raw_diams: list[float | None] = [
        (float(f["perimeter_m"]) / pi)
        if finite(f.get("perimeter_m")) and float(f["perimeter_m"]) > 0.0
        else None
        for f in frames
    ]
    valid = [d for d in raw_diams if d is not None]
    if not valid:
        return [fallback_diam] * n, "envelope_default"

    barrel_diam = max(valid)
    if min(valid) >= 0.98 * barrel_diam or n <= 2:
        return [barrel_diam] * n, "oml_loft"

    fwd_barrel_idx = next((i for i, d in enumerate(raw_diams) if d is not None and d >= 0.95 * barrel_diam), 0)
    aft_barrel_idx = next(
        (i for i in range(n - 1, -1, -1) if raw_diams[i] is not None and raw_diams[i] >= 0.99 * barrel_diam),
        n - 1,
    )
    if aft_barrel_idx < fwd_barrel_idx:
        aft_barrel_idx = fwd_barrel_idx

    xs = [float(f["x_m"]) for f in frames]
    diams = [barrel_diam] * n

    if fwd_barrel_idx > 0:
        raw_fwd_ratio = (raw_diams[0] / barrel_diam) if raw_diams[0] is not None else 0.85
        max_drop = min(0.20, 0.055 * fwd_barrel_idx)
        r_fwd = max(1.0 - max_drop, min(1.0, raw_fwd_ratio))
        x0 = xs[0]
        span_fwd = max(xs[fwd_barrel_idx] - x0, 1e-6)
        for i in range(fwd_barrel_idx):
            u_x = max(0.0, min(1.0, (xs[i] - x0) / span_fwd))
            u_idx = i / fwd_barrel_idx
            # Blend axial and index parameter, then enforce hard monotone <= 9.5% step cap.
            u = 0.5 * u_x + 0.5 * u_idx
            blend = sin(0.5 * pi * u)
            diams[i] = barrel_diam * (r_fwd + (1.0 - r_fwd) * blend)
        for i in range(fwd_barrel_idx - 1, -1, -1):
            diams[i] = min(diams[i], diams[i + 1])
            diams[i] = max(diams[i], diams[i + 1] / 1.095)

    if aft_barrel_idx < n - 1:
        n_aft = (n - 1) - aft_barrel_idx
        raw_aft_ratio = (raw_diams[-1] / barrel_diam) if raw_diams[-1] is not None else 0.94
        max_aft_drop = min(0.16, 0.055 * n_aft)
        r_aft = max(1.0 - max_aft_drop, min(1.0, raw_aft_ratio))
        x_start = xs[aft_barrel_idx]
        span_aft = max(xs[-1] - x_start, 1e-6)
        for i in range(aft_barrel_idx + 1, n):
            u_x = max(0.0, min(1.0, (xs[i] - x_start) / span_aft))
            u_idx = (i - aft_barrel_idx) / n_aft
            u = 0.5 * u_x + 0.5 * u_idx
            blend = 1.0 - cos(0.5 * pi * u)
            diams[i] = barrel_diam * (1.0 - (1.0 - r_aft) * blend)
        for i in range(aft_barrel_idx + 1, n):
            diams[i] = min(diams[i], diams[i - 1])
            diams[i] = max(diams[i], diams[i - 1] / 1.095)

    return diams, "oml_loft"


def build_airframe_geometry_ir(project_or_model: Row, *, resolved: Row | None = None) -> Row:
    """Build the canonical ``airframe-ir-1`` geometry IR from any supported aircraft definition.

    Args:
        project_or_model: A ``vnext-1`` model dictionary, a v3 project / ``ParametricCabinModel``
            dictionary, or a v2 handoff project dictionary.
        resolved: Optional pre-computed resolver payload (either the full return dict from
            ``resolve_vnext_model`` or its ``resolved`` sub-dictionary).

    Returns:
        Normalized ``airframe-ir-1`` dictionary containing right-handed coordinates,
        ``M=48`` station profile rings, radome/cabin/tail loft shells, structural components,
        10-item layer index, and pure-geometry 16-hex ``model_digest``.
    """
    model = _normalize_to_vnext_model(project_or_model)
    res = _extract_resolved(model, resolved)
    frames = list(res.get("frames") or [])
    if len(frames) < 2:
        raise InputError("构建几何 IR 至少需要两道隔框站位")
    segments_res = list(res.get("segments") or [])
    raw_segments = list(model.get("segments") or [])
    raw_seg_by_id = {s.get("id"): s for s in raw_segments if isinstance(s, Mapping)}
    env_derived = dict(res.get("envelope_derived") or {})
    raw_env = model.get("airframe_envelope") if isinstance(model.get("airframe_envelope"), Mapping) else {}

    default_shape = str(env_derived.get("cross_section_default") or raw_env.get("cross_section_default") or "circle")
    if default_shape not in ("circle", "ellipse", "double_bubble"):
        default_shape = "circle"
    fallback_diam = float(env_derived.get("max_diameter_m") or 2.0)

    # Map each frame id to its owning segment override if any.
    frame_index_map = {f["id"]: i for i, f in enumerate(frames)}
    seg_override_by_frame: dict[str, Row] = {}
    seg_role_by_frame: dict[str, str] = {}
    for seg_idx, seg_r in enumerate(segments_res):
        raw_seg = raw_seg_by_id.get(seg_r["id"], {})
        role = _infer_segment_role(raw_seg, seg_idx, len(segments_res), bool(seg_r.get("floor_active")))
        s_idx = frame_index_map.get(seg_r.get("start_frame_id"))
        e_idx = frame_index_map.get(seg_r.get("end_frame_id"))
        if s_idx is not None and e_idx is not None and e_idx >= s_idx:
            for f in frames[s_idx:e_idx + 1]:
                seg_role_by_frame.setdefault(f["id"], role)
                if isinstance(raw_seg.get("cross_section_override"), Mapping):
                    seg_override_by_frame.setdefault(f["id"], dict(raw_seg["cross_section_override"]))

    press_span = env_derived.get("pressurized_span") or {}
    p_start_x = float(press_span.get("start_x_m", frames[0]["x_m"]))
    p_end_x = float(press_span.get("end_x_m", frames[-1]["x_m"]))
    p_fwd_id = press_span.get("fwd_frame_id", frames[0]["id"])
    p_aft_id = press_span.get("aft_frame_id", frames[-1]["id"])

    oml_diams, oml_source = _compute_smooth_oml_diameters(frames, fallback_diam)

    diameter_sources: set[str] = set()
    stations: list[Row] = []
    for idx_f, f in enumerate(frames):
        fid = str(f["id"])
        x_m = float(f["x_m"])
        ov = seg_override_by_frame.get(fid) or {}
        shape = str(ov.get("shape") or default_shape)
        if shape not in ("circle", "ellipse", "double_bubble"):
            shape = default_shape
        aspect_w = 0.94 if shape == "ellipse" else 1.0
        aspect_h = 1.06 if shape == "ellipse" else (1.07 if shape == "double_bubble" else 1.0)

        if finite(f.get("section_width_m")) and finite(f.get("section_height_m")):
            width_m = float(f["section_width_m"])
            height_m = float(f["section_height_m"])
            section_source = "frame_explicit"
        elif finite(ov.get("width_m")) and finite(ov.get("height_m")):
            width_m = float(ov["width_m"])
            height_m = float(ov["height_m"])
            section_source = "segment_override"
        else:
            diam = oml_diams[idx_f]
            width_m = diam * aspect_w
            height_m = diam * aspect_h
            section_source = oml_source
        diameter_sources.add(section_source)

        if finite(f.get("z_center_m")):
            z_center_m = float(f["z_center_m"])
        elif finite(ov.get("z_center_m")):
            z_center_m = float(ov["z_center_m"])
        else:
            z_center_m = 0.0

        rib_h = float(f["height_m"]) if finite(f.get("height_m")) and float(f["height_m"]) > 0.0 else 0.05
        rib_t = float(f["thickness_m"]) if finite(f.get("thickness_m")) and float(f["thickness_m"]) > 0.0 else 0.003
        crease_z_val = float(ov["crease_z_m"]) if finite(ov.get("crease_z_m")) else None
        lower_ratio_val = max(0.5, min(1.0, float(ov["lower_radius_ratio"]))) if finite(ov.get("lower_radius_ratio")) else 0.86
        outer_ring = _sample_ring(
            x_m, z_center_m, width_m, height_m, shape,
            crease_z_m=crease_z_val,
            lower_radius_ratio=lower_ratio_val,
        )
        inner_ring = _inner_ring_from_outer(outer_ring, x_m, z_center_m, rib_h)
        pressurized = (p_start_x - 1e-9) <= x_m <= (p_end_x + 1e-9)
        station_role = str(f.get("station_role") or "auto")
        if station_role == "auto":
            if fid == p_fwd_id:
                station_role = "pressure_bulkhead_fwd"
            elif fid == p_aft_id:
                station_role = "pressure_bulkhead_aft"
            else:
                station_role = seg_role_by_frame.get(fid, "normal")

        stations.append({
            "id": fid,
            "label": str(f.get("label", fid)),
            "order": int(f.get("order", len(stations))),
            "x_m": x_m,
            "z_center_m": z_center_m,
            "width_m": width_m,
            "height_m": height_m,
            "crease_z_m": crease_z_val,
            "lower_radius_ratio": lower_ratio_val,
            "shape": shape,
            "role": station_role,
            "section_source": section_source,
            "profile_ring": outer_ring,
            "inner_ring": inner_ring,
            "rib_height_m": rib_h,
            "rib_thickness_m": rib_t,
            "pressurized": pressurized,
        })

    station_by_id = {st["id"]: st for st in stations}
    layout_class = str(env_derived.get("layout_class") or "jet")
    tail_config = str(env_derived.get("tail_config") or ("t-tail" if layout_class == "jet" else "conventional"))
    engine_mount = str(env_derived.get("engine_mount") or "aft-fuselage")
    diameter_source = "mixed" if len(diameter_sources) > 1 else next(iter(diameter_sources), "envelope_default")

    # Loft shells: optional forward radome + pressurized segments + optional aft upswept tail cone.
    loft_shells: list[Row] = []
    nose_cfg = dict(env_derived.get("nose_section") or {})
    raw_nose = raw_env.get("nose_section") if isinstance(raw_env.get("nose_section"), Mapping) else {}
    nose_enabled = raw_nose.get("enabled") is not False and nose_cfg.get("enabled") is not False
    nose_len = max(0.35, _first_finite(raw_nose.get("length_m"), nose_cfg.get("length_m"), default=max(0.8, fallback_diam * 0.85)))
    nose_profile = str(raw_nose.get("profile") or nose_cfg.get("profile") or ("elliptic" if layout_class == "airliner" else "ogive"))
    if nose_profile not in ("ogive", "elliptic", "parabolic"):
        nose_profile = "ogive"
    fwd_st = station_by_id.get(p_fwd_id, stations[0])
    nose_z_drop = 0.0
    if nose_enabled:
        nose_base_x = fwd_st["x_m"]
        nose_start_x = nose_base_x - nose_len
        nose_z_drop = _first_finite(
            raw_nose.get("z_offset_m"),
            raw_nose.get("tip_offset_z_m"),
            nose_cfg.get("z_offset_m"),
            default=-0.08 * fwd_st["height_m"],
        )
        nose_rings: list[list[list[float]]] = []
        for k in range(NON_PRESSURIZED_STATIONS):
            u = k / (NON_PRESSURIZED_STATIONS - 1)
            x_k = nose_start_x + u * nose_len
            s = _radome_scale(u, nose_profile)
            w_k = max(2.0 * RADOME_TIP_RADIUS_M, fwd_st["width_m"] * s)
            h_k = max(2.0 * RADOME_TIP_RADIUS_M, fwd_st["height_m"] * s)
            z_k = fwd_st["z_center_m"] + nose_z_drop * ((1.0 - u) ** 1.8)
            nose_rings.append(_sample_ring(x_k, z_k, w_k, h_k, fwd_st["shape"]))
        loft_shells.append({
            "id": "shell:radome",
            "segment_id": None,
            "zone_id": None,
            "name": "前非气密雷达罩",
            "role": "radome",
            "underfloor_feature": "none",
            "pressurized": False,
            "hatch_pattern": "diagonal",
            "profile": nose_profile,
            "x_start_m": nose_start_x,
            "x_end_m": nose_base_x,
            "r_tip_m": RADOME_TIP_RADIUS_M,
            "rings": nose_rings,
        })

    for seg_idx, seg_r in enumerate(segments_res):
        raw_seg = raw_seg_by_id.get(seg_r["id"], {})
        s_idx = frame_index_map.get(seg_r.get("start_frame_id"))
        e_idx = frame_index_map.get(seg_r.get("end_frame_id"))
        if s_idx is None or e_idx is None or e_idx <= s_idx:
            continue
        seg_stations = stations[s_idx:e_idx + 1]
        role = _infer_segment_role(raw_seg, seg_idx, len(segments_res), bool(seg_r.get("floor_active")))
        underfloor = _infer_underfloor(raw_seg, bool(seg_r.get("floor_active")), role)
        loft_shells.append({
            "id": f"shell:{seg_r['id']}",
            "segment_id": seg_r["id"],
            "zone_id": seg_r.get("zone_id"),
            "name": str(seg_r.get("name") or seg_r["id"]),
            "role": role,
            "underfloor_feature": underfloor,
            "pressurized": all(st["pressurized"] for st in seg_stations),
            "hatch_pattern": None,
            "x_start_m": seg_stations[0]["x_m"],
            "x_end_m": seg_stations[-1]["x_m"],
            "rings": [st["profile_ring"] for st in seg_stations],
        })

    # Aft non-pressurized upswept tail cone.
    tail_cfg = dict(env_derived.get("tail_section") or {})
    raw_tail = raw_env.get("tail_section") if isinstance(raw_env.get("tail_section"), Mapping) else {}
    tail_enabled = raw_tail.get("enabled") is not False and tail_cfg.get("enabled") is not False
    tail_len = max(0.6, _first_finite(raw_tail.get("length_m"), tail_cfg.get("length_m"), default=max(1.2, fallback_diam * 1.55)))
    tail_upsweep_deg = _first_finite(raw_tail.get("upsweep_deg"), tail_cfg.get("upsweep_deg"), default=(11.0 if layout_class != "canopy" else 6.0))
    tip_height_ratio = _first_finite(raw_tail.get("tip_height_ratio"), tail_cfg.get("tip_height_ratio"), default=0.18)
    tip_height_ratio = max(0.04, min(0.5, tip_height_ratio))
    aft_st = station_by_id.get(p_aft_id, stations[-1])
    tail_start_x = aft_st["x_m"]
    tail_end_x = tail_start_x + tail_len
    max_rise = min(tail_len * tan(radians(max(0.0, min(28.0, tail_upsweep_deg)))), aft_st["height_m"] * 0.48) if tail_enabled else 0.0
    if tail_enabled:
        tail_rings: list[list[list[float]]] = []
        for k in range(NON_PRESSURIZED_STATIONS):
            u = k / (NON_PRESSURIZED_STATIONS - 1)
            x_k = tail_start_x + u * tail_len
            taper = (1.0 - u) + u * tip_height_ratio
            w_k = max(0.04, aft_st["width_m"] * (taper ** 1.05))
            h_k = max(0.04, aft_st["height_m"] * taper)
            z_k = aft_st["z_center_m"] + max_rise * (u ** 1.3)
            tail_rings.append(_sample_ring(x_k, z_k, w_k, h_k, aft_st["shape"]))
        loft_shells.append({
            "id": "shell:tail_cone",
            "segment_id": None,
            "zone_id": None,
            "name": "后非气密上翘尾锥",
            "role": "tail_cone",
            "underfloor_feature": "none",
            "pressurized": False,
            "hatch_pattern": "diagonal",
            "upsweep_deg": tail_upsweep_deg,
            "tip_height_ratio": tip_height_ratio,
            "x_start_m": tail_start_x,
            "x_end_m": tail_end_x,
            "rings": tail_rings,
        })

    # Bulkheads / pressure domes.
    bulkheads: list[Row] = []
    for part in model.get("partitions") or []:
        if not isinstance(part, Mapping):
            continue
        fid = part.get("frame_id")
        st = station_by_id.get(fid) if fid in station_by_id else None
        if st is None:
            continue
        left_z = part.get("left_zone_id")
        right_z = part.get("right_zone_id")
        is_end_cap = not (left_z and right_z)
        if is_end_cap:
            is_fwd = st["x_m"] <= (p_start_x + p_end_x) * 0.5
            side = "fwd" if is_fwd else "aft"
            direction = -1.0 if is_fwd else 1.0
            dome_depth = max(0.08, 0.16 * max(st["width_m"], st["height_m"])) * direction
            kind = "pressure_dome"
        else:
            side = "internal"
            dome_depth = 0.0
            kind = "flat_divider"
        arc_xz: list[list[float]] = []
        half_h = st["height_m"] * 0.5
        for k in range(17):
            phi = -0.5 * pi + pi * k / 16.0
            arc_xz.append([st["x_m"] + dome_depth * cos(phi), st["z_center_m"] + half_h * sin(phi)])
        bulkheads.append({
            "id": str(part.get("id", f"bulkhead-{len(bulkheads)}")),
            "name": str(part.get("name") or part.get("id", "")),
            "frame_id": st["id"],
            "x_m": st["x_m"],
            "z_center_m": st["z_center_m"],
            "width_m": st["width_m"],
            "height_m": st["height_m"],
            "kind": kind,
            "shape": "dome" if kind == "pressure_dome" else "flat",
            "side": side,
            "dome_depth_m": dome_depth,
            "area_m2": float(part["area_m2"]) if finite(part.get("area_m2")) else None,
            "ring": st["profile_ring"],
            "dome_arc_xz": arc_xz,
        })

    # Floors and longitudinal beams.
    floors: list[Row] = []
    for seg_r in segments_res:
        raw_seg = raw_seg_by_id.get(seg_r["id"], {})
        floor = raw_seg.get("floor") if isinstance(raw_seg.get("floor"), Mapping) else {}
        if not (seg_r.get("floor_active") or floor.get("enabled")):
            continue
        x0 = float(seg_r["start_x_m"])
        x1 = float(seg_r["end_x_m"])
        mid_st = _find_station_at_x(stations, 0.5 * (x0 + x1))
        pos = floor.get("position") if isinstance(floor.get("position"), Mapping) else {}
        if finite(pos.get("height_m")):
            z_floor = float(pos["height_m"])
        else:
            z_floor = mid_st["z_center_m"] - 0.16 * mid_st["height_m"]
        half_w = _surface_radius_at_z(mid_st["width_m"], mid_st["height_m"], z_floor - mid_st["z_center_m"])
        wb = floor.get("wingbox") if isinstance(floor.get("wingbox"), Mapping) else {}
        beam_obj = floor.get("beam") if isinstance(floor.get("beam"), Mapping) else {}
        beam_count = int(wb.get("beam_count") or beam_obj.get("count") or 5)
        beam_count = max(1, min(15, beam_count))
        beams: list[Row] = []
        for bi in range(beam_count):
            frac = 0.0 if beam_count == 1 else (bi / (beam_count - 1) - 0.5) * 1.65
            yb = frac * half_w
            beams.append({"index": bi, "y_m": yb, "start": [x0, yb, z_floor], "end": [x1, yb, z_floor]})
        floors.append({
            "id": str(floor.get("id") or f"floor:{seg_r['id']}"),
            "segment_id": seg_r["id"],
            "name": str(floor.get("name") or f"{seg_r.get('name', seg_r['id'])} 气密地板"),
            "x_start_m": x0,
            "x_end_m": x1,
            "start_x_m": x0,
            "end_x_m": x1,
            "z_m": z_floor,
            "half_width_m": half_w,
            "method": str(floor.get("method") or "specified_u"),
            "area_m2": float(floor["area_m2"]) if finite(floor.get("area_m2")) else None,
            "beams": beams,
        })

    # Wing box carry-through with supercritical airfoil XZ contour.
    wing_ref = dict(env_derived.get("wing_box_ref") or {})
    raw_wing = raw_env.get("wing_box_ref") if isinstance(raw_env.get("wing_box_ref"), Mapping) else {}
    wx0 = float(wing_ref.get("start_x_m", p_start_x + (p_end_x - p_start_x) * 0.42))
    wx1 = float(wing_ref.get("end_x_m", p_start_x + (p_end_x - p_start_x) * 0.68))
    if wx1 <= wx0:
        wx1 = wx0 + max(1.0, fallback_diam * 0.9)
    mid_wing_st = _find_station_at_x(stations, 0.5 * (wx0 + wx1))
    chord_m = float(raw_wing.get("root_chord_m") or max(wx1 - wx0, fallback_diam * 0.95))
    wing_z_top = floors[0]["z_m"] - 0.04 if floors else mid_wing_st["z_center_m"] - mid_wing_st["height_m"] * 0.22
    if finite(raw_wing.get("height_m")) and float(raw_wing["height_m"]) > 0.0:
        wing_z_bottom = wing_z_top - float(raw_wing["height_m"])
    else:
        wing_z_bottom = mid_wing_st["z_center_m"] - mid_wing_st["height_m"] * 0.52
        if wing_z_top <= wing_z_bottom + 0.08:
            wing_z_top = wing_z_bottom + max(0.22, mid_wing_st["height_m"] * 0.26)
    wing_z_center = 0.5 * (wing_z_bottom + wing_z_top)
    wing_box: Row = {
        "active": bool(wing_ref.get("active", bool(floors))) and layout_class != "canopy",
        "fwd_frame_id": wing_ref.get("fwd_frame_id"),
        "aft_frame_id": wing_ref.get("aft_frame_id"),
        "x_start_m": wx0,
        "x_end_m": wx1,
        "start_x_m": wx0,
        "end_x_m": wx1,
        "z_bottom_m": wing_z_bottom,
        "z_top_m": wing_z_top,
        "half_width_m": mid_wing_st["width_m"] * 0.52,
        "span_m": float(raw_wing.get("span_m") or max(8.0, (p_end_x - p_start_x) * 1.15)),
        "root_chord_m": chord_m,
        "tip_chord_m": float(raw_wing.get("tip_chord_m") or chord_m * 0.28),
        "sweep_deg": float(raw_wing.get("sweep_deg") or 24.0),
        "airfoil_xz": _supercritical_airfoil_xz(
            wx0 - 0.12 * chord_m, chord_m, wing_z_center,
            thickness_ratio=max(0.08, min(0.16, (wing_z_top - wing_z_bottom) / max(chord_m, 1e-6))),
        ),
    }

    # Underfloor cargo bays.
    cargo_bays: list[Row] = []
    for sh in loft_shells:
        if not sh.get("pressurized") or sh.get("segment_id") is None:
            continue
        if sh.get("underfloor_feature") != "cargo_bay":
            continue
        x0, x1 = float(sh["x_start_m"]), float(sh["x_end_m"])
        st_mid = _find_station_at_x(stations, 0.5 * (x0 + x1))
        z_top = floors[0]["z_m"] - 0.03 if floors else st_mid["z_center_m"] - st_mid["height_m"] * 0.16
        z_bot = st_mid["z_center_m"] - st_mid["height_m"] * 0.45
        if z_top > z_bot + 0.05:
            cargo_bays.append({
                "id": f"cargo:{sh['segment_id']}",
                "segment_id": sh["segment_id"],
                "name": f"{sh['name']} 下舱货舱",
                "x_start_m": x0 + 0.08,
                "x_end_m": x1 - 0.08,
                "start_x_m": x0 + 0.08,
                "end_x_m": x1 - 0.08,
                "z_top_m": z_top,
                "z_bottom_m": z_bot,
                "half_width_m": st_mid["width_m"] * 0.36,
            })

    # Windows distributed along owning segments with outward surface normals.
    windows: list[Row] = []
    window_groups: list[Row] = []
    for seg_r in segments_res:
        raw_seg = raw_seg_by_id.get(seg_r["id"], {})
        x0 = float(seg_r["start_x_m"])
        x1 = float(seg_r["end_x_m"])
        span = max(0.2, x1 - x0)
        for win in raw_seg.get("windows") or []:
            if not isinstance(win, Mapping):
                continue
            count = max(1, int(win.get("count") or 1))
            area = max(0.01, float(win.get("area_m2") or 0.08))
            win_h = max(0.14, min(0.55, sqrt(area * 1.15)))
            win_w = max(0.12, min(0.85, area / win_h))
            normal = win.get("normal") or [0.0, 1.0, 0.0]
            if not (isinstance(normal, (list, tuple)) and len(normal) == 3 and all(finite(v) for v in normal)):
                normal = [0.0, 1.0, 0.0]
            symmetric = bool(win.get("symmetric", True)) and abs(float(normal[1])) > 0.05
            wid = str(win.get("id") or f"win-{len(windows)}")
            wname = str(win.get("name") or wid)
            window_groups.append({
                "id": wid,
                "segment_id": seg_r["id"],
                "count": count,
                "area_m2": area,
                "normal": [float(normal[0]), float(normal[1]), float(normal[2])],
                "symmetric": symmetric,
            })
            if symmetric:
                per_side = max(1, (count + 1) // 2) if count > 1 else 1
                sides = (("right", 1.0), ("left", -1.0))
            else:
                per_side = count
                sides = (("center", 1.0),)
            for side_name, side_sign in sides:
                for idx in range(per_side):
                    frac = 0.5 if per_side == 1 else (0.12 + 0.76 * idx / (per_side - 1))
                    xw = x0 + frac * span
                    st_w = _find_station_at_x(stations, xw)
                    pos, nvec = _section_point_from_normal(xw, st_w, normal, side_sign)
                    windows.append({
                        "id": f"{wid}:{side_name}:{idx}",
                        "window_id": wid,
                        "segment_id": seg_r["id"],
                        "name": wname,
                        "side": side_name,
                        "position": pos,
                        "normal": nvec,
                        "width_m": win_w,
                        "height_m": win_h,
                        "area_m2": area,
                    })

    # Stringers: longitudinal curve paths along each segment's station rings.
    stringers: list[Row] = []
    for seg_r in segments_res:
        raw_seg = raw_seg_by_id.get(seg_r["id"], {})
        s_idx = frame_index_map.get(seg_r.get("start_frame_id"))
        e_idx = frame_index_map.get(seg_r.get("end_frame_id"))
        if s_idx is None or e_idx is None or e_idx <= s_idx:
            continue
        seg_stations = stations[s_idx:e_idx + 1]
        for s_row in raw_seg.get("stringers") or []:
            if not isinstance(s_row, Mapping):
                continue
            count = max(1, int(s_row.get("count") or 1))
            # Display up to 16 crisp longitudinal traces evenly distributed around the ring.
            display_count = min(count, 16)
            ring_indices = [round(i * RING_SAMPLES / display_count) % RING_SAMPLES for i in range(display_count)]
            for r_pos, r_idx in enumerate(ring_indices):
                path = [st["inner_ring"][r_idx] for st in seg_stations]
                stringers.append({
                    "id": f"{s_row.get('id', seg_r['id'])}:{r_pos}",
                    "stringer_id": str(s_row.get("id", f"str-{seg_r['id']}")),
                    "segment_id": seg_r["id"],
                    "name": str(s_row.get("name") or "长桁"),
                    "ring_index": r_idx,
                    "count_total": count,
                    "points": path,
                })

    # Empennage: optional vertical tail + horizontal tail quads.
    vt_cfg = dict(env_derived.get("vertical_tail_ref") or {})
    raw_vt = raw_env.get("vertical_tail_ref") if isinstance(raw_env.get("vertical_tail_ref"), Mapping) else (
        raw_env.get("vertical_tail") if isinstance(raw_env.get("vertical_tail"), Mapping) else {}
    )
    vt_enabled = raw_vt.get("enabled") is not False and vt_cfg.get("enabled") is not False
    vt_explicit_fid = raw_vt.get("frame_id") or raw_vt.get("root_frame_id")
    if finite(raw_vt.get("x_m")):
        vt_x_root = float(raw_vt["x_m"])
    elif vt_explicit_fid and vt_explicit_fid in station_by_id:
        vt_x_root = float(station_by_id[vt_explicit_fid]["x_m"])
    elif tail_enabled:
        vt_x_root = tail_start_x + tail_len * 0.22
    else:
        vt_x_root = float(aft_st["x_m"])
    vt_chord_basis = tail_len if tail_enabled else max(1.0, fallback_diam * 1.1)
    vt_root_chord = _first_finite(
        raw_vt.get("root_chord_m"),
        vt_cfg.get("root_chord_m"),
        default=max(1.0, vt_chord_basis * 0.56),
    )
    vt_taper = _first_finite(raw_vt.get("taper_ratio"), vt_cfg.get("taper_ratio"), default=0.34)
    vt_tip_chord = _first_finite(
        raw_vt.get("tip_chord_m"),
        vt_cfg.get("tip_chord_m"),
        default=vt_root_chord * vt_taper,
    )
    vt_height = _first_finite(
        raw_vt.get("height_m"), raw_vt.get("span_m"),
        vt_cfg.get("height_m"), vt_cfg.get("span_m"),
        default=max(1.1, aft_st["height_m"] * 1.15),
    )
    vt_sweep_deg = _first_finite(raw_vt.get("sweep_deg"), vt_cfg.get("sweep_deg"), default=36.0)
    vt_sweep = vt_height * tan(radians(vt_sweep_deg))
    vt_root_st = _find_station_at_x(stations, min(vt_x_root, aft_st["x_m"]))
    vt_z_root = vt_root_st["z_center_m"] + vt_root_st["height_m"] * 0.42
    vt_z_tip = vt_z_root + vt_height
    vertical_tail: Row | None = None
    vt_quad_3d: list[list[float]] = []
    if vt_enabled:
        vt_quad_xz = [
            [vt_x_root, vt_z_root],
            [vt_x_root + vt_root_chord, vt_z_root + max_rise * 0.45],
            [vt_x_root + vt_sweep + vt_tip_chord, vt_z_tip],
            [vt_x_root + vt_sweep, vt_z_tip],
        ]
        vt_quad_3d = [[x, 0.0, z] for x, z in vt_quad_xz]
        vertical_tail = {
            "id": "empennage:vertical_tail",
            "name": "垂直尾翼",
            "root_x_start_m": vt_x_root,
            "root_x_end_m": vt_x_root + vt_root_chord,
            "tip_x_start_m": vt_x_root + vt_sweep,
            "tip_x_end_m": vt_x_root + vt_sweep + vt_tip_chord,
            "z_root_m": vt_z_root,
            "z_tip_m": vt_z_tip,
            "height_m": vt_height,
            "quad_xz": vt_quad_xz,
            "quad_3d": vt_quad_3d,
        }

    ht_span = float(max(2.0, aft_st["width_m"] * 2.1))
    ht_root_chord = vt_tip_chord * 1.25 if tail_config == "t-tail" else vt_root_chord * 0.62
    ht_tip_chord = ht_root_chord * 0.42
    if tail_config == "t-tail" and vt_enabled:
        ht_z = vt_z_tip - 0.06
        ht_x_root = vt_x_root + vt_sweep - 0.1 * ht_root_chord
    else:
        ht_z = aft_st["z_center_m"] + (max_rise * 0.72 if tail_enabled else aft_st["height_m"] * 0.4)
        ht_x_root = tail_start_x + (tail_len * 0.42 if tail_enabled else 0.0)
    ht_sweep = ht_span * 0.24
    ht_quad_starboard_3d = [
        [ht_x_root, 0.0, ht_z],
        [ht_x_root + ht_root_chord, 0.0, ht_z],
        [ht_x_root + ht_sweep + ht_tip_chord, ht_span * 0.5, ht_z],
        [ht_x_root + ht_sweep, ht_span * 0.5, ht_z],
    ]
    ht_quad_port_3d = [[x, -y, z] for x, y, z in ht_quad_starboard_3d]
    ht_quad_xz = [
        [ht_x_root, ht_z],
        [ht_x_root + ht_root_chord, ht_z],
        [ht_x_root + ht_sweep + ht_tip_chord, ht_z + 0.04],
        [ht_x_root + ht_sweep, ht_z + 0.04],
    ]

    empennage: Row = {
        "tail_config": tail_config,
        "vertical_tail": vertical_tail,
        "horizontal_tail": {
            "id": "empennage:horizontal_tail",
            "name": "水平尾翼",
            "span_m": ht_span,
            "root_chord_m": ht_root_chord,
            "tip_chord_m": ht_tip_chord,
            "z_m": ht_z,
            "quad_xz": ht_quad_xz,
            "quad_starboard_3d": ht_quad_starboard_3d,
            "quad_port_3d": ht_quad_port_3d,
        },
    }

    # Global bounding box across all enabled shells and empennage.
    all_pts: list[Sequence[float]] = []
    for sh in loft_shells:
        for ring in sh["rings"]:
            all_pts.extend(ring)
    if vt_enabled:
        all_pts.extend(vt_quad_3d)
    all_pts.extend(ht_quad_starboard_3d)
    all_pts.extend(ht_quad_port_3d)
    xs = [float(p[0]) for p in all_pts]
    ys = [float(p[1]) for p in all_pts]
    zs = [float(p[2]) for p in all_pts]
    bmin = [min(xs), min(ys), min(zs)]
    bmax = [max(xs), max(ys), max(zs)]
    total_len = bmax[0] - bmin[0]
    max_diam = max((max(st["width_m"], st["height_m"]) for st in stations), default=fallback_diam)

    ir: Row = {
        "schema_version": SCHEMA_VERSION,
        "coordinate_system": {"axes": "+X aft, +Y starboard, +Z up", "handedness": "right", "units": "m"},
        "ring_samples": RING_SAMPLES,
        "bounds": {
            "min": bmin,
            "max": bmax,
            "x_min_m": bmin[0],
            "x_max_m": bmax[0],
            "y_min_m": bmin[1],
            "y_max_m": bmax[1],
            "z_min_m": bmin[2],
            "z_max_m": bmax[2],
            "length_m": total_len,
            "diameter_m": max_diam,
            "fineness": total_len / max(max_diam, 1e-6),
        },
        "envelope_meta": {
            "layout_class": layout_class,
            "tail_config": tail_config,
            "engine_mount": engine_mount,
            "diameter_source": diameter_source,
            "cross_section_default": default_shape,
            "nose_enabled": bool(nose_enabled),
            "tail_enabled": bool(tail_enabled),
            "vertical_tail_enabled": bool(vt_enabled),
            "pressurized_span": {
                "fwd_frame_id": p_fwd_id,
                "aft_frame_id": p_aft_id,
                "start_x_m": p_start_x,
                "end_x_m": p_end_x,
            },
        },
        "stations": stations,
        "loft_shells": loft_shells,
        "components": {
            "bulkheads": bulkheads,
            "floors": floors,
            "wing_box": wing_box,
            "cargo_bays": cargo_bays,
            "windows": windows,
            "stringers": stringers,
            "empennage": empennage,
        },
        "layer_index": [dict(layer) for layer in LAYER_INDEX],
    }
    digest_payload = {
        "schema_version": "airframe-ir-1",
        "ring_samples": RING_SAMPLES,
        "envelope": {
            "layout_class": layout_class,
            "tail_config": tail_config,
            "engine_mount": engine_mount,
            "cross_section_default": default_shape,
            "nose_enabled": bool(nose_enabled),
            "nose_profile": nose_profile if nose_enabled else None,
            "nose_length_m": nose_len if nose_enabled else None,
            "nose_z_offset_m": nose_z_drop if nose_enabled else None,
            "tail_enabled": bool(tail_enabled),
            "tail_upsweep_deg": tail_upsweep_deg if tail_enabled else None,
            "tail_length_m": tail_len if tail_enabled else None,
            "tail_tip_height_ratio": tip_height_ratio if tail_enabled else None,
            "vertical_tail_enabled": bool(vt_enabled),
            "vertical_tail_height_m": vt_height if vt_enabled else None,
            "vertical_tail_root_x_m": vt_x_root if vt_enabled else None,
            "vertical_tail_root_chord_m": vt_root_chord if vt_enabled else None,
            "vertical_tail_tip_chord_m": vt_tip_chord if vt_enabled else None,
            "vertical_tail_sweep_m": vt_sweep if vt_enabled else None,
            "vertical_tail_z_root_m": vt_z_root if vt_enabled else None,
        },
        "stations": [
            {
                "id": st["id"],
                "label": st["label"],
                "order": st["order"],
                "x_m": st["x_m"],
                "z_center_m": st["z_center_m"],
                "width_m": st["width_m"],
                "height_m": st["height_m"],
                "shape": st["shape"],
                "crease_z_m": st.get("crease_z_m"),
                "lower_radius_ratio": st.get("lower_radius_ratio", 0.86),
                "pressurized": st["pressurized"],
                "rib_height_m": st["rib_height_m"],
                "rib_thickness_m": st["rib_thickness_m"],
            }
            for st in stations
        ],
        "segments": [
            {
                "id": seg_r["id"],
                "start_frame_id": seg_r.get("start_frame_id"),
                "end_frame_id": seg_r.get("end_frame_id"),
                "stringer_count": sum(
                    max(1, int(sr.get("count") or 1))
                    for sr in ((raw_seg_by_id.get(seg_r["id"]) or {}).get("stringers") or [])
                    if isinstance(sr, Mapping)
                ),
            }
            for seg_r in segments_res
        ],
        "bulkheads": [
            {
                "id": b["id"],
                "frame_id": b.get("frame_id"),
                "x_m": b["x_m"],
                "shape": b.get("shape", "flat"),
                "dome_depth_m": b.get("dome_depth_m", 0.0),
            }
            for b in bulkheads
        ],
        "floors": [
            {
                "id": fl["id"],
                "segment_id": fl.get("segment_id"),
                "start_x_m": fl["x_start_m"],
                "end_x_m": fl["x_end_m"],
                "z_m": fl["z_m"],
            }
            for fl in floors
        ],
        "wing_box": None if (wing_box is None or not wing_box.get("active")) else {
            "start_x_m": wing_box["x_start_m"],
            "end_x_m": wing_box["x_end_m"],
            "z_top_m": wing_box["z_top_m"],
            "z_bottom_m": wing_box["z_bottom_m"],
        },
        "cargo_bays": [
            {
                "segment_id": cb.get("segment_id"),
                "start_x_m": cb["x_start_m"],
                "end_x_m": cb["x_end_m"],
                "z_top_m": cb["z_top_m"],
                "z_bottom_m": cb["z_bottom_m"],
            }
            for cb in cargo_bays
        ],
        "windows": [
            {
                "id": w["id"],
                "segment_id": w.get("segment_id"),
                "count": int(w.get("count", 1)),
                "area_m2": w.get("area_m2", 0.0),
                "normal": list(w.get("normal") or [0.0, 1.0, 0.0]),
                "symmetric": bool(w.get("symmetric", True)),
            }
            for w in window_groups
        ],
    }
    ir["model_digest"] = _compute_digest(digest_payload)
    return ir
