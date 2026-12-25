"""Built-in domain composition, isolated from workflow infrastructure."""

from __future__ import annotations

from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from ..workbench.registry import WorkflowRegistry
    from ..workflow import NodeRegistry, StrategyRegistry


def register_builtins(registry: WorkflowRegistry, nodes: NodeRegistry | None = None,
                      strategies: StrategyRegistry | None = None) -> None:
    """Install built-in packs in stable display order."""
    from .thermal_cabin.pack import register_thermal_workflows
    from .equipment_bay.pack import register_domain as register_equipment

    register_thermal_workflows(registry, nodes, strategies)
    register_equipment(registry)
