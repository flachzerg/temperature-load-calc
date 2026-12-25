"""Shared operating-point selection, result packaging and bounded run storage."""

from __future__ import annotations

import hashlib
import json
from typing import Any, Mapping

from ..custom_nodes import NodeInputError
from ..project_io import InputError, select_version
from ..workflow_privacy import PrivacyContext, redact
from ..workflow_runtime import WorkflowRun, WorkflowRunStore
from .contracts import CompiledRun, Row


class RunCache:
    """Isolate short previews from retained batches within one application."""

    def __init__(self, capacity: int = 16) -> None:
        """Give each class of result its own LRU capacity."""
        self.batches = WorkflowRunStore(capacity)
        self.previews = WorkflowRunStore(capacity, prefix="preview-")

    def get(self, run_id: str) -> WorkflowRun:
        """Retrieve the original project and immutable calculation together."""
        return (self.previews if run_id.startswith("preview-") else self.batches).get(run_id)

    def put(self, project: Row, workflow: Row, result: Row, preview: bool) -> str:
        """Transfer a completed request-local snapshot into the proper store."""
        return (self.previews if preview else self.batches).put(project, workflow, result, transfer=True)


def selected_cases(project: Row, scenario_set_id: str | None = None, scenario_id: str | None = None,
                   single_case_only: bool = False, **options: Any) -> tuple[str, list[Row]]:
    """Validate the focus even when all rows are requested."""
    group = select_version(project, scenario_set_id)
    rows = group["scenarios"]
    if single_case_only and not scenario_id:
        raise InputError("single_case_only requires scenario_id")
    if scenario_id is not None:
        matches = [row for row in rows if row["id"] == scenario_id]
        if not matches:
            raise InputError(f"Unknown scenario_id {scenario_id!r}")
        if single_case_only:
            rows = matches
    return group["id"], rows


def run_cases(run: CompiledRun, project: Row, workflow: Row, **options: Any) -> Row:
    """Execute a batch once and compute comparisons only for the focused row."""
    group_id, rows = selected_cases(project, **options)
    cases = [run.execute_case(row) for row in rows]
    focus = options.get("scenario_id") or rows[0]["id"]
    index = next(i for i, row in enumerate(rows) if row["id"] == focus)
    comparison = None
    if options.get("comparison_enabled") is not False:
        comparison = run.compare_case(rows[index], options.get("compare_strategies"), cases[index])
    content = json.dumps({**project, "workflow": workflow}, sort_keys=True, ensure_ascii=False, allow_nan=False)
    privacy = PrivacyContext(workflow.get("nodes", []))
    return redact({
        "schema_version": 3, "domain_id": project["domain_id"], "workflow_id": workflow["id"],
        **({"physics_profile": project["physics_profile"]} if "physics_profile" in project else {}),
        "workflow_version": workflow["version"], "workflow": workflow, "scenario_set_id": group_id,
        "project_hash": hashlib.sha256(content.encode()).hexdigest(), "active_case_id": focus,
        "scope": "case" if options.get("single_case_only") else "envelope", "cases": cases,
        "strategy_versions": workflow.get("strategies", {}), "ab_comparison": comparison,
        "envelope_summary": run.summarize(cases), "representative_scenario_id": focus,
        "report_snapshot": run.build_snapshot(cases, focus),
    }, privacy)


def compact_result(result: Row, run_id: str) -> Row:
    """Keep traces for the active point only and leave the retained result untouched."""
    rows = result["cases"]
    active = next(row for row in rows if row["scenario_id"] == result["active_case_id"])
    summary = [{k: v for k, v in row.items() if k != "node_traces"} for row in rows]
    return {**{k: v for k, v in result.items() if k != "report_snapshot"},
            "run_id": run_id, "active_case_detail": active, "cases": summary}


def trace_result(result: Mapping[str, Any], node_id: str, scenario_id: str | None = None) -> dict[str, Any]:
    """Locate built-ins by type or instance ID and custom records by unique instance ID."""
    cases = [row for row in result["cases"] if scenario_id is None or row["scenario_id"] == scenario_id]
    if not cases:
        raise InputError(f"scenario_id: unknown scenario {scenario_id!r}")
    selected = []
    for case in cases:
        records = case.get("node_traces", {})
        trace = records.get(node_id)
        if trace is None:
            matches = [item for item in records.values() if item["node_type"] == node_id]
            if len(matches) > 1:
                raise NodeInputError(node_id, "存在多个同类型实例，请指定实例 ID")
            trace = matches[0] if matches else None
        if trace is None:
            raise NodeInputError(node_id, "找不到对应的计算记录")
        selected.append({"scenario_id": case["scenario_id"], "trace": trace, "node_traces": records})
    return {"node_id": node_id, "instance_id": selected[0]["trace"]["node_id"], "cases": selected}
