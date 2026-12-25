"""Bounded thread-safe storage and lightweight HTTP views of completed calculations."""

from __future__ import annotations

from collections import OrderedDict
from copy import deepcopy
from dataclasses import dataclass
from threading import Lock
from typing import Any, Mapping
from uuid import uuid4

from .project_io import InputError


@dataclass(frozen=True)
class WorkflowRun:
    """Own a finalized calculation snapshot until eviction."""

    run_id: str
    project: dict[str, Any]
    workflow: dict[str, Any]
    result: dict[str, Any]


class WorkflowRunStore:
    """Maintain an LRU under a lock without blocking readers during calculation or export."""

    def __init__(self, max_runs: int = 16, *, prefix: str = "") -> None:
        """Require a positive capacity."""
        if max_runs < 1:
            raise ValueError("max_runs must be positive")
        self.max_runs = max_runs
        self.prefix = prefix
        self._runs: OrderedDict[str, WorkflowRun] = OrderedDict()
        self._lock = Lock()

    def put(self, project: Mapping[str, Any], workflow: Mapping[str, Any], result: Mapping[str, Any],
            *, transfer: bool = False) -> str:
        """Accept ownership of a request-local result or isolate caller-owned data."""
        run_id = self.prefix + uuid4().hex
        snapshot = dict(result) if transfer else deepcopy(dict(result))
        snapshot["run_id"] = run_id
        run = WorkflowRun(run_id, deepcopy(dict(project)), deepcopy(dict(workflow)), snapshot)
        with self._lock:
            self._runs[run_id] = run
            if len(self._runs) > self.max_runs:
                self._runs.popitem(last=False)
        return run_id

    def get(self, run_id: str) -> WorkflowRun:
        """Select a read-only run by ID and refresh its position atomically."""
        with self._lock:
            if run_id not in self._runs:
                raise InputError(f"run_id: unknown or expired workflow run {run_id!r}")
            self._runs.move_to_end(run_id)
            return self._runs[run_id]


def compact_case(case: Mapping[str, Any], omit: set[str]) -> dict[str, Any]:
    """Omit bulky histories from list rows without modifying the retained case."""
    row = {key: value for key, value in case.items() if key not in omit}
    if "transient_series" in row:
        row["transient_series"] = {k: v for k, v in row["transient_series"].items() if k != "points"}
    return row


def compact_workflow_result(result: Mapping[str, Any], run_id: str) -> dict[str, Any]:
    """Project a read-only view for immediate serialization, copying no iteration histories."""
    detail = None
    cases = []
    omit = {"node_traces", "segments", "workflow_node_states", "workflow_strategies", "zones",
            "detail_breakdown", "physical_outputs", "excluded", "final_totals"}
    for case in result["cases"]:
        summary = compact_case(case, omit)
        overlay = case.get("graph_overlay", {})
        summary["graph_overlay"] = {k: v for k, v in overlay.items() if k != "sankey"}
        summary["sankey"] = case.get("sankey", {})
        cases.append(summary)
        if case["scenario_id"] == result["active_case_id"]:
            detail = {**summary, "node_traces": case.get("node_traces", {}),
                      "segments": [{k: v for k, v in row.items() if k != "traces"} for row in case.get("segments", [])]}
            if "transient_series" in case:
                detail["transient_series"] = case["transient_series"]
            if "zones" in case:
                detail["zones"] = case["zones"]
    fields = ("schema_version", "workflow_id", "workflow_version", "project_hash", "scenario_set_id",
              "strategy_versions", "provenance", "active_case_id", "envelope_summary", "ab_comparison", "workflow")
    return {**{key: result.get(key) for key in fields}, "run_id": run_id, "active_case_detail": detail, "cases": cases}
