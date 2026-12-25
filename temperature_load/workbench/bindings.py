"""Restrict editor bindings to explicit owners and one scalar property."""

from __future__ import annotations

import re
from typing import Any

from ..project_io import InputError
from .contracts import FieldBinding, Row

SCOPES = frozenset({"model", "entity", "node_config", "workflow_solver", "strategy_parameters", "scenario"})
RESERVED = frozenset({"__proto__", "constructor", "prototype", "__class__", "__dict__"})


def check_binding(binding: FieldBinding) -> None:
    """Reject traversal, reserved segments and unconstrained owner selectors."""
    if not isinstance(binding.scope, str) or binding.scope not in SCOPES:
        raise InputError(f"Invalid binding scope {binding.scope!r}")
    parts = [binding.field]
    if binding.owner_type is not None:
        if not isinstance(binding.owner_type, str):
            raise InputError("binding.owner_type must be a string")
        parts.extend(binding.owner_type.split("."))
    for key in parts:
        if not isinstance(key, str) or key in RESERVED or not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_-]*", key):
            raise InputError(f"Invalid binding identifier {key!r}")


def validate_binding(value: Row | FieldBinding) -> FieldBinding:
    """Parse only known metadata keys, refusing arbitrary addressing syntax."""
    if isinstance(value, FieldBinding):
        return value
    if not isinstance(value, dict) or set(value) - {"scope", "field", "owner_type"}:
        raise InputError(f"Invalid field binding {value!r}")
    if not {"scope", "field"} <= value.keys():
        raise InputError("binding requires scope and field")
    return FieldBinding(**value)


def binding_owner(binding: FieldBinding, project: Row, workflow: Row, row: Row | None = None,
                  *, create: bool = False) -> Row:
    """Resolve exactly one owner, selecting dynamic entities by explicit row context."""
    if binding.scope in ("entity", "scenario"):
        owner = row
    elif binding.scope == "model":
        owner = project.get("model")
        if binding.owner_type:
            for key in binding.owner_type.split("."):
                if not isinstance(owner, dict):
                    raise InputError(f"Invalid model owner {binding.owner_type!r}")
                owner = owner.setdefault(key, {}) if create else owner.get(key, {})
    elif binding.scope == "node_config":
        nodes = [node for node in workflow["nodes"] if node["type"] == binding.owner_type]
        if row is not None:
            nodes = [node for node in nodes if node["id"] == row.get("id")]
        if len(nodes) != 1:
            raise InputError(f"Expected one node for {binding.owner_type!r}")
        owner = nodes[0].setdefault("config", {}) if create else nodes[0].get("config", {})
    else:
        key = "solver" if binding.scope == "workflow_solver" else "strategy_parameters"
        owner = workflow.setdefault(key, {}) if create else workflow.get(key, {})
        if key == "strategy_parameters" and binding.owner_type and isinstance(owner, dict):
            owner = owner.setdefault(binding.owner_type, {}) if create else owner.get(binding.owner_type, {})
    if not isinstance(owner, dict):
        raise InputError(f"Missing object for binding {binding!r}")
    return owner


def read_binding(binding: Row | FieldBinding, project: Row, workflow: Row, row: Row | None = None) -> Any:
    """Read an editor value without creating missing containers."""
    ref = validate_binding(binding)
    return binding_owner(ref, project, workflow, row).get(ref.field)


def write_binding(binding: Row | FieldBinding, project: Row, workflow: Row, value: Any,
                  row: Row | None = None) -> None:
    """Assign a single validated key on the caller's editable copy."""
    ref = validate_binding(binding)
    binding_owner(ref, project, workflow, row, create=True)[ref.field] = value
