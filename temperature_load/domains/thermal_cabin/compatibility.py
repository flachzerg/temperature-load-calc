"""Preserve the historical solver, effective parameter semantics and evidence ledger."""

from __future__ import annotations

from typing import Any

from ...project_io import InputError
from ...workbench.contracts import Row
from ...workflow import NodeRegistry, StrategyRegistry
from ...workflow_application import (
    HandoffRun, _snapshot, _summary, calculate_workflow, snapshot_parameters, workflow_plan,
)
from ...workflow_parameters import _scenario_from_dict

HANDOFF = "handoff_20261220_v1"
PARAMETRIC = "parametric_cabin_v1"


def legacy_project(project: Row, workflow: Row) -> Row:
    """Map the v3 model container to the frozen v2 input without changing physics."""
    if project["schema_version"] != 3:
        return project
    return {**{key: value for key, value in project.items()
               if key not in ("model", "domain_id", "physics_profile", "workflow_id", "workflow_version")},
            "schema_version": 2, "aircraft": project["model"], "workflow": workflow}


class HandoffAdapter:
    """Implement CompiledRun over one shared, validated historical calculation."""

    def __init__(self, project: Row, workflow: Row, nodes: NodeRegistry | None, strategies: StrategyRegistry | None) -> None:
        """Compile exactly once, retaining the original v1 read-only path."""
        self.source = project
        self.project = legacy_project(project, workflow)
        self.workflow = workflow
        self.registries = {"node_registry": nodes, "strategy_registry": strategies}
        self.run = (None if workflow["id"] == "legacy-v1-compat"
                    else HandoffRun(self.project, workflow, **self.registries))

    @property
    def default_validation_mode(self) -> str:
        """Preserve observed plans for extension graphs and static plans for fixed topology."""
        if self.run and any(self.run.registry.executor(node["type"]) for node in self.run.nodes.values()):
            return "observed"
        return "static"

    def plan(self, **options: Any) -> Row:
        """Reuse public plan projection, optionally observing plugin branches."""
        return workflow_plan(self.project, self.workflow, **options, **self.registries, _compiled=self.run)

    def execute_case(self, scenario: Row) -> Row:
        """Evaluate a single historical operating point using the original kernel."""
        if self.run is None:
            return self.calculate(scenario_id=scenario["id"], single_case_only=True)["cases"][0]
        return self.run.run(_scenario_from_dict(scenario))

    def compare_case(self, scenario: Row, request: Row | None, active: Row) -> Row | None:
        """Evaluate both variants with identical controls."""
        return self.run.compare(_scenario_from_dict(scenario), request, active) if self.run else None

    def summarize(self, cases: list[Row]) -> Row:
        """Retain signed ground, flight and cold extrema."""
        return _summary(cases)

    def build_snapshot(self, cases: list[Row], representative: str) -> Row:
        """Build the original dual ledger from visible effective inputs."""
        if self.run is None:
            raise InputError("The read-only v1 workflow has no report ledger")
        return dict(_snapshot(cases, snapshot_parameters(self.run), representative))

    def calculate(self, **options: Any) -> Row:
        """Delegate legacy response shaping and retain v3 identity for new projects."""
        result = calculate_workflow(self.project, self.workflow, **options, **self.registries, _compiled=self.run)
        if self.source["schema_version"] == 3:
            result.update(domain_id=self.source["domain_id"], physics_profile=HANDOFF)
        return result
