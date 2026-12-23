"""Realistic parametric cabin presets and v2 migration helpers."""

from __future__ import annotations

from typing import Any, Mapping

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
                 BulkheadEntity("bulkhead:cockpit-cabin", "驾/客隔板", frame_id=frames[2].id,
                                left_zone_id=zones[0].id, right_zone_id=zones[1].id, kind="interzone", area_m2=4.0,
                                thickness_m=0.0013, conductivity_w_m_k=120.8),
                 BulkheadEntity("bulkhead:cabin-forward-cargo", "客/前货隔板", frame_id=frames[8].id,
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
        BulkheadEntity("bulkhead:radar-cockpit", "雷达舱/驾驶舱隔板", frame_id=frame_by_label["2"].id,
                       left_zone_id=zones[0].id, kind="exterior", area_m2=1.005, thickness_m=0.0016,
                       conductivity_w_m_k=0.035, insulation_m=0.030),
        BulkheadEntity("bulkhead:cockpit-cabin", "驾驶舱/客舱隔板（左）", frame_id=frame_by_label["10"].id,
                       left_zone_id=zones[0].id, right_zone_id=zones[2].id, kind="interzone", area_m2=2.3595,
                       thickness_m=0.0016, conductivity_w_m_k=0.035, insulation_m=0.030),
        BulkheadEntity("bulkhead:cockpit-fwd-cargo", "驾驶舱/前货舱隔板（右）", frame_id=frame_by_label["10"].id,
                       left_zone_id=zones[0].id, right_zone_id=zones[1].id, kind="interzone", area_m2=2.3595,
                       thickness_m=0.0016, conductivity_w_m_k=0.035, insulation_m=0.030),
        BulkheadEntity("bulkhead:fwd-cargo-cabin", "前货舱/客舱隔板", frame_id=frame_by_label["16"].id,
                       left_zone_id=zones[1].id, right_zone_id=zones[2].id, kind="interzone", area_m2=7.0477,
                       thickness_m=0.0016, conductivity_w_m_k=0.035, insulation_m=0.030),
        BulkheadEntity("bulkhead:cabin-rear-cargo", "客舱/后货舱隔板", frame_id=frame_by_label["49"].id,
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
