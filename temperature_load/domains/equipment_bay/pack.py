"""Publish an independent equipment enclosure workflow without UI dependencies."""

from __future__ import annotations

import json
from copy import deepcopy
from pathlib import Path

from ...project_io import InputError
from ...workbench.contracts import DomainIdentity, Download, EntitySchema, FieldBinding, FieldSchema, Row
from ...workbench.exports import exchange_parameters, tabular_export
from ...workbench.projection import projection
from ...workbench.registry import WorkflowRegistry
from .model import AREA, FILMS, SCENARIO_COMPATIBILITY, EquipmentBayRun, node_catalog, strategies, summarize

PRESET = Path(__file__).with_name("preset.json")
METRICS = [("total_w", "净热负荷", "W"), ("wall_w", "壁面换热", "W"), ("equipment_w", "设备功率", "W")]
COLUMNS = [("scenario_id", "工况 ID", ""), ("label", "工况", ""), ("ambient_c", "环境温度", "°C"),
           ("target_c", "目标温度", "°C"), ("u_w_m2_k", "传热系数", "W/(m² K)"), *METRICS]


def view_projection() -> Row:
    """Declare the canvas grouping and signed envelope extrema."""
    return projection(["输入", "换热", "汇总"], [
        (1, "conditions", "工况输入", ["bay.scenario"]), (1, "power", "设备功率", ["bay.power"]),
        (2, "wall", "壁面换热", ["bay.wall"]), (3, "balance", "热平衡", ["bay.balance"]),
    ], METRICS, COLUMNS, [("maximum", "最大负荷", "total_w", "max"),
                          ("minimum", "最小负荷", "total_w", "min")], ["csv", "json"])


def entity_schemas() -> list[Row]:
    """Describe editable equipment, wall material and operating point rows."""
    def table(key: str, label: str, fields: list[tuple[str, str, str, str, float | None, float | None]]) -> Row:
        """Build typed column bindings scoped to a collection."""
        scope = "scenario" if key == "scenarios" else "entity"
        columns = tuple(FieldSchema(name, title, FieldBinding(scope, name, key), unit, kind, low, high)
                        for name, title, unit, kind, low, high in [("id", "标识", "", "string", None, None), *fields])
        return EntitySchema(key, label, columns, scope).to_dict()

    return [
        table("devices", "设备", [("name", "名称", "", "string", None, None),
                                ("power_w", "额定功率", "W", "number", 0, None),
                                ("duty_factor", "负载率", "", "number", 0, 1)]),
        table("layers", "壁面材料", [("thickness_m", "厚度", "m", "number", 1e-12, None),
                                   ("conductivity_w_m_k", "导热系数", "W/(m K)", "number", 1e-12, None)]),
        table("scenarios", "工况", [("label", "名称", "", "string", None, None),
                                   ("ambient_c", "环境温度", "°C", "number", -273.15, None),
                                   ("target_c", "目标温度", "°C", "number", -273.15, None)]),
    ]


class EquipmentBayPack:
    """Own the demonstration workflow, its dedicated strategies and output formats."""

    identity = DomainIdentity("equipment_bay", "equipment-bay-steady", 1)
    title = "设备舱稳态换热"

    def __init__(self) -> None:
        """Keep wall strategy registrations isolated from other packs."""
        self.strategies = strategies()

    def describe(self) -> Row:
        """Load an editable copy of the public model and enrich its canvas nodes."""
        project = json.loads(PRESET.read_text(encoding="utf-8"))
        catalog = node_catalog(self.strategies)
        specs = {spec["type"]: spec for spec in catalog}
        graph = project["workflow"]
        nodes = [{**specs[n["type"]], "enabled": True, **n} for n in graph["nodes"]]
        return {"node_catalog": catalog, "view_projection": view_projection(), "entity_schemas": entity_schemas(),
                "scenario_compatibility": deepcopy(SCENARIO_COMPATIBILITY),
                "model_fields": [field.to_dict() for field in (AREA, *FILMS)],
                "presets": [{"id": graph["id"], "title": self.title, "subtitle": "一维分层热阻与设备散热",
                             "scenario_compatibility": deepcopy(SCENARIO_COMPATIBILITY),
                             "schema_version": 3, "physics_profile": project["physics_profile"],
                             "default_project": project, "workflow": {**graph, "nodes": nodes},
                             "default_scenario_set_id": project["scenario_sets"][0]["id"]}]}

    def compile(self, project: Row, workflow: Row) -> EquipmentBayRun:
        """Compile a fresh run against this pack's strategy registry."""
        if project.get("physics_profile", "steady_1d_v1") != "steady_1d_v1":
            raise InputError(f"Unknown physics_profile {project['physics_profile']!r}")
        return EquipmentBayRun(project, workflow, self.strategies)

    def resolve(self, project: Row, workflow: Row) -> Row:
        """Compute coefficients and device powers without running the envelope."""
        run = self.compile(project, workflow)
        return {"valid": True, "resolved": {"u_w_m2_k": run.u, "equipment_w": run.power,
                                             "device_power_w": run.powers}, "diagnostics": []}

    def select(self, result: Row, scope: str | None, scenario_id: str | None, representative: str | None) -> Row:
        """Slice immutable cached output and drop comparisons for a different focus."""
        if scope is None:
            scope = "case" if scenario_id is not None else result["scope"]
        if scope not in ("case", "envelope"):
            raise InputError(f"Unknown scope {scope!r}")
        focus = scenario_id if scope == "case" else None
        chosen = representative or focus or result["active_case_id"]
        if focus and chosen != focus:
            raise InputError("Representative must match the selected case")
        selected = [row for row in result["cases"] if row["scenario_id"] == chosen]
        if not selected:
            raise InputError(f"Unknown representative scenario {chosen!r}")
        rows = selected if scope == "case" else result["cases"]
        active = chosen if scope == "case" else result["active_case_id"]
        return {**result, "scope": scope, "cases": rows, "active_case_id": active, "representative_scenario_id": chosen,
                "report_snapshot": {**result["report_snapshot"], "representative_scenario_id": chosen},
                "ab_comparison": result["ab_comparison"] if active == result["active_case_id"] else None,
                "envelope_summary": summarize(rows)}

    def export(self, result: Row, kind: str) -> Download:
        """Render CSV or JSON using only this domain's metrics."""
        return tabular_export(result, kind, view_projection()["case_columns"])

    def parameters(self, project: Row, workflow: Row, kind: str, text: str | None) -> Row | Download:
        """Exchange all dynamic collections using the portable table format."""
        return exchange_parameters(project, workflow, kind, text)


def register_domain(workflow_registry: WorkflowRegistry) -> None:
    """Expose the pack through the single-argument plugin hook."""
    workflow_registry.register_domain(EquipmentBayPack())
