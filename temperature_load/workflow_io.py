"""Load, validate, and expose v2 project and built-in workflow catalogs."""

from __future__ import annotations

import json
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
        raise NodeInputError(report["node_id"] or "workflow", " | ".join(report["errors"]), port=report["port"])
    if project["workflow"]["id"] == "handoff-cabin-20261220":
        resolve_effective_parameters(project, project["workflow"])
    return project


def validate_v3_envelope(project: dict[str, Any]) -> None:
    """Check shared schema invariants before handing data to a domain."""
    validate_value(project, PROJECT_V3_SCHEMA, "project")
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


def workflow_catalog(
    node_registry: Any | None = None, strategy_registry: Any | None = None,
) -> dict[str, Any]:
    """Return built-in and plugin-registered presets and node/strategy metadata for the API."""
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
    handoff_project = load_project(DEMO_PATH.with_name("handoff_cabin_20261220.json"))
    legacy = enrich(legacy_workflow())
    legacy_project = load_project(DEMO_PATH)
    def clean_labels(value: Any) -> Any:
        """Remove the middle-dot separator from API-facing labels."""
        if isinstance(value, str):
            return value.replace("\u00b7", "|")
        if isinstance(value, list):
            return [clean_labels(item) for item in value]
        if isinstance(value, dict):
            return {key: clean_labels(item) for key, item in value.items()}
        return value
    handoff_project = clean_labels(handoff_project)
    legacy_project = clean_labels(legacy_project)
    return {
        "presets": [
            {
                "id": "handoff-cabin-20261220",
                "title": "2026-12-20 座舱结构交接包",
                "subtitle": "A/B/C/D、逐框 4–26、双空腔地板与 82 工况包线",
                "schema_version": 2,
                "default_scenario_set_id": "handoff_envelope_82",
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
