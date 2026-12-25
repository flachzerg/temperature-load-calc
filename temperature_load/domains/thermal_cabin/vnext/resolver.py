"""Resolve station coordinates, disjoint areas and clearance at every physical fin."""

from __future__ import annotations

from math import fsum, hypot

from ....project_io import InputError
from ....workbench.contracts import Row
from .schema import BEAM_FIELDS, Checks, finite, normalize_vnext_model

AREAS = ("area_gross_m2", "area_glass_m2", "area_opaque_m2", "area_root_m2", "area_net_m2")


def _stations(model: Row, checks: Checks, materials: set[str]) -> list[Row]:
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
        checks.ref(row, "material_id", materials, path, 2)
        frame = {**row, "order": order, "label": row.get("label", row["id"]), "path_prefix": path}
        for key in ("height_m", "thickness_m", "root_width_m"):
            frame[key] = checks.number(row, key, path, 2, positive=True)
        frame["perimeter_factor"] = checks.number(row, "perimeter_factor", path, 2, positive=True)
        if row.get("perimeter_m") is None and row.get("perimeter_mode") == "segment_equivalent":
            frame["perimeter_m"] = None
            checks.issue(path + ".perimeter_m", 2, "缺少实测周长，按舱段不透明面积与轴向长度推算", "warning")
        else:
            frame["perimeter_m"] = checks.number(row, "perimeter_m", path, 2, positive=True)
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


def _glass(rows: list[Row], path: str, checks: Checks, ids: set[str]) -> float:
    """Use only conductive geometry for the aperture deduction."""
    area = 0.
    for i, window in enumerate(rows):
        base = f"{path}[{i}]"
        if window["id"] in ids:
            checks.issue(base + ".id", 5, "窗组标识重复")
        ids.add(window["id"])
        area += (checks.number(window, "count", base, 5, positive=True, integer=True)
                 * checks.number(window, "area_m2", base, 5, positive=True))
        checks.number(window, "u_w_m2_k", base, 5, positive=True)
        checks.number(window, "transmittance", base, 5, high=1)
        checks.flag(window, "symmetric", base, 5)
        if checks.flag(window, "optical_override", base, 5):
            checks.number(window, "optical_count", base, 5, integer=True)
            checks.number(window, "optical_area_m2", base, 5)
        normal = window.get("normal")
        if (not isinstance(normal, (list, tuple)) or len(normal) != 3 or not all(map(finite, normal))
                or abs(hypot(*normal) - 1.) > .005):
            checks.issue(base + ".normal", 5, "法向量须为三维单位向量")
    return area


def _resolve_segments(model: Row, frames: list[Row], zones: set[str], stations: set[str],
                      checks: Checks) -> list[Row]:
    """Partition the wall into net skin and a union of longitudinal and transverse roots."""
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
        active = checks.flag(floor, "enabled", path + ".floor", 4) and model.get("floor_enabled") is True
        if active:
            _floor(floor, path + ".floor", zone, zones, stations, checks)
        glass = _glass(checks.rows(seg.get("windows"), path + ".windows", 5), path + ".windows", checks, window_ids)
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
        net_section = _section(net_skin, path + ".wall.net_skin", 0., checks, rib=False)
        frame_rows, string_rows = [], []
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
            if crosses > count * len(owned) or overlap > total * root_width:
                checks.issue(base + ".crossings", 2, "交叉数超出框桁有效范围")
            string_rows.append(dict(stringer_id=string["id"], name=string.get("name", string["id"]),
                                    root_m2=total * root_width - overlap, length_m=total, overlap_m2=overlap,
                                    **_section(rib, path + ".wall.rib", height, checks, rib=True)))
        roots = fsum(f["root_m2"] for f in frame_rows + string_rows)
        net = opaque - roots
        for value, label in ((opaque, "不透明面积"), (net, "净蒙皮面积")):
            if value < 0:
                checks.issue(path + ".skin_area.value_m2", 2, f"{label}为负值，请核对蒙皮、窗及框桁尺寸")
        bands = checks.rows(wall.get("bands", []), path + ".wall.bands", 3, identity=False)
        for j, band in enumerate(bands):
            base = f"{path}.wall.bands[{j}]"
            checks.number(band, "fraction", base, 3, positive=True)
            if "clearance_m" in band or "clearance_offset_m" in band:
                offset = checks.number(band, "clearance_offset_m", base, 3, low=None) if "clearance_offset_m" in band else 0.
                for section, depths in ((net_skin, [net_section]), (rib, frame_rows + string_rows)):
                    face = checks.number(section, "clearance_m", path + ".wall", 3)
                    depth = checks.number(band, "clearance_m", base, 3) if "clearance_m" in band else face + offset
                    if any(f["rigid_clearance_m"] + depth - face < -1e-12 for f in depths):
                        checks.issue(base + ".clearance_m", 3, "分带净空与刚性结构发生干涉")
        resolved.append(dict(id=seg["id"], name=seg.get("name", seg["id"]), zone_id=zone, coverage=coverage,
                             start_frame_id=start, end_frame_id=end, start_x_m=span[0]["x_m"], end_x_m=span[-1]["x_m"],
                             area_gross_m2=gross, area_glass_m2=glass, area_opaque_m2=opaque, area_root_m2=roots,
                             area_net_m2=net, wall_net_skin=net_section, wall_rib_frames=frame_rows,
                             wall_rib_stringers=string_rows, floor_active=active))
    return resolved


def resolve_vnext_model(model: Row) -> Row:
    """Return a safe editor preview even when an input prohibits formal calculation."""
    checks = Checks()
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
    mode = checks.choice(defaults, "cabin_convection_mode", ("direct", "velocity"), "model.thermal_defaults", 3)
    checks.number(defaults, "cabin_h_w_m2_k" if mode == "direct" else "cabin_velocity_m_s",
                  "model.thermal_defaults", 3, positive=mode == "direct")
    for key in ("skin", "insulation", "liner"):
        checks.number(defaults, key + "_thickness_m", "model.thermal_defaults", 3)
        checks.number(defaults, key + "_conductivity_w_m_k", "model.thermal_defaults", 3, positive=True)
    for key in ("emissivity_hot", "emissivity_cold"):
        checks.number(defaults, key, "model.thermal_defaults", 3, positive=True, high=1)
    policy = checks.obj(model.get("solar_policy"), "model.solar_policy", 5)
    if checks.choice(policy, "mode", ("direct", "side_independent", "max_projection"), "model.solar_policy", 5) == "direct":
        checks.number(policy, "azimuth_deg", "model.solar_policy", 5, low=None)
        checks.number(policy, "elevation_deg", "model.solar_policy", 5, low=-90, high=90)
    frames = _stations(model, checks, {m["id"] for m in materials})
    frame_ids = {f["id"] for f in frames}
    zones = checks.rows(model["zones"], "model.zones", 1)
    zone_ids = {z["id"] for z in zones}
    if not zones:
        checks.issue("model.zones", 1, "请定义温区")
    for i, zone in enumerate(zones):
        if zone.get("default_temp_c") is not None:
            checks.number(zone, "default_temp_c", f"model.zones[{i}]", 6, low=-273.15)
        for key in ("volume_m3", "thermal_mass_j_k", "pressure_pa", "nominal_delta_p_pa"):
            if zone.get(key) is not None:
                checks.number(zone, key, f"model.zones[{i}]", 6, positive=key != "nominal_delta_p_pa")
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
    for i, row in enumerate(checks.rows(model["partitions"], "model.partitions", 1)):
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
        for key in ("metal_thickness_m", "insulation_thickness_m", "perimeter_m"):
            if row.get(key) is not None:
                checks.number(row, key, path, 2)
        for key in ("metal_conductivity_w_m_k", "insulation_conductivity_w_m_k", "adjacent_h_w_m2_k"):
            if row.get(key) is not None:
                checks.number(row, key, path, 2, positive=True)
        if row.get("edge_fin_geometry") is not None:
            checks.choice(row, "edge_fin_geometry", ("strip", "circular", "rectangular"), path, 2)
    for i, row in enumerate(checks.rows(model["internal_loads"], "model.internal_loads", 6, identity=False)):
        path = f"model.internal_loads[{i}]"
        checks.ref(row, "zone_id", zone_ids, path, 6)
        for key in ("people_count", "per_person_w", "equipment_w"):
            checks.number(row, key, path, 6, integer=key == "people_count")
        for key in ("cold_factor", "temperature_slope_w_k"):
            if key in row:
                checks.number(row, key, path, 6)
    segments = _resolve_segments(model, frames, zone_ids, {s["id"] for s in stations}, checks)
    totals = {key: fsum(seg[key] for seg in segments) for key in AREAS}
    length = frames[-1]["x_m"] - frames[0]["x_m"] if frames else 0.
    return dict(valid=not any(d["severity"] == "error" for d in checks.items), diagnostics=checks.items,
                resolved=dict(length_m=length, frames=frames, segments=segments, totals=totals))


def validate_vnext_model(model: Row) -> list[Row]:
    """Return all field-level diagnostics, including warnings that allow calculation."""
    return resolve_vnext_model(model)["diagnostics"]


def resolve_aircraft_project(project: Row) -> Row:
    """Check operating-point fields alongside the aircraft without solving its heat balance."""
    report = resolve_vnext_model(project.get("model"))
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
            for key in ("cold", "ambient_is_skin"):
                if key in row:
                    checks.flag(row, key, base, 6)
            if row.get("domain_id", "thermal_cabin") != "thermal_cabin" or row.get("target_c") is not None:
                checks.issue(base + ".domain_id", 6, "工况与座舱热载荷域不兼容")
            for key in ("ambient_c", "ambient_temperature_c", "skin_c", "skin_temperature_c", "cabin_c",
                        "cabin_temperature_c", "wingbox_c"):
                if row.get(key) is not None:
                    checks.number(row, key, base, 6, low=-273.15)
            for key in ("mach", "solar_irradiance_w_m2", "altitude_m"):
                if row.get(key) is not None:
                    checks.number(row, key, base, 6, low=None if key == "altitude_m" else 0.)
            skin = row.get("skin_c", row.get("skin_temperature_c"))
            if row.get("skin_mode") == "specified" and skin is None:
                checks.issue(base + ".skin_c", 6, "请填写指定蒙皮温度")
            if skin is None or row.get("skin_mode") in ("ambient", "recovery"):
                if row.get("ambient_c", row.get("ambient_temperature_c")) is None:
                    checks.issue(base + ".ambient_c", 6, "请填写环境温度")
                if row.get("mode") == "flight" and row.get("mach") is None and not (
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
