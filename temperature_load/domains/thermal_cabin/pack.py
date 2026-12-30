"""Isolate frozen and parametric thermal workflows behind one plugin entry point."""

from __future__ import annotations

import json
from copy import deepcopy
from dataclasses import fields, replace
from importlib.util import find_spec
from typing import TYPE_CHECKING, Any

from ...project_io import DEMO_PATH, InputError
from ...workbench.contracts import CompiledRun, DomainIdentity, Download, EntitySchema, FieldBinding, FieldSchema, Row
from ...workbench.exports import exchange_parameters, tabular_export
from ...workbench.projection import projection
from ...workbench.registry import WorkflowRegistry
from ...workbench.runtime import compact_result, run_cases, selected_cases
from ...workflow import NodeRegistry, NodeSpec, StrategyRegistry, WorkflowDefinition
from ...workflow_application import HANDOFF_WORKFLOW_ID, select_export_scope
from ...workflow_io import cabin_options, load_catalog_project
from ...workflow_parameters import parameter_catalog
from ...workflow_runtime import compact_workflow_result
from ...workflow_traces import rendered
from .catalog import historical_catalog, historical_parameters, structured_parameters
from .compatibility import HANDOFF, PARAMETRIC, HandoffAdapter
from .physics_options import physics_options_schema
from .projection import CABIN_STAGES, module_edges, view_projection
from .reports import historical_export, parametric_export

if TYPE_CHECKING:
    from .entities import ParametricCabinModel

SCENARIO_COMPATIBILITY = {"domain_id": "thermal_cabin", "required_fields": ["ambient_c"],
                          "accepts_domains": ["thermal_cabin"]}
FIELD_METADATA = {
    "id": ("标识", "", ""), "name": ("名称", "", ""), "label": ("显示名称", "", ""),
    "order": ("顺序", "", ""), "group": ("温区分组", "", ""), "metadata": ("附加信息", "", ""),
    "cabin_temperature_c": ("舱内温度", "°C", r"T_{\mathrm{cab}}"),
    "ambient_temperature_c": ("环境温度", "°C", r"T_{\mathrm{amb}}"),
    "spacing_to_next_m": ("至下一框间距", "m", r"\Delta x"),
    "height_m": ("高度", "m", "H"), "width_m": ("宽度", "m", "W"),
    "thickness_m": ("厚度", "m", r"\delta"), "perimeter_m": ("周长", "m", "P"),
    "x_m": ("轴向站位", "m", "x"), "start_frame_id": ("起始框", "", ""),
    "end_frame_id": ("终止框", "", ""), "zone_id": ("所属温区", "", ""),
    "area_mode": ("面积口径", "", ""), "area_m2": ("面积", "m²", "A"),
    "boundary_left_closed": ("计入左边界框", "", ""), "boundary_right_closed": ("计入右边界框", "", ""),
    "layer_stack_id": ("壁面层栈", "", ""), "floor_enabled": ("启用地板", "", ""),
    "conductivity_w_m_k": ("导热系数", "W/(m K)", r"\lambda"), "pitch_m": ("间距", "m", "p"),
    "profile_id": ("长桁截面", "", ""), "count": ("数量", "", "N"), "source": ("数据来源", "", ""),
    "per_string_overrides": ("逐根长桁宽度", "m", "w_i"),
    "frame_id": ("所在隔框", "", ""), "left_zone_id": ("左侧温区", "", ""),
    "right_zone_id": ("右侧温区", "", ""), "kind": ("类型", "", ""),
    "specified_ambient_c": ("指定边界温度", "°C", r"T_{\mathrm{ext}}"),
    "insulation_m": ("绝热层厚度", "m", r"\delta_{\mathrm{ins}}"),
    "emissivity": ("发射率", "", r"\varepsilon"), "segment_id": ("所属舱段", "", ""),
    "fraction": ("面积占比", "", "f"), "optical_count": ("光学数量", "", r"N_{\mathrm{opt}}"),
    "optical_area_m2": ("单窗光学面积", "m²", r"A_{\mathrm{opt}}"),
    "transmittance": ("透射率", "", r"\tau"), "normal": ("法向量", "", r"\vec{n}"),
    "model": ("地板模型", "", ""), "project_floor_enabled": ("工程地板开关", "", ""),
    "segment_floor_enabled": ("舱段地板开关", "", ""), "branch_enabled": ("地板分支开关", "", ""),
    "insulation_conductivity_w_m_k": ("绝热层导热系数", "W/(m K)", r"\lambda_{\mathrm{ins}}"),
    "beam_u": ("地板梁参数", "", "u"), "beam_length_m": ("梁长", "m", "L"),
    "beam_conductivity_w_m_k": ("梁导热系数", "W/(m K)", r"\lambda_{\mathrm{b}}"),
    "carpet_enabled": ("启用地毯", "", ""), "carpet_thickness_m": ("地毯厚度", "m", r"\delta_{\mathrm{c}}"),
    "carpet_conductivity_w_m_k": ("地毯导热系数", "W/(m K)", r"\lambda_{\mathrm{c}}"),
    "u": ("地板梁参数（别名）", "", "u"), "L": ("梁长（别名）", "m", "L"),
    "lambda_": ("梁导热系数（别名）", "W/(m K)", r"\lambda_{\mathrm{b}}"),
    **{f"a{i}_m2": (f"梁分区面积 {i}", "m²", f"A_{i}") for i in range(1, 5)},
    **{f"A{i}": (f"梁分区面积 {i}（别名）", "m²", f"A_{i}") for i in range(1, 5)},
    "density_kg_m3": ("密度", "kg/m³", r"\rho"),
    "specific_heat_j_kg_k": ("比热容", "J/(kg K)", "c_p"),
    **{key: (title, "", "") for key, title in (
        ("zones", "温区"), ("frames", "隔框"), ("segments", "舱段"), ("stringer_profiles", "长桁截面"),
        ("stringer_runs", "长桁分布"), ("bulkheads", "隔板"), ("bands", "分带"), ("windows", "透明面"),
        ("floors", "地板"), ("materials", "材料"), ("layer_stacks", "层栈"), ("ducts", "风管"),
        ("internal_radiations", "舱内辐射"), ("deicing_systems", "防冰系统"), ("leakage_paths", "泄漏通道"),
    )},
}

PARAMETRIC_ID = "parametric-cabin"
PARAMETRIC_NODE = "thermal.parametric"
PARAMETRIC_STAGE_SPECS = (
    ("geometry", "parametric.geometry", "飞机本体与几何闭合", "geometry", "net_area_m2", "m²"),
    ("boundary", "parametric.boundary", "环境工况与边界推导", "boundary", "outer_temp_c", "°C"),
    ("wall", "parametric.wall", "围护壁面与框桁", "structure", "wall_w", "W"),
    ("floor_bulkhead", "parametric.floor_bulkhead", "气密地板与隔板", "structure", "floor_bulkhead_w", "W"),
    ("glazing_solar", "parametric.glazing_solar", "透明面与太阳辐射", "glazing", "glazing_solar_w", "W"),
    ("internal", "parametric.internal", "舱内人员与设备", "loads", "internal_w", "W"),
    ("balance", "parametric.balance", "分舱热平衡与 UA", "loads", "total_w", "W"),
)
PARAMETRIC_NODE_TYPES = {node_type for _, node_type, *_ in PARAMETRIC_STAGE_SPECS}
PARAMETRIC_STAGES = (("geometry", "boundary"), ("wall", "floor_bulkhead", "glazing_solar", "internal"), ("balance",))
PARAMETRIC_LINKS = module_edges(*(key for key, *_ in PARAMETRIC_STAGE_SPECS))
PARAMETRIC_EDGES = tuple({"from": edge["source"], "to": edge["target"]} for edge in PARAMETRIC_LINKS)
PARAMETRIC_METRICS = [
    ("total_w", "总热载荷", "W"),
    ("wall_w", "外壁与框桁", "W"),
    ("floor_bulkhead_w", "地板与隔板", "W"),
    ("glazing_solar_w", "透明面与太阳", "W"),
]
PARAMETRIC_COLUMNS = [
    ("scenario_id", "工况 ID", ""),
    ("label", "工况", ""),
    ("mode", "模式", ""),
    ("altitude_m", "高度", "m"),
    ("ambient_c", "环境温度", "°C"),
    ("cabin_c", "舱内温度", "°C"),
    ("outer_temp_c", "边界外温", "°C"),
    ("wall_w", "外壁与框桁", "W"),
    ("floor_bulkhead_w", "地板与隔板", "W"),
    ("glazing_solar_w", "透明面与太阳", "W"),
    ("internal_w", "内部热源", "W"),
    ("total_w", "总热载荷", "W"),
    ("ua_total_w_k", "等效热导 UA", "W/K"),
]


def _parametric_node_specs() -> list[Row]:
    """Build catalog NodeSpec dictionaries for the dual-root parametric flow plus legacy balance alias."""
    specs = []
    for _, node_type, title, category, out_name, out_unit in PARAMETRIC_STAGE_SPECS:
        item = NodeSpec(node_type, title, category, out_name).to_dict()
        item["outputs"] = [{"name": out_name, "label": title, "unit": out_unit}]
        specs.append(item)
    legacy = NodeSpec(PARAMETRIC_NODE, "多温区热平衡", "loads", "total_w").to_dict()
    legacy["outputs"] = [{"name": "total_w", "label": "总热载荷", "unit": "W"}]
    specs.append(legacy)
    return specs


def _parametric_default_graph() -> Row:
    """Return the canonical 3-stage, 7-module left-to-right DAG for parametric cabin projects."""
    return {
        "id": PARAMETRIC_ID,
        "version": 1,
        "nodes": [{"id": node_id, "type": node_type} for node_id, node_type, *_ in PARAMETRIC_STAGE_SPECS],
        "edges": [dict(edge) for edge in PARAMETRIC_EDGES],
        "strategies": {},
    }


def parametric_available() -> bool:
    """Distinguish an absent optional profile from errors inside an installed solver."""
    return all(find_spec(f"{__package__}.{name}") is not None for name in ("parametric_run", "presets"))


def _airliner_workbench_model(model: ParametricCabinModel) -> ParametricCabinModel:
    """Separate the forward and main passenger sections without changing reference temperatures."""
    cabin = next(zone for zone in model.zones if zone.id == "zone:cabin")
    forward = replace(cabin, id="zone:cabin-fwd", name="客舱前段")
    zones = [zone for zone in model.zones if zone != cabin]
    zones[cabin.order:cabin.order] = [forward, replace(cabin, name="客舱主段")]
    return replace(
        model, name="78 座客机",
        zones=tuple(replace(zone, order=i) for i, zone in enumerate(zones)),
        segments=tuple(replace(seg, zone_id=forward.id) if seg.id == "segment:cabin-fwd" else seg
                       for seg in model.segments),
        bulkheads=tuple(replace(bh, right_zone_id=forward.id, name="驾驶舱与客舱前段隔板（左）")
                        if bh.id == "bulkhead:cockpit-cabin" else bh for bh in model.bulkheads),
    )


def parametric_catalog() -> Row:
    """Build genuine v3 projects from the optional model factories and public conditions."""
    view = projection(
        CABIN_STAGES,
        [(index, key, title, [node_type, PARAMETRIC_NODE] if key == "balance" else [node_type])
         for index, group in enumerate(PARAMETRIC_STAGES, 1)
         for key, node_type, title, *_ in PARAMETRIC_STAGE_SPECS if key in group],
        PARAMETRIC_METRICS,
        PARAMETRIC_COLUMNS,
        [("maximum", "最大负荷", "total_w", "max"), ("minimum", "最小负荷", "total_w", "min")],
        ["docx", "html", "csv", "json"],
        view_projection()["ui_slots"],
    )
    # Older documents may omit stages that still have calculated per-case outputs.
    for module, spec in zip(view["modules"], PARAMETRIC_STAGE_SPECS, strict=True):
        module["fallback_metric"] = {"key": spec[4], "unit": spec[5]}
    view["module_edges"] = deepcopy(PARAMETRIC_LINKS)
    view["replace_real_edges"] = True
    specs = _parametric_node_specs()
    spec_by_type = {item["type"]: item for item in specs}
    result = {"physics_profile": PARAMETRIC, "physics_options_schema": physics_options_schema(),
              "node_catalog": specs, "entity_schemas": [],
              "scenario_compatibility": deepcopy(SCENARIO_COMPATIBILITY),
              "view_projection": view, "presets": []}
    if not parametric_available():
        return {**result, "diagnostics": ["parametric_cabin_v1 尚未就绪，需要 parametric_run 与 presets 模块"]}
    from . import entities, presets

    for key, label, entity in (
        ("zones", "温区", entities.ZoneEntity), ("frames", "隔框", entities.FrameEntity),
        ("segments", "舱段", entities.SegmentEntity), ("stringer_profiles", "长桁截面", entities.StringerProfile),
        ("stringer_runs", "长桁分布", entities.StringerRun), ("bulkheads", "隔板", entities.BulkheadEntity),
        ("bands", "分带", entities.BandEntity), ("windows", "透明面", entities.WindowEntity),
        ("floors", "地板", entities.FloorEntity), ("materials", "材料", entities.MaterialSpec),
    ):
        columns = []
        for field in fields(entity):
            kind = str(field.type).split(" | ")[0]
            if kind not in ("str", "int", "bool", "float"):
                continue
            title, unit, _ = FIELD_METADATA[field.name]
            columns.append(FieldSchema(field.name, title, FieldBinding("entity", field.name, key), unit,
                                       type={"str": "string", "bool": "boolean", "int": "integer"}.get(kind, "number"),
                                       required="None" not in str(field.type)))
        schema = EntitySchema(key, label, tuple(columns)).to_dict()
        for column in schema["fields"]:
            column["symbol"] = FIELD_METADATA[column["name"]][2]
        result["entity_schemas"].append(schema)
    handoff = load_catalog_project(DEMO_PATH.with_name("handoff_cabin_20261220.json"))
    graph = _parametric_default_graph()
    # The single-zone case uses the published free-stream conditions in example_3_1.
    textbook = [{"id": "supersonic", "name": "教材例 3-1 飞行条件", "scenarios": [
        {"id": "cruise", "label": "超声速巡航", "mach": 1.67, "altitude_m": 15000,
         "ambient_c": 216.65 - 273.15, "cabin_c": 21.0}]}]
    migrated = presets.migrate_v2_handoff_to_v3(handoff)
    names = {"cockpit": "驾驶舱", "cabin": "客舱"}
    migrated = replace(migrated, zones=tuple(replace(z, name=names.get(z.name, z.name)) for z in migrated.zones))
    for model, label, role, groups in (
        (migrated, "交接包参数化迁移", "internal_fixture", handoff["scenario_sets"]),
        (presets.example_3_1_preset(), "教材例 3-1 单座舱", "internal_fixture", textbook),
        (presets.regional_4zone_preset(), "四温区支线客机", "internal_fixture", handoff["scenario_sets"]),
        (_airliner_workbench_model(presets.airliner_78_preset()), "78 座客机",
         "aircraft_baseline", presets.airliner_78_scenario_sets()),
        (presets.bizjet_4zone_preset(), "四温区远程公务机", "aircraft_baseline", presets.bizjet_4zone_scenario_sets()),
        (presets.supersonic_demo_preset(), "超声速单座验证机", "aircraft_baseline", presets.supersonic_demo_scenario_sets()),
        (presets.widebody_280_preset(), "280 座远程宽体客机", "aircraft_baseline", presets.widebody_280_scenario_sets()),
    ):
        project = {"schema_version": 3, "domain_id": "thermal_cabin", "physics_profile": PARAMETRIC,
                   "model": json.loads(json.dumps(model.to_dict())), "workflow": deepcopy(graph),
                   "scenario_sets": deepcopy(groups)}
        if len(groups) > 1:
            project["default_scenario_set_id"] = groups[0]["id"]
        enriched_nodes = [{**spec_by_type[node["type"]], **node, "enabled": True} for node in graph["nodes"]]
        result["presets"].append({"id": model.id, "title": label, "subtitle": "", "catalog_role": role,
            "physics_options_schema": physics_options_schema(),
            "scenario_compatibility": deepcopy(SCENARIO_COMPATIBILITY), "schema_version": 3, "workflow": {
            **deepcopy(graph), "nodes": enriched_nodes}, "default_project": project,
            "default_scenario_set_id": project["scenario_sets"][0]["id"]})
    return result


def _aircraft_inputs(project: Row) -> Row:
    """Expand Chapter 3 load rows for the vnext validator without rewriting the aircraft."""
    model = project["model"]
    loads = model.get("internal_loads")
    if not isinstance(loads, list):
        return project
    rows = []
    for row in loads:
        if isinstance(row, dict) and any(row.get(k) is not None for k in ("rated_power_w", "activity_level", "sensible_w_per_person")):
            row = {**row}
            for k, default in (("people_count", 0), ("per_person_w", 0.), ("equipment_w", 0.)):
                if row.get(k) is None:
                    row[k] = default
        rows.append(row)
    return {**project, "model": {**model, "internal_loads": rows}}


class ParametricAdapter:
    """Map the optional dynamic model API onto the public workflow result contract."""

    def __init__(self, project: Row, workflow: Row) -> None:
        """Import only on selection and resolve all station references before calculation."""
        if not parametric_available():
            raise InputError("parametric_cabin_v1 尚未就绪，需要 parametric_run 与 presets 模块")
        from .entities import ParametricCabinModel
        from .geometry import segment_lengths
        from .parametric_run import ParametricCabinRun

        self.project, self.workflow = project, workflow
        self.physics_options = cabin_options(workflow)
        if any(group.get("domain_id", "thermal_cabin") != "thermal_cabin" for group in project["scenario_sets"]):
            raise InputError("工况组与座舱热载荷域不兼容")
        graph = WorkflowDefinition.from_dict(workflow)
        if graph.strategies:
            raise InputError("该参数化求解器不支持外部策略覆写")
        legacy_single = len(graph.nodes) == 1 and graph.nodes[0]["type"] == PARAMETRIC_NODE and not graph.edges
        stage_types = [node["type"] for node in graph.nodes]
        types = set(stage_types)
        legacy_six = types == PARAMETRIC_NODE_TYPES - {"parametric.internal"}
        if not legacy_single and (len(types) != len(stage_types) or not (legacy_six or types == PARAMETRIC_NODE_TYPES)):
            raise InputError("Expected canonical 3-stage parametric workflow or a supported legacy graph")
        if any(node.get("enabled", True) is not True for node in graph.nodes):
            raise InputError("All parametric workflow stages are required")
        if legacy_single:
            self.nodes = list(graph.nodes)
        else:
            node_by_type = {node["type"]: node for node in graph.nodes}
            ids = {key: node_by_type[kind]["id"] for key, kind, *_ in PARAMETRIC_STAGE_SPECS if kind in types}
            links = [(edge["from"], edge["to"]) for edge in PARAMETRIC_EDGES]
            if legacy_six:
                # Only recognize the exact historical serialization at the import boundary.
                links = [("boundary", "geometry"), *((a, b) for a, b in links if a not in ("boundary", "internal"))]
            expected_edges = {(ids[a], ids[b]) for a, b in links}
            actual_edges = [(edge["from"].partition(".")[0], edge["to"].partition(".")[0]) for edge in graph.edges]
            if len(actual_edges) != len(expected_edges) or set(actual_edges) != expected_edges:
                raise InputError("Parametric workflow edges do not match the canonical DAG topology")
            self.nodes = [node_by_type[kind] for _, kind, *_ in PARAMETRIC_STAGE_SPECS if kind in types]
        self.node = next((n for n in self.nodes if n["type"] in ("parametric.balance", PARAMETRIC_NODE)), self.nodes[-1])
        self.legacy_single = legacy_single
        self.vnext = project["model"].get("model_version") == "vnext-1"
        self.diagnostics: list[Row] = []
        if self.vnext:
            from .vnext import compile_vnext_to_parametric, resolve_aircraft_project

            inputs = _aircraft_inputs(project)
            report = resolve_aircraft_project(inputs, options=self.physics_options)
            self.diagnostics = [{**d, "field_path": d["path"]} for d in report["diagnostics"]]
            if not report["valid"] and not any(g["scenarios"] for g in project["scenario_sets"]):
                # Permit reopening drafts. Calculation and planning still require a complete model.
                self.run = None
                return
            model = compile_vnext_to_parametric(inputs["model"], report=report)
            if self.physics_options["methods"]["partition"] == "textbook_edge_fin_3_43":
                # The compatibility projection collapses both materials into one conductivity.
                model = replace(model, bulkheads=tuple(replace(b, metadata={
                    "metal_conductivity_w_m_k": p.get("conductivity_w_m_k"),
                    "insulation_conductivity_w_m_k": p.get("insulation_k"),
                    **({"fin_length_m": p["fin_length_m"]} if "fin_length_m" in p else {}),
                    **b.metadata}) for b, p in zip(model.bulkheads, model.aircraft["partitions"], strict=True)))
        else:
            if any(not g["scenarios"] for g in project["scenario_sets"]):
                raise InputError("工况包不能为空")
            source = project["model"]
            # Older typed entities store extension fields in metadata, while editors use flat JSON.
            expanded = dict(source)
            for table, optional in (
                ("segments", ("outer_surface", "ventilation", "internal_radiations")),
                ("windows", ("layers", "optical_layers", "secondary_inward_fraction", "inner_secondary_heat_fraction")),
                ("bulkheads", ("metal_thickness_m", "metal_conductivity_w_m_k", "insulation_thickness_m",
                               "insulation_conductivity_w_m_k", "perimeter_m", "fin_length_m", "adjacent_h_w_m2_k")),
            ):
                expanded[table] = [{**row, "metadata": {**row.get("metadata", {}),
                    **{key: row[key] for key in optional if key in row}}} for row in source.get(table, ())]
            if "internal_loads" in source:
                expanded["metadata"] = {**source.get("metadata", {}), "internal_loads_w": {
                    row.get("id", f"internal:{i}"): row for i, row in enumerate(source["internal_loads"])}}
            model = ParametricCabinModel.from_dict(expanded)
        segment_ids = {seg.id for seg in model.segments}
        zone_ids = {z.id for z in model.zones}
        for seg in model.segments:
            if seg.zone_id not in zone_ids:
                raise InputError(f"Segment {seg.id!r} references unknown zone {seg.zone_id!r}")
        for floor in model.floors:
            if floor.segment_id not in segment_ids:
                raise InputError(f"Floor {floor.id!r} references unknown segment {floor.segment_id!r}")
        for window in model.windows:
            if window.segment_id not in segment_ids:
                raise InputError(f"Window {window.id!r} references unknown segment {window.segment_id!r}")
        self.run = ParametricCabinRun(model, physics_options=self.physics_options)
        self.lengths = segment_lengths(self.run.model)

    def _selection(self, options: Row) -> Row:
        """Honor an explicit project default when a multi-set catalog project is opened on its own."""
        if options.get("scenario_set_id") is None and len(self.project["scenario_sets"]) > 1:
            return {**options, "scenario_set_id": self.project.get("default_scenario_set_id")}
        return options

    def plan(self, **options: Any) -> Row:
        """Expose geometry and optionally observe actual heat balances."""
        _, rows = selected_cases(self.project, **self._selection(options))
        if not rows:
            raise InputError("请补充计算工况")
        if options.get("comparison_enabled") is not False and options.get("compare_strategies") is not None:
            raise InputError("该参数化求解器只支持按工况对比")
        if options.get("validation_mode") == "observed":
            for row in rows:
                self.execute_case(row)
        order = [node["id"] for node in self.nodes]
        report = {"valid": True, "warnings": [], "errors": [], "execution_order": order,
                  "branch_states": {node_id: "active" for node_id in order}}
        if self.legacy_single:
            stages = [{"id": "stage-1", "node_ids": order}]
        else:
            by_type = {node["type"]: node["id"] for node in self.nodes}
            stages = [
                {"id": f"stage-{index}", "node_ids": [by_type["parametric." + key] for key in group
                                                       if "parametric." + key in by_type]}
                for index, group in enumerate(PARAMETRIC_STAGES, 1)
            ]
        if self.vnext:
            report.update(diagnostics=self.diagnostics, warnings=[d["message"] for d in self.diagnostics])
        return {**report, "plan": {**report, **self.run.plan(), "nodes": self.nodes, "stages": stages}}

    def execute_case(self, scenario: Row) -> Row:
        """Keep individual entity traces and publish real per-stage module metrics and traces."""
        if self.run is None:
            raise InputError("请补充机型参数和计算工况")
        from .parametric_run import CH3_CHANNELS

        case = self.run.execute_case(scenario)
        records = {}
        for item in ([] if self.vnext else case["node_traces"]):
            key = item["node_id"]
            records[key] = {**item, "node_type": key.partition(":")[0], "formula_text": item["formula"],
                            "formula_mathml": rendered(item["formula"])}
        phys = case["physical_outputs"]
        model = self.run.model
        node_by_type = {node["type"]: node["id"] for node in self.nodes}
        channels = {}
        for source in case["sankey"]["sources"]:
            if source["id"] == "internal" and "parametric.internal" in node_by_type:
                source.update(node_id="internal", port="internal_w")
            stage = "parametric." + source["node_id"]
            source["node_id"] = node_by_type.get(stage, self.node["id"])
            if self.legacy_single or stage not in node_by_type:
                source["port"] = "total_w"
            channels[source["id"]] = source["total_w"]
        wall_w = channels["net_skin"] + channels["rib"]
        floor_w, bulkhead_w = channels["floor"], channels["bulkhead_ext"]
        floor_bulkhead_w = floor_w + bulkhead_w + channels.get("bulkhead_edge", 0.)
        glazing_solar_w = channels["glazing"] + channels["solar"]
        internal_w = channels.get("internal", 0.0) + sum(channels.get(k, 0.) for k in CH3_CHANNELS if k != "bulkhead_edge")
        net_area_m2 = sum(row["net_skin_area_m2"] for row in phys["segments"].values())
        outer_temp_c = case["outer_temp_c"]
        total = case["final_totals"]["total_w"]

        def item(name: str, label: str, symbol: str, value: float, unit: str = "W") -> Row:
            """Describe a measured or computed scalar independently of its machine key."""
            return {"name": name, "label": label, "symbol": symbol, "value": value, "unit": unit}

        def stage(kind: str, group: str, formula: str, inputs: list[Row], output: Row) -> None:
            """Bind an algebraic trace to the selected graph instance and its public output."""
            node_type = "parametric." + kind
            if self.legacy_single and kind == "balance":
                node_type = PARAMETRIC_NODE
            if node_type not in node_by_type:
                return
            node_id = node_by_type[node_type]
            records[node_id] = {
                "node_id": node_id, "node_type": node_type, "title": group, "status": "passed",
                "inputs": inputs, "inputs_grouped": [{"group": group, "items": inputs}],
                "formula_text": formula, "formula_mathml": rendered(formula),
                "symbols": [{"symbol": term["symbol"], "description": term["label"], "unit": term["unit"]}
                            for term in [*inputs, output]],
                "substitutions": [{key: term[key] for key in ("symbol", "label", "value", "unit")} for term in inputs],
                "outputs": [output], "iterations": [],
            }

        boundary = phys["outer_temperature_source"]
        op = phys.get("operating_point") if isinstance(phys.get("operating_point"), dict) else {}
        is_flight_recovery = boundary == "flight_recovery" or boundary.startswith("flight_recovery_")
        if boundary == "ground_envelope" or is_flight_recovery:
            ambient = op["ambient_c"] if op.get("ambient_c") is not None else scenario.get("ambient_temperature_c", scenario.get("ambient_c"))
            boundary_inputs = [item("ambient_c", "环境温度", "T_a", ambient, "°C")]
            if is_flight_recovery:
                from ...handoff import recovery_factor

                factor = (
                    op["recovery_factor_effective"]
                    if op.get("recovery_factor_effective") is not None
                    else (.18 if scenario.get("cold") else recovery_factor(scenario.get("altitude_m") or 0.))
                )
                mach = op["mach"] if op.get("mach") is not None else scenario.get("mach")
                boundary_inputs.extend([item("mach", "马赫数", "Ma", mach, ""),
                                        item("recovery_factor", "恢复因子", "f", factor, "")])
                if op.get("r_equiv") is not None:
                    boundary_inputs.append(item("r_equiv", "等效恢复系数", r"r_{\mathrm{equiv}}", op["r_equiv"], ""))
                if op.get("ambient_mode") == "isa_offset" and op.get("isa_delta_c") is not None:
                    boundary_inputs.append(item("isa_delta_c", "ISA 温偏", r"\Delta T_{\mathrm{ISA}}", op["isa_delta_c"], "K"))
                if op.get("speed_mode") not in (None, "mach") and op.get("tas_ms") is not None:
                    boundary_inputs.append(item("tas_ms", "真空速", "V", op["tas_ms"], "m/s"))
                formula = r"T_s = (T_a + 273.15)(1 + f Ma^2) - 273.15"
            else:
                formula = r"T_s = T_a" if scenario.get("cold") else r"T_s = T_a + (17.136 - 0.0009 h / 0.3048) / 1.8"
        elif boundary == "explicit_skin_c":
            boundary_inputs = [item("skin_c", "指定蒙皮温度", r"T_{\mathrm{skin}}", outer_temp_c, "°C")]
            formula = r"T_{\mathrm{ext}} = T_{\mathrm{skin}}"
        else:
            ambient = op["ambient_c"] if op.get("ambient_c") is not None else scenario.get("ambient_temperature_c", scenario.get("ambient_c"))
            boundary_inputs = [item("ambient_c", "环境温度", r"T_{\mathrm{amb}}", ambient, "°C")]
            formula = r"T_{\mathrm{ext}} = T_{\mathrm{amb}}"
            if boundary == "adiabatic_recovery":
                mach = op["mach"] if op.get("mach") is not None else (scenario.get("mach") or 0.)
                if op.get("recovery_factor_effective") is not None:
                    factor = op["recovery_factor_effective"]
                    r_equiv = op.get("r_equiv", factor / 0.2)
                    boundary_inputs.extend([
                        item("mach", "马赫数", r"\mathrm{Ma}", mach, ""),
                        item("recovery_factor", "集总恢复因子", "f", factor, ""),
                        item("r_equiv", "等效恢复系数", r"r_{\mathrm{equiv}}", r_equiv, ""),
                    ])
                    formula = r"T_{\mathrm{skin}} = (T_{\mathrm{env}} + 273.15)(1 + f \mathrm{Ma}^2) - 273.15"
                else:
                    factor = scenario.get("recovery_factor") or 0.89
                    boundary_inputs.extend([
                        item("mach", "马赫数", r"\mathrm{Ma}", mach, ""),
                        item("recovery_factor", "温度恢复系数", "r", factor, ""),
                    ])
                    formula = r"T_{\mathrm{ext}} = (T_{\mathrm{amb}} + 273.15)(1 + 0.2 r \mathrm{Ma}^2) - 273.15"
        if boundary in ("adiabatic_radiation_3_68", "coupled_balance_3_67"):
            formula = r"h_o(T_r-T_s) + \epsilon \sigma (T_{sky}^4-T_s^4) + \alpha q_s = "
            formula += r"K(T_s-T_c)" if boundary == "coupled_balance_3_67" else "0"
            for sid, solution in phys["skin_balances_by_id"].items():
                boundary_inputs.extend([
                    item(sid + ":recovery", "恢复温度", "T_r", solution["recovery_c"], "°C"),
                    item(sid + ":exterior", "外表面对流系数", "h_o", solution["exterior_h"]["h_o_w_m2_k"], "W/(m² K)"),
                    item(sid + ":skin", "蒙皮温度", "T_s", solution["skin_temperature_c"], "°C"),
                    item(sid + ":residual", "热平衡残差", "R", solution["residual_w_m2"], "W/m²"),
                ])
        altitude_val = op["altitude_m"] if op.get("altitude_m") is not None else scenario.get("altitude_m")
        if altitude_val is not None:
            boundary_inputs.append(item("altitude_m", "飞行高度", "h", altitude_val, "m"))
        stage("boundary", "工况边界", formula, boundary_inputs,
              item("outer_temp_c", "边界外温", r"T_{\mathrm{ext}}", outer_temp_c, "°C"))

        geometry = [item("frame_count", "隔框总数", r"N_{\mathrm{frame}}", len(model.frames), ""),
                    item("segment_count", "舱段总数", r"N_{\mathrm{seg}}", len(model.segments), ""),
                    item("zone_count", "温区总数", r"N_{\mathrm{zone}}", len(model.zones), ""),
                    item("opaque_area_m2", "蒙皮面积（含框桁）", r"A_{\mathrm{opaque}}",
                         sum(row["area_m2"] for row in phys["segments"].values()), "m²")]
        wall_inputs = []
        for i, seg in enumerate(model.segments, 1):
            row = phys["segments"][seg.id]
            label = seg.name or f"舱段 {i}"
            geometry.append(item(seg.id, label + "净蒙皮面积", rf"A_{{\mathrm{{skin}},{i}}}", row["net_skin_area_m2"], "m²"))
            wall_inputs.extend([
                item(seg.id + ":skin", label + "净蒙皮", rf"Q_{{\mathrm{{skin}},{i}}}", row["skin_heat_w"]),
                item(seg.id + ":rib", label + "框桁肋片", rf"Q_{{\mathrm{{rib}},{i}}}", row["rib_heat_w"]),
            ])
        stage("geometry", "几何统计", r"A_{\mathrm{skin}} = \sum_i A_{\mathrm{skin},i}", geometry,
              item("net_area_m2", "净蒙皮面积", r"A_{\mathrm{skin}}", net_area_m2, "m²"))
        wall = item("wall_w", "外壁与框桁传热", r"Q_{\mathrm{wall}}", wall_w)
        stage("wall", "各舱段传热", r"Q_{\mathrm{wall}} = \sum_i (Q_{\mathrm{skin},i} + Q_{\mathrm{rib},i})",
              wall_inputs, wall)
        floor_bulkhead = item("floor_bulkhead_w", "地板与隔板合计", r"Q_{\mathrm{fb}}", floor_bulkhead_w)
        vent_terms = []
        vent_heat = 0.
        for sid, segment in phys["segments"].items():
            paths = segment.get("bands") or [{"fraction": 1., "gap_solver": segment.get("gap_solver", {})}]
            for band in paths:
                flow = band["gap_solver"].get("ventilation")
                if flow is not None:
                    area = segment["net_skin_area_m2"] * band["fraction"]
                    flux = band["gap_solver"]["heat_flux_w_m2"]
                    vent_terms.extend([item(sid + ":area", "夹层面积", "A", area, "m²"),
                                       item(sid + ":flow", "通风质量流量", "q_m", flow["flow_mass_kg_s"], "kg/s"),
                                       item(sid + ":flux", "向舱热流密度", "q", flux, "W/m²")])
                    vent_heat += area * flux
        if vent_terms:
            node_by_type["parametric.ventilated_gap"] = "ventilated_gap"
            stage("ventilated_gap", "通风夹层传热", r"Q_v = \sum_i A_i q_i", vent_terms,
                  item("ventilated_gap_w", "通风夹层传热（已计入外壁）", "Q_v", vent_heat))
        if "transient_series" in case:
            node_by_type["parametric.transient"] = "transient"
            series = case["transient_series"]
            stage("transient", "瞬态温升", r"\Delta T_c = T_{c,f} - T_{c,0}", [
                item("initial_cabin_c", "初始舱温", "T_{c,0}", series["points"][0]["cabin_temp_c"], "°C"),
                item("final_cabin_c", "最终舱温", "T_{c,f}", series["summary"]["final_cabin_c"], "°C"),
            ], item("delta_t_cabin_k", "舱温变化", r"\Delta T_c", series["summary"]["delta_t_cabin_k"], "K"))
            records["transient"]["solver"] = series["solver"]
        extra_terms = {}
        operands = {
            "internal_radiation": (("h_r_w_m2_k", "辐射换热系数", "h_r", "W/(m² K)"), ("area_m2", "辐射面积", "A", "m²"),
                                   ("view_factor", "角系数", "F", ""), ("t_source_c", "辐射面温度", "T_1", "°C"),
                                   ("t_target_c", "接收面温度", "T_2", "°C")),
            "anti_icing": (("inward_fraction", "向舱比例", "f", ""), ("jet_heat_w", "射流热量", "Q_j", "W"),
                           ("electric_heat_w", "电热功率", "P", "W")),
            "leakage": (("mass_flow_kg_s", "漏气质量流量", "q_m", "kg/s"), ("direction_sign", "方向符号", "s", ""),
                        ("cp", "定压比热容", "c_p", "J/(kg K)"), ("cabin_c", "舱内温度", "T_c", "°C"),
                        ("boundary_c", "泄漏边界温度", "T_L", "°C")),
            "bulkhead_edge": (("eta_b", "肋片效率", r"\eta_b", ""), ("skin_c", "蒙皮温度", "T_s", "°C"),
                              ("cabin_c", "舱内温度", "T_c", "°C")),
        }
        for key, (table, title, equation) in CH3_CHANNELS.items():
            if key not in channels:
                continue
            node_by_type["parametric." + key] = key
            terms = [item(uid + ":" + name, label, symbol, row[name], unit)
                     for uid, row in phys[table].items() for name, label, symbol, unit in operands[key]]
            extra_terms[key] = item(key + "_w", title, equation.split(" = ")[0], channels[key])
            stage(key, title, equation, terms, extra_terms[key])
        edge = extra_terms.get("bulkhead_edge")
        floor_formula = r"Q_{\mathrm{fb}} = Q_{\mathrm{floor}} + Q_{\mathrm{bh}}" + (" + Q_b" if edge else "")
        stage("floor_bulkhead", "地板与外端隔板", floor_formula, [
            item("floor_w", "气密地板传热", r"Q_{\mathrm{floor}}", floor_w),
            item("bulkhead_w", "外端隔板传热", r"Q_{\mathrm{bh}}", bulkhead_w),
        ] + ([edge] if edge else []), floor_bulkhead)
        windows = []
        for i, win in enumerate(model.windows, 1):
            row = phys["windows_by_id"][win.id]
            label = win.name or f"透明面 {i}"
            windows.extend([
                item(win.id + ":glazing", label + "导热", rf"Q_{{\mathrm{{cond}},{i}}}", row["conduction_w"]),
                item(win.id + ":solar", label + "太阳透射", rf"Q_{{\mathrm{{solar}},{i}}}", row["solar_w"]),
            ])
        glazing = item("glazing_solar_w", "透明面与太阳合计", r"Q_{\mathrm{glz}}", glazing_solar_w)
        stage("glazing_solar", "各透明面换热", r"Q_{\mathrm{glz}} = \sum_i (Q_{\mathrm{cond},i} + Q_{\mathrm{solar},i})",
              windows or [item("window_count", "透明面数量", "N", 0, "")], glazing)
        optical_terms = [item(uid + ":" + key, title, symbol, row[key]) for uid, row in phys["windows_by_id"].items()
                         if "tau_eff" in row for key, title, symbol in (("transmitted_w", "直接透射热流", "Q_t"),
                                                                       ("secondary_inward_w", "二次向舱放热", "Q_a"))]
        if optical_terms:
            node_by_type["parametric.glazing_optics"] = "glazing_optics"
            stage("glazing_optics", "多层透明面光学", r"Q_s = \sum_i (Q_{t,i}+Q_{a,i})", optical_terms,
                  item("solar_w", "太阳向舱热流", "Q_s", channels["solar"]))
        loads = list(phys["internal_loads_by_id"].values())
        internal = item("internal_w", "内部热源", r"Q_{\mathrm{int}}", internal_w)
        stage("internal", "舱内人员与设备", r"Q_{\mathrm{int}} = \sum_i Q_{\mathrm{int},i}", [
            item(row["id"], f"内部热源 {index}", rf"Q_{{\mathrm{{int}},{index}}}", row["heat_w"])
            for index, row in enumerate(loads, 1)
        ] + [value for key, value in extra_terms.items() if key != "bulkhead_edge"]
          or [item("source_count", "内部热源数量", "N", 0, "")], internal)
        stage("balance", "分项热载荷", r"Q_{\mathrm{total}} = Q_{\mathrm{wall}} + Q_{\mathrm{fb}} + Q_{\mathrm{glz}} + Q_{\mathrm{int}}",
              [wall, floor_bulkhead, glazing, internal],
              item("total_w", "总热载荷", r"Q_{\mathrm{total}}", total))
        if self.vnext:
            node_by_type.update({"parametric." + key: key for key in ("net_skin", "rib", "floor", "glazing")})
            for key, label, field, symbol in (("net_skin", "净蒙皮传热", "skin_heat_w", "s"),
                                              ("rib", "框桁传热", "rib_heat_w", "r")):
                terms = [item(s.id, s.name, rf"Q_{{{symbol},{i}}}", phys["segments"][s.id][field])
                         for i, s in enumerate(model.segments, 1)]
                stage(key, label, rf"Q_{symbol} = \sum_i Q_{{{symbol},i}}", terms,
                      item(key + "_w", label, "Q_" + symbol, channels[key]))
                for sid, row in phys["segments"].items():
                    for band in row["bands"]:
                        paths = [band["gap_solver"]] if key == "net_skin" else band["rib_paths"]
                        for path in paths:
                            records[key]["iterations"].extend(
                                dict(segment_id=sid, band_id=band["id"], fin_height_m=path.get("fin_height_m"), **step)
                                for step in path["iterations"])
            floors = list(phys["floors_by_id"].values())
            stage("floor", "地板双通道", r"Q_f = Q_p + Q_b", [
                item("panel_w", "地板夹层", "Q_p", sum(f["panel_w"] for f in floors)),
                item("beam_w", "地板梁", "Q_b", sum(f["beam_w"] for f in floors))],
                item("floor_w", "地板传热", "Q_f", sum(f["total_w"] for f in floors)))
            records["floor"]["iterations"] = [dict(floor_id=f["floor_id"], **step) for f in floors for step in f["iterations"]]
            stage("glazing", "透明面导热", r"Q_g = \sum_i U_i A_i (T_s - T_{c,i})",
                  [term for term in windows if term["name"].endswith(":glazing")],
                  item("glazing_w", "透明面导热", "Q_g", channels["glazing"]))
        mode_val = op.get("mode") if op.get("mode") is not None else scenario.get("mode", "")
        ambient_val = (
            op["ambient_c"]
            if op.get("ambient_c") is not None
            else scenario.get("ambient_temperature_c", scenario.get("ambient_c"))
        )
        zone_temps = list((phys.get("zone_temperatures") or {}).values())
        cabin_val = (
            sum(zone_temps) / len(zone_temps)
            if zone_temps
            else float(scenario.get("cabin_temperature_c", scenario.get("cabin_c", 24.0)))
        )
        structural_w = wall_w + floor_bulkhead_w + channels.get("glazing", 0.0)
        delta_t_k = outer_temp_c - float(cabin_val)
        ua_total_w_k = (structural_w / delta_t_k) if abs(delta_t_k) > 1e-12 else None
        return {
            **case,
            "label": scenario.get("label", scenario["id"]),
            "mode": mode_val,
            "altitude_m": altitude_val,
            "ambient_c": ambient_val,
            "cabin_c": cabin_val,
            "outer_temp_c": outer_temp_c,
            "delta_t_k": delta_t_k,
            "net_area_m2": net_area_m2,
            "structural_w": structural_w,
            "wall_w": wall_w,
            "floor_w": floor_w,
            "bulkhead_w": bulkhead_w,
            "floor_bulkhead_w": floor_bulkhead_w,
            "glazing_w": channels.get("glazing", 0.0),
            "solar_w": channels.get("solar", 0.0),
            "glazing_solar_w": glazing_solar_w,
            "internal_w": internal_w,
            **{key + "_w": channels[key] for key in extra_terms},
            "total_w": total,
            "ua_total_w_k": ua_total_w_k,
            "node_traces": records,
        }

    def compare_case(self, scenario: Row, request: Row | None, active: Row) -> Row | None:
        """Reject unsupported strategy selectors instead of comparing identical models."""
        if request is not None:
            raise InputError("该参数化求解器只支持按工况对比")
        return None

    def summarize(self, cases: list[Row]) -> Row:
        """Expose both domain summary and display extrema."""
        return {**self.run.summarize(cases), **parametric_summary(cases)}

    def build_snapshot(self, cases: list[Row], representative: str) -> Row:
        """Retain resolved geometry and the selected representative case."""
        return {**self.run.build_snapshot(cases), "representative_scenario_id": representative}

    def calculate(self, **options: Any) -> Row:
        """Dispatch dynamic cases through the shared batch selection service."""
        options = self._selection(options)
        if self.run is None or not selected_cases(self.project, **options)[1]:
            raise InputError("请补充机型参数和计算工况")
        return run_cases(self, self.project, self.workflow, **options)


def parametric_summary(cases: list[Row]) -> Row:
    """Compute extrema for an arbitrary subset of retained operating points."""
    extremes = {}
    for key, choose in (("maximum", max), ("minimum", min)):
        winner = choose(cases, key=lambda item: item["total_w"])
        extremes[key] = {name: winner[name] for name in ("scenario_id", "label", "total_w")}
    return {"total_cases": len(cases), "extremes": extremes}


class ThermalCabinPack:
    """Implement a versioned thermal workflow without changing the historical model."""

    title = "座舱热载荷"

    def __init__(self, workflow_id: str = HANDOFF_WORKFLOW_ID, nodes: NodeRegistry | None = None,
                 strategies: StrategyRegistry | None = None) -> None:
        """Bind legacy aliases explicitly so unrelated v3 workflows cannot claim them."""
        self.identity = DomainIdentity("thermal_cabin", workflow_id, 1)
        self.nodes, self.strategies = nodes, strategies
        self.dynamic = workflow_id == PARAMETRIC_ID
        self.legacy_aliases = [] if self.dynamic else [(2, workflow_id)]
        if workflow_id == "legacy-v1-compat":
            self.legacy_aliases.append((1, None))

    def describe(self) -> Row:
        """Select one independent physics catalog."""
        if self.dynamic:
            return parametric_catalog()
        catalog = historical_catalog(self.identity.workflow_id, self.nodes, self.strategies)
        if self.identity.workflow_id == HANDOFF_WORKFLOW_ID:
            catalog["physics_options_schema"] = physics_options_schema()
        catalog["scenario_compatibility"] = deepcopy(SCENARIO_COMPATIBILITY)
        for preset in catalog["presets"]:
            preset["scenario_compatibility"] = deepcopy(SCENARIO_COMPATIBILITY)
        return catalog

    def project_catalog(self, project: Row, workflow: Row) -> Row:
        """Attach project-specific parameters without publishing a caller-supplied graph."""
        catalog = self.describe()
        if "parameter_catalog" in catalog:
            source = self._historical(project, workflow).project
            catalog["parameter_catalog"] = structured_parameters(parameter_catalog(source, workflow))
        return {**catalog, "domain_id": self.identity.domain_id, "workflow_id": self.identity.workflow_id,
                "version": self.identity.version}

    def _historical(self, project: Row, workflow: Row) -> HandoffAdapter:
        """Reject implicit changes to the selected physics."""
        if project["schema_version"] == 3 and self.identity.workflow_id == "legacy-v1-compat":
            raise InputError("The read-only adapter requires a v1 or migrated v2 project")
        if project.get("physics_profile", HANDOFF) != HANDOFF:
            raise InputError(f"Unsupported physics_profile {project['physics_profile']!r} for {workflow['id']}")
        return HandoffAdapter(project, workflow, self.nodes, self.strategies)

    def compile(self, project: Row, workflow: Row) -> CompiledRun:
        """Compile a graph with the solver specified by its physics profile."""
        if self.dynamic:
            if project.get("physics_profile") != PARAMETRIC:
                raise InputError("parametric-cabin requires physics_profile parametric_cabin_v1")
            return ParametricAdapter(project, workflow)
        return self._historical(project, workflow)

    def resolve(self, project: Row, workflow: Row) -> Row:
        """Return derived stations and stack geometry or the historical parameter table."""
        if self.dynamic and project["model"].get("model_version") == "vnext-1":
            from .vnext import compatibility_projection, resolve_aircraft_project

            report = resolve_aircraft_project(_aircraft_inputs(project), options=cabin_options(workflow))
            # The shared privacy filter reserves "path" for filesystem provenance.
            report["diagnostics"] = [{**d, "field_path": d["path"]} for d in report["diagnostics"]]
            if report["valid"]:
                run = self.compile(project, workflow)
                report["resolved"] = compatibility_projection(run.run.model)
            return report
        run = self.compile(project, workflow)
        if isinstance(run, ParametricAdapter):
            from .geometry import resolve_stack_fin_height_m
            from .layers import LayerStack, resolve_stack

            resolved_model = run.run.resolve_geometry()
            stacks = []
            for row in project["model"].get("layer_stacks", []):
                stack = LayerStack.from_mapping(row)
                owner = next((seg for seg in resolved_model.segments if seg.layer_stack_id == stack.id), None)
                fin_h = resolve_stack_fin_height_m(stack.metadata, resolved_model, owner)
                stacks.append(resolve_stack(stack, fin_height_m=fin_h).to_dict())
            return {"valid": True, "resolved": {**resolved_model.to_dict(),
                    "segment_lengths_m": run.lengths, "layer_stacks": stacks}, "diagnostics": []}
        return {"valid": True, "resolved": self.project_catalog(project, workflow).get("parameter_catalog", {}),
                "diagnostics": []}

    def compact(self, result: Row, run_id: str) -> Row:
        """Preserve the v4 compact response on the compatibility route."""
        if self.dynamic:
            compact = compact_result(result, run_id)
            if "segment_breakdown" in compact["active_case_detail"].get("final_totals", {}):
                # Keep detailed cavity iterations in the retained case, not in every envelope row.
                compact["cases"] = [{k: v for k, v in row.items() if k != "physical_outputs"} for row in compact["cases"]]
            return compact
        compact = compact_workflow_result(result, run_id)
        if "domain_id" in result:
            compact.update(domain_id=result["domain_id"], physics_profile=result["physics_profile"])
        return compact

    def select(self, result: Row, scope: str | None, scenario_id: str | None, representative: str | None) -> Row:
        """Retain historical representative selection and isolate dynamic snapshots."""
        if not self.dynamic:
            return select_export_scope(result, scope, scenario_id, representative)
        scope = scope or ("case" if scenario_id else result["scope"])
        chosen = representative or (scenario_id if scope == "case" else None) or result["active_case_id"]
        if scope not in ("case", "envelope") or (scope == "case" and scenario_id and scenario_id != chosen):
            raise InputError("Invalid case selection")
        cases = [row for row in result["cases"] if row["scenario_id"] == chosen]
        if not cases:
            raise InputError(f"Unknown representative scenario {chosen!r}")
        if scope == "envelope":
            cases = result["cases"]
        summary = parametric_summary(cases)
        return {**result, "cases": cases, "scope": scope, "representative_scenario_id": chosen,
                "active_case_id": chosen, "envelope_summary": summary,
                "report_snapshot": {**result["report_snapshot"], "cases": cases, "summary": summary,
                                    "representative_scenario_id": chosen}}

    def export(self, result: Row, kind: str, *, project: Row | None = None) -> Download:
        """Use profile-appropriate report renderers, embedding blueprints for DOCX/HTML exports."""
        if not self.dynamic:
            return historical_export(result, kind, project=project)
        if kind in ("docx", "html"):
            return parametric_export(result, kind, project=project)
        columns = [dict(key=key, label=label, unit=unit) for key, label, unit in PARAMETRIC_COLUMNS]
        if kind == "json" and len(result.get("cases", ())) > 1:
            # Keep detailed cavity iterations on active_case_detail while avoiding redundant
            # multi-megabyte iteration dumps across every envelope row and report_snapshot copy.
            compact_cases = [
                {k: v for k, v in row.items() if k not in ("physical_outputs", "node_traces")}
                for row in result["cases"]
            ]
            snapshot = result.get("report_snapshot")
            slim_snapshot = (
                {k: v for k, v in snapshot.items() if k != "cases"}
                if isinstance(snapshot, dict)
                else snapshot
            )
            payload = {**result, "cases": compact_cases, "report_snapshot": slim_snapshot}
            return tabular_export(payload, kind, columns)
        return tabular_export(result, kind, columns)

    def parameters(self, project: Row, workflow: Row, kind: str, text: str | None) -> Row | Download:
        """Keep legacy field units and v3 entity collections independent."""
        if self.identity.workflow_id == "legacy-v1-compat":
            raise InputError("v1 工作流只读")
        return (exchange_parameters if self.dynamic else historical_parameters)(project, workflow, kind, text)


def register_thermal_workflows(workflow_registry: WorkflowRegistry, nodes: NodeRegistry | None = None,
                               strategies: StrategyRegistry | None = None) -> None:
    """Register historical, read-only legacy and optional parametric identities."""
    for key in (HANDOFF_WORKFLOW_ID, "legacy-v1-compat", PARAMETRIC_ID):
        workflow_registry.register_domain(ThermalCabinPack(key, nodes, strategies))


def register_domain(workflow_registry: WorkflowRegistry) -> None:
    """Expose the thermal workflows through the public plugin entry point."""
    register_thermal_workflows(workflow_registry)
