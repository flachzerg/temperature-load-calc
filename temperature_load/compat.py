"""Read-only v1 compatibility and conservative v1-to-v2 migration."""

from __future__ import annotations

from copy import deepcopy
from typing import Any

from .project_io import InputError, validate_project


def legacy_workflow(project: dict[str, Any] | None = None) -> dict[str, Any]:
    """Return the read-only v1 adapter workflow without inferring geometry."""
    if project is not None:
        validate_project(project)
    return {
        "id": "legacy-v1-compat",
        "version": 1,
        "preset": "legacy.v1",
        "mode": "read_only",
        "nodes": [{
            "id": "legacy.calculate",
            "type": "compat.legacy_v1",
            "enabled": True,
            "mode": "read_only",
        }],
        "edges": [],
        "strategies": {},
    }


def migrate_project(
    project: dict[str, Any], *, area_basis: str | None = None,
    migration_profile: str | None = None,
) -> dict[str, Any]:
    """Migrate v1 only when area semantics and a named profile are explicit."""
    if project.get("schema_version") == 2:
        return deepcopy(project)
    validate_project(project)
    if not area_basis:
        raise InputError("migration.area_basis: required because v1 wall area semantics are ambiguous")
    if not migration_profile:
        raise InputError("migration_profile: required because generic fins cannot be split automatically")
    migrated = deepcopy(project)
    migrated["schema_version"] = 2
    migrated["workflow"] = legacy_workflow(project)
    migrated["migration"] = {
        "source_schema_version": 1,
        "target_schema_version": 2,
        "area_basis": area_basis,
        "profile": migration_profile,
        "warnings": [
            "v1 geometry remains read-only",
            "wall.area_m2 was not reinterpreted",
            "generic fins were not split into frame and stringer instances",
        ],
    }
    migrated["provenance"] = {"source": "v1 project", "visibility": "local"}
    return migrated
