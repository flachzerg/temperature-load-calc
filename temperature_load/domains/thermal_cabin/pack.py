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
PARAMETRIC_COLUMNS = [("scenario_id", "工况 ID", ""), ("label", "工况", ""), ("total_w", "总热载荷", "W")]


def parametric_available() -> bool:
    """Distinguish an absent optional profile from errors inside an installed solver."""
    return all(find_spec(f"{__package__}.{name}") is not None for name in ("parametric_run", "presets"))


def parametric_catalog() -> Row:
    """Build genuine v3 projects from the optional model factories and public conditions."""
    view = projection(["热平衡"], [(1, "balance", "多温区热平衡", [PARAMETRIC_NODE])],
                      PARAMETRIC_COLUMNS[-1:], PARAMETRIC_COLUMNS,
                      [("maximum", "最大负荷", "total_w", "max"), ("minimum", "最小负荷", "total_w", "min")],
                      ["csv", "json"], view_projection()["ui_slots"])
    spec = NodeSpec(PARAMETRIC_NODE, "多温区热平衡", "loads", "total").to_dict()
    result = {"physics_profile": PARAMETRIC, "node_catalog": [spec], "entity_schemas": [],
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
    graph = {"id": PARAMETRIC_ID, "version": 1, "nodes": [{"id": "balance", "type": PARAMETRIC_NODE}],
             "edges": [], "strategies": {}}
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
        result["presets"].append({"id": model.id, "title": label, "schema_version": 3, "workflow": {
            **deepcopy(graph), "nodes": [{**spec, **graph["nodes"][0], "enabled": True}]}, "default_project": project,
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
        if len(graph.nodes) != 1 or graph.nodes[0]["type"] != PARAMETRIC_NODE or graph.edges or graph.strategies:
            raise InputError("Expected one parametric balance node with no external edges or strategy overrides")
        self.node = graph.nodes[0]
        if self.node.get("enabled", True) is not True:
            raise InputError("The parametric balance node is required")
        self.run = ParametricCabinRun(ParametricCabinModel.from_dict(project["model"]))
        self.lengths = segment_lengths(self.run.model)

    def plan(self, **options: Any) -> Row:
        """Expose geometry and optionally observe actual heat balances."""
        _, rows = selected_cases(self.project, **options)
        if options.get("comparison_enabled") is not False and options.get("compare_strategies") is not None:
            raise InputError("该参数化求解器只支持按工况对比")
        if options.get("validation_mode") == "observed":
            for row in rows:
                self.execute_case(row)
        order = [self.node["id"]]
        report = {"valid": True, "warnings": [], "errors": [], "execution_order": order,
                  "branch_states": {order[0]: "active"}}
        return {**report, "plan": {**report, **self.run.plan(), "nodes": [self.node],
                                     "stages": [{"id": "stage-1", "node_ids": order}]}}

    def execute_case(self, scenario: Row) -> Row:
        """Keep individual entity traces and publish a selectable aggregate node."""
        case = self.run.execute_case(scenario)
        records = {}
        for item in case["node_traces"]:
            key = item["node_id"]
            records[key] = {**item, "node_type": key.partition(":")[0], "formula_text": item["formula"],
                            "formula_mathml": mathml(item["formula"])}
        total = case["final_totals"]["total_w"]
        key = self.node["id"]
        records[key] = {"node_id": key, "node_type": self.node["type"], "formula_text": "Q = Σ Q_i",
                        "formula_mathml": mathml("Q = Σ Q_i"), "outputs": [{"name": "total_w", "value": total, "unit": "W"}]}
        return {**case, "label": scenario.get("label", scenario["id"]), "total_w": total, "node_traces": records}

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
