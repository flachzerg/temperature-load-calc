"""Load, validate, and expose v2 project and built-in workflow catalogs."""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

from .compat import legacy_workflow
from .project_io import DEMO_PATH, PROJECT_V3_SCHEMA, InputError, index_by_id, load_project, validate_project, validate_value
from .workbench.registry import WorkflowRegistry, builtin_workflow_registry
from .custom_nodes import NodeInputError
from .workflow_parameters import parameter_catalog, resolve_effective_parameters
from .workflow import WorkflowError, builtin_node_registry, builtin_strategy_registry, validate_workflow


PROJECT_V2_SCHEMA_PATH = Path(__file__).with_name("project.v2.schema.json")
WORKFLOW_SCHEMA_PATH = Path(__file__).with_name("workflow.schema.json")
PROJECT_V2_SCHEMA = json.loads(PROJECT_V2_SCHEMA_PATH.read_text(encoding="utf-8"))
WORKFLOW_SCHEMA = json.loads(WORKFLOW_SCHEMA_PATH.read_text(encoding="utf-8"))


def cabin_options(workflow: dict[str, Any], *, handoff: bool = False) -> dict[str, Any]:
    """Expand the requested preset without writing defaults back into a saved graph."""
    from .domains.thermal_cabin.physics_options import (
        DEFAULT_METHODS, DEFAULT_SWITCHES, normalize_physics_options, validate_handoff_options_consistency,
    )

    raw = workflow.get("options", {})
    if not isinstance(raw, dict) or not isinstance(raw.get("profile", ""), str):
        raise InputError("workflow.options 必须是对象且 profile 必须是字符串")
    unknown = raw.keys() - {"profile", "switches", "methods", "transient_config"}
    if unknown:
        raise InputError(f"workflow.options 未知字段 {sorted(unknown)!r}")
    options = normalize_physics_options(raw, base_profile=raw.get("profile", "handoff_compat"))
    if handoff and raw:
        nodes = workflow.get("nodes", [])
        strategies = workflow.get("strategies", {})
        validate_handoff_options_consistency(raw, strategies, nodes)
        # A serialized neutral preset never enables n22. Sparse overrides cannot re-enable a disabled branch.
        declared = raw.get("switches", {})
        if declared.keys() != DEFAULT_SWITCHES.keys():
            for kind, switch in (("loads.equipment", "equipment"), ("loads.personnel", "personnel"),
                                 ("floor.solve", "floor"), ("partition.endwall", "partitions"),
                                 ("glazing.solve", "glazing_conduction"), ("glazing.solve", "solar_radiation"),
                                 ("structure.skin_band", "wall"), ("structure.fin_region", "wall")):
                owners = [node for node in nodes if node.get("type") == kind]
                if declared.get(switch) and owners and all(node.get("enabled") is False for node in owners):
                    raise InputError(f"workflow.options.switches.{switch} 与停用的 {kind} 节点冲突")
        for method, slot, default in (
            ("skin_boundary", "skin.boundary", "flight_recovery_table_v1"),
            ("air_gap", "gap.transfer", "natural_radiation_v1"),
            ("partition", "partition.transfer", "endwall_b1_26frame_pressurized"),
            ("glazing_optics", "solar.transmittance", "layer_reflection_absorption"),
        ):
            if options["methods"][method] != DEFAULT_METHODS[method] and strategies.get(slot, default) != default:
                raise InputError(f"workflow.options.methods.{method} 与策略 {slot} 冲突")
    return options


def validate_v2_project(project: Any, node_registry: Any | None = None) -> dict[str, Any]:
    """Validate v2 required fields and its typed workflow graph."""
    if not isinstance(project, dict):
        raise InputError(f"project: expected an object; received {project!r}")
    if project.get("schema_version") != 2:
        raise InputError(f"schema_version: expected 2; received {project.get('schema_version')!r}")
    for field in ("aircraft", "scenario_sets", "workflow"):
        if field not in project:
            raise InputError(f"{field}: required field")
    if not isinstance(project["scenario_sets"], list) or not project["scenario_sets"]:
        raise InputError("scenario_sets: expected a nonempty array")
    aircraft = project["aircraft"]
    if isinstance(aircraft, dict) and isinstance(aircraft.get("segments"), list):
        segments = index_by_id(aircraft["segments"], "aircraft.segments")
        for seg_id, seg in segments.items():
            if "has_airtight_floor" in seg and type(seg["has_airtight_floor"]) is not bool:
                raise InputError(f"aircraft.segments.{seg_id}.has_airtight_floor: expected boolean; received {seg['has_airtight_floor']!r}")
    try:
        report = validate_workflow(
            project["workflow"], node_registry or builtin_node_registry(), project=project
        )
    except WorkflowError as error:
        raise InputError(str(error)) from error
    if not report["valid"]:
        raise NodeInputError(report["node_id"] or "workflow", "；".join(report["errors"]), port=report["port"])
    if project["workflow"]["id"] == "handoff-cabin-20261220":
        cabin_options(project["workflow"], handoff=True)
        resolve_effective_parameters(project, project["workflow"])
    return project


def _typed_schema(spec: dict[str, Any]) -> dict[str, Any]:
    """Supply the local schema reader with the implicit type of string-only enums."""
    if "enum" in spec and "type" not in spec and all(isinstance(v, str) for v in spec["enum"]):
        return {**spec, "type": "string"}
    if "properties" in spec:
        return {**spec, "properties": {k: _typed_schema(v) for k, v in spec["properties"].items()}}
    return spec


_VALIDATION_SCHEMA = _typed_schema(PROJECT_V3_SCHEMA)


def validate_v3_envelope(project: dict[str, Any]) -> None:
    """Check shared schema invariants before handing data to a domain."""
    validate_value(project, _VALIDATION_SCHEMA, "project")
    index_by_id(project["workflow"]["nodes"], "workflow.nodes")
    sets = index_by_id(project["scenario_sets"], "scenario_sets")
    for key, group in sets.items():
        index_by_id(group["scenarios"], f"scenario_sets.{key}.scenarios")


def validate_v3_project(project: dict[str, Any], workflow_registry: WorkflowRegistry | None = None) -> dict[str, Any]:
    """Check the versioned envelope and compile without executing a case."""
    validate_v3_envelope(project)
    pack = (workflow_registry or builtin_workflow_registry()).resolve_project(project)
    pack.compile(project, project["workflow"])
    return project


def effective_workflow(project: dict[str, Any], node_registry: Any | None = None,
                       workflow_registry: WorkflowRegistry | None = None) -> dict[str, Any]:
    """Return a validated embedded graph or the read-only adapter for v1."""
    if project.get("schema_version") == 3:
        return validate_v3_project(project, workflow_registry)["workflow"]
    if project.get("schema_version") == 2:
        validate_v2_project(project, node_registry=node_registry)
        return project["workflow"]
    validate_project(project)
    return legacy_workflow(project)


def catalog_text(value: str) -> str:
    """Replace display separators while preserving units and URL slashes."""
    return re.sub(r"\s+[|/]\s+|\s*\u00b7\s*", " ", value)


def load_catalog_project(path: Path) -> dict[str, Any]:
    """Normalize built-in display labels without rewriting user projects or machine identifiers."""
    project = load_project(path)
    aircraft = project["aircraft"]
    aircraft["name"] = catalog_text(aircraft["name"])
    if project["schema_version"] == 1:
        aircraft["sources"] = [catalog_text(source) for source in aircraft["sources"]]
    for group in project["scenario_sets"]:
        for scenario in group["scenarios"]:
            scenario["label"] = catalog_text(scenario["label"])
    return project


def workflow_catalog(
    node_registry: Any | None = None, strategy_registry: Any | None = None,
) -> dict[str, Any]:
    """Return built-in and plugin-registered presets and node/strategy metadata for the API."""
    from .domains.thermal_cabin.physics_options import physics_options_schema
    from .workflow_application import handoff_workflow

    nodes = (node_registry or builtin_node_registry()).catalog()
    strategies = (strategy_registry or builtin_strategy_registry()).catalog()
    by_interface: dict[str, list[dict[str, Any]]] = {}
    for item in strategies:
        by_interface.setdefault(item.interface_id, []).append(item.to_dict())
    for node in nodes:
        for slot in node["strategy_slots"]:
            slot["strategies"] = by_interface.get(slot["interface_id"], slot["strategies"])
    registry = {entry["type"]: entry for entry in nodes}
    def enrich(workflow: dict[str, Any]) -> dict[str, Any]:
        """Attach node catalog metadata and stable canvas positions."""
        enriched = json.loads(json.dumps(workflow, ensure_ascii=False))
        enriched.setdefault("solver", {})
        for index, node in enumerate(enriched.get("nodes", [])):
            spec = registry[node["type"]]
            node.update(spec)
            node["enabled"] = node.get("enabled", True)
            node["position"] = node.get("position", {"x": 160 + (index % 5) * 240, "y": 100 + (index // 5) * 150})
        return enriched
    handoff = enrich(handoff_workflow())
    handoff_project = load_catalog_project(DEMO_PATH.with_name("handoff_cabin_20261220.json"))
    legacy = enrich(legacy_workflow())
    legacy_project = load_catalog_project(DEMO_PATH)
    return {
        "presets": [
            {
                "id": "handoff-cabin-20261220",
                "title": "座舱结构基准机",
                "subtitle": "",
                "schema_version": 2,
                "default_scenario_set_id": "handoff_envelope_82",
                "physics_options_schema": physics_options_schema(),
                "workflow": handoff,
                "default_project": handoff_project,
            },
            {
                "id": "legacy-v1-compat",
                "title": "v1 只读兼容",
                "subtitle": "保留既有计算函数、教材例 3-1 和历史回归口径",
                "schema_version": 1,
                "default_scenario_set_id": "design-envelope",
                "workflow": legacy,
                "default_project": legacy_project,
            },
        ],
        "node_catalog": nodes,
        "parameter_catalog": parameter_catalog(handoff_project, handoff_project["workflow"]),
    }
