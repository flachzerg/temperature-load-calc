"""Isolate frozen and parametric thermal workflows behind one plugin entry point."""

from __future__ import annotations

import json
from copy import deepcopy
from dataclasses import fields
from importlib.util import find_spec
from typing import Any

from ...formula import mathml
from ...project_io import DEMO_PATH, InputError, load_project
from ...workbench.contracts import CompiledRun, DomainIdentity, Download, EntitySchema, FieldBinding, FieldSchema, Row
from ...workbench.exports import exchange_parameters, tabular_export
from ...workbench.projection import projection
from ...workbench.registry import WorkflowRegistry
from ...workbench.runtime import compact_result, run_cases, selected_cases
from ...workflow import NodeRegistry, NodeSpec, StrategyRegistry, WorkflowDefinition
from ...workflow_application import HANDOFF_WORKFLOW_ID, select_export_scope
from ...workflow_parameters import parameter_catalog
from ...workflow_runtime import compact_workflow_result
from .catalog import historical_catalog, historical_parameters, structured_parameters
from .compatibility import HANDOFF, PARAMETRIC, HandoffAdapter
from .projection import view_projection
from .reports import historical_export

PARAMETRIC_ID = "parametric-cabin"
PARAMETRIC_NODE = "thermal.parametric"
PARAMETRIC_STAGE_SPECS = (
    ("boundary", "parametric.boundary", "边界与工况", "boundary", "outer_temp_c", "°C"),
    ("geometry", "parametric.geometry", "机身几何与站位", "geometry", "net_area_m2", "m²"),
    ("wall", "parametric.wall", "外壁层栈与框桁", "structure", "wall_w", "W"),
    ("floor_bulkhead", "parametric.floor_bulkhead", "气密地板与端隔板", "structure", "floor_bulkhead_w", "W"),
    ("glazing_solar", "parametric.glazing_solar", "透明面与太阳辐射", "glazing", "glazing_solar_w", "W"),
    ("balance", "parametric.balance", "多温区热平衡", "loads", "total_w", "W"),
)
PARAMETRIC_NODE_TYPES = {node_type for _, node_type, *_ in PARAMETRIC_STAGE_SPECS}
PARAMETRIC_EDGES = (
    {"from": "boundary", "to": "geometry"},
    {"from": "geometry", "to": "wall"},
    {"from": "geometry", "to": "floor_bulkhead"},
    {"from": "geometry", "to": "glazing_solar"},
    {"from": "wall", "to": "balance"},
    {"from": "floor_bulkhead", "to": "balance"},
    {"from": "glazing_solar", "to": "balance"},
)
PARAMETRIC_METRICS = [
    ("total_w", "总热载荷", "W"),
    ("wall_w", "外壁与框桁", "W"),
    ("floor_bulkhead_w", "地板与隔板", "W"),
    ("glazing_solar_w", "透明面与太阳", "W"),
]
PARAMETRIC_COLUMNS = [
    ("scenario_id", "工况 ID", ""),
    ("label", "工况", ""),
    ("outer_temp_c", "边界外温", "°C"),
    ("wall_w", "外壁与框桁", "W"),
    ("floor_bulkhead_w", "地板与隔板", "W"),
    ("glazing_solar_w", "透明面与太阳", "W"),
    ("total_w", "总热载荷", "W"),
]


def _parametric_node_specs() -> list[Row]:
    """Build catalog NodeSpec dictionaries for the 4-stage parametric flow plus legacy balance alias."""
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
    """Return the canonical 4-stage, 6-module left-to-right DAG for parametric cabin projects."""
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


def parametric_catalog() -> Row:
    """Build genuine v3 projects from the optional model factories and public conditions."""
    view = projection(
        ["工况边界", "几何", "分项换热", "热平衡"],
        [
            (1, "boundary", "边界与工况", ["parametric.boundary"]),
            (2, "geometry", "机身几何与站位", ["parametric.geometry"]),
            (3, "wall", "外壁层栈与框桁", ["parametric.wall"]),
            (3, "floor_bulkhead", "气密地板与端隔板", ["parametric.floor_bulkhead"]),
            (3, "glazing_solar", "透明面与太阳辐射", ["parametric.glazing_solar"]),
            (4, "balance", "多温区热平衡", ["parametric.balance", PARAMETRIC_NODE]),
        ],
        PARAMETRIC_METRICS,
        PARAMETRIC_COLUMNS,
        [("maximum", "最大负荷", "total_w", "max"), ("minimum", "最小负荷", "total_w", "min")],
        ["csv", "json"],
        view_projection()["ui_slots"],
    )
    specs = _parametric_node_specs()
    spec_by_type = {item["type"]: item for item in specs}
    result = {"physics_profile": PARAMETRIC, "node_catalog": specs, "entity_schemas": [],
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
            columns.append(FieldSchema(field.name, field.name, FieldBinding("entity", field.name, key),
                                       type={"str": "string", "bool": "boolean", "int": "integer"}.get(kind, "number"),
                                       required="None" not in str(field.type)))
        result["entity_schemas"].append(EntitySchema(key, label, tuple(columns)).to_dict())
    handoff = load_project(DEMO_PATH.with_name("handoff_cabin_20261220.json"))
    graph = _parametric_default_graph()
    # The single-zone case uses the published free-stream conditions in example_3_1.
    textbook = [{"id": "supersonic", "name": "教材例 3-1 飞行条件", "scenarios": [
        {"id": "cruise", "label": "超声速巡航", "mach": 1.67, "altitude_m": 15000,
         "ambient_c": 216.65 - 273.15, "cabin_c": 21.0}]}]
    for model, label, groups in (
        (presets.migrate_v2_handoff_to_v3(handoff), "交接包参数化迁移", handoff["scenario_sets"]),
        (presets.example_3_1_preset(), "教材例 3-1 单座舱", textbook),
        (presets.regional_4zone_preset(), "四温区支线客机", handoff["scenario_sets"]),
        (presets.airliner_78_preset(), "78 座大型客机（65 框）", presets.airliner_78_scenario_sets()),
    ):
        project = {"schema_version": 3, "domain_id": "thermal_cabin", "physics_profile": PARAMETRIC,
                   "model": json.loads(json.dumps(model.to_dict())), "workflow": deepcopy(graph),
                   "scenario_sets": deepcopy(groups)}
        enriched_nodes = [{**spec_by_type[node["type"]], **node, "enabled": True} for node in graph["nodes"]]
        result["presets"].append({"id": model.id, "title": label, "schema_version": 3, "workflow": {
            **deepcopy(graph), "nodes": enriched_nodes}, "default_project": project,
            "default_scenario_set_id": project["scenario_sets"][0]["id"]})
    return result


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
        graph = WorkflowDefinition.from_dict(workflow)
        if graph.strategies:
            raise InputError("该参数化求解器不支持外部策略覆写")
        legacy_single = len(graph.nodes) == 1 and graph.nodes[0]["type"] == PARAMETRIC_NODE and not graph.edges
        stage_types = [node["type"] for node in graph.nodes]
        canonical_stages = (
            len(graph.nodes) == len(PARAMETRIC_STAGE_SPECS)
            and set(stage_types) == PARAMETRIC_NODE_TYPES
            and len(set(stage_types)) == len(PARAMETRIC_STAGE_SPECS)
        )
        if not (legacy_single or canonical_stages):
            raise InputError("Expected canonical 4-stage parametric workflow or legacy single parametric balance node")
        if any(node.get("enabled", True) is not True for node in graph.nodes):
            raise InputError("All parametric workflow stages are required")
        if canonical_stages:
            node_by_type = {node["type"]: node for node in graph.nodes}
            id_by_type = {t: n["id"] for t, n in node_by_type.items()}
            expected_edges = {
                (id_by_type["parametric.boundary"], id_by_type["parametric.geometry"]),
                (id_by_type["parametric.geometry"], id_by_type["parametric.wall"]),
                (id_by_type["parametric.geometry"], id_by_type["parametric.floor_bulkhead"]),
                (id_by_type["parametric.geometry"], id_by_type["parametric.glazing_solar"]),
                (id_by_type["parametric.wall"], id_by_type["parametric.balance"]),
                (id_by_type["parametric.floor_bulkhead"], id_by_type["parametric.balance"]),
                (id_by_type["parametric.glazing_solar"], id_by_type["parametric.balance"]),
            }
            actual_edges = [(edge["from"].partition(".")[0], edge["to"].partition(".")[0]) for edge in graph.edges]
            if len(actual_edges) != len(expected_edges) or set(actual_edges) != expected_edges:
                raise InputError("Parametric 4-stage workflow edges do not match the canonical DAG topology")
            self.nodes = [node_by_type[node_type] for _, node_type, *_ in PARAMETRIC_STAGE_SPECS]
        else:
            self.nodes = list(graph.nodes)
        self.node = next((n for n in self.nodes if n["type"] in ("parametric.balance", PARAMETRIC_NODE)), self.nodes[-1])
        self.legacy_single = legacy_single
        model = ParametricCabinModel.from_dict(project["model"])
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
        self.run = ParametricCabinRun(model)
        self.lengths = segment_lengths(self.run.model)

    def plan(self, **options: Any) -> Row:
        """Expose geometry and optionally observe actual heat balances."""
        _, rows = selected_cases(self.project, **options)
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
                {"id": "stage-1", "node_ids": [by_type["parametric.boundary"]]},
                {"id": "stage-2", "node_ids": [by_type["parametric.geometry"]]},
                {"id": "stage-3", "node_ids": [by_type["parametric.wall"], by_type["parametric.floor_bulkhead"], by_type["parametric.glazing_solar"]]},
                {"id": "stage-4", "node_ids": [by_type["parametric.balance"]]},
            ]
        return {**report, "plan": {**report, **self.run.plan(), "nodes": self.nodes, "stages": stages}}

    def execute_case(self, scenario: Row) -> Row:
        """Keep individual entity traces and publish real per-stage module metrics and traces."""
        case = self.run.execute_case(scenario)
        records = {}
        for item in case["node_traces"]:
            key = item["node_id"]
            records[key] = {**item, "node_type": key.partition(":")[0], "formula_text": item["formula"],
                            "formula_mathml": mathml(item["formula"])}
        phys = case.get("physical_outputs", {})
        seg_rows = list(phys.get("segments", {}).values())
        floor_rows = list(phys.get("floors_by_id", {}).values())
        part_rows = list(phys.get("partitions_by_id", {}).values())
        win_rows = list(phys.get("windows_by_id", {}).values())
        int_rows = list(phys.get("internal_loads_by_id", {}).values())

        wall_w = sum(float(r.get("heat_w", 0.0)) for r in seg_rows)
        floor_w = sum(float(r.get("heat_w", 0.0)) for r in floor_rows if r.get("status") == "solved")
        bulkhead_w = sum(float(sum(r.get("contributions", {}).values())) for r in part_rows)
        floor_bulkhead_w = floor_w + bulkhead_w
        glazing_solar_w = sum(float(r.get("heat_w", 0.0)) for r in win_rows)
        internal_w = sum(float(r.get("heat_w", 0.0)) for r in int_rows)
        net_area_m2 = sum(float(r.get("net_skin_area_m2", r.get("area_m2", 0.0))) for r in seg_rows)
        opaque_area_m2 = sum(float(r.get("area_m2", 0.0)) for r in seg_rows)
        outer_temp_c = float(case.get("outer_temp_c", scenario.get("skin_c", scenario.get("ambient_c", 0.0))))
        total = float(case["final_totals"]["total_w"])

        node_by_type = {node["type"]: node["id"] for node in self.nodes}
        stage_traces = {
            "parametric.boundary": (
                "T_ext = T_skin 或 T_rec(Ma)",
                [{"name": "ambient_c", "label": "环境温度", "value": scenario.get("ambient_c"), "unit": "°C"},
                 {"name": "altitude_m", "label": "高度", "value": scenario.get("altitude_m"), "unit": "m"},
                 {"name": "mach", "label": "马赫数", "value": scenario.get("mach", 0.0), "unit": ""}],
                [{"name": "outer_temp_c", "label": "边界外温", "value": outer_temp_c, "unit": "°C"}],
            ),
            "parametric.geometry": (
                "A_skin = Σ A_seg,skin",
                [{"name": "frame_count", "label": "隔框总数", "value": len(self.run.model.frames), "unit": ""},
                 {"name": "segment_count", "label": "舱段总数", "value": len(self.run.model.segments), "unit": ""},
                 {"name": "zone_count", "label": "温区总数", "value": len(self.run.model.zones), "unit": ""},
                 {"name": "opaque_area_m2", "label": "不透明外壁总面积（含框桁）", "value": opaque_area_m2, "unit": "m²"}],
                [{"name": "net_area_m2", "label": "净蒙皮面积", "value": net_area_m2, "unit": "m²"}],
            ),
            "parametric.wall": (
                "Q_wall = Σ (Q_skin + Q_rib)",
                [{"name": seg_id, "label": seg_id, "value": float(row.get("heat_w", 0.0)), "unit": "W"}
                 for seg_id, row in phys.get("segments", {}).items()],
                [{"name": "wall_w", "label": "外壁与框桁传热", "value": wall_w, "unit": "W"}],
            ),
            "parametric.floor_bulkhead": (
                "Q_fb = Σ Q_floor + Σ Q_bulkhead",
                [{"name": "floor_w", "label": "气密地板传热", "value": floor_w, "unit": "W"},
                 {"name": "bulkhead_w", "label": "端隔板传热", "value": bulkhead_w, "unit": "W"}],
                [{"name": "floor_bulkhead_w", "label": "地板与隔板合计", "value": floor_bulkhead_w, "unit": "W"}],
            ),
            "parametric.glazing_solar": (
                "Q_glz = Σ (U A ΔT + q_s A_opt τ)",
                [{"name": win_id, "label": win_id, "value": float(row.get("heat_w", 0.0)), "unit": "W"}
                 for win_id, row in phys.get("windows_by_id", {}).items()],
                [{"name": "glazing_solar_w", "label": "透明面与太阳合计", "value": glazing_solar_w, "unit": "W"}],
            ),
            "parametric.balance": (
                "Q_total = Q_wall + Q_fb + Q_glz + Q_int",
                [{"name": "wall_w", "label": "外壁与框桁", "value": wall_w, "unit": "W"},
                 {"name": "floor_bulkhead_w", "label": "地板与隔板", "value": floor_bulkhead_w, "unit": "W"},
                 {"name": "glazing_solar_w", "label": "透明面与太阳", "value": glazing_solar_w, "unit": "W"},
                 {"name": "internal_w", "label": "内部负荷", "value": internal_w, "unit": "W"}],
                [{"name": "total_w", "label": "总热载荷", "value": total, "unit": "W"}],
            ),
        }
        for node_type, (formula, inputs_list, outputs_list) in stage_traces.items():
            nid = node_by_type.get(node_type)
            if nid:
                records[nid] = {
                    "node_id": nid,
                    "node_type": node_type,
                    "formula_text": formula,
                    "formula_mathml": mathml(formula),
                    "inputs": inputs_list,
                    "outputs": outputs_list,
                }
        if self.legacy_single:
            key = self.node["id"]
            records[key] = {"node_id": key, "node_type": self.node["type"], "formula_text": "Q = Σ Q_i",
                            "formula_mathml": mathml("Q = Σ Q_i"),
                            "outputs": [{"name": "total_w", "value": total, "unit": "W"}]}
        return {
            **case,
            "label": scenario.get("label", scenario["id"]),
            "outer_temp_c": outer_temp_c,
            "net_area_m2": net_area_m2,
            "wall_w": wall_w,
            "floor_w": floor_w,
            "bulkhead_w": bulkhead_w,
            "floor_bulkhead_w": floor_bulkhead_w,
            "glazing_solar_w": glazing_solar_w,
            "internal_w": internal_w,
            "total_w": total,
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
        return historical_catalog(self.identity.workflow_id, self.nodes, self.strategies)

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
            return compact_result(result, run_id)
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

    def export(self, result: Row, kind: str) -> Download:
        """Use profile-appropriate report renderers."""
        return tabular_export(result, kind, PARAMETRIC_COLUMNS) if self.dynamic else historical_export(result, kind)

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
