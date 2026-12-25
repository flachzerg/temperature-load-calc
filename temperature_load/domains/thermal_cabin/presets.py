"""Realistic parametric cabin presets and v2 migration helpers."""

from __future__ import annotations

from typing import Any, Mapping

from ...workflow_parameters import pressure_at_altitude
from .entities import (
    BulkheadEntity, FloorEntity, FrameEntity, MaterialSpec, ParametricCabinModel,
    SegmentEntity, StringerProfile, StringerRun, WindowEntity, ZoneEntity,
)


def _frames(count: int, spacing_m: float = 0.6, prefix: str = "F") -> tuple[FrameEntity, ...]:
    """Build deterministic frame stations with human-readable labels."""
    return tuple(FrameEntity.create(f"{prefix}{index + 1}", index, spacing_to_next_m=spacing_m,
                                    height_m=0.06, thickness_m=0.0013, perimeter_m=7.6)
                 for index in range(count))


def _basic_materials() -> tuple[MaterialSpec, ...]:
    """Return materials used by the presets."""
    return (MaterialSpec("aluminium", "Aluminium", 120.8, 0.5),
            MaterialSpec("insulation", "Glass fibre insulation", 0.038, 0.9),
            MaterialSpec("carpet", "Wool carpet", 0.043, 0.9))


def migrate_v2_handoff_to_v3(v2_project: Mapping[str, Any]) -> ParametricCabinModel:
    """Convert a v2 handoff mapping into dynamic entities with honest migration provenance."""
    aircraft = v2_project.get("aircraft", v2_project)
    raw_segments = aircraft.get("segments", ())
    raw_range = aircraft.get("frame_range", {})
    first = int(raw_range.get("first", 4)) if isinstance(raw_range, Mapping) else 4
    last = int(raw_range.get("last", first + 1)) if isinstance(raw_range, Mapping) else first + 1
    frame_count = max(2, last - first + 1)
    # Retain original numeric frame labels (e.g. "4".."26") rather than renaming to F1..F23.
    frames = tuple(
        FrameEntity.create(str(first + index), index, spacing_to_next_m=0.45 if index < frame_count - 1 else 0.0,
                           height_m=0.060, thickness_m=0.0014, perimeter_m=7.4)
        for index in range(frame_count)
    )
    ins = aircraft.get("insulation", {}) if isinstance(aircraft, Mapping) else {}
    ins_t = float(ins.get("nominal_thickness_m", 0.0508))
    ins_k = float(ins.get("conductivity_w_m_k", 0.038))
    layer_stacks = (
        {
            "id": "stack:v2_migrated_wall",
            "name": "迁移壁面层栈（由 v2 隔热层转换）",
            "net_clearance_m": max(0.060, ins_t + 0.0092),
            "category": "wall",
            "enabled": True,
            "metadata": {"reference_frame_id": frames[0].id},
            "layers": [
                {"id": "skin", "name": "蒙皮", "kind": "solid", "thickness_m": 0.0015,
                 "thickness_mode": "fixed", "conductivity_w_m_k": 120.8, "enabled": True},
                {"id": "insulation", "name": "隔热层", "kind": "solid", "thickness_m": ins_t,
                 "thickness_mode": "compressible", "conductivity_w_m_k": ins_k, "enabled": True},
                {"id": "primary_gap", "name": "主残余空气夹层", "kind": "air_gap", "thickness_m": 0.0,
                 "thickness_mode": "residual", "enabled": True},
                {"id": "liner", "name": "内饰板", "kind": "solid", "thickness_m": 0.003,
                 "thickness_mode": "fixed", "conductivity_w_m_k": 0.24, "enabled": True},
            ],
        },
    )
    zones: dict[str, ZoneEntity] = {}
    segments: list[SegmentEntity] = []
    floors: list[FloorEntity] = []
    stringer_profiles = (
        StringerProfile("stringer:v2_typical", "迁移典型长桁", height_m=0.025, thickness_m=0.0012, conductivity_w_m_k=120.8),
    )
    stringer_runs: list[StringerRun] = []
    for index, raw in enumerate(raw_segments):
        row = dict(raw)
        zone_key = str(row.get("zone_id", row.get("aggregate", "cabin")))
        zones.setdefault(zone_key, ZoneEntity(f"zone:{zone_key}", zone_key, order=len(zones)))
        bounds = row.get("frame_range", (first + index, first + index + 1))
        start_index = max(0, int(bounds[0]) - first) if isinstance(bounds, (list, tuple)) else index
        end_index = max(start_index + 1, int(bounds[1]) - first) if isinstance(bounds, (list, tuple)) else index + 1
        end_index = min(end_index, len(frames) - 1)
        seg_id = f"segment:{row.get('id', index)}"
        has_floor = bool(row.get("has_airtight_floor", False))
        segments.append(SegmentEntity(
            id=seg_id, name=str(row.get("name", row.get("id", index))),
            start_frame_id=frames[start_index].id, end_frame_id=frames[end_index].id,
            zone_id=zones[zone_key].id, area_mode="opaque_given",
            area_m2=float(row.get("opaque_skin_area_m2", 0.0)),
            layer_stack_id="stack:v2_migrated_wall",
            floor_enabled=has_floor,
        ))
        if has_floor:
            floors.append(FloorEntity(
                id=f"floor:{row.get('id', index)}", name=f"{row.get('name', seg_id)} 气密地板",
                segment_id=seg_id, model="double_cavity_fin_v1", area_m2=9.2,
                insulation_m=ins_t, insulation_conductivity_w_m_k=ins_k,
            ))
        str_count = int(row.get("stringer_count", 0) or 0)
        if str_count > 0:
            stringer_runs.append(StringerRun(
                id=f"run:{row.get('id', index)}", name=f"{row.get('name', seg_id)} 长桁",
                start_frame_id=frames[start_index].id, end_frame_id=frames[end_index].id,
                profile_id="stringer:v2_typical", count=str_count, source="computed",
            ))
    if not segments:
        zone = ZoneEntity("zone:cabin", "cabin")
        zones[zone.id] = zone
        segments = [SegmentEntity("segment:main", "main", frames[0].id, frames[-1].id, zone.id, "gross", layer_stack_id="stack:v2_migrated_wall")]
    first_zone = next(iter(zones.values()))
    last_zone = list(zones.values())[-1]
    bulkheads = (
        BulkheadEntity("bulkhead:forward", f"{frames[0].label} 框前隔板", frame_id=frames[0].id,
                       left_zone_id=first_zone.id, kind="exterior", area_m2=2.86,
                       insulation_m=ins_t, conductivity_w_m_k=ins_k),
        BulkheadEntity("bulkhead:aft", f"{frames[-1].label} 框后隔板", frame_id=frames[-1].id,
                       left_zone_id=last_zone.id, kind="exterior", area_m2=4.0,
                       insulation_m=ins_t, conductivity_w_m_k=ins_k),
    )
    metadata = {
        "inside_h_w_m2_k": float(aircraft.get("inside_convection_w_m2_k", 12.354)) if isinstance(aircraft, Mapping) else 12.354,
        "migration_summary": {
            "source_schema": v2_project.get("schema_version", 2),
            "target_profile": "parametric_cabin_v1",
            "segment_count": len(segments),
            "frame_count": len(frames),
            "migrated_fields": ["frame_range", "segments", "insulation", "stringer_count", "has_airtight_floor"],
            "assumed_fields": ["uniform_frame_spacing_0.45m", "nominal_frame_height_60mm", "endwall_nominal_areas"],
            "unsupported_fields": ["legacy_solar_angle_scan", "legacy_custom_branch_graph"],
        },
    }
    return ParametricCabinModel(
        id=str(aircraft.get("model_id", "migrated-v2")),
        name=str(aircraft.get("name", "Migrated handoff cabin")),
        zones=tuple(zones.values()), frames=frames, segments=tuple(segments),
        stringer_profiles=stringer_profiles, stringer_runs=tuple(stringer_runs),
        bulkheads=bulkheads, floors=tuple(floors),
        materials=_basic_materials(), layer_stacks=layer_stacks, metadata=metadata,
    )


def example_3_1_preset() -> ParametricCabinModel:
    """Return the textbook Example 3-1 supersonic single-cabin model using published inputs."""
    zone = ZoneEntity("zone:cabin", "座舱", cabin_temperature_c=21.0)
    frames = tuple(
        FrameEntity.create(f"E3-{index + 1}", index, spacing_to_next_m=0.6 if index < 9 else 0.0,
                           height_m=0.068, thickness_m=0.0013, perimeter_m=2.0)
        for index in range(10)
    )
    h_c = 7.2438
    layer_stacks = (
        {
            "id": "stack:ex31_insulated_wall",
            "name": "教材例 3-1 绝热外壁（13 mm 玻璃棉，无气隙）",
            "net_clearance_m": 0.013,
            "category": "wall",
            "enabled": True,
            "metadata": {"reference_frame_id": frames[0].id},
            "layers": [
                {"id": "insulation", "name": "玻璃棉绝热层", "kind": "solid", "thickness_m": 0.013,
                 "thickness_mode": "compressible", "conductivity_w_m_k": 0.036, "enabled": True},
                {"id": "film", "name": "座舱内对流边界", "kind": "equivalent_resistance", "thickness_m": 0.0,
                 "thickness_mode": "fixed", "resistance_m2_k_w": 1.0 / h_c, "enabled": True},
            ],
        },
        {
            "id": "stack:ex31_bare_wall",
            "name": "教材例 3-1 非绝热裸蒙皮",
            "net_clearance_m": 0.0012,
            "category": "wall",
            "enabled": True,
            "metadata": {"reference_frame_id": frames[0].id},
            "layers": [
                {"id": "skin", "name": "铝合金蒙皮", "kind": "solid", "thickness_m": 0.0012,
                 "thickness_mode": "fixed", "conductivity_w_m_k": 120.8, "enabled": True},
                {"id": "film", "name": "座舱内对流边界", "kind": "equivalent_resistance", "thickness_m": 0.0,
                 "thickness_mode": "fixed", "resistance_m2_k_w": 1.0 / h_c, "enabled": True},
            ],
        },
    )
    insulated_seg = SegmentEntity("segment:outer_wall", "绝热外壁段", frames[0].id, frames[-1].id, zone.id,
                                  area_mode="opaque_given", area_m2=28.0, layer_stack_id="stack:ex31_insulated_wall")
    bare_seg = SegmentEntity("segment:bare_wall", "非绝热蒙皮段", frames[0].id, frames[-1].id, zone.id,
                             area_mode="opaque_given", area_m2=2.3, layer_stack_id="stack:ex31_bare_wall",
                             floor_enabled=False)
    floor = FloorEntity("floor:carpet", "6 mm 毛毯地板", insulated_seg.id, model="layered_floor_v1",
                        area_m2=8.32, insulation_m=0.0, insulation_conductivity_w_m_k=0.036,
                        carpet_enabled=True, carpet_thickness_m=0.006, carpet_conductivity_w_m_k=0.043,
                        beam_u=0.0)
    rear = BulkheadEntity("bulkhead:rear", "后隔框", frame_id=frames[-1].id,
                          left_zone_id=zone.id, kind="exterior", area_m2=4.56,
                          insulation_m=0.013, conductivity_w_m_k=0.036)
    windows = (
        WindowEntity("window:canopy", "座舱罩透明面", insulated_seg.id, count=1, area_m2=2.8,
                     optical_count=1, optical_area_m2=1.8, transmittance=0.8),
        WindowEntity("window:windshield", "风挡玻璃", insulated_seg.id, count=1, area_m2=0.74,
                     optical_count=1, optical_area_m2=0.640859, transmittance=0.6561),
    )
    return ParametricCabinModel(
        "preset:example-3-1", "教材例 3-1 超声速单座舱",
        zones=(zone,), frames=frames, segments=(insulated_seg, bare_seg), bulkheads=(rear,),
        windows=windows, floors=(floor,), materials=_basic_materials(), layer_stacks=layer_stacks,
        metadata={
            "inside_h_w_m2_k": h_c,
            "window_u_w_m2_k": 4.71,
            "solar_irradiance_w_m2": 1348.0,
            "internal_loads_w": {
                "radiation": {"zone_id": zone.id, "heat_w": 232.18},
                "people": {"zone_id": zone.id, "heat_w": 232.0},
                "equipment": {"zone_id": zone.id, "heat_w": 4200.0},
                "leakage": {"zone_id": zone.id, "heat_w": 108.77},
            },
            "reference_total_w": 11318.0,
            "reference_total_standard_temperature_w": 11328.421746,
            "reference": "docs/教材例3-1复核.md",
        },
    )


def regional_4zone_preset() -> ParametricCabinModel:
    """Return a four-zone regional aircraft with mixed wall and floor paths."""
    zones = (ZoneEntity("zone:cockpit", "驾驶舱", order=0), ZoneEntity("zone:cabin", "客舱", order=1),
             ZoneEntity("zone:forward-cargo", "前货舱", cabin_temperature_c=18.0, order=2),
             ZoneEntity("zone:rear-cargo", "后货舱", cabin_temperature_c=18.0, order=3))
    frames = _frames(13, spacing_m=0.55, prefix="R")
    ranges = ((0, 2, zones[0], 8.0), (2, 8, zones[1], 22.0), (8, 10, zones[2], 7.0), (10, 12, zones[3], 7.0))
    segments = tuple(SegmentEntity(f"segment:{zone.id.split(':')[-1]}", zone.name,
                                   frames[start].id, frames[end].id, zone.id, "opaque_given", area)
                     for start, end, zone, area in ranges)
    bulkheads = (BulkheadEntity("bulkhead:nose", "前隔板", frame_id=frames[0].id, left_zone_id=zones[0].id,
                                kind="exterior", area_m2=3.0, insulation_m=0.05, conductivity_w_m_k=0.038),
                 BulkheadEntity("bulkhead:cockpit-cabin", "驾驶舱与客舱隔板", frame_id=frames[2].id,
                                left_zone_id=zones[0].id, right_zone_id=zones[1].id, kind="interzone", area_m2=4.0,
                                thickness_m=0.0013, conductivity_w_m_k=120.8),
                 BulkheadEntity("bulkhead:cabin-forward-cargo", "客舱与前货舱隔板", frame_id=frames[8].id,
                                left_zone_id=zones[1].id, right_zone_id=zones[2].id, kind="interzone", area_m2=5.0,
                                insulation_m=0.05, conductivity_w_m_k=0.038),
                 BulkheadEntity("bulkhead:rear", "后指定边温隔板", frame_id=frames[-1].id, left_zone_id=zones[3].id,
                                kind="specified", specified_ambient_c=-5.0, area_m2=3.0, insulation_m=0.05,
                                conductivity_w_m_k=0.038))
    floors = (FloorEntity("floor:cabin", "客舱地板", segments[1].id, model="double_cavity_fin_v1", area_m2=12.0),
              FloorEntity("floor:forward-cargo", "前货舱地板", segments[2].id, model="layered_floor_v1",
                          area_m2=4.0, carpet_enabled=False, segment_floor_enabled=False),
              FloorEntity("floor:rear-cargo", "后货舱地板", segments[3].id, model="specified_u_v1",
                          area_m2=4.0, beam_u=0.4))
    return ParametricCabinModel("preset:regional-4zone", "四温区支线客机", zones=zones, frames=frames,
                                segments=segments, bulkheads=bulkheads, floors=floors, materials=_basic_materials(),
                                metadata={"zones": [zone.name for zone in zones], "heterogeneous": True})


_AIRLINER_78_SPACINGS_MM: tuple[tuple[str, float], ...] = (
    ("0", 600), ("1", 270), ("2", 270), ("3", 260), ("4", 300), ("5", 300), ("5a", 265),
    ("6", 265), ("7", 260), ("8", 371), ("9", 371), ("10", 445), ("11", 445), ("12", 425),
    ("13", 425), ("14", 280), ("15", 400), ("16", 355), ("17", 355), ("18", 530), ("19", 530),
    ("20", 530), ("21", 530), ("22", 530), ("23", 530), ("24", 530), ("25", 530), ("26", 530),
    ("27", 550), ("28", 550), ("29", 563), ("30", 440), ("31", 437), ("32", 550), ("33", 530),
    ("34", 530), ("35", 530), ("36", 530), ("37", 530), ("38", 530), ("39", 530), ("40", 530),
    ("41", 530), ("42", 530), ("43", 530), ("44", 530), ("45", 503), ("46", 400), ("47", 400),
    ("48", 330), ("49", 330), ("50", 450), ("51", 400), ("52", 450), ("53", 450), ("54", 400),
    ("55", 450), ("56", 460), ("57", 500), ("58", 550), ("59", 550), ("60", 450), ("61", 450),
    ("62", 420), ("63", 0),
)


def airliner_78_preset() -> ParametricCabinModel:
    """Return a 65-frame 4-zone 78-seat airliner model with 8 mm skin-side assumption."""
    frames = tuple(
        FrameEntity.create(
            label, index,
            spacing_to_next_m=spacing_mm / 1000.0,
            height_m=0.072,
            thickness_m=0.00127,
            perimeter_m=0.0,
            x_m=0.85 if index == 0 else None,
        )
        for index, (label, spacing_mm) in enumerate(_AIRLINER_78_SPACINGS_MM)
    )
    frame_by_label = {frame.label: frame for frame in frames}
    zones = (
        ZoneEntity("zone:cockpit", "驾驶舱", cabin_temperature_c=24.0, order=0),
        ZoneEntity("zone:forward-cargo", "前货舱", cabin_temperature_c=24.0, order=1),
        ZoneEntity("zone:cabin", "客舱", cabin_temperature_c=24.0, order=2),
        ZoneEntity("zone:rear-cargo", "后货舱", cabin_temperature_c=24.0, order=3),
    )
    r_skin_8mm = 1.0 / (0.02622 / 0.008 + 5.0)
    layer_stacks = (
        {
            "id": "stack:net_skin_8mm",
            "name": "净蒙皮带（含 8 mm 蒙皮侧模型假设）",
            "net_clearance_m": 0.072,
            "category": "wall",
            "enabled": True,
            "metadata": {
                "reference_frame_id": frame_by_label["16"].id,
                "skin_gap_model_assumption": True,
            },
            "layers": [
                {"id": "skin", "name": "蒙皮", "kind": "solid", "thickness_m": 0.002,
                 "thickness_mode": "fixed", "conductivity_w_m_k": 120.8, "enabled": True},
                {"id": "skin_gap_8mm", "name": "蒙皮侧 8 mm 等效热阻（模型假设）", "kind": "equivalent_resistance",
                 "thickness_m": 0.008, "thickness_mode": "fixed", "resistance_m2_k_w": r_skin_8mm, "enabled": True},
                {"id": "insulation", "name": "聚酰亚胺泡沫绝热层", "kind": "solid", "thickness_m": 0.050,
                 "thickness_mode": "compressible", "conductivity_w_m_k": 0.035, "enabled": True},
                {"id": "primary_gap", "name": "主残余空气夹层", "kind": "air_gap", "thickness_m": 0.0,
                 "thickness_mode": "residual", "enabled": True},
                {"id": "liner", "name": "内装饰板", "kind": "solid", "thickness_m": 0.002,
                 "thickness_mode": "fixed", "conductivity_w_m_k": 0.25, "enabled": True},
            ],
        },
        {
            "id": "stack:frame_rib",
            "name": "隔框区（30 mm 绝热层，无 8 mm 气隙）",
            "net_clearance_m": 0.104,
            "category": "wall",
            "enabled": True,
            "metadata": {"reference_frame_id": frame_by_label["16"].id},
            "layers": [
                {"id": "skin", "name": "蒙皮", "kind": "solid", "thickness_m": 0.002,
                 "thickness_mode": "fixed", "conductivity_w_m_k": 120.8, "enabled": True},
                {"id": "frame_fin", "name": "典型隔框肋片", "kind": "fin", "thickness_m": 0.00127,
                 "thickness_mode": "derived", "conductivity_w_m_k": 120.8, "enabled": True},
                {"id": "insulation", "name": "聚酰亚胺泡沫绝热层", "kind": "solid", "thickness_m": 0.030,
                 "thickness_mode": "compressible", "conductivity_w_m_k": 0.035, "enabled": True},
            ],
        },
    )
    segments = (
        SegmentEntity("segment:cockpit", "驾驶舱段", frame_by_label["2"].id, frame_by_label["10"].id,
                      zones[0].id, area_mode="opaque_given", area_m2=11.320, layer_stack_id="stack:net_skin_8mm"),
        SegmentEntity("segment:cabin-fwd", "客舱前段（左）", frame_by_label["10"].id, frame_by_label["16"].id,
                      zones[2].id, area_mode="opaque_given", area_m2=16.000, layer_stack_id="stack:net_skin_8mm"),
        SegmentEntity("segment:forward-cargo", "前货舱段（右）", frame_by_label["10"].id, frame_by_label["16"].id,
                      zones[1].id, area_mode="opaque_given", area_m2=7.204, layer_stack_id="stack:net_skin_8mm"),
        SegmentEntity("segment:cabin-main", "客舱主段", frame_by_label["16"].id, frame_by_label["49"].id,
                      zones[2].id, area_mode="opaque_given", area_m2=87.928, layer_stack_id="stack:net_skin_8mm"),
        SegmentEntity("segment:rear-cargo", "后货舱段", frame_by_label["49"].id, frame_by_label["57"].id,
                      zones[3].id, area_mode="opaque_given", area_m2=18.468, layer_stack_id="stack:net_skin_8mm"),
    )
    stringer_profiles = (
        StringerProfile("stringer:typical-24", "典型长桁 24×1.2 mm", height_m=0.024, thickness_m=0.0012,
                        conductivity_w_m_k=120.8),
    )
    stringer_runs = (
        StringerRun("run:constant-section", "等直段 60 根长桁", frame_by_label["16"].id, frame_by_label["49"].id,
                    "stringer:typical-24", count=60, source="computed"),
    )
    bulkheads = (
        BulkheadEntity("bulkhead:radar-cockpit", "雷达舱与驾驶舱隔板", frame_id=frame_by_label["2"].id,
                       left_zone_id=zones[0].id, kind="exterior", area_m2=1.005, thickness_m=0.0016,
                       conductivity_w_m_k=0.035, insulation_m=0.030),
        BulkheadEntity("bulkhead:cockpit-cabin", "驾驶舱与客舱隔板（左）", frame_id=frame_by_label["10"].id,
                       left_zone_id=zones[0].id, right_zone_id=zones[2].id, kind="interzone", area_m2=2.3595,
                       thickness_m=0.0016, conductivity_w_m_k=0.035, insulation_m=0.030),
        BulkheadEntity("bulkhead:cockpit-fwd-cargo", "驾驶舱与前货舱隔板（右）", frame_id=frame_by_label["10"].id,
                       left_zone_id=zones[0].id, right_zone_id=zones[1].id, kind="interzone", area_m2=2.3595,
                       thickness_m=0.0016, conductivity_w_m_k=0.035, insulation_m=0.030),
        BulkheadEntity("bulkhead:fwd-cargo-cabin", "前货舱与客舱隔板", frame_id=frame_by_label["16"].id,
                       left_zone_id=zones[1].id, right_zone_id=zones[2].id, kind="interzone", area_m2=7.0477,
                       thickness_m=0.0016, conductivity_w_m_k=0.035, insulation_m=0.030),
        BulkheadEntity("bulkhead:cabin-rear-cargo", "客舱与后货舱隔板", frame_id=frame_by_label["49"].id,
                       left_zone_id=zones[2].id, right_zone_id=zones[3].id, kind="interzone", area_m2=6.263,
                       thickness_m=0.002, conductivity_w_m_k=0.035, insulation_m=0.030),
        BulkheadEntity("bulkhead:rear-aft", "后货舱后隔板", frame_id=frame_by_label["57"].id,
                       left_zone_id=zones[3].id, kind="exterior", area_m2=3.115, thickness_m=0.0012,
                       conductivity_w_m_k=0.035, insulation_m=0.030),
    )
    windows = (
        WindowEntity("window:windshield", "驾驶舱主风挡", segments[0].id, count=2, area_m2=0.599),
        WindowEntity("window:vent", "驾驶舱通风窗", segments[0].id, count=2, area_m2=0.318),
        WindowEntity("window:obs", "驾驶舱观察窗", segments[0].id, count=2, area_m2=0.206),
        WindowEntity("window:porthole", "客舱舷窗", segments[3].id, count=59, area_m2=0.080),
    )
    floors = (
        FloorEntity("floor:cockpit", "驾驶舱地板", segments[0].id, model="specified_u_v1", area_m2=6.205,
                    insulation_m=0.030, insulation_conductivity_w_m_k=0.035, beam_u=0.8),
        FloorEntity("floor:forward-cargo", "前货舱地板", segments[2].id, model="specified_u_v1", area_m2=2.975,
                    insulation_m=0.030, insulation_conductivity_w_m_k=0.035, beam_u=0.8),
        FloorEntity("floor:cabin", "客舱地板", segments[3].id, model="specified_u_v1", area_m2=42.707,
                    insulation_m=0.030, insulation_conductivity_w_m_k=0.035, beam_u=0.8),
        FloorEntity("floor:rear-cargo", "后货舱地板", segments[4].id, model="specified_u_v1", area_m2=7.839,
                    insulation_m=0.030, insulation_conductivity_w_m_k=0.035, beam_u=0.8),
    )
    materials = (
        MaterialSpec("aluminium", "铝合金", 120.8, 0.5),
        MaterialSpec("polyimide_foam", "聚酰亚胺泡沫（复算假设 λ）", 0.035, 0.9),
        MaterialSpec("pmma", "定向聚甲基丙烯酸甲酯", 1.15, 0.9, density_kg_m3=1190.0),
    )
    return ParametricCabinModel(
        id="preset:airliner-78",
        name="78 座大型客机（65 框 4 温区）",
        zones=zones,
        frames=frames,
        segments=segments,
        stringer_profiles=stringer_profiles,
        stringer_runs=stringer_runs,
        bulkheads=bulkheads,
        windows=windows,
        floors=floors,
        materials=materials,
        layer_stacks=layer_stacks,
        metadata={
            "source": "01_结构输入表_78座大型客机.xlsx",
            "inside_h_w_m2_k": 12.5,
            "window_u_w_m2_k": 2.9,
            "pressurized_frame_range": ["2", "57"],
            "frame_0_station_m": 0.85,
            "rib_stacks": {seg.id: "stack:frame_rib" for seg in segments},
            "segment_sides": {"segment:cabin-fwd": "left", "segment:forward-cargo": "right"},
            "bulkhead_sides": {"bulkhead:cockpit-cabin": "left", "bulkhead:cockpit-fwd-cargo": "right"},
            "reference_ua_w_k": {"cockpit": 31.41, "cabin": 141.61},
            "assumptions": ["insulation_lambda_0.035", "skin_side_8mm_equivalent_resistance_0.1208", "floor_u_0.8"],
        },
    )


def airliner_78_scenario_sets() -> list[dict[str, Any]]:
    """Return ground and cruise reference hot-day scenarios for the 78-seat airliner."""
    ground_points = (
        (0, 68.1), (1000, 60.0), (2000, 52.0), (3000, 43.9), (4000, 35.9),
    )
    cruise_points = (
        (1000, 60.0), (2000, 53.2), (3000, 46.3), (4000, 39.5),
        (5000, 32.6), (6000, 25.8), (7000, 19.0), (7620, 14.7),
    )
    return [
        {
            "id": "airliner78-hot-day",
            "name": "78 座客机地面与巡航热天（24 °C）",
            "scenarios": [
                *[
                    {"id": f"ground-{alt}m", "label": f"地面热天 {alt} m", "mode": "ground",
                     "altitude_m": alt, "mach": 0.0, "skin_c": t_skin, "ambient_c": t_skin, "cabin_c": 24.0}
                    for alt, t_skin in ground_points
                ],
                *[
                    {"id": f"cruise-{alt}m", "label": f"巡航热天 Ma0.54 {alt} m", "mode": "flight",
                     "altitude_m": alt, "mach": 0.54, "skin_c": t_skin, "ambient_c": t_skin, "cabin_c": 24.0}
                    for alt, t_skin in cruise_points
                ],
            ],
        }
    ]


# Illustrative engineering inputs for the three display aircraft. Dimensions describe
# the pressurized section only. Loads and flight conditions are design assumptions.
def _stations(prefix: str, count: int, pitch: float, perimeter: float, height: float,
              thickness: float) -> tuple[FrameEntity, ...]:
    """Build consecutive stations with no fictitious bay after the last frame."""
    return tuple(FrameEntity.create(f"{prefix}{i + 1}", i, spacing_to_next_m=pitch if i < count - 1 else 0.,
                                    perimeter_m=perimeter, height_m=height, thickness_m=thickness)
                 for i in range(count))


def _wall(frame: FrameEntity, skin: float, insulation: float, liner: float, material: MaterialSpec) -> dict[str, Any]:
    """Close the insulated wall against the frame depth with one residual air space."""
    return dict(id="stack:wall", name="绝热外壁", category="wall", enabled=True, net_clearance_m=frame.height_m,
                metadata={"reference_frame_id": frame.id}, layers=[
                    dict(id="skin", name="铝合金蒙皮", kind="solid", thickness_mode="fixed",
                         thickness_m=skin, conductivity_w_m_k=120.8),
                    dict(id="insulation", name=material.name, kind="solid", thickness_mode="compressible",
                         thickness_m=insulation, conductivity_w_m_k=material.conductivity_w_m_k),
                    dict(id="primary-gap", name="主残余空气夹层", kind="air_gap", thickness_mode="residual",
                         thickness_m=0.),
                    dict(id="liner", name="复合材料内饰板", kind="solid", thickness_mode="fixed",
                         thickness_m=liner, conductivity_w_m_k=.24),
                ])


def _segment(frames: tuple[FrameEntity, ...], zone: ZoneEntity, first: int, last: int, area: float,
             gap: float, flow: float, *, bare: bool = False) -> SegmentEntity:
    """Attach net opaque areas, surface position and an exhaust path to one-based frame bounds."""
    pitch = frames[0].spacing_to_next_m
    length = (last - first) * pitch
    surface = dict(solar_absorptivity=.32 if bare else .24, emissivity_ir=.82,
                   characteristic_length_x_m=(first - 1) * pitch + length / 2)
    vent = dict(direction="exhaust", mass_flow_kg_s=flow, thickness_m=gap,
                channel_width_m=area / length, flow_length_m=length)
    key = "bare" if bare else zone.id.removeprefix("zone:")
    name = "局部裸蒙皮段" if bare else zone.name + "绝热外壁段"
    return SegmentEntity(f"segment:{key}", name, frames[first - 1].id, frames[last - 1].id, zone.id,
                         "opaque_given", area, layer_stack_id="stack:bare" if bare else "stack:wall",
                         floor_enabled=not bare, metadata=dict(outer_surface=surface, ventilation=vent))


def _window(key: str, name: str, segment: SegmentEntity, count: int, area: float, optical: float,
            *, panes: int = 2, kind: str = "cabin") -> WindowEntity:
    """Use the same clear aperture and pane transmission in both optical methods."""
    tau = .84 if kind == "cabin" else .9
    return WindowEntity(f"window:{key}", name, segment.id, count, area, optical_count=count,
                        optical_area_m2=optical, transmittance=tau ** panes, emissivity=.86,
                        metadata=dict(kind=kind, layers=[dict(tau=tau, rho=.06) for _ in range(panes)],
                                      inner_secondary_heat_fraction=.28))


def _partition(key: str, name: str, frame: FrameEntity, area: float, left: ZoneEntity,
               right: ZoneEntity | None = None) -> BulkheadEntity:
    """Use one partition for both zone credits, with separate metal and insulation data for edge fins."""
    insulation = .025 if right else .04
    return BulkheadEntity(f"bulkhead:{key}", name, frame_id=frame.id, left_zone_id=left.id,
                          right_zone_id=right.id if right else None, kind="interzone" if right else "exterior",
                          area_m2=area, thickness_m=.0018, conductivity_w_m_k=.036, insulation_m=insulation,
                          metadata=dict(metal_thickness_m=.0018, metal_conductivity_w_m_k=120.8,
                                        insulation_thickness_m=insulation, insulation_conductivity_w_m_k=.036,
                                        perimeter_m=frame.perimeter_m, fin_length_m=area / frame.perimeter_m))


def _cabin_floor(segment: SegmentEntity, zone: ZoneEntity, area: float, width: float) -> FloorEntity:
    """Model an equivalent set of aluminium crossbeams at a nominal 0.58 m pitch."""
    beams = max(1, round(area / width / .58))
    return FloorEntity("floor:" + zone.id.removeprefix("zone:"), zone.name + "地板", segment.id,
                       model="double_cavity_fin_v1", area_m2=area, insulation_m=.04,
                       insulation_conductivity_w_m_k=.036, carpet_enabled=True, carpet_thickness_m=.005,
                       beam_u=.32 * beams, beam_length_m=width / 2, beam_conductivity_w_m_k=120.8,
                       a1_m2=.04 * width * beams, a2_m2=.04 * width * beams,
                       a3_m2=.24 * width * beams, a4_m2=.00036 * beams)


def _people(zone: ZoneEntity, count: int, watts: float, role: str = "passenger") -> dict[str, Any]:
    """Give compatibility mode a sensible total and Chapter 3 an adjustable headcount."""
    return dict(kind="people", role=role, zone_id=zone.id, people_count=count, per_person_w=watts,
                heat_w=count * watts)


def _equipment(zone: ZoneEntity, watts: float) -> dict[str, Any]:
    """Declare net equipment heat delivered to one zone."""
    return dict(kind="equipment", zone_id=zone.id, equipment_w=watts, heat_w=watts)


def bizjet_4zone_preset() -> ParametricCabinModel:
    """Build a four-zone business jet with two cabin window groups and a cooler baggage bay."""
    frames = _stations("B", 22, .56, 7.4, .065, .0014)
    pilot = ZoneEntity("zone:cockpit", "驾驶舱", cabin_temperature_c=22.)
    front = ZoneEntity("zone:front", "前客舱", cabin_temperature_c=23., order=1)
    aft = ZoneEntity("zone:aft", "后客舱", cabin_temperature_c=23., order=2)
    baggage = ZoneEntity("zone:baggage", "尾行李舱", cabin_temperature_c=16., order=3)
    zones = (pilot, front, aft, baggage)
    segments = tuple(_segment(frames, zone, first, last, area, .0127, flow)
                     for zone, first, last, area, flow in (
                         (pilot, 1, 5, 12.8, .008), (front, 5, 12, 26.7, .018),
                         (aft, 12, 19, 27.0, .018), (baggage, 19, 22, 10.1, .004)))
    blanket = MaterialSpec("insulation", "玻璃纤维绝热层", .038, .9, 24., 840.)
    loads = {"crew": _people(pilot, 2, 95., "crew"), "avionics": _equipment(pilot, 1250.),
             "front-passengers": _people(front, 6, 75.), "galley": _equipment(front, 850.),
             "aft-passengers": _people(aft, 6, 75.), "entertainment": _equipment(aft, 480.)}
    return ParametricCabinModel(
        "preset:bizjet-4zone", "四温区远程公务机", zones=zones, frames=frames, segments=segments,
        materials=(MaterialSpec("aluminium", "铝合金", 120.8), blanket),
        layer_stacks=(_wall(frames[0], .0018, .048, .0025, blanket),),
        stringer_profiles=(StringerProfile("stringer:typical", "典型长桁", .025, .0012, 120.8),),
        stringer_runs=(StringerRun("run:main", "机身长桁", frames[0].id, frames[-1].id, "stringer:typical", 28),),
        windows=(
            _window("windshield", "主风挡", segments[0], 2, .52, .45, kind="windshield"),
            _window("obs", "侧观察窗", segments[0], 2, .26, .21, kind="obs"),
            _window("front", "前客舱椭圆舷窗", segments[1], 8, .135, .108),
            _window("aft", "后客舱椭圆舷窗", segments[2], 6, .135, .108),
        ),
        floors=(_cabin_floor(segments[0], pilot, 3.55, 1.6), _cabin_floor(segments[1], front, 7.3, 1.86),
                _cabin_floor(segments[2], aft, 7.3, 1.86),
                FloorEntity("floor:baggage", "尾行李舱地板", segments[3].id, model="layered_floor_v1",
                            area_m2=2.65, insulation_m=.032, insulation_conductivity_w_m_k=.038)),
        bulkheads=(
            _partition("nose", "前压力隔框", frames[0], 3.1, pilot),
            _partition("cockpit", "驾驶舱与前客舱隔板", frames[4], 3.7, pilot, front),
            _partition("middle", "前客舱与后客舱隔板", frames[11], 3.8, front, aft),
            _partition("baggage", "后客舱与尾行李舱隔板", frames[18], 3.65, aft, baggage),
            _partition("tail", "尾压力隔框", frames[-1], 3.2, baggage),
        ),
        internal_radiations=(dict(id="galley", name="厨房内壁辐射", zone_id=front.id, area_m2=1.8,
                                  t_source_c=36., emissivity_eff=.78, view_factor=.65),),
        deicing_systems=(dict(id="windshield", name="风挡电热防冰", zone_id=pilot.id, type="electric_film",
                              heat_area_m2=1.04, electric_heat_power_w=1400., inward_fraction=.22),),
        leakage_paths=(dict(id="door", name="增压舱门漏气", zone_id=front.id, direction="outflow", mass_flow_kg_s=.006),),
        metadata=dict(inside_h_w_m2_k=11.5, window_u_w_m2_k=2.8, cabin_volume_m3=39., cabin_heat_capacity_j_k=1.6e6,
                      insulation_thickness_m=.048, skin_thickness_m=.0018, internal_loads_w=loads),
    )


def supersonic_demo_preset() -> ParametricCabinModel:
    """Build a single-seat pressure shell with a canopy and one exposed aft skin bay."""
    frames = _stations("S", 10, .58, 4.9, .068, .0013)
    pilot = ZoneEntity("zone:cockpit", "单座驾驶舱", cabin_temperature_c=21.)
    wool = MaterialSpec("insulation", "玻璃棉绝热层", .036, .9, 28., 840.)
    insulated = _segment(frames, pilot, 1, 9, 17.9, .0485, .012)
    bare = _segment(frames, pilot, 9, 10, 2.15, .018, 0., bare=True)
    # An exposed sheet needs the inner film resistance even without a lining or an air gap.
    bare_stack = dict(id="stack:bare", name="裸露铝合金蒙皮", category="wall", enabled=True,
                      net_clearance_m=.0015, metadata={"reference_frame_id": frames[8].id}, layers=[
                          dict(id="skin", name="铝合金蒙皮", kind="solid", thickness_mode="fixed",
                               thickness_m=.0015, conductivity_w_m_k=120.8),
                          dict(id="film", name="座舱内对流边界", kind="equivalent_resistance",
                               thickness_mode="fixed", thickness_m=0., resistance_m2_k_w=1. / 9.),
                      ])
    return ParametricCabinModel(
        "preset:supersonic-demo", "超声速单座验证机", zones=(pilot,), frames=frames, segments=(insulated, bare),
        materials=(MaterialSpec("aluminium", "铝合金", 120.8), wool, MaterialSpec("carpet", "毛毯", .043, .9)),
        layer_stacks=(_wall(frames[0], .0015, .016, .002, wool), bare_stack),
        stringer_profiles=(StringerProfile("stringer:light", "轻型长桁", .018, .0011, 120.8),),
        stringer_runs=(StringerRun("run:main", "座舱长桁", frames[0].id, frames[-1].id, "stringer:light", 18),),
        windows=(_window("canopy", "整体座舱罩", insulated, 1, 2.6, 1.85, kind="canopy"),
                 _window("windshield", "前风挡", insulated, 1, .74, .64, panes=3, kind="windshield")),
        floors=(FloorEntity("floor:carpet", "6 mm 毛毯地板", insulated.id, model="layered_floor_v1",
                            area_m2=4.25, insulation_m=0., carpet_enabled=True, carpet_thickness_m=.006,
                            carpet_conductivity_w_m_k=.043),),
        bulkheads=(_partition("radar", "前雷达隔框", frames[0], 1.38, pilot),
                   _partition("aft", "后压力隔框", frames[-1], 1.75, pilot)),
        internal_radiations=(dict(id="canopy", name="座舱罩内表面辐射", zone_id=pilot.id, area_m2=2.6,
                                  t_source_c=37., emissivity_eff=.76, view_factor=.72),),
        deicing_systems=(dict(id="windshield", name="前风挡电热防冰", zone_id=pilot.id, type="electric_film",
                              heat_area_m2=.74, electric_heat_power_w=1150., inward_fraction=.24),),
        leakage_paths=(dict(id="seal", name="座舱罩高压差漏气", zone_id=pilot.id, direction="outflow",
                            mass_flow_kg_s=.003),),
        metadata=dict(inside_h_w_m2_k=9., window_u_w_m2_k=4.6, cabin_volume_m3=6., cabin_heat_capacity_j_k=4.5e5,
                      insulation_thickness_m=.016, skin_thickness_m=.0015,
                      internal_loads_w={"pilot": _people(pilot, 1, 115., "crew"), "avionics": _equipment(pilot, 3800.)}),
    )


def widebody_280_preset() -> ParametricCabinModel:
    """Build a six-zone twin-deck section with 280 passengers and twelve crew."""
    frames = _stations("W", 78, .58, 18.4, .092, .0016)
    pilot = ZoneEntity("zone:cockpit", "驾驶舱", cabin_temperature_c=22.)
    first = ZoneEntity("zone:first", "头等舱", cabin_temperature_c=23.5, order=1)
    business = ZoneEntity("zone:business", "商务舱", cabin_temperature_c=24., order=2)
    front = ZoneEntity("zone:economy-front", "经济舱前段", cabin_temperature_c=24., order=3)
    aft = ZoneEntity("zone:economy-aft", "经济舱后段", cabin_temperature_c=24., order=4)
    cargo = ZoneEntity("zone:cargo", "下层货舱", cabin_temperature_c=15., order=5)
    zones = (pilot, first, business, front, aft, cargo)
    # W31 to W55 has separate upper and lower arcs. Identical bounds let the
    # structural solver share the stringer footprint between the two decks.
    segments = tuple(_segment(frames, zone, start, end, area, .0218, flow)
                     for zone, start, end, area, flow in (
                         (pilot, 1, 7, 44., .018), (first, 7, 15, 79., .032),
                         (business, 15, 31, 165., .065), (front, 31, 55, 151., .09),
                         (aft, 55, 78, 216., .085), (cargo, 31, 55, 99., .022)))
    foam = MaterialSpec("insulation", "聚酰亚胺泡沫绝热层", .035, .9, 12., 1100.)
    loads = {"pilots": _people(pilot, 2, 95., "crew"), "avionics": _equipment(pilot, 3200.),
             "cabin-crew": _people(business, 10, 100., "crew"), "galley": _equipment(first, 2400.)}
    for zone, count in ((first, 8), (business, 36), (front, 120), (aft, 116)):
        loads[f"{zone.id}-passengers"] = _people(zone, count, 75.)
        loads[f"{zone.id}-entertainment"] = _equipment(zone, count * 18.)
    return ParametricCabinModel(
        "preset:widebody-280", "280 座远程宽体客机", zones=zones, frames=frames, segments=segments,
        materials=(MaterialSpec("aluminium", "铝合金", 120.8), foam, MaterialSpec("liner", "复合材料内饰板", .24)),
        layer_stacks=(_wall(frames[0], .0022, .065, .003, foam),),
        stringer_profiles=(StringerProfile("stringer:typical", "典型长桁", .032, .0015, 120.8),),
        stringer_runs=(StringerRun("run:main", "机身长桁", frames[0].id, frames[-1].id, "stringer:typical", 84),),
        windows=(
            _window("windshield", "主风挡", segments[0], 2, .82, .72, panes=3, kind="windshield"),
            _window("obs", "驾驶舱观察窗", segments[0], 4, .38, .32, kind="obs"),
            *(_window(zone.id.removeprefix("zone:"), zone.name + "双层舷窗", segment, count, .1, .082)
              for zone, segment, count in zip(zones[1:5], segments[1:5], (12, 28, 40, 36), strict=True)),
        ),
        floors=(
            *(_cabin_floor(segment, zone, area, width)
              for zone, segment, area, width in zip(zones[:5], segments[:5], (11., 23., 47., 71., 68.),
                                                    (3.2, 5., 5.1, 5.1, 5.1), strict=True)),
            FloorEntity("floor:cargo", "下层货舱地板", segments[5].id, model="specified_u_v1", area_m2=53., beam_u=.62),
        ),
        bulkheads=(
            _partition("nose", "前压力隔框", frames[0], 14., pilot),
            _partition("cockpit", "驾驶舱与头等舱隔板", frames[6], 15., pilot, first),
            _partition("first", "头等舱与商务舱隔板", frames[14], 16., first, business),
            _partition("business", "商务舱与经济舱隔板", frames[30], 16., business, front),
            _partition("economy", "经济舱前后段隔板", frames[54], 16., front, aft),
            _partition("tail", "后球面压力隔框", frames[-1], 25., aft),
        ),
        internal_radiations=(dict(id="ceiling", name="客舱顶板辐射", zone_id=front.id, area_m2=38.,
                                  t_source_c=29., emissivity_eff=.81, view_factor=.58),),
        deicing_systems=(dict(id="windshield", name="风挡热空气防冰", zone_id=pilot.id, type="hot_air_jet",
                              heat_area_m2=1.64, jet_mass_flow_kg_s=.045, jet_inlet_temp_c=95., inward_fraction=.25),),
        leakage_paths=(dict(id="doors", name="增压客舱门封漏气", zone_id=aft.id, direction="outflow",
                            mass_flow_kg_s=.045),),
        metadata=dict(inside_h_w_m2_k=12.5, window_u_w_m2_k=2.6, cabin_volume_m3=850., cabin_heat_capacity_j_k=2.4e7,
                      insulation_thickness_m=.065, skin_thickness_m=.0022, internal_loads_w=loads,
                      segment_sides={segments[3].id: "left", segments[5].id: "right"}),
    )


def _condition(key: str, label: str, altitude: int, mach: float, ambient: float, solar: float,
               cabin: float, *, skin: float | None = None, cold: bool = False) -> dict[str, Any]:
    """Keep free-stream air distinct from an optional ground skin temperature for compatibility runs."""
    # Assume an unpressurized apron and a cabin altitude rising to 2100 m in cruise.
    cabin_altitude = min(.18 * altitude, 2100.) if mach else altitude
    row = dict(id=key, label=label, mode="flight" if mach else "ground", altitude_m=altitude, mach=mach,
               ambient_c=ambient, solar_irradiance_w_m2=solar, cabin_c=cabin, cold=cold,
               cabin_pressure_pa=pressure_at_altitude(cabin_altitude), deicing_active=mach > 0 and ambient < 0)
    if skin is not None:
        row["skin_c"] = skin
    if not mach:
        row.update(ground_wind_speed_m_s=1.5, leak_mass_flow_kg_s=0.)
    return row


def _mission(start: Mapping[str, Any], key: str, label: str,
             knots: tuple[tuple[int, int, float, float, float, float], ...]) -> dict[str, Any]:
    """Interpolate prescribed skin and non-wall heat inputs on the default one-hour solver grid."""
    points = [dict(time_s=minute * 60, altitude_m=altitude, mach=mach, outer_temp_c=skin,
                   internal_heat_w=heat, cooling_capacity_w=cooling)
              for minute, altitude, mach, skin, heat, cooling in knots]
    # The public mission list and the Chapter 3 solver use different field names.
    return dict(start, id=key, label=label, profile=points, profile_points=points)


def bizjet_4zone_scenario_sets() -> list[dict[str, Any]]:
    """Pair the business jet envelope with a climb profile and its steady endpoints."""
    envelope = [
        _condition("tropical", "热带地面暴晒", 0, 0., 42., 1000., 23., skin=66.),
        _condition("standard", "标准地面", 0, 0., 15., 350., 23., skin=21.),
        _condition("climb", "爬升 6000 m", 6000, .58, -24., 850., 23.),
        _condition("cruise", "高空巡航 Ma 0.80 12500 m", 12500, .80, -56.5, 1100., 23.),
        _condition("hot-cruise", "高空热天巡航 Ma 0.82 13100 m", 13100, .82, -44., 1250., 23.),
        _condition("cold-ground", "极寒地面 −35 °C", 0, 0., -35., 0., 23., skin=-35., cold=True),
        _condition("cold-cruise", "高空冷天巡航 Ma 0.78 13700 m", 13700, .78, -68., 120., 23., cold=True),
        _condition("plateau", "高原机场 3000 m", 3000, 0., 25., 950., 23., skin=49.),
    ]
    departure = dict(envelope[1], id="departure", label="起飞前地面稳态")
    cruise = dict(envelope[3], id="level", label="高空巡航稳态")
    mission = _mission(departure, "climb-cruise", "地面起飞至高空巡航", (
        (0, 0, 0., 21., 4500., 4200.), (5, 0, .18, 22., 4900., 4400.),
        (10, 3000, .4, 6., 5100., 4200.), (16, 6000, .58, -9., 5200., 3600.),
        (22, 9500, .72, -26., 5300., 3000.), (30, 12500, .8, -32., 5200., 2400.),
        (45, 12500, .8, -31., 4900., 2200.), (60, 12500, .8, -32., 4700., 2100.),
    ))
    return [dict(id="bizjet-envelope", name="公务机全包线工况", scenarios=envelope),
            dict(id="bizjet-mission-profile", name="爬升巡航瞬态任务剖面", scenarios=[mission, departure, cruise])]


def supersonic_demo_scenario_sets() -> list[dict[str, Any]]:
    """Include the non-monotonic skin temperature during transonic acceleration and deceleration."""
    climb = _condition("climb", "亚声速爬升 Ma 0.65 6000 m", 6000, .65, -24., 960., 21.)
    mission = _mission(climb, "maneuver", "高机动瞬态加速剖面", (
        (0, 6000, .65, -5., 5900., 5050.), (8, 9500, .85, -18., 6100., 4900.),
        (14, 11000, 1.15, -5., 6300., 5100.), (18, 13000, 1.45, 25., 6500., 6100.),
        (22, 15000, 1.67, 51., 6800., 6900.), (30, 15000, 1.67, 51., 6500., 7200.),
        (38, 14000, .85, -29., 5500., 5600.), (48, 9000, .7, -23., 5200., 4300.),
        (60, 6000, .65, -5., 5200., 4100.),
    ))
    return [dict(id="supersonic-envelope", name="超声速验证机包线", scenarios=[
        _condition("hot-soak", "地面热浸", 0, 0., 40., 1050., 21., skin=65.), climb,
        _condition("transonic", "跨声速加速 Ma 1.15 11000 m", 11000, 1.15, -56.5, 1200., 21.),
        _condition("supersonic", "超声速巡航 Ma 1.67 15000 m", 15000, 1.67, -56.5, 1348., 21.),
        _condition("cold-cruise", "高空低温巡航 Ma 0.85 14000 m", 14000, .85, -65., 150., 21., cold=True),
        mission,
    ])]


def widebody_280_scenario_sets() -> list[dict[str, Any]]:
    """Cover apron extremes, long-haul flight and the first hour of a transcontinental mission."""
    ground = _condition("standard", "标准地面", 0, 0., 15., 350., 24., skin=21.)
    mission = _mission(ground, "long-haul", "长航程爬升巡航瞬态剖面", (
        (0, 0, 0., 21., 38000., 36000.), (6, 0, .18, 22., 41000., 37000.),
        (12, 2500, .42, 8., 42000., 35000.), (18, 5000, .6, -1., 42000., 31000.),
        (26, 9000, .78, -19., 43000., 22000.), (34, 11000, .82, -30., 42000., 16000.),
        (40, 11900, .85, -29., 41000., 12000.), (50, 11900, .85, -28., 39000., 11000.),
        (60, 11900, .85, -29., 39000., 11000.),
    ))
    return [dict(id="widebody-envelope", name="远程宽体全航程包线", scenarios=[
        _condition("tropical", "热带停机暴晒 45 °C", 0, 0., 45., 1050., 24., skin=69.), ground,
        _condition("climb", "爬升 5000 m", 5000, .60, -17.5, 850., 24.),
        _condition("medium-cruise", "中空巡航 Ma 0.78 9000 m", 9000, .78, -43.5, 1050., 24.),
        _condition("intercontinental", "洲际巡航 Ma 0.85 11900 m", 11900, .85, -56.5, 1180., 24.),
        _condition("polar", "极地寒流巡航 Ma 0.84 12500 m", 12500, .84, -70., 90., 24., cold=True),
        _condition("cold-ground", "高寒地面停机 −40 °C", 0, 0., -40., 0., 24., skin=-40., cold=True),
        mission,
    ])]
