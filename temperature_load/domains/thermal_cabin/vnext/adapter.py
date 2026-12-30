"""Convert historical cabin projects and compile the editable aircraft into a typed run."""

from __future__ import annotations

from copy import deepcopy
from dataclasses import asdict, dataclass, field, fields
from math import fsum, isfinite
from uuid import uuid4

from ....handoff import BAND_SPEC
from ....project_io import DEMO_PATH, InputError
from ....workbench.contracts import Row
from ....workflow_io import load_catalog_project
from ....workflow_parameters import resolve_effective_parameters
from ..compatibility import HANDOFF as HANDOFF_PROFILE, legacy_project
from ..entities import BulkheadEntity, FloorEntity, FrameEntity, MaterialSpec, ParametricCabinModel, SegmentEntity, WindowEntity, ZoneEntity
from ..geometry import resolve_model_geometry
from ..presets import (
    airliner_78_preset, airliner_78_scenario_sets,
    bizjet_4zone_preset, bizjet_4zone_scenario_sets,
    supersonic_demo_preset, supersonic_demo_scenario_sets,
    widebody_280_preset, widebody_280_scenario_sets,
)
from .resolver import resolve_vnext_model
from .schema import BEAM_FIELDS, THERMAL_DEFAULTS, VERSION, normalize_vnext_model, standard_materials

HANDOFF = "handoff-cabin-20261220"
AIRLINER = "preset:airliner-78"
PARAMETRIC_BASELINES = {
    AIRLINER: (airliner_78_preset, airliner_78_scenario_sets, "78 座客机"),
    "preset:bizjet-4zone": (bizjet_4zone_preset, bizjet_4zone_scenario_sets, "四温区远程公务机"),
    "preset:supersonic-demo": (supersonic_demo_preset, supersonic_demo_scenario_sets, "超声速单座验证机"),
    "preset:widebody-280": (widebody_280_preset, widebody_280_scenario_sets, "280 座远程宽体客机"),
}


@dataclass(frozen=True)
class CompiledAircraft(ParametricCabinModel):
    """Carry the original SI inputs and their checked projection without metadata overrides."""

    aircraft: Row = field(default_factory=dict)
    resolution: Row = field(default_factory=dict)


def blank_aircraft_project(name: str | None = None) -> Row:
    """Start an editable v3 draft with no fabricated geometry or operating points."""
    from ..pack import _parametric_default_graph

    if name is not None and (not isinstance(name, str) or not name.strip()):
        raise InputError("请填写机型名称")
    model = dict(model_version=VERSION, id="aircraft-" + uuid4().hex, name=name or "新机型", revision=1,
                 reference_datum_m=0., floor_enabled=False, materials=standard_materials(),
                 thermal_defaults=THERMAL_DEFAULTS.copy(), solar_policy=dict(mode="max_projection", azimuth_deg=0., elevation_deg=0.),
                 frame_stations=[], stringer_stations=[], segments=[], partitions=[], internal_loads=[],
                 zones=[dict(id="z-1", name="客舱", default_temp_c=24., group="cabin")])
    return dict(schema_version=3, domain_id="thermal_cabin", physics_profile="parametric_cabin_v1",
                workflow=_parametric_default_graph(), model=model,
                scenario_sets=[dict(id="custom", name="自定义工况", scenarios=[])])


def _layer(d: float, k: float, enabled: bool = True) -> Row:
    """Create an independently editable floor layer."""
    return dict(enabled=enabled, thickness_m=d, conductivity_w_m_k=k)


def _floor_template() -> Row:
    """Initialize inactive inputs explicitly, with no inferred beam dimensions."""
    return dict(enabled=False, area_m2=None, position=dict(mode="height", height_m=None, stringer_id=None),
                adjacent=dict(kind="external", label="货舱", zone_id=None, temp_mode="ambient", fixed_temp_c=None),
                method="specified_u", specified_u_w_m2_k=None, ceiling=_layer(0., 120.8, False),
                insulation=_layer(0., .038, False), deck=_layer(0., 120.8, False), felt=_layer(0., .043, False),
                beam=dict.fromkeys(("count", *BEAM_FIELDS)))


def _wall(defaults: Row, clearance: float) -> Row:
    """Build independent skin and fin sections with cavity-facing clearances."""
    section = {key: dict(thickness_m=defaults[key + "_thickness_m"], conductivity_w_m_k=defaults[key + "_conductivity_w_m_k"])
               for key in ("skin", "insulation", "liner")}
    gap = dict(enabled=True, thickness_mode="residual", thickness_m=0., equivalent_r_m2_k_w=None,
               emissivity_hot=defaults["emissivity_hot"], emissivity_cold=defaults["emissivity_cold"])
    section.update(clearance_m=clearance, inner_gap=gap)
    return dict(rib={**deepcopy(section), "fin_height_source": "geometry"},
                net_skin={**section, "outer_gap": {**gap, "enabled": False, "thickness_mode": "fixed"}}, bands=[])


def _segment(uid: str, name: str, zone: str, start: str, end: str, area: float | None, wall: Row) -> Row:
    """Create a single owner for all segment geometry and thermal inputs."""
    return dict(id=uid, name=name, zone_id=zone, bounds=dict(start_frame_id=start, end_frame_id=end,
                coverage="full", sector_fraction=1.), skin_area=dict(basis="opaque_given", value_m2=area),
                wall=wall, floor=_floor_template(), windows=[], stringers=[])


def _from_handoff(source: Row, model: Row) -> None:
    """Use the complete effective handoff tables, including sparse overrides and independent optics."""
    p = resolve_effective_parameters(source, source["workflow"])
    w, c, f = p.wall, p.convection, p.floor
    model.update(floor_enabled=any(s.has_floor for s in p.segments), zones=[
        dict(id="cockpit", name="驾驶舱", default_temp_c=24., group="cockpit"),
        dict(id="cabin", name="客舱", default_temp_c=24., group="cabin")])
    defaults = model["thermal_defaults"]
    defaults.update(skin_thickness_m=w.skin_thickness_m, skin_conductivity_w_m_k=w.skin_lambda,
                    insulation_thickness_m=w.nominal_thickness_m, insulation_conductivity_w_m_k=w.conductivity_w_m_k,
                    liner_thickness_m=w.liner_thickness_m, liner_conductivity_w_m_k=w.liner_lambda,
                    cabin_convection_mode=c.inside_convection_mode, cabin_h_w_m2_k=c.inside_convection_w_m2_k,
                    cabin_velocity_m_s=c.inside_air_speed_m_s, emissivity_hot=c.wall_hot_emissivity,
                    emissivity_cold=c.wall_cold_emissivity)
    model["materials"][0]["conductivity_w_m_k"] = w.skin_lambda
    strategy = dict(p.strategies).get("solar.effective_area")
    model["solar_policy"].update(mode={"direct_projection": "direct", "side_independent": "side_independent"}.get(
        strategy, "max_projection"), azimuth_deg=p.azimuth_deg, elevation_deg=p.elevation_deg)
    # The public 1207 dimension drawings cover frames 11–26. Earlier stations have only a known total.
    pitches = (310, 310, 425, 425, 699, 530, 530, 530, 530, 381, 530, 530, 530, 530, 330, 0)
    for i, frame in enumerate(p.frames):
        n = frame.number
        row = dict(id=f"frame-{n}", label=str(n), order=i, height_m=frame.height_m,
                   thickness_m=frame.thickness_m, perimeter_m=frame.perimeter_m, root_width_m=p.frame_root_width_m,
                   material_id="aluminium", perimeter_factor=.5 if n in p.frame_half_perimeter_ids else 1.,
                   spacing_to_next_m=pitches[n - 11] / 1000 if n >= 11 else None)
        if n < 11:
            row.update(spacing_source="segment_length", interpolated_spacing_m=p.segments[0].length_m / 7)
        model["frame_stations"].append(row)
    for s, begin in zip(p.segments, (4, 11, 16, 23), strict=True):
        bands = BAND_SPEC[s.aggregate]
        wall = _wall(defaults, bands[0][3])
        wall["bands"] = [dict(id=key, name=label, fraction=share, clearance_offset_m=depth - bands[0][3])
                         for key, label, share, depth in bands]
        wall["net_skin"]["outer_gap"].update(enabled=w.skin_gap_thickness_m > 0, thickness_mode="equivalent_r",
                                                equivalent_r_m2_k_w=w.skin_gap_resistance, thickness_m=w.skin_gap_thickness_m)
        seg = _segment(s.id, s.name, s.aggregate, f"frame-{begin}", f"frame-{s.frame_ids[-1]}", s.area_m2, wall)
        seg["glass_span_reduction"] = s.aggregate == "cockpit"
        if s.stringer_count:
            seg["stringers"].append(dict(id="stringer-" + s.id, name="典型长桁", count=s.stringer_count,
                height_m=p.stringer.height_m, thickness_m=p.stringer.thickness_m, root_width_m=p.stringer_root_width_m,
                conductivity_w_m_k=p.stringer.conductivity, total_length_m=s.stringer_length_m, crossings=s.crossings))
        if s.has_floor:
            floor = seg["floor"]
            floor.update(enabled=True, method="handoff_wingbox", area_m2=f.width_m * f.length_m,
                         deck=_layer(f.plate_thickness_m, f.plate_lambda), ceiling=_layer(w.skin_thickness_m, w.skin_lambda),
                         insulation=_layer(w.nominal_thickness_m, w.conductivity_w_m_k),
                         wingbox={**{key: getattr(f, key) for key in ("length_m", "beam_count", "beam_height_m",
                              "beam_thickness_m", "beam_spacing_m", "cavity_count", "outside_h_w_m2_k")},
                              "effective_emissivity": c.wingbox_effective_emissivity})
            floor["adjacent"].update(temp_mode="wingbox", label="翼盒")
        model["segments"].append(seg)
    for i, (win, optical) in enumerate(zip(p.glazing_conduction, p.glazing_optical, strict=True)):
        cabin = win.id == "cabin"
        owner = model["segments"][1 if cabin else 0]
        owner["windows"].append(dict(**asdict(win), name=("主风挡", "通风窗", "观察窗", "客舱舷窗")[i],
            transmittance=optical.transmittance, normal=[optical.nx, optical.ny, optical.nz], symmetric=True,
            optical_override=cabin or (win.count, win.area_m2) != (optical.count, optical.area_m2),
            optical_count=optical.count * (2 if cabin else 1), optical_area_m2=optical.area_m2))
    for n, part, zone in ((4, p.b4, "cockpit"), (26, p.b26, "cabin")):
        model["partitions"].append(dict(id=f"B{n}", name=f"{n} 框端隔板", frame_id=f"frame-{n}", side="full",
            left_zone_id=zone, right_zone_id=None, area_m2=part.area_m2, thickness_m=part.plate_thickness_m,
            conductivity_w_m_k=part.plate_lambda, insulation_m=w.nominal_thickness_m, insulation_k=w.conductivity_w_m_k))
    for role in p.personnel.roles(24., False):
        model["internal_loads"].append(dict(zone_id=role["zone"], people_count=role["count"], per_person_w=role["unit_w"],
            equipment_w=0., cold_factor=p.personnel.cold_factor, temperature_slope_w_k=4.7 if role["role"] == "resting" else 9.4))
    for zone in ("cockpit", "cabin"):
        power = getattr(p.equipment, zone + "_w")
        if power:
            model["internal_loads"].append(dict(zone_id=zone, people_count=0, per_person_w=0., equipment_w=power))


def _import_stack(section: Row, stack: Row) -> None:
    """Convert a legacy stack measured across all layers into a clear face-to-face spacing."""
    layers = [row for row in stack["layers"] if row.get("enabled", True)]
    for key in ("skin", "insulation", "liner"):
        section[key]["thickness_m"] = 0.
    section["inner_gap"]["enabled"] = False
    before_insulation = True
    for row in layers:
        key = row["id"]
        if row["kind"] == "solid":
            if row.get("thickness_mode") == "compressible":
                key = "insulation"
                before_insulation = False
            if key in ("skin", "insulation", "liner"):
                section[key] = dict(thickness_m=row["thickness_m"], conductivity_w_m_k=row["conductivity_w_m_k"])
        elif row["kind"] in ("air_gap", "equivalent_resistance") and key != "film":
            gap = section["outer_gap" if before_insulation and "outer_gap" in section else "inner_gap"]
            gap.update(enabled=True, thickness_m=row.get("thickness_m", 0.),
                       thickness_mode="equivalent_r" if row["kind"] == "equivalent_resistance" else row["thickness_mode"],
                       equivalent_r_m2_k_w=row.get("resistance_m2_k_w"))
    section["clearance_m"] = stack.get("net_clearance_m", 0.) - sum(section[k]["thickness_m"] for k in ("skin", "liner"))


def _from_parametric(source: Row, model: Row) -> None:
    """Move legacy references into their owning segments and retain independent thermal inputs."""
    old = resolve_model_geometry(ParametricCabinModel.from_dict(source))
    meta = old.metadata
    defaults = model["thermal_defaults"]
    defaults["cabin_h_w_m2_k"] = meta.get("inside_h_w_m2_k", defaults["cabin_h_w_m2_k"])
    model.update(floor_enabled=old.project_floor_enabled, reference_datum_m=old.frames[0].x_m if old.frames else 0.,
                 zones=[dict(id=z.id, name=z.name, group=z.id, default_temp_c=z.cabin_temperature_c) for z in old.zones])
    materials = {row["id"]: row for row in model["materials"]}
    for material in old.materials:
        materials[material.id] = dict(id=material.id, name=material.name, conductivity_w_m_k=material.conductivity_w_m_k,
                                      kind=materials.get(material.id, {}).get("kind", "solid"))
    model["materials"] = list(materials.values())
    x = {frame.id: frame.x_m for frame in old.frames}
    for f in old.frames:
        frame = dict(id=f.id, label=f.label, order=f.order, spacing_to_next_m=f.spacing_to_next_m,
                     height_m=f.height_m, thickness_m=f.thickness_m, perimeter_m=f.perimeter_m or None,
                     material_id="aluminium", perimeter_factor=1., root_width_m=f.thickness_m,
                     root_width_source="legacy_web_thickness")
        if not f.perimeter_m:
            frame["perimeter_mode"] = "segment_equivalent"
        model["frame_stations"].append(frame)
    stacks = {s["id"]: s for s in old.layer_stacks}
    profiles = {p.id: p for p in old.stringer_profiles}
    for s in old.segments:
        wall = _wall(defaults, max((f.height_m for f in old.frames), default=0.) + defaults["insulation_thickness_m"])
        for key, uid in (("net_skin", s.layer_stack_id), ("rib", meta.get("rib_stacks", {}).get(s.id))):
            if uid in stacks:
                _import_stack(wall[key], stacks[uid])
        seg = _segment(s.id, s.name, s.zone_id, s.start_frame_id, s.end_frame_id, s.area_m2, wall)
        seg["bounds"]["coverage"] = meta.get("segment_sides", {}).get(s.id, "full")
        if s.area_mode == "gross":
            seg["skin_area"]["basis"] = "geometry" if s.area_m2 is None else "gross_given"
        for run in old.stringer_runs:
            length = min(x[run.end_frame_id], x[s.end_frame_id]) - max(x[run.start_frame_id], x[s.start_frame_id])
            if length <= 0 or not run.count:
                continue
            profile = profiles[run.profile_id]
            width = fsum(run.per_string_overrides) / run.count if run.per_string_overrides else profile.thickness_m
            if run.area_m2 is not None and run.source in ("measured", "override"):
                width = run.area_m2 / ((x[run.end_frame_id] - x[run.start_frame_id]) * run.count)
            seg["stringers"].append(dict(id=run.id, name=run.name, height_m=profile.height_m,
                thickness_m=profile.thickness_m, root_width_m=width, count=run.count,
                root_width_source=run.source if run.per_string_overrides or run.area_m2 is not None else "legacy_web_thickness",
                conductivity_w_m_k=profile.conductivity_w_m_k, total_length_m=length * run.count, crossings=None))
        for win in old.windows:
            if win.segment_id == s.id:
                seg["windows"].append(dict(id=win.id, name=win.name, count=win.count, area_m2=win.area_m2,
                    u_w_m2_k=meta.get("window_u_w_m2_k", 3.), transmittance=win.transmittance,
                    normal=list(win.normal), symmetric=False, optical_override=win.optical_count is not None or win.optical_area_m2 is not None,
                    optical_count=win.effective_optical_count, optical_area_m2=win.effective_optical_area_m2))
        for f in old.floors:
            if f.segment_id != s.id:
                continue
            floor = seg["floor"]
            if "id" in floor:
                raise InputError(f"舱段 {s.id} 含多块地板，请先拆分舱段")
            floor.update(id=f.id, name=f.name, enabled=s.floor_enabled and f.floor_active, area_m2=f.area_m2,
                         insulation=_layer(f.insulation_m, f.insulation_conductivity_w_m_k, f.insulation_m > 0),
                         felt=_layer(f.carpet_thickness_m, f.carpet_conductivity_w_m_k, f.carpet_enabled))
            if f.model == "specified_u_v1":
                floor["specified_u_w_m2_k"] = f.beam_u if f.beam_u is not None else f.u
                floor["adjacent"]["temp_mode"] = "ambient"
            else:
                values = (f.beam_u if f.model == "double_cavity_fin_v1" and f.beam_u is not None else f.u,
                          f.beam_length_m if f.beam_length_m is not None else f.L,
                          f.beam_conductivity_w_m_k if f.beam_conductivity_w_m_k is not None else f.lambda_,
                          *(getattr(f, f"a{i}_m2") if getattr(f, f"a{i}_m2") is not None else getattr(f, f"A{i}")
                            for i in range(1, 5)))
                if all(v is not None and v > 0 for v in values):
                    floor["method"] = "layered_beam"
                    floor["beam"] = dict(count=1, **dict(zip(BEAM_FIELDS, values, strict=True)))
                else:
                    # Beamless layered_floor_v1 (e.g. supersonic single-seat carpet floor or cargo deck)
                    # preserves its 1D equivalent U-value without fabricating invalid beam geometry.
                    from ..floor import solve_floor

                    ref_floor = solve_floor(f, 0.0, 21.0, inside_h_w_m2_k=float(defaults["cabin_h_w_m2_k"]))
                    floor["method"] = "specified_u"
                    floor["specified_u_w_m2_k"] = round(max(1e-4, float(ref_floor.effective_u_w_m2_k)), 6)
                    floor["adjacent"]["temp_mode"] = "ambient"
        model["segments"].append(seg)
    for b in old.bulkheads:
        model["partitions"].append({**asdict(b), "side": meta.get("bulkhead_sides", {}).get(b.id, "full"),
                                    "insulation_k": b.conductivity_w_m_k})
    for spec in meta.get("internal_loads_w", {}).values():
        if not isinstance(spec, dict):
            spec = dict(zone_id=old.zones[0].id, heat_w=spec)
        if spec.get("people_count"):
            model["internal_loads"].append(dict(
                zone_id=spec["zone_id"],
                people_count=spec["people_count"],
                per_person_w=spec.get("per_person_w", spec.get("heat_w", 0.) / max(spec["people_count"], 1)),
                equipment_w=0.,
            ))
        else:
            model["internal_loads"].append(dict(
                zone_id=spec["zone_id"],
                people_count=0,
                per_person_w=0.,
                equipment_w=spec.get("equipment_w", spec.get("heat_w", 0.)),
            ))


def project_to_vnext(source_project: Row, name: str | None = None) -> Row:
    """Derive an independent draft while leaving source identity, graph and scenario rows intact."""
    if not isinstance(source_project, dict) or source_project.get("domain_id", "thermal_cabin") != "thermal_cabin":
        raise InputError("请选择座舱热载荷工程")
    version = source_project.get("schema_version")
    source = source_project.get("aircraft" if version == 2 else "model")
    if not isinstance(source, dict) or version not in (2, 3):
        raise InputError("请选择第二版或第三版飞机工程")
    project = blank_aircraft_project(name if name is not None else source.get("name"))
    model = project["model"]
    if source.get("model_version") == VERSION:
        project["model"] = {**normalize_vnext_model(source), "id": model["id"], "name": model["name"], "revision": 1}
    elif version == 2 or source_project.get("physics_profile") == HANDOFF_PROFILE:
        _from_handoff(legacy_project(source_project, source_project["workflow"]), model)
    else:
        _from_parametric(source, model)
    if source_project.get("scenario_sets"):
        project["scenario_sets"] = deepcopy(source_project["scenario_sets"])
        if version == 3 and source.get("metadata", {}).get("solar_irradiance_w_m2") is not None:
            for group in project["scenario_sets"]:
                for scenario in group["scenarios"]:
                    scenario.setdefault("solar_irradiance_w_m2", source["metadata"]["solar_irradiance_w_m2"])
    return project


def derive_from_baseline(baseline_id: str | None = None, name: str | None = None,
                         source_project: Row | None = None) -> Row:
    """Load real source tables without passing through the simplified handoff migration."""
    if source_project is not None:
        return project_to_vnext(source_project, name)
    if baseline_id in (None, HANDOFF):
        source = load_catalog_project(DEMO_PATH.with_name("handoff_cabin_20261220.json"))
        return project_to_vnext(source, name if name is not None else "座舱结构基准机")
    if baseline_id in PARAMETRIC_BASELINES:
        build_model, build_scenarios, default_name = PARAMETRIC_BASELINES[baseline_id]
        source = dict(schema_version=3, model=build_model().to_dict(), scenario_sets=build_scenarios())
        return project_to_vnext(source, name if name is not None else default_name)
    raise InputError(f"未知机型基线 {baseline_id!r}")


def _stack(uid: str, section: Row, resolved: Row, rib: bool = False) -> Row:
    """Project the actual closed layer sequence into the legacy CAD stack shape."""
    layers = []
    for key, name in (("skin", "蒙皮"), ("outer_gap", "外气隙"), ("insulation", "隔热层"),
                      ("inner_gap", "内气隙"), ("liner", "内饰板")):
        if key not in section or not section[key].get("enabled", True):
            continue
        layer = {**dict(id=key, name=name, kind="solid", thickness_mode="fixed", enabled=True), **section[key]}
        if key.endswith("_gap"):
            equivalent = layer["thickness_mode"] == "equivalent_r"
            layer.update(kind="equivalent_resistance" if equivalent else "air_gap", thickness_mode="fixed",
                         thickness_m=resolved[key + "_m"], resistance_m2_k_w=layer.pop("equivalent_r_m2_k_w", None))
        if key == "insulation":
            layer["thickness_m"] = resolved["effective_insulation_m"]
        layers.append(layer)
        if key == "skin" and rib:
            layers.append(dict(id="fin", name="肋片", kind="fin", thickness_mode="fixed", thickness_m=resolved["fin_height_m"]))
    return dict(id=uid, name="肋片区" if rib else "净蒙皮区", layers=layers,
                net_clearance_m=section["clearance_m"], enabled=True, category="wall")


def compile_vnext_to_parametric(model: Row, *, report: Row | None = None) -> CompiledAircraft:
    """Reject invalid geometry before constructing the typed workbench projection."""
    model = normalize_vnext_model(model.get("model", model))
    report = report if report is not None else resolve_vnext_model(model)
    if not report["valid"]:
        raise InputError("；".join(d["path"] + " " + d["message"] for d in report["diagnostics"] if d["severity"] == "error"))
    resolution = report["resolved"]
    frames = tuple(FrameEntity(**{f.name: row[f.name] for f in fields(FrameEntity)}) for row in resolution["frames"])
    zones = tuple(ZoneEntity(z["id"], z.get("name", z["id"]), cabin_temperature_c=z.get("default_temp_c"), order=i,
                             group=z.get("group"))
                  for i, z in enumerate(model["zones"]))
    segments, windows, floors, bulkheads, stacks = [], [], [], [], []
    for s, geo in zip(model["segments"], resolution["segments"], strict=True):
        sid, wall = s["id"], s["wall"]
        stack_id = sid + ":net_skin"
        stacks.append(_stack(stack_id, wall["net_skin"], geo["wall_net_skin"]))
        for fin in geo["wall_rib_frames"] + geo["wall_rib_stringers"]:
            stacks.append(_stack(sid + ":rib:" + fin.get("frame_id", fin.get("stringer_id")), wall["rib"], fin, True))
        wall = s.get("wall", {})
        segment_metadata = {key: wall[key] for key in ("edge_fin_geometry", "outer_surface", "ventilation") if key in wall}
        if "internal_radiations" in s:
            segment_metadata["internal_radiations"] = s["internal_radiations"]
        segments.append(SegmentEntity(sid, geo["name"], geo["start_frame_id"], geo["end_frame_id"], s["zone_id"],
                                      "opaque_given", geo["area_opaque_m2"], layer_stack_id=stack_id,
                                      floor_enabled=s["floor"]["enabled"], metadata=segment_metadata))
        for w in s["windows"]:
            raw_norm = w.get("normal")
            safe_norm = (
                tuple(float(v) for v in raw_norm)
                if isinstance(raw_norm, (list, tuple)) and len(raw_norm) == 3 and all(
                    isinstance(v, (int, float)) and type(v) is not bool and isfinite(v) for v in raw_norm
                )
                else (1.0, 0.0, 0.0)
            )
            windows.append(WindowEntity(w["id"], w.get("name", w["id"]), sid, w["count"], w["area_m2"],
                w.get("optical_count") if w.get("optical_override") else None,
                w.get("optical_area_m2") if w.get("optical_override") else None,
                float(w.get("transmittance") or 0.0), normal=safe_norm, metadata={key: w[key] for key in (
                    "layers", "optical_layers", "inner_secondary_heat_fraction", "has_gap_airflow", "projected_area_mode"
                ) if key in w}))
        floor = s["floor"]
        if floor["enabled"] or floor.get("id"):
            floors.append(FloorEntity(floor.get("id", "floor:" + sid), floor.get("name", geo["name"] + "地板"), sid,
                          model=floor.get("method", "specified_u"), area_m2=floor.get("area_m2") or 0.,
                          segment_floor_enabled=floor["enabled"], project_floor_enabled=model["floor_enabled"]))
    for p in model["partitions"]:
        left, right = p.get("left_zone_id"), p.get("right_zone_id")
        kind = "interzone" if left and right else "specified" if p.get("specified_ambient_c") is not None else "exterior"
        # Preserve the two separate material resistances in the single-k legacy partition solver.
        d = float(p.get("metal_thickness_m") if p.get("metal_thickness_m") is not None else (p.get("thickness_m") or 0.0))
        metal_k = float(p.get("metal_conductivity_w_m_k") if p.get("metal_conductivity_w_m_k") is not None else (p.get("conductivity_w_m_k") or 0.0))
        insulation = float(p.get("insulation_thickness_m") if p.get("insulation_thickness_m") is not None else (p.get("insulation_m") or 0.0))
        insulation_k = float(p.get("insulation_conductivity_w_m_k") if p.get("insulation_conductivity_w_m_k") is not None else (p.get("insulation_k") or 0.0))
        r = (d / metal_k if d and metal_k else 0.) + (insulation / insulation_k if insulation and insulation_k else 0.)
        bulkhead_metadata = {key: p[key] for key in (
            "metal_thickness_m", "metal_conductivity_w_m_k", "insulation_thickness_m",
            "insulation_conductivity_w_m_k", "perimeter_m", "edge_fin_geometry", "adjacent_h_w_m2_k"
        ) if key in p}
        bulkheads.append(BulkheadEntity(p["id"], p.get("name", p["id"]), p.get("frame_id"), left, right,
                         kind, p.get("specified_ambient_c"), float(p.get("area_m2") or 0.0), d,
                         (d + insulation) / r if r else 0., insulation, metadata=bulkhead_metadata))
    materials = tuple(MaterialSpec(m["id"], m.get("name", m["id"]), m["conductivity_w_m_k"],
                                   density_kg_m3=m.get("density_kg_m3"), specific_heat_j_kg_k=m.get("specific_heat_j_kg_k"),
                                   metadata={key: m[key] for key in ("thermal_diffusivity_m2_s", "emissivity_ir", "solar_absorptivity") if key in m})
                     for m in model["materials"])
    return CompiledAircraft(id=model["id"], name=model["name"], aircraft=model, resolution=resolution, frames=frames,
        zones=zones, segments=tuple(segments), floors=tuple(floors), windows=tuple(windows), bulkheads=tuple(bulkheads),
        materials=materials, layer_stacks=tuple(stacks), project_floor_enabled=model["floor_enabled"],
        internal_radiations=tuple(model.get("internal_radiations", ())), deicing_systems=tuple(model.get("deicing_systems", ())),
        leakage_paths=tuple(model.get("leakage_paths", ())), ducts=tuple(model.get("ducts", ())))


def compatibility_projection(compiled: CompiledAircraft) -> Row:
    """Expose computed CAD entities without adding stale duplicate inputs to saved projects."""
    model, geo = compiled.aircraft, compiled.resolution
    return {**geo, "id": model["id"], "name": model["name"], "zones": [asdict(z) for z in compiled.zones],
            "segments": [{**asdict(s), **row} for s, row in zip(compiled.segments, geo["segments"], strict=True)],
            "windows": [{**w, "segment_id": s["id"]} for s in model["segments"] for w in s["windows"]],
            "bulkheads": [{**asdict(b), **p} for b, p in zip(compiled.bulkheads, model["partitions"], strict=True)],
            "floors": [{**asdict(f), **next(s["floor"] for s in model["segments"] if s["id"] == f.segment_id)}
                       for f in compiled.floors], "layer_stacks": list(compiled.layer_stacks),
            "segment_lengths_m": {s["id"]: s["end_x_m"] - s["start_x_m"] for s in geo["segments"]},
            "metadata": {"segment_sides": {s["id"]: s["coverage"] for s in geo["segments"]},
                         "bulkhead_sides": {p["id"]: p.get("side", "full") for p in model["partitions"]}}}
