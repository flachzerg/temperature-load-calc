"""Resolve station coordinates, disjoint areas and clearance at every physical fin."""

from __future__ import annotations

from math import fsum, hypot, pi, sqrt
from typing import Any, Mapping

from ....project_io import InputError
from ....workbench.contracts import Row
from ..physics_options import normalize_physics_options
from .schema import (
    BEAM_FIELDS, CROSS_SECTION_SHAPES, ENGINE_MOUNTS, LAYOUT_CLASSES, SEGMENT_ROLES,
    STATION_ROLES, TAIL_CONFIGS, UNDERFLOOR_FEATURES, Checks, finite, normalize_vnext_model,
)

AREAS = ("area_gross_m2", "area_glass_m2", "area_opaque_m2", "area_root_m2", "area_net_m2")
_ENVELOPE_FRAME_REF_KEYS = (
    "frame_id", "fwd_frame_id", "aft_frame_id", "start_frame_id", "end_frame_id",
    "root_frame_id", "tip_frame_id", "attach_frame_id", "spar_fwd_frame_id", "spar_aft_frame_id",
)


def _effective_options(options: Mapping[str, Any] | None) -> tuple[dict[str, bool], dict[str, str]]:
    """Normalize optional workflow physics options with handoff_compat defaults."""
    raw = options if isinstance(options, Mapping) else {}
    profile = str(raw.get("profile") or "handoff_compat")
    if profile not in ("handoff_compat", "ch3_steady_full", "ch3_transient", "custom"):
        profile = "handoff_compat"
    try:
        norm = normalize_physics_options(raw, base_profile=profile)
    except InputError:
        norm = normalize_physics_options(None, base_profile="handoff_compat")
    return norm["switches"], norm["methods"]


def _empty_section() -> Row:
    """Return a zeroed section closure when wall physics are disabled."""
    return dict(clearance_m=0., rigid_clearance_m=0., fin_height_m=0.,
                effective_insulation_m=0., compression_m=0.,
                auto_gap_m=0., outer_gap_m=0., inner_gap_m=0., conflict=False, unclosed=False)


def _ramanujan_ellipse_perimeter(width_m: float, height_m: float) -> float:
    """Estimate ellipse perimeter from full width and height using Ramanujan's approximation."""
    a, b = width_m * 0.5, height_m * 0.5
    if a + b <= 0.0:
        return 0.0
    h = ((a - b) / (a + b)) ** 2
    return pi * (a + b) * (1.0 + 3.0 * h / (10.0 + sqrt(4.0 - 3.0 * h)))


def _stations(model: Row, checks: Checks, materials: set[str], *, wall_enabled: bool = True) -> list[Row]:
    """Accumulate ordered station coordinates, distinguishing surveyed and interpolated spans."""
    rows = checks.rows(model["frame_stations"], "model.frame_stations", 1)
    if len(rows) < 2:
        checks.issue("model.frame_stations", 1, "至少需要两道隔框")
    x = checks.number(model, "reference_datum_m", "model", 1, low=None)
    frames = []
    orders = set()
    for i, row in enumerate(rows):
        path = f"model.frame_stations[{i}]"
        order = checks.number(row, "order", path, 1, integer=True)
        if order in orders:
            checks.issue(path + ".order", 1, "框顺序重复")
        orders.add(order)
        if not isinstance(row.get("label"), str) or not row["label"].strip():
            checks.issue(path + ".label", 1, "请填写框号")
        frame = {**row, "order": order, "label": row.get("label", row["id"]), "path_prefix": path}
        if wall_enabled:
            checks.ref(row, "material_id", materials, path, 2)
            for key in ("height_m", "thickness_m", "root_width_m"):
                frame[key] = checks.number(row, key, path, 2, positive=True)
            frame["perimeter_factor"] = checks.number(row, "perimeter_factor", path, 2, positive=True)
            if row.get("perimeter_m") is None and row.get("perimeter_mode") == "segment_equivalent":
                frame["perimeter_m"] = None
                checks.issue(path + ".perimeter_m", 2, "缺少实测周长，按舱段蒙皮面积与轴向长度推算", "warning")
            else:
                frame["perimeter_m"] = checks.number(row, "perimeter_m", path, 2, positive=True)
        else:
            for key in ("height_m", "thickness_m", "root_width_m"):
                val = row.get(key)
                frame[key] = float(val) if finite(val) and val > 0 else 0.0
            pf = row.get("perimeter_factor")
            frame["perimeter_factor"] = float(pf) if finite(pf) and pf > 0 else 1.0
            pm = row.get("perimeter_m")
            frame["perimeter_m"] = float(pm) if finite(pm) and pm > 0 else None
        sec_w = row.get("section_width_m")
        sec_h = row.get("section_height_m")
        if sec_w is not None:
            frame["section_width_m"] = checks.number(row, "section_width_m", path, 2, positive=True)
        if sec_h is not None:
            frame["section_height_m"] = checks.number(row, "section_height_m", path, 2, positive=True)
        if row.get("z_center_m") is not None:
            frame["z_center_m"] = checks.number(row, "z_center_m", path, 2, low=None)
        if row.get("station_role") is not None:
            checks.choice(row, "station_role", STATION_ROLES, path, 1)
        if (sec_w is not None and sec_h is not None and finite(sec_w) and finite(sec_h)
                and sec_w > 0 and sec_h > 0 and finite(frame["perimeter_m"]) and frame["perimeter_m"] > 0):
            p_approx = _ramanujan_ellipse_perimeter(float(sec_w), float(sec_h))
            rel_dev = abs(p_approx - frame["perimeter_m"]) / frame["perimeter_m"]
            if rel_dev > 0.25:
                checks.issue(
                    path + ".perimeter_m", 2,
                    f"截面宽高对应的椭圆周长约 {p_approx:.3f} m，与给定周长 {frame['perimeter_m']:.3f} m 偏差 {rel_dev * 100:.1f}%",
                    "warning",
                )
        frames.append(frame)
    frames.sort(key=lambda f: f["order"])
    for i, frame in enumerate(frames):
        path = frame.pop("path_prefix")
        frame["x_m"] = x
        if i == len(frames) - 1 and frame.get("spacing_to_next_m") is None:
            frame["spacing_to_next_m"] = 0.
        if frame.get("spacing_to_next_m") is None and frame.get("spacing_source") == "segment_length":
            frame["spacing_to_next_m"] = checks.number(frame, "interpolated_spacing_m", path, 1, positive=True)
            checks.issue(path + ".spacing_to_next_m", 1, "缺少逐框间距，站位按已知舱段长度等分", "warning")
        frame["spacing_to_next_m"] = checks.number(frame, "spacing_to_next_m", path, 1, positive=i < len(frames) - 1)
        x += frame["spacing_to_next_m"]
    return frames


def _section(section: Row, path: str, height: float, checks: Checks, *, rib: bool) -> Row:
    """Close clear space between the skin and liner faces, excluding equivalent resistances."""
    clearance = checks.number(section, "clearance_m", path, 3)
    if rib:
        checks.choice(section, "fin_height_source", ("geometry",), path, 3)
    for key in ("skin", "insulation", "liner"):
        layer = checks.obj(section.get(key), path + "." + key, 3)
        thickness = checks.number(layer, "thickness_m", path + "." + key, 3)
        checks.number(layer, "conductivity_w_m_k", path + "." + key, 3, positive=True)
        if key == "insulation":
            nominal = thickness
    gaps = {"outer_gap": 0., "inner_gap": 0.}
    auto = []
    for key in (("inner_gap",) if rib else tuple(gaps)):
        base = path + "." + key
        gap = checks.obj(section.get(key), base, 3)
        if not checks.flag(gap, "enabled", base, 3):
            continue
        mode = checks.choice(gap, "thickness_mode", ("fixed", "residual", "equivalent_r"), base, 3)
        if mode == "equivalent_r":
            checks.number(gap, "equivalent_r_m2_k_w", base, 3, positive=True)
            continue
        for field in ("emissivity_hot", "emissivity_cold"):
            checks.number(gap, field, base, 3, high=1, positive=True)
        if mode == "fixed":
            gaps[key] = checks.number(gap, "thickness_m", base, 3, positive=True)
        elif mode == "residual":
            auto.append(key)
    if len(auto) > 1:
        checks.issue(path + ".inner_gap.thickness_mode", 3, "同一剖面只能设置一个自动余量气隙")
    available = clearance - height - fsum(gaps.values())
    conflict = available < 0.
    if conflict:
        checks.issue(path + ".clearance_m", 3, f"刚性干涉，净空不足 {-available * 1000:.6g} mm")
    effective = min(nominal, max(0., available))
    remainder = available - effective
    unclosed = not auto and remainder > 1e-12
    if unclosed:
        checks.issue(path + ".clearance_m", 3, f"结构未闭合，剩余 {remainder * 1000:.6g} mm", "warning")
    if len(auto) == 1 and remainder > 1e-12:
        gaps[auto[0]] = remainder
    return dict(clearance_m=clearance, rigid_clearance_m=available, fin_height_m=height,
                effective_insulation_m=effective, compression_m=nominal - effective,
                auto_gap_m=gaps[auto[0]] if len(auto) == 1 else 0., outer_gap_m=gaps["outer_gap"],
                inner_gap_m=gaps["inner_gap"], conflict=conflict, unclosed=unclosed)


def _floor(floor: Row, path: str, zone: str, zones: set[str], stations: set[str], checks: Checks) -> None:
    """Validate the active branch only, keeping perimeter and transmittance disjoint."""
    checks.number(floor, "area_m2", path, 4, positive=True)
    position = checks.obj(floor.get("position"), path + ".position", 4)
    mode = checks.choice(position, "mode", ("height", "stringer"), path + ".position", 4)
    if mode == "stringer":
        checks.ref(position, "stringer_id", stations, path + ".position", 4)
    elif position.get("height_m") is not None:
        checks.number(position, "height_m", path + ".position", 4, low=None)
    else:
        checks.issue(path + ".position.height_m", 4, "地板高度待补", "warning")
    adj = checks.obj(floor.get("adjacent"), path + ".adjacent", 4)
    kind = checks.choice(adj, "kind", ("zone", "external"), path + ".adjacent", 4)
    if kind == "zone":
        checks.ref(adj, "zone_id", zones - {zone}, path + ".adjacent", 4)
        checks.choice(adj, "temp_mode", ("adjacent",), path + ".adjacent", 4)
    else:
        mode = checks.choice(adj, "temp_mode", ("ambient", "wingbox", "fixed"), path + ".adjacent", 4)
        if mode == "fixed":
            checks.number(adj, "fixed_temp_c", path + ".adjacent", 4, low=-273.15)
    method = checks.choice(floor, "method", ("specified_u", "layered_beam", "handoff_wingbox"), path, 4)
    if method == "specified_u":
        checks.number(floor, "specified_u_w_m2_k", path, 4, positive=True)
    if method == "layered_beam":
        beam = checks.obj(floor.get("beam"), path + ".beam", 4)
        for field in ("count", *BEAM_FIELDS):
            checks.number(beam, field, path + ".beam", 4, positive=True, integer=field == "count")
        for name in ("ceiling", "insulation", "deck", "felt"):
            layer = checks.obj(floor.get(name), path + "." + name, 4)
            if checks.flag(layer, "enabled", path + "." + name, 4):
                for field in ("thickness_m", "conductivity_w_m_k"):
                    checks.number(layer, field, path + "." + name, 4, positive=True)
    if method == "handoff_wingbox":
        for key in ("insulation", "deck", "ceiling"):
            layer = checks.obj(floor.get(key), path + "." + key, 4)
            for field in ("thickness_m", "conductivity_w_m_k"):
                checks.number(layer, field, path + "." + key, 4, positive=True)
        wing = checks.obj(floor.get("wingbox"), path + ".wingbox", 4)
        for key in ("length_m", "beam_height_m", "beam_thickness_m", "beam_spacing_m", "beam_count",
                    "cavity_count", "outside_h_w_m2_k", "effective_emissivity"):
            checks.number(wing, key, path + ".wingbox", 4, positive=True, integer=key.endswith("count"),
                          high=1 if key == "effective_emissivity" else None)


def _glass(rows: list[Row], path: str, checks: Checks, ids: set[str], *,
           glazing_enabled: bool = True, solar_enabled: bool = True) -> float:
    """Use only conductive geometry for the aperture deduction and gate thermal/optical checks by active switches."""
    area = 0.
    for i, window in enumerate(rows):
        base = f"{path}[{i}]"
        if window["id"] in ids:
            checks.issue(base + ".id", 5, "窗组标识重复")
        ids.add(window["id"])
        w_count = checks.number(window, "count", base, 5, positive=True, integer=True)
        w_area = checks.number(window, "area_m2", base, 5, positive=True)
        area += w_count * w_area
        if glazing_enabled:
            checks.number(window, "u_w_m2_k", base, 5, positive=True)
        if solar_enabled:
            trans = checks.number(window, "transmittance", base, 5, high=1)
            checks.flag(window, "symmetric", base, 5)
            opt_override = checks.flag(window, "optical_override", base, 5)
            if opt_override:
                opt_count = checks.number(window, "optical_count", base, 5, integer=True)
                opt_area = checks.number(window, "optical_area_m2", base, 5)
                eff_opt_area = opt_count * opt_area
            else:
                eff_opt_area = w_count * w_area
            if trans > 0. and eff_opt_area > 0.:
                normal = window.get("normal")
                if (not isinstance(normal, (list, tuple)) or len(normal) != 3 or not all(map(finite, normal))
                        or abs(hypot(*normal) - 1.) > .005):
                    checks.issue(base + ".normal", 5, "法向量须为三维单位向量")
    return area


def _resolve_segments(model: Row, frames: list[Row], zones: set[str], stations: set[str],
                      checks: Checks, *, switches: Mapping[str, bool]) -> list[Row]:
    """Partition the wall into net skin and a union of longitudinal and transverse roots."""
    wall_enabled = switches.get("wall", True)
    floor_switch = switches.get("floor", True)
    glazing_enabled = switches.get("glazing_conduction", True)
    solar_enabled = switches.get("solar_radiation", True)
    rows = checks.rows(model["segments"], "model.segments", 1)
    if not rows:
        checks.issue("model.segments", 1, "请定义舱段")
    indices = {frame["id"]: i for i, frame in enumerate(frames)}
    window_ids: set[str] = set()
    resolved = []
    endpoints = {s["bounds"]["end_frame_id"] for s in rows if isinstance(s.get("bounds"), dict)
                 and isinstance(s["bounds"].get("end_frame_id"), str)}
    for i, seg in enumerate(rows):
        path = f"model.segments[{i}]"
        zone = checks.ref(seg, "zone_id", zones, path, 1)
        bounds = checks.obj(seg.get("bounds"), path + ".bounds", 1)
        start, end = [checks.ref(bounds, k, set(indices), path + ".bounds", 1)
                      for k in ("start_frame_id", "end_frame_id")]
        coverage = checks.choice(bounds, "coverage", ("full", "left", "right", "sector"), path + ".bounds", 1)
        fraction = {"full": 1., "left": .5, "right": .5}.get(coverage)
        if fraction is None:
            fraction = checks.number(bounds, "sector_fraction", path + ".bounds", 1, positive=True, high=1)
        floor = checks.obj(seg.get("floor"), path + ".floor", 4)
        floor_flag = checks.flag(floor, "enabled", path + ".floor", 4) if (floor_switch and model.get("floor_enabled") is True) else bool(floor.get("enabled"))
        active = floor_switch and model.get("floor_enabled") is True and floor_flag
        if active:
            _floor(floor, path + ".floor", zone, zones, stations, checks)
        glass = _glass(checks.rows(seg.get("windows"), path + ".windows", 5), path + ".windows", checks, window_ids,
                       glazing_enabled=glazing_enabled, solar_enabled=solar_enabled)
        if not start or not end or indices[end] <= indices[start]:
            checks.issue(path + ".bounds.end_frame_id", 1, "终止框必须位于起始框之后")
            continue
        span = frames[indices[start]:indices[end] + 1]
        length = span[-1]["x_m"] - span[0]["x_m"]
        owned = span[1:] if start in endpoints else span
        skin = checks.obj(seg.get("skin_area"), path + ".skin_area", 2)
        basis = checks.choice(skin, "basis", ("gross_given", "opaque_given", "geometry"), path + ".skin_area", 2)
        if basis == "geometry":
            if any(f["perimeter_m"] is None for f in span):
                checks.issue(path + ".skin_area.basis", 2, "按几何推导面积需要逐框周长")
            gross = fraction * fsum(((a["perimeter_m"] or 0.) + (b["perimeter_m"] or 0.)) * .5 * a["spacing_to_next_m"]
                                    for a, b in zip(span, span[1:]))
            opaque = gross - glass
        else:
            value = checks.number(skin, "value_m2", path + ".skin_area", 2, positive=True)
            opaque, gross = (value, value + glass) if basis == "opaque_given" else (value - glass, value)
        wall = checks.obj(seg.get("wall"), path + ".wall", 3)
        rib = checks.obj(wall.get("rib"), path + ".wall.rib", 3)
        net_skin = checks.obj(wall.get("net_skin"), path + ".wall.net_skin", 3)
        frame_rows, string_rows = [], []
        if wall_enabled:
            net_section = _section(net_skin, path + ".wall.net_skin", 0., checks, rib=False)
            for f in owned:
                arc = f["perimeter_m"] * fraction if f["perimeter_m"] is not None else (opaque / length if length else 0.)
                fin_length = arc * f["perimeter_factor"]
                if seg.get("glass_span_reduction") and gross:
                    fin_length *= opaque / gross
                frame_rows.append(dict(frame_id=f["id"], label=f["label"], length_m=fin_length,
                                       root_m2=arc * f["root_width_m"],
                                       **_section(rib, path + ".wall.rib", f["height_m"], checks, rib=True)))
            width = fsum(f["root_width_m"] for f in owned) / len(owned)
            for j, string in enumerate(checks.rows(seg.get("stringers"), path + ".stringers", 2)):
                base = f"{path}.stringers[{j}]"
                count = checks.number(string, "count", base, 2, integer=True, positive=True)
                for field in ("thickness_m", "conductivity_w_m_k"):
                    checks.number(string, field, base, 2, positive=True)
                height = checks.number(string, "height_m", base, 2, positive=True)
                total = (checks.number(string, "total_length_m", base, 2, positive=True)
                         if string.get("total_length_m") is not None else length * count)
                crosses = (checks.number(string, "crossings", base, 2, integer=True)
                           if string.get("crossings") is not None else count * len(owned))
                root_width = checks.number(string, "root_width_m", base, 2, positive=True)
                overlap = crosses * width * root_width
                if crosses > count * len(owned):
                    checks.issue(
                        base + ".crossings",
                        2,
                        f"交叉数 {int(crosses)} 超过上限 {int(count * len(owned))}（{int(count)} 根 × {len(owned)} 框），可在长桁表点「按框距重算」",
                    )
                elif overlap > total * root_width:
                    checks.issue(
                        base + ".crossings",
                        2,
                        f"交叉数 {int(crosses)} 导致重叠面积超过长桁有效总长，请调小交叉数或重算有效总长",
                    )
                string_rows.append(dict(stringer_id=string["id"], name=string.get("name", string["id"]),
                                        root_m2=total * root_width - overlap, length_m=total, overlap_m2=overlap,
                                        **_section(rib, path + ".wall.rib", height, checks, rib=True)))
            roots = fsum(f["root_m2"] for f in frame_rows + string_rows)
            net = opaque - roots
            for value, label in ((opaque, "蒙皮面积"), (net, "净蒙皮面积")):
                if value < 0:
                    checks.issue(path + ".skin_area.value_m2", 2, f"{label}为负值，请核对蒙皮、窗及框桁尺寸")
            bands = checks.rows(wall.get("bands", []), path + ".wall.bands", 3, identity=False)
            for j, band in enumerate(bands):
                base = f"{path}.wall.bands[{j}]"
                checks.number(band, "fraction", base, 3, positive=True)
                has_clr = band.get("clearance_m") is not None
                has_off = band.get("clearance_offset_m") is not None
                if has_clr or has_off:
                    offset = checks.number(band, "clearance_offset_m", base, 3, low=None) if has_off else 0.
                    for section, depths in ((net_skin, [net_section]), (rib, frame_rows + string_rows)):
                        face = checks.number(section, "clearance_m", path + ".wall", 3)
                        depth = checks.number(band, "clearance_m", base, 3) if has_clr else face + offset
                        if any(f["rigid_clearance_m"] + depth - face < -1e-12 for f in depths):
                            checks.issue(base + ".clearance_m", 3, "分带净空与刚性结构发生干涉")
        else:
            net_section = _empty_section()
            roots = 0.0
            net = opaque
            if opaque < 0:
                checks.issue(path + ".skin_area.value_m2", 2, "蒙皮面积为负值，请核对蒙皮与窗尺寸")
        if seg.get("role") is not None:
            checks.choice(seg, "role", SEGMENT_ROLES, path, 1)
        if seg.get("underfloor_feature") is not None:
            checks.choice(seg, "underfloor_feature", UNDERFLOOR_FEATURES, path, 1)
        cs_override = seg.get("cross_section_override")
        if cs_override is not None:
            cs_path = path + ".cross_section_override"
            cs_obj = checks.obj(cs_override, cs_path, 1)
            if cs_obj.get("shape") is not None:
                checks.choice(cs_obj, "shape", CROSS_SECTION_SHAPES, cs_path, 1)
            for key in ("width_m", "height_m"):
                if cs_obj.get(key) is not None:
                    checks.number(cs_obj, key, cs_path, 1, positive=True)
            for key in ("z_center_m", "crease_z_m"):
                if cs_obj.get(key) is not None:
                    checks.number(cs_obj, key, cs_path, 1, low=None)
            if cs_obj.get("lower_radius_ratio") is not None:
                checks.number(cs_obj, "lower_radius_ratio", cs_path, 1, positive=True, high=2.0)
        resolved_seg = dict(id=seg["id"], name=seg.get("name", seg["id"]), zone_id=zone, coverage=coverage,
                            start_frame_id=start, end_frame_id=end, start_x_m=span[0]["x_m"], end_x_m=span[-1]["x_m"],
                            area_gross_m2=gross, area_glass_m2=glass, area_opaque_m2=opaque, area_root_m2=roots,
                            area_net_m2=net, wall_net_skin=net_section, wall_rib_frames=frame_rows,
                            wall_rib_stringers=string_rows, floor_active=active)
        for opt_key in ("role", "underfloor_feature", "cross_section_override"):
            if opt_key in seg:
                resolved_seg[opt_key] = seg[opt_key]
        resolved.append(resolved_seg)
    return resolved


def _validate_envelope_section(obj: Any, path: str, frame_ids: set[str], checks: Checks) -> Row:
    """Validate optional sub-object inside model.airframe_envelope."""
    section = checks.obj(obj, path, 1)
    if section.get("enabled") is not None:
        if not checks.flag(section, "enabled", path, 1):
            return section
    for key in _ENVELOPE_FRAME_REF_KEYS:
        if section.get(key) is not None:
            checks.ref(section, key, frame_ids, path, 1)
    for key in ("length_m", "width_m", "height_m", "span_m", "root_chord_m", "tip_chord_m", "tip_radius_m"):
        if section.get(key) is not None:
            checks.number(section, key, path, 1, positive=True)
    for key in ("z_offset_m", "tip_offset_z_m", "sweep_deg", "dihedral_deg", "upsweep_deg"):
        if section.get(key) is not None:
            low = 0.0 if key == "upsweep_deg" else None
            high = 45.0 if key == "upsweep_deg" else None
            checks.number(section, key, path, 1, low=low, high=high)
    if section.get("taper_ratio") is not None:
        checks.number(section, "taper_ratio", path, 1, positive=True, high=1.0)
    return section


def _resolve_envelope(model: Row, frames: list[Row], segments: list[Row], length_m: float,
                      checks: Checks) -> Row:
    """Validate optional airframe_envelope and derive read-only geometric defaults."""
    frame_ids = {f["id"] for f in frames}
    frame_by_id = {f["id"]: f for f in frames}
    raw_env = model.get("airframe_envelope")
    env: Row = {}
    if raw_env is not None:
        env = checks.obj(raw_env, "model.airframe_envelope", 1)
        if env.get("layout_class") is not None:
            checks.choice(env, "layout_class", LAYOUT_CLASSES, "model.airframe_envelope", 1)
        if env.get("tail_config") is not None:
            checks.choice(env, "tail_config", TAIL_CONFIGS, "model.airframe_envelope", 1)
        if env.get("engine_mount") is not None:
            checks.choice(env, "engine_mount", ENGINE_MOUNTS, "model.airframe_envelope", 1)
        if env.get("cross_section_default") is not None:
            checks.choice(env, "cross_section_default", CROSS_SECTION_SHAPES, "model.airframe_envelope", 1)
        for sub_key in ("nose_section", "tail_section", "wing_box_ref", "vertical_tail_ref", "pressurized_span"):
            if env.get(sub_key) is not None:
                _validate_envelope_section(env[sub_key], f"model.airframe_envelope.{sub_key}", frame_ids, checks)

    # Derive effective equivalent diameters from explicit section width/height or perimeter.
    diameters = []
    for f in frames:
        w, h = f.get("section_width_m"), f.get("section_height_m")
        if finite(w) and finite(h) and w > 0 and h > 0:
            diameters.append((float(w) + float(h)) * 0.5)
        elif finite(f.get("perimeter_m")) and f["perimeter_m"] > 0:
            diameters.append(float(f["perimeter_m"]) / pi)
    max_diam = max(diameters) if diameters else 2.0
    fineness_ratio = length_m / max(max_diam, 1e-6) if length_m > 0 else 0.0
    has_floor = model.get("floor_enabled") is True and any(s.get("floor_active") for s in segments)

    layout = env.get("layout_class")
    if not layout or layout == "auto":
        if max_diam < 1.9 or (len(segments) <= 2 and not has_floor and length_m < 6.0):
            layout = "canopy"
        elif max_diam < 3.0 or length_m < 18.0:
            layout = "jet"
        else:
            layout = "airliner"
    tail_config = env.get("tail_config")
    if not tail_config or tail_config == "auto":
        tail_config = "t-tail" if layout == "jet" else "conventional"
    engine_mount = env.get("engine_mount")
    if not engine_mount or engine_mount == "auto":
        engine_mount = {"jet": "aft-fuselage", "airliner": "underwing"}.get(layout, "none")
    cross_section = env.get("cross_section_default") or "circle"

    x_start = frames[0]["x_m"] if frames else 0.0
    x_end = frames[-1]["x_m"] if frames else x_start + length_m
    fwd_id = frames[0]["id"] if frames else None
    aft_id = frames[-1]["id"] if frames else None
    raw_press = env.get("pressurized_span") if isinstance(env.get("pressurized_span"), dict) else {}
    p_fwd = raw_press.get("fwd_frame_id") or raw_press.get("start_frame_id") or fwd_id
    p_aft = raw_press.get("aft_frame_id") or raw_press.get("end_frame_id") or aft_id
    p_start_x = frame_by_id[p_fwd]["x_m"] if p_fwd in frame_by_id else x_start
    p_end_x = frame_by_id[p_aft]["x_m"] if p_aft in frame_by_id else x_end

    raw_nose = env.get("nose_section") if isinstance(env.get("nose_section"), dict) else {}
    nose_len = float(raw_nose["length_m"]) if finite(raw_nose.get("length_m")) and raw_nose["length_m"] > 0 else max(0.6, min(max_diam * 0.9, max(length_m * 0.25, 0.6)))
    nose_derived = {**raw_nose, "length_m": nose_len, "start_x_m": p_start_x - nose_len, "end_x_m": p_start_x}

    raw_tail = env.get("tail_section") if isinstance(env.get("tail_section"), dict) else {}
    tail_len = float(raw_tail["length_m"]) if finite(raw_tail.get("length_m")) and raw_tail["length_m"] > 0 else max(0.8, min(max_diam * 1.6, max(length_m * 0.4, 0.8)))
    tail_derived = {**raw_tail, "length_m": tail_len, "start_x_m": p_end_x, "end_x_m": p_end_x + tail_len}

    raw_wing = env.get("wing_box_ref") if isinstance(env.get("wing_box_ref"), dict) else {}
    wing_seg = next((s for s in segments if s.get("underfloor_feature") == "wingbox_carrythrough"), None)
    floor_segs = [s for s in segments if s.get("floor_active")]
    inferred_multi_floor = False
    if wing_seg is None and len(floor_segs) == 1:
        wing_seg = floor_segs[0]
    elif wing_seg is None and len(floor_segs) > 1:
        inferred_multi_floor = True
    w_fwd = raw_wing.get("fwd_frame_id") or raw_wing.get("start_frame_id") or (wing_seg["start_frame_id"] if wing_seg else None)
    w_aft = raw_wing.get("aft_frame_id") or raw_wing.get("end_frame_id") or (wing_seg["end_frame_id"] if wing_seg else None)
    if w_fwd in frame_by_id:
        wing_start_x = frame_by_id[w_fwd]["x_m"]
    elif wing_seg is not None:
        wing_start_x = wing_seg["start_x_m"]
    elif inferred_multi_floor:
        p_span = max(0.0, p_end_x - p_start_x)
        wing_chord = min(p_span * 0.24, max(1.6, max_diam * 1.15))
        wing_start_x = p_start_x + p_span * 0.46 - wing_chord * 0.5
    else:
        wing_start_x = x_start + length_m * 0.4
    if w_aft in frame_by_id:
        wing_end_x = frame_by_id[w_aft]["x_m"]
    elif wing_seg is not None:
        wing_end_x = wing_seg["end_x_m"]
    elif inferred_multi_floor:
        p_span = max(0.0, p_end_x - p_start_x)
        wing_chord = min(p_span * 0.24, max(1.6, max_diam * 1.15))
        wing_end_x = p_start_x + p_span * 0.46 + wing_chord * 0.5
    else:
        wing_end_x = x_start + length_m * 0.6
    wing_derived = {
        "fwd_frame_id": w_fwd,
        "aft_frame_id": w_aft,
        "start_x_m": wing_start_x,
        "end_x_m": wing_end_x,
        "active": bool(wing_seg is not None or inferred_multi_floor or raw_wing),
        **{k: v for k, v in raw_wing.items() if k not in ("fwd_frame_id", "aft_frame_id", "start_frame_id", "end_frame_id")},
    }

    raw_vtail = env.get("vertical_tail_ref") if isinstance(env.get("vertical_tail_ref"), dict) else {}
    vt_explicit_fid = raw_vtail.get("frame_id") or raw_vtail.get("root_frame_id")
    vt_fid = vt_explicit_fid or p_aft
    vt_x_m = frame_by_id[vt_explicit_fid]["x_m"] if (vt_explicit_fid and vt_explicit_fid in frame_by_id) else p_end_x
    vtail_derived = {
        "frame_id": vt_fid,
        "x_m": vt_x_m,
        **{k: v for k, v in raw_vtail.items() if k not in ("frame_id", "x_m")},
    }
    if finite(raw_vtail.get("x_m")):
        vtail_derived["x_m"] = float(raw_vtail["x_m"])

    return dict(
        layout_class=layout,
        tail_config=tail_config,
        engine_mount=engine_mount,
        cross_section_default=cross_section,
        max_diameter_m=max_diam,
        fineness_ratio=fineness_ratio,
        has_floor=has_floor,
        pressurized_span=dict(fwd_frame_id=p_fwd, aft_frame_id=p_aft, start_x_m=p_start_x, end_x_m=p_end_x),
        nose_section=nose_derived,
        tail_section=tail_derived,
        wing_box_ref=wing_derived,
        vertical_tail_ref=vtail_derived,
    )


def resolve_vnext_model(model: Row, *, options: Mapping[str, Any] | None = None) -> Row:
    """Return a safe editor preview even when an input prohibits formal calculation."""
    checks = Checks()
    switches, methods = _effective_options(options)
    wall_enabled = switches.get("wall", True)
    solar_enabled = switches.get("solar_radiation", True)
    partitions_enabled = switches.get("partitions", True)
    personnel_enabled = switches.get("personnel", True)
    equipment_enabled = switches.get("equipment", True)
    needs_interior_h = (
        wall_enabled or switches.get("floor", True) or partitions_enabled or switches.get("internal_radiation", False)
    )
    try:
        model = normalize_vnext_model(model)
    except InputError as error:
        checks.issue("model.model_version", 1, str(error))
        return dict(valid=False, diagnostics=checks.items, resolved={})
    for key in ("id", "name"):
        if not isinstance(model.get(key), str) or not model[key].strip():
            checks.issue("model." + key, 1, "请填写机型标识和名称")
    checks.number(model, "revision", "model", 1, integer=True, positive=True)
    checks.flag(model, "floor_enabled", "model", 4)
    materials = checks.rows(model.get("materials"), "model.materials", 3)
    for i, item in enumerate(materials):
        checks.number(item, "conductivity_w_m_k", f"model.materials[{i}]", 3, positive=True)
        for key in ("density_kg_m3", "specific_heat_j_kg_k", "thermal_diffusivity_m2_s"):
            if item.get(key) is not None:
                checks.number(item, key, f"model.materials[{i}]", 3, positive=True)
        for key in ("emissivity_ir", "solar_absorptivity"):
            if item.get(key) is not None:
                checks.number(item, key, f"model.materials[{i}]", 3, low=0, high=1)
    defaults = checks.obj(model.get("thermal_defaults"), "model.thermal_defaults", 3)
    if needs_interior_h:
        mode = checks.choice(defaults, "cabin_convection_mode", ("direct", "velocity"), "model.thermal_defaults", 3)
        checks.number(defaults, "cabin_h_w_m2_k" if mode == "direct" else "cabin_velocity_m_s",
                      "model.thermal_defaults", 3, positive=mode == "direct")
    if wall_enabled:
        for key in ("skin", "insulation", "liner"):
            checks.number(defaults, key + "_thickness_m", "model.thermal_defaults", 3)
            checks.number(defaults, key + "_conductivity_w_m_k", "model.thermal_defaults", 3, positive=True)
        for key in ("emissivity_hot", "emissivity_cold"):
            checks.number(defaults, key, "model.thermal_defaults", 3, positive=True, high=1)
    raw_segments = model.get("segments") if isinstance(model.get("segments"), list) else []
    has_solar_window = any(
        isinstance(seg, Mapping) and isinstance(seg.get("windows"), list)
        and any(
            isinstance(w, Mapping) and finite(w.get("transmittance")) and float(w["transmittance"]) > 0.0
            for w in seg["windows"]
        )
        for seg in raw_segments
    )
    if solar_enabled and has_solar_window:
        policy = checks.obj(model.get("solar_policy"), "model.solar_policy", 5)
        if checks.choice(policy, "mode", ("direct", "side_independent", "max_projection"), "model.solar_policy", 5) == "direct":
            checks.number(policy, "azimuth_deg", "model.solar_policy", 5, low=None)
            checks.number(policy, "elevation_deg", "model.solar_policy", 5, low=-90, high=90)
    frames = _stations(model, checks, {m["id"] for m in materials}, wall_enabled=wall_enabled)
    frame_ids = {f["id"] for f in frames}
    zones = checks.rows(model["zones"], "model.zones", 1)
    zone_ids = {z["id"] for z in zones}
    if not zones:
        checks.issue("model.zones", 1, "请定义温区")
    for i, zone in enumerate(zones):
        if zone.get("default_temp_c") is not None:
            checks.number(zone, "default_temp_c", f"model.zones[{i}]", 6, low=-273.15)
        for key in ("volume_m3", "pressure_pa", "thermal_mass_j_k", "equipment_thermal_mass_j_k", "nominal_delta_p_pa"):
            if zone.get(key) is not None:
                checks.number(zone, key, f"model.zones[{i}]", 6, positive=key in ("volume_m3", "pressure_pa"))
        if zone.get("air_exchange_mode") is not None:
            checks.choice(zone, "air_exchange_mode", ("fresh_only", "recirculating"), f"model.zones[{i}]", 6)
        if zone.get("target_rh") is not None:
            checks.number(zone, "target_rh", f"model.zones[{i}]", 6, low=0, high=1)
    stations = checks.rows(model["stringer_stations"], "model.stringer_stations", 1)
    frame_order = {f["id"]: i for i, f in enumerate(frames)}
    for i, row in enumerate(stations):
        path = f"model.stringer_stations[{i}]"
        checks.choice(row, "side", ("left", "right", "full"), path, 1)
        checks.number(row, "order", path, 1, integer=True)
        start = checks.ref(row, "start_frame_id", frame_ids, path, 1)
        end = checks.ref(row, "end_frame_id", frame_ids, path, 1)
        if start and end and frame_order[start] >= frame_order[end]:
            checks.issue(path + ".end_frame_id", 1, "终止框必须位于起始框之后")
        if row.get("spacing_to_next_m") is None:
            checks.issue(path + ".spacing_to_next_m", 1, "桁间距待补", "warning")
        else:
            checks.number(row, "spacing_to_next_m", path, 1)
    partition_rows = checks.rows(model["partitions"], "model.partitions", 1)
    if partitions_enabled:
        edge_fin_partition = methods.get("partition") == "textbook_edge_fin_3_43"
        for i, row in enumerate(partition_rows):
            path = f"model.partitions[{i}]"
            checks.ref(row, "frame_id", frame_ids, path, 1)
            checks.choice(row, "side", ("full", "left", "right"), path, 1)
            if not row.get("left_zone_id") and not row.get("right_zone_id"):
                checks.issue(path + ".left_zone_id", 1, "隔板至少连接一个温区")
            for field in ("left_zone_id", "right_zone_id"):
                if row.get(field):
                    checks.ref(row, field, zone_ids, path, 1)
            if row.get("left_zone_id") == row.get("right_zone_id"):
                checks.issue(path + ".right_zone_id", 1, "隔板两侧须为不同温区")
            checks.number(row, "area_m2", path, 2, positive=True)
            for key, k in (("thickness_m", "conductivity_w_m_k"), ("insulation_m", "insulation_k")):
                if checks.number(row, key, path, 2):
                    checks.number(row, k, path, 2, positive=True)
            if edge_fin_partition:
                for key in ("metal_thickness_m", "insulation_thickness_m", "perimeter_m"):
                    if row.get(key) is not None:
                        checks.number(row, key, path, 2)
                for key in ("metal_conductivity_w_m_k", "insulation_conductivity_w_m_k", "adjacent_h_w_m2_k"):
                    if row.get(key) is not None:
                        checks.number(row, key, path, 2, positive=True)
                if row.get("edge_fin_geometry") is not None:
                    checks.choice(row, "edge_fin_geometry", ("strip", "circular", "rectangular"), path, 2)
    internal_rows = checks.rows(model["internal_loads"], "model.internal_loads", 6, identity=False)
    if personnel_enabled or equipment_enabled:
        for i, row in enumerate(internal_rows):
            path = f"model.internal_loads[{i}]"
            checks.ref(row, "zone_id", zone_ids, path, 6)
            has_alt = any(row.get(k) is not None for k in ("rated_power_w", "activity_level", "sensible_w_per_person"))
            if personnel_enabled:
                for key in ("people_count", "per_person_w"):
                    if not has_alt or row.get(key) is not None:
                        checks.number(row, key, path, 6, integer=key == "people_count")
                if row.get("cold_factor") is not None:
                    checks.number(row, "cold_factor", path, 6)
            if equipment_enabled:
                if not has_alt or row.get("equipment_w") is not None:
                    checks.number(row, "equipment_w", path, 6)
                if row.get("temperature_slope_w_k") is not None:
                    checks.number(row, "temperature_slope_w_k", path, 6)
    segments = _resolve_segments(model, frames, zone_ids, {s["id"] for s in stations}, checks, switches=switches)
    totals = {key: fsum(seg[key] for seg in segments) for key in AREAS}
    length = frames[-1]["x_m"] - frames[0]["x_m"] if frames else 0.
    envelope_derived = _resolve_envelope(model, frames, segments, length, checks)
    return dict(valid=not any(d["severity"] == "error" for d in checks.items), diagnostics=checks.items,
                resolved=dict(length_m=length, frames=frames, segments=segments, totals=totals,
                              envelope_derived=envelope_derived))


def validate_vnext_model(model: Row, *, options: Mapping[str, Any] | None = None) -> list[Row]:
    """Return all field-level diagnostics, including warnings that allow calculation."""
    return resolve_vnext_model(model, options=options)["diagnostics"]


def resolve_aircraft_project(project: Row, *, options: Mapping[str, Any] | None = None) -> Row:
    """Check operating-point fields alongside the aircraft without solving its heat balance."""
    raw_opts = options
    if raw_opts is None and isinstance(project.get("workflow"), Mapping):
        raw_opts = project["workflow"].get("options")
    switches, _ = _effective_options(raw_opts)
    report = resolve_vnext_model(project.get("model"), options=raw_opts)
    if not report["valid"]:
        return report
    checks = Checks()
    zones = {z["id"]: z.get("default_temp_c") for z in project["model"]["zones"]}
    groups = checks.rows(project.get("scenario_sets"), "scenario_sets", 6)
    if not groups:
        checks.issue("scenario_sets", 6, "请添加工况包")
    for i, group in enumerate(groups):
        path = f"scenario_sets[{i}].scenarios"
        rows = checks.rows(group.get("scenarios"), path, 6)
        if not rows:
            checks.issue(path, 6, "请补充计算工况")
        for j, row in enumerate(rows):
            base = f"{path}[{j}]"
            if "mode" in row:
                checks.choice(row, "mode", ("ground", "flight"), base, 6)
            if "skin_mode" in row:
                checks.choice(row, "skin_mode", ("specified", "ambient", "recovery"), base, 6)
            if "ambient_mode" in row:
                checks.choice(row, "ambient_mode", ("specified", "isa_offset"), base, 6)
            if "speed_mode" in row:
                checks.choice(row, "speed_mode", ("mach", "tas_ms", "tas_kmh", "tas_kt"), base, 6)
            if "recovery_factor_mode" in row:
                checks.choice(row, "recovery_factor_mode", ("handoff_table", "handoff_poly", "fixed", "cold"), base, 6)
            for key in ("cold", "ambient_is_skin"):
                if key in row:
                    checks.flag(row, key, base, 6)
            if row.get("domain_id", "thermal_cabin") != "thermal_cabin" or row.get("target_c") is not None:
                checks.issue(base + ".domain_id", 6, "工况与座舱热载荷域不兼容")
            for key in ("ambient_c", "ambient_temperature_c", "skin_c", "skin_temperature_c", "cabin_c",
                        "cabin_temperature_c", "wingbox_c"):
                if row.get(key) is not None:
                    checks.number(row, key, base, 6, low=-273.15)
            for key in ("mach", "solar_irradiance_w_m2", "altitude_m", "isa_delta_c", "speed_value", "recovery_factor"):
                if key == "solar_irradiance_w_m2" and not switches.get("solar_radiation", True):
                    continue
                if key == "recovery_factor" and row.get("recovery_factor_mode") not in (None, "fixed"):
                    continue
                if row.get(key) is not None:
                    low = None if key in ("altitude_m", "isa_delta_c") else 0.
                    high = 2.0 if key == "recovery_factor" else None
                    checks.number(row, key, base, 6, low=low, high=high)
            skin = row.get("skin_c", row.get("skin_temperature_c"))
            ambient_isa = row.get("ambient_mode") == "isa_offset"
            has_speed = row.get("speed_mode") is not None and row.get("speed_value") is not None
            if row.get("skin_mode") == "specified" and skin is None:
                checks.issue(base + ".skin_c", 6, "请填写指定蒙皮温度")
            if skin is None or row.get("skin_mode") in ("ambient", "recovery"):
                if not ambient_isa and row.get("ambient_c", row.get("ambient_temperature_c")) is None:
                    checks.issue(base + ".ambient_c", 6, "请填写环境温度")
                if row.get("mode") == "flight" and row.get("mach") is None and not has_speed and not (
                        row.get("ambient_is_skin") or row.get("skin_mode") == "ambient"):
                    checks.issue(base + ".mach", 6, "请填写飞行马赫数")
            overrides = checks.obj(row.get("zone_temperatures", {}), base + ".zone_temperatures", 6)
            for key in overrides:
                if key not in zones:
                    checks.issue(base + ".zone_temperatures." + key, 6, "温区不存在")
                elif overrides[key] is not None:
                    checks.number(overrides, key, base + ".zone_temperatures", 6, low=-273.15)
            for zone, default in zones.items():
                if all(value is None for value in (overrides.get(zone), row.get(zone + "_temperature_c"),
                                                   row.get("cabin_c"), row.get("cabin_temperature_c"), default)):
                    checks.issue(base + ".cabin_c", 6, f"温区 {zone} 缺少舱温")
    report["diagnostics"].extend(checks.items)
    report["valid"] = not any(d["severity"] == "error" for d in report["diagnostics"])
    return report
