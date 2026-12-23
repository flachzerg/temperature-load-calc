"""Typed workflow contracts, registries, topology validation, and plugins."""

from __future__ import annotations

import ast
import hashlib
import importlib
import importlib.util
import inspect
import json
import math
from collections import Counter, deque
from collections.abc import Iterator
from dataclasses import asdict, dataclass, field, replace
from enum import IntEnum
from functools import partial
from graphlib import CycleError, TopologicalSorter
from itertools import groupby
from pathlib import Path
from typing import Any, Callable, Iterable, Mapping

from .custom_nodes import (
    CONTEXT, CUSTOM, TRANSFORM, NodeInputError, allocate_load, calculate_custom, calculate_transform, custom_config,
    editor_metadata, output_name, parse_expression,
)
from .workflow_circuit import (
    CUSTOM_HEAT_PORTS, REQUIRED_LINKS, TOTAL_PORTS, allowed_sources, compile_transforms, scale_contribution,
)
from .workflow_privacy import PrivacyContext, is_private
from .workbench.bindings import validate_binding
from .workbench.contracts import FieldBinding, FieldSchema
from .workbench.registry import WorkflowRegistry


class WorkflowError(ValueError):
    """Identify an invalid workflow contract or trusted plugin."""


@dataclass(frozen=True)
class PortSpec:
    """Describe a strongly typed node port and its physical sign convention."""

    name: str
    value_type: str
    semantic_type: str
    unit: str
    cardinality: str = "one"
    sign_convention: str = "unsigned"
    nullable: bool = False
    provenance_required: bool = False

    def to_dict(self) -> dict[str, Any]:
        """Return the JSON-compatible port contract."""
        return asdict(self)

    @classmethod
    def from_dict(cls, value: Mapping[str, Any]) -> "PortSpec":
        """Build a port contract from a validated or catalog JSON object."""
        required = ("name", "value_type", "semantic_type", "unit")
        missing = [field_name for field_name in required if field_name not in value]
        if missing:
            raise WorkflowError(f"Port is missing required fields {missing!r}: {value!r}")
        return cls(
            name=str(value["name"]), value_type=str(value["value_type"]),
            semantic_type=str(value["semantic_type"]), unit=str(value["unit"]),
            cardinality=str(value.get("cardinality", "one")),
            sign_convention=str(value.get("sign_convention", "unsigned")),
            nullable=bool(value.get("nullable", False)),
            provenance_required=bool(value.get("provenance_required", False)),
        )

    def compatible_with(self, other: "PortSpec") -> tuple[bool, str]:
        """Check that this output can feed the other input without conversion."""
        if self.value_type != other.value_type:
            return False, f"value_type {self.value_type!r} != {other.value_type!r}"
        if self.semantic_type != other.semantic_type:
            return False, f"semantic_type {self.semantic_type!r} != {other.semantic_type!r}"
        if self.unit != other.unit:
            return False, f"unit {self.unit!r} != {other.unit!r}"
        if self.sign_convention != other.sign_convention:
            return False, f"sign_convention {self.sign_convention!r} != {other.sign_convention!r}"
        if self.cardinality == "many" and other.cardinality == "one":
            return False, "many output cannot feed one input without an explicit aggregator"
        return True, ""


@dataclass(frozen=True)
class StrategySpec:
    """Describe one implementation available for a strategy interface."""

    interface_id: str
    strategy_id: str
    title: str
    version: str = "1"
    description: str = ""
    formal: bool = True
    badge: str = "builtin"
    params_schema: dict[str, Any] = field(default_factory=dict)
    applicability: str = ""
    source: str = ""

    def to_dict(self) -> dict[str, Any]:
        """Return a frontend-safe strategy catalog entry."""
        value = asdict(self)
        value["id"] = self.strategy_id
        value["formal_acceptance"] = self.formal
        return value


@dataclass(frozen=True)
class StrategySlot:
    """Describe a node's replaceable algorithm interface."""

    interface_id: str
    label: str
    default_strategy_id: str
    strategies: tuple[StrategySpec, ...] = ()

    def to_dict(self) -> dict[str, Any]:
        """Return the JSON-compatible strategy slot."""
        return {
            "interface_id": self.interface_id,
            "label": self.label,
            "default_strategy_id": self.default_strategy_id,
            "strategies": [strategy.to_dict() for strategy in self.strategies],
        }


@dataclass(frozen=True)
class NodeSpec:
    """Describe a registered node type and its typed input/output ports."""

    type: str
    title: str
    group: str = "general"
    icon: str = "circle"
    inputs: tuple[PortSpec, ...] = ()
    outputs: tuple[PortSpec, ...] = ()
    strategy_slots: tuple[StrategySlot, ...] = ()
    role: str = "builtin"
    inline_ports: tuple[str, ...] = ()

    def port(self, name: str, *, output: bool) -> PortSpec | None:
        """Return a named input or output port, or ``None`` when absent."""
        ports = self.outputs if output else self.inputs
        return next((port for port in ports if port.name == name), None)

    def to_dict(self) -> dict[str, Any]:
        """Return the catalog representation consumed by the API and frontend."""
        return {
            "type": self.type,
            "title": self.title,
            "group": self.group,
            **editor_metadata(self.type, self.group, self.title),
            "icon": self.icon,
            "role": self.role,
            "inline_ports": list(self.inline_ports),
            "inputs": [{**port.to_dict(), "allowed_sources": list(allowed_sources(self.type, port.name)),
                        "required_link": port.name in REQUIRED_LINKS.get(self.type, {})} for port in self.inputs],
            "outputs": [port.to_dict() for port in self.outputs],
            "strategy_slots": [slot.to_dict() for slot in self.strategy_slots],
        }


class NodeRegistry:
    """Register node contracts by stable type ID."""

    def __init__(self) -> None:
        """Create an empty node registry."""
        self._nodes: dict[str, NodeSpec] = {}
        self._executors: dict[str, Callable[..., Any]] = {}

    def register(
        self,
        node_type: str,
        title: str,
        *,
        inputs: Iterable[PortSpec | Mapping[str, Any]] = (),
        outputs: Iterable[PortSpec | Mapping[str, Any]] = (),
        group: str = "general",
        icon: str = "circle",
        strategy_slots: Iterable[StrategySlot | Mapping[str, Any]] = (),
        executor: Callable[..., Any] | None = None,
        role: str = "builtin",
        inline_ports: tuple[str, ...] = (),
    ) -> NodeSpec:
        """Register a node and reject conflicting type declarations."""
        if node_type in self._nodes:
            raise WorkflowError(f"Duplicate node type {node_type!r}")
        input_ports = tuple(item if isinstance(item, PortSpec) else PortSpec.from_dict(item) for item in inputs)
        output_ports = tuple(item if isinstance(item, PortSpec) else PortSpec.from_dict(item) for item in outputs)
        slots = tuple(item if isinstance(item, StrategySlot) else _strategy_slot_from_dict(item) for item in strategy_slots)
        _check_unique_ports(node_type, input_ports, "input")
        _check_unique_ports(node_type, output_ports, "output")
        if role not in ("builtin", "transform", "source", "global"):
            raise WorkflowError(f"Invalid node role {role!r}")
        spec = NodeSpec(node_type, title, group, icon, input_ports, output_ports, slots, role, inline_ports)
        self._nodes[node_type] = spec
        if executor is not None:
            self._executors[node_type] = executor
        return spec

    def get(self, node_type: str) -> NodeSpec:
        """Return a registered node or raise a field-specific error."""
        try:
            return self._nodes[node_type]
        except KeyError as error:
            raise WorkflowError(f"Unknown node type {node_type!r}") from error

    def executor(self, node_type: str) -> Callable[..., Any] | None:
        """Return the optional runtime executor for a node type."""
        return self._executors.get(node_type)

    def set_strategy_slots(self, node_type: str, slots: Iterable[StrategySlot | Mapping[str, Any]]) -> NodeSpec:
        """Attach strategy interface slots to an already registered node."""
        current = self.get(node_type)
        normalized = tuple(item if isinstance(item, StrategySlot) else _strategy_slot_from_dict(item) for item in slots)
        updated = replace(current, strategy_slots=normalized)
        self._nodes[node_type] = updated
        return updated

    def catalog(self) -> list[dict[str, Any]]:
        """Return deterministic node metadata for the API."""
        return [self._nodes[key].to_dict() for key in sorted(self._nodes)]

    def __contains__(self, node_type: object) -> bool:
        """Support membership checks used by plugin and validation tests."""
        return node_type in self._nodes

    def __iter__(self) -> Iterator[str]:
        """Iterate over registered type IDs in insertion order."""
        return iter(self._nodes)


class StrategyRegistry:
    """Register trusted strategy implementations by interface and stable ID."""

    def __init__(self) -> None:
        """Create an empty strategy registry."""
        self._strategies: dict[tuple[str, str], tuple[StrategySpec, Callable[..., Any]]] = {}

    def register(
        self,
        interface_id: str,
        strategy_id: str,
        title: str,
        implementation: Callable[..., Any],
        *,
        version: str = "1",
        description: str = "",
        formal: bool = True,
        badge: str = "builtin",
        params_schema: dict[str, Any] | None = None,
        applicability: str = "",
        source: str = "",
    ) -> StrategySpec:
        """Register one callable implementation and reject duplicate IDs."""
        key = (interface_id, strategy_id)
        if key in self._strategies:
            raise WorkflowError(f"Duplicate strategy {interface_id!r}/{strategy_id!r}")
        if not callable(implementation):
            raise WorkflowError(f"Strategy implementation must be callable: {key!r}")
        if params_schema is not None:
            if not isinstance(params_schema, dict) or not isinstance(params_schema.get("fields", []), list):
                raise WorkflowError(f"Strategy params_schema must contain a field list: {key!r}")
            for entry in params_schema.get("fields", []):
                if not isinstance(entry, dict) or "binding" not in entry:
                    raise WorkflowError(f"Strategy field requires a binding: {key!r}")
                validate_binding(entry["binding"])
        spec = StrategySpec(
            interface_id, strategy_id, title, version, description, formal, badge, params_schema or {},
            applicability=applicability, source=source,
        )
        self._strategies[key] = (spec, implementation)
        return spec

    def get(self, interface_id: str, strategy_id: str) -> tuple[StrategySpec, Callable[..., Any]]:
        """Return a registered strategy specification and callable."""
        try:
            return self._strategies[(interface_id, strategy_id)]
        except KeyError as error:
            raise WorkflowError(f"Unknown strategy {interface_id!r}/{strategy_id!r}") from error

    def catalog(self, interface_id: str | None = None) -> list[StrategySpec]:
        """Return registered strategy specifications in deterministic order."""
        values = [value[0] for value in self._strategies.values()]
        if interface_id is not None:
            values = [value for value in values if value.interface_id == interface_id]
        return sorted(values, key=lambda value: (value.interface_id, value.strategy_id))


LOADS = ("cockpit_w", "cabin_w", "total_w")


def _custom_inputs(
    bindings: dict, context: dict, snapshot: dict, artifacts: dict, splits: dict,
) -> tuple[dict, dict, tuple[float, float] | None]:
    """Bind each referenced artifact once even when several names read its value."""
    inputs, units, shares = {**context, **snapshot}, {}, []
    for ref, (unit, names) in bindings.items():
        value = artifacts.get(ref)
        if value is None:
            continue
        for name in names:
            inputs[name], units[name] = value, unit
        port = ref.rpartition(".")[2]
        if ref in splits:
            shares.append(splits[ref])
        elif port in ("cockpit_w", "cabin_w"):
            shares.append((value, 0.0) if port == "cockpit_w" else (0.0, value))
    pair = (sum(x for x, _ in shares), sum(y for _, y in shares)) if shares else None
    return inputs, units, pair


def _contribution(outputs: Mapping[str, float], ports: list[str], included: bool) -> dict[str, float]:
    """Project one output onto exactly the ports collected by the terminal."""
    if not included:
        return dict.fromkeys(LOADS, 0.0)
    if not ports or {"value", "total_w"}.intersection(ports):
        return {name: outputs[name] for name in LOADS}
    left, right = (outputs[name] if name in ports else 0.0 for name in LOADS[:2])
    return {"cockpit_w": left, "cabin_w": right, "total_w": left + right}


def _plugin_inputs(spec: NodeSpec, incoming: list[tuple[str, str]], artifacts: dict) -> dict[str, Any]:
    """Collect optional and variadic plugin inputs from canonical port bindings."""
    inputs: dict[str, Any] = {}
    for target, ref in incoming:
        port = spec.port(target, output=False)
        if port.cardinality == "many":
            if ref in artifacts and (port.nullable or artifacts[ref] is not None):
                inputs.setdefault(target, []).append(artifacts[ref])
        else:
            inputs[target] = artifacts.get(ref)
    return inputs


def _publish_outputs(key: str, spec: NodeSpec, outputs: Mapping[str, Any], artifacts: dict) -> None:
    """Enforce output shape and finiteness at the producer, before any consumer runs."""
    if not isinstance(outputs, Mapping):
        raise WorkflowError(f"Executor for node {key!r} must return a mapping")
    for name, value in outputs.items():
        port = spec.port(name, output=True)
        if port is None:
            raise WorkflowError(f"Executor for node {key!r} returned unknown output port {name!r}")
        if value is not None and port.value_type == "scalar":
            if type(value) not in (int, float) or not math.isfinite(value):
                raise WorkflowError(f"Node {key!r} output port {name!r} must be a finite scalar")
        artifacts[f"{key}.{name}"] = value
    for port in spec.outputs:
        if not port.nullable and outputs.get(port.name) is None:
            raise WorkflowError(f"Node {key!r} is missing required output port {port.name!r}")


class WorkflowExecutor:
    """Execute a compiled dataflow and replan only when missing inputs remove dependencies."""

    def __init__(self, node_registry: NodeRegistry) -> None:
        """Bind trusted implementations to their port contracts."""
        self.node_registry = node_registry

    def execute(
        self,
        workflow: Mapping[str, Any] | WorkflowDefinition,
        *,
        prepared: Mapping[str, Any] | None = None,
        case: Mapping[str, Any] | None = None,
        initial_inputs: Mapping[str, Any] | None = None,
        artifact_splits: Mapping[str, tuple[float, float]] | None = None,
        project: Mapping[str, Any] | None = None,
    ) -> dict[str, Any]:
        """Use observed artifact availability to converge the active graph for one case."""
        definition = workflow if isinstance(workflow, WorkflowDefinition) else WorkflowDefinition.from_dict(workflow)
        plan = prepared or validate_workflow(definition, self.node_registry, project=project)
        if not plan["valid"]:
            raise WorkflowError("Cannot execute invalid workflow: " + " | ".join(plan["errors"]))
        nodes = {item["id"]: item for item in definition.nodes}
        initial = dict(initial_inputs or {})
        context = {name: value for name, value in initial.items() if name in CONTEXT}
        context.update(case or {})
        terminal = context.pop("terminal", True)
        initial_totals = {key: context.get(key, initial.get(key, 0.0)) for key in LOADS}
        plugin_cache: dict[tuple[str, str], dict] = {}
        fixed = plan["inactive"]
        transforms = plan["transform_plan"]
        inactive = fixed
        history = set()
        schedule = plan
        for _ in range(len(nodes) + 2):
            if inactive in history:
                raise WorkflowError("工作流动态回退状态发生振荡，未能收敛")
            history.add(inactive)
            artifacts, splits, totals = initial.copy(), dict(artifact_splits or {}), initial_totals.copy()
            statuses, extensions, balances = {}, {}, {}
            level, snapshot = None, {}
            for key in schedule["execution_order"]:
                node = nodes[key]
                kind = node["type"]
                spec = self.node_registry.get(kind)
                executor = self.node_registry.executor(kind)
                config = plan["custom_configs"].get(key, node.get("config", {}))
                missing = next((ref for ref in sorted(plan["required"][key]) if artifacts.get(ref) is None), None)
                active = key not in inactive and missing is None
                status = "passed"
                if kind in TRANSFORM:
                    config = transforms["transform_traces"][key]
                    if not config["enabled"]:
                        status = "bypassed"
                if kind in CUSTOM:
                    current = schedule["custom_levels"][key]
                    if current != level:
                        level, snapshot = current, totals.copy()
                    inputs, units, pair = _custom_inputs(
                        plan["consumed"][key] if active else {}, context, snapshot, artifacts, splits,
                    )
                if not active:
                    mode = node.get("on_disabled", "skip_branch")
                    if mode == "error":
                        raise NodeInputError(key, "节点未启用且禁止跳过")
                    if mode != "use_default":
                        reason = f"上游 {missing} 已禁用或跳过" if missing else "节点未启用"
                        statuses[key] = {"status": "skipped", "reason": reason}
                        continue
                    status = "defaulted"
                    if executor is None:
                        preset = {p.name: initial[f"{key}.{p.name}"] for p in spec.outputs
                                  if f"{key}.{p.name}" in initial}
                        if preset:
                            statuses[key] = {"status": status, "outputs": preset}
                            continue
                    outputs = config.get("default_outputs")
                    if not isinstance(outputs, dict) or not outputs:
                        raise NodeInputError(key, "缺少 default_outputs")
                    if kind in CUSTOM:
                        value = outputs.get("value")
                        if type(value) not in (int, float) or not math.isfinite(value):
                            raise NodeInputError(key, "默认输出 value 必须为有限实数")
                        outputs = allocate_load(value, config.get("target_zone", "cabin"), pair)
                elif executor is None:
                    if kind == "loads.total_balance":
                        balances[key] = totals.copy()
                        artifacts[f"{key}.total_heat"] = totals["total_w"]
                        splits[f"{key}.total_heat"] = (totals["cockpit_w"], totals["cabin_w"])
                    statuses[key] = {"status": status}
                    continue
                elif kind in CUSTOM:
                    try:
                        outputs = executor(inputs, config, {
                            "node_id": key, "scenario_id": context.get("scenario_id"), "project": project,
                            "cold": context.get("cold", False), "inherit_split": pair,
                        })
                    except NodeInputError as error:
                        privacy = plan["privacy"]
                        if key not in privacy.private and not privacy.ids:
                            raise
                        message = ("本地私有节点表达式或变量无效，请检查本地配置"
                                   if key in privacy.private else privacy.diagnostic(str(error)))
                        raise NodeInputError(privacy.public_id(key), message, context.get("scenario_id"),
                                             port=error.port) from error
                else:
                    plugin_inputs = _plugin_inputs(spec, plan["incoming"][key], artifacts)
                    cache_key = key, json.dumps(plugin_inputs, sort_keys=True, default=repr)
                    if cache_key not in plugin_cache:
                        plugin_cache[cache_key] = executor(plugin_inputs, config, {"project": project, "node_id": key})
                    outputs = plugin_cache[cache_key]
                _publish_outputs(key, spec, outputs, artifacts)
                statuses[key] = {"status": status, "outputs": dict(outputs)}
                if kind == "transform.heat_scale" and config["source"] in splits:
                    left, right = splits[config["source"]]
                    pair = left * config["factor"], right * config["factor"]
                    if not all(math.isfinite(value) for value in pair):
                        raise NodeInputError(key, "变换后分舱热流超过有限数值范围", context.get("scenario_id"))
                    splits[f"{key}.output"] = pair
                if kind in CUSTOM:
                    left, right = outputs["cockpit_w"], outputs["cabin_w"]
                    splits[f"{key}.value"] = splits[f"{key}.total_w"] = (left, right)
                    splits[f"{key}.cockpit_w"], splits[f"{key}.cabin_w"] = (left, 0.0), (0.0, right)
                    ports = plan["custom_targets"][key]
                    relayed = key in schedule["relayed"]
                    included = terminal and config.get("unit", "W") == "W" and (
                        bool(ports) or (config["apply_to_total"] and not relayed)
                    )
                    applied = _contribution(outputs, ports, included)
                    applied = scale_contribution(key, applied, transforms, "total_w")
                    for name in totals:
                        totals[name] += applied[name]
                    if not all(math.isfinite(v) for v in totals.values()):
                        raise NodeInputError(key, "累计载荷超过有限数值范围", context.get("scenario_id"))
                    extensions[key] = {"inputs": inputs, "units": units, "outputs": outputs, "status": status,
                                       "applied": applied, "included": included, "relayed": relayed}
            # A default may move before its former producer. Recheck availability after that producer ran.
            observed = fixed | {k for k, refs in plan["required"].items()
                                if any(artifacts.get(ref) is None for ref in refs)}
            if observed == inactive:
                return {"execution_order": schedule["execution_order"], "stages": schedule["stages"],
                        "post": schedule["post"], "artifacts": artifacts, "artifact_splits": splits, "nodes": statuses,
                        "extensions": extensions, "totals": totals, "balance_totals": balances}
            inactive = observed
            schedule = _schedule(nodes, plan, inactive)
        raise WorkflowError("工作流动态回退超过最大迭代次数，未能收敛")


@dataclass(frozen=True)
class WorkflowDefinition:
    """Preserve a declarative workflow while exposing its normalized graph fields."""

    id: str
    version: int
    nodes: tuple[dict[str, Any], ...]
    edges: tuple[dict[str, Any], ...]
    strategies: dict[str, str] = field(default_factory=dict)
    raw: dict[str, Any] = field(default_factory=dict, compare=False)

    @classmethod
    def from_dict(cls, value: Mapping[str, Any]) -> "WorkflowDefinition":
        """Parse a workflow object without silently dropping extension fields."""
        if not isinstance(value, Mapping):
            raise WorkflowError("工作流必须为对象")
        for field_name in ("id", "version", "nodes", "edges"):
            if field_name not in value:
                raise WorkflowError(f"workflow.{field_name}: required field")
        if not isinstance(value["nodes"], list) or not isinstance(value["edges"], list):
            raise WorkflowError("workflow.nodes and workflow.edges must be arrays")
        if not all(isinstance(item, Mapping) for item in (*value["nodes"], *value["edges"])):
            raise WorkflowError("节点和连线必须为对象")
        version = value["version"]
        if type(version) is not int or version < 1:
            raise WorkflowError(f"workflow.version: expected positive integer; received {version!r}")
        if not isinstance(value["id"], str) or not value["id"].strip():
            raise WorkflowError("workflow.id: expected a nonempty string")
        for key in ("strategies", "solver"):
            if not isinstance(value.get(key, {}), dict):
                raise WorkflowError(f"workflow.{key}: expected an object")
        if not all(isinstance(key, str) and isinstance(item, str)
                   for key, item in value.get("strategies", {}).items()):
            raise WorkflowError("workflow.strategies: expected string identifiers")
        nodes = []
        for index, node in enumerate(value["nodes"]):
            key = node.get("id")
            if not isinstance(key, str) or not key.strip() or len(key) > 128:
                raise WorkflowError(f"workflow.nodes[{index}].id: expected 1 to 128 characters")
            if not isinstance(node.get("type"), str) or not node["type"].strip():
                raise NodeInputError(key, "节点 type 必须为非空字符串")
            config = node.get("config", {})
            if not isinstance(config, dict):
                raise NodeInputError(key, "节点配置必须为对象")
            nodes.append({**node, "config": config})
        raw = dict(value)
        return cls(
            id=str(value["id"]), version=version,
            nodes=tuple(nodes),
            edges=tuple(dict(edge) for edge in value["edges"]),
            strategies=dict(value.get("strategies", {})), raw=raw,
        )

    def to_dict(self) -> dict[str, Any]:
        """Return the original JSON shape with normalized graph arrays."""
        if self.raw:
            return json.loads(json.dumps(self.raw, ensure_ascii=False))
        return {
            "id": self.id, "version": self.version,
            "nodes": [dict(node) for node in self.nodes],
            "edges": [dict(edge) for edge in self.edges],
            "strategies": dict(self.strategies),
        }


def _strategy_slot_from_dict(value: Mapping[str, Any]) -> StrategySlot:
    """Parse a strategy slot from an API catalog object."""
    strategies = tuple(
        item if isinstance(item, StrategySpec) else StrategySpec(
            interface_id=str(item["interface_id"]), strategy_id=str(item["strategy_id"]),
            title=str(item["title"]), version=str(item.get("version", "1")),
            description=str(item.get("description", "")), formal=bool(item.get("formal", True)),
            applicability=str(item.get("applicability", "")), source=str(item.get("source", "")),
            badge=str(item.get("badge", "builtin")), params_schema=dict(item.get("params_schema") or {}),
        ) for item in value.get("strategies", [])
    )
    return StrategySlot(
        interface_id=str(value["interface_id"]), label=str(value["label"]),
        default_strategy_id=str(value["default_strategy_id"]), strategies=strategies,
    )


def _check_unique_ports(node_type: str, ports: tuple[PortSpec, ...], direction: str) -> None:
    """Reject duplicate port names within one direction."""
    names = [port.name for port in ports]
    duplicates = sorted({name for name in names if names.count(name) > 1})
    if duplicates:
        raise WorkflowError(f"Node {node_type!r} has duplicate {direction} ports {duplicates!r}")


def _split_endpoint(endpoint: Any, field: str) -> tuple[str, str]:
    """Parse ``node.port`` endpoint syntax."""
    if not isinstance(endpoint, str) or "." not in endpoint:
        raise WorkflowError(f"workflow.edges.{field}: expected 'node.port', received {endpoint!r}")
    node_id, port_name = endpoint.rsplit(".", 1)
    if not node_id or not port_name:
        raise WorkflowError(f"workflow.edges.{field}: empty node or port in {endpoint!r}")
    return node_id, port_name


def edge_endpoints(edge: Mapping[str, Any], nodes: Mapping[str, Any]) -> tuple[str, str, str, str]:
    """Read node.port links and React Flow source/target links without allowing node IDs to hijack ports."""
    def endpoint(key: str, alias: str) -> tuple[str, str]:
        """Prefer typed node.port resolution for from/to links before bare node ID fallback."""
        handle = str(edge.get(alias + "Handle") or "")
        if key in edge and not handle:
            value = edge.get(key)
            if not isinstance(value, str) or not value:
                raise WorkflowError(f"连线缺少 {key} 节点")
            if "." in value:
                cand_id, cand_port = value.rsplit(".", 1)
                if cand_id in nodes and cand_port:
                    return cand_id, cand_port
            if value in nodes or "." not in value:
                return value, ""
            return _split_endpoint(value, key)
        value = edge.get(key) or edge.get(alias)
        if not isinstance(value, str) or not value:
            raise WorkflowError(f"连线缺少 {key} 节点")
        if value in nodes or "." not in value:
            return value, handle
        return _split_endpoint(value, key)

    return (*endpoint("from", "source"), *endpoint("to", "target"))


_MISSING = object()


def _lookup_path(value: Mapping[str, Any] | None, path: str) -> Any:
    """Read a dotted condition path and return ``_MISSING`` when absent."""
    if value is None:
        return _MISSING
    current: Any = value
    for part in path.split("."):
        if not isinstance(current, Mapping) or part not in current:
            return _MISSING
        current = current[part]
    return current


def _branch_state(node: Mapping[str, Any], project: Mapping[str, Any] | None) -> str:
    """Resolve a node condition consistently between validation and execution."""
    if node.get("enabled", True) is False:
        return "disabled"
    condition = node.get("when")
    if condition is None:
        return "active"
    if not isinstance(condition, Mapping) or "path" not in condition or "equals" not in condition:
        return "invalid"
    if project is None:
        return "unknown"
    actual = _lookup_path(project, str(condition["path"]))
    if actual is _MISSING:
        actual = None
    return "active" if actual == condition["equals"] else "inactive"


def _downstream(nodes: dict[str, Mapping[str, Any]], edges: list[tuple[str, str]]) -> dict[str, list[str]]:
    """Compute deterministic transitive downstream impact for every node."""
    adjacency: dict[str, list[str]] = {node_id: [] for node_id in nodes}
    for source, target in edges:
        adjacency[source].append(target)
    result: dict[str, list[str]] = {}
    for start in nodes:
        seen: set[str] = set()
        queue = deque(adjacency[start])
        while queue:
            current = queue.popleft()
            if current in seen:
                continue
            seen.add(current)
            queue.extend(adjacency[current])
        result[start] = [node_id for node_id in nodes if node_id in seen]
    return result


def _resolve_port(spec: NodeSpec, name: str, output: bool, node: Mapping[str, Any]) -> PortSpec:
    """Resolve editor handle aliases without bypassing physical units."""
    ports = spec.outputs if output else spec.inputs
    if output and spec.type == "loads.equipment" and name in {"value", "total_w"}:
        name = "equipment_heat"
    port = spec.port(name, output=output)
    if port is None and ports and name in (("", "out", "output", "value") if output else ("", "in", "input")):
        port = ports[0]
    if port is None:
        raise WorkflowError(f"unknown {'output' if output else 'input'} port {node['id']}.{name}")
    if output and spec.type == "custom.formula" and port.name in CUSTOM_HEAT_PORTS:
        unit = node.get("config", {}).get("unit", "W")
        if not isinstance(unit, str):
            raise WorkflowError("公式输出单位必须是字符串")
        if unit != "W":
            semantic = {"m²": "AreaM2", "°C": "TemperatureC", "K": "TemperatureK"}.get(unit, "Scalar")
            return PortSpec(port.name, "scalar", semantic, unit)
    return port


def _effective_aliases(src_id: str, port_name: str, count: int) -> set[str]:
    """Return non-CONTEXT expression aliases that actually bind to (src_id, port_name)."""
    alias = output_name(src_id)
    candidates = {f"{alias}__{port_name}"}
    if count == 1:
        candidates.update((alias, alias + "_w", alias + "_value"))
    return {name for name in candidates if name not in CONTEXT}


class _Phase(IntEnum):
    """Order snapshots independently of the number of intermediate plugins."""

    SOURCE = 0
    ADDITIVE = 1
    SNAPSHOT = 2
    STANDALONE = 3
    MARGIN = 4
    BALANCE = 5
    POST_BALANCE = 6
    POST_MARGIN = 7


def _schedule(
    nodes: Mapping[str, dict], plan: dict, inactive: frozenset[str],
) -> dict[str, Any]:
    """Rank only consumed edges. Transparent plugins carry their latest upstream phase."""
    configs, targets = plan["custom_configs"], plan["custom_targets"]
    pairs = [(src, dst) for src, dst in plan["dataflow"] if dst not in inactive]
    parents: dict[str, list[str]] = {key: [] for key in sorted(nodes)}
    for src, dst in pairs:
        parents[dst].append(src)
    order = list(TopologicalSorter(parents).static_order())
    downstream = _downstream(nodes, pairs)
    balances = {key for key in nodes if nodes[key]["type"] == "loads.total_balance"}
    post = {dst for key in balances for dst in downstream[key]}
    wired = {key for key, ports in targets.items() if ports}
    collectors = {key for key in wired if nodes[key]["type"] == "custom.formula"}
    relayed = set()
    balance_values = {f"{key}.total_heat" for key in balances}
    ranks: dict[str, tuple[int, int, str]] = {}
    for key in order:
        upstream = max((ranks[src] for src in parents[key]), default=(_Phase.SOURCE, 0, ""))
        if key in balances:
            ranks[key] = (_Phase.BALANCE, 0, "")
            continue
        if key not in configs:
            ranks[key] = upstream
            continue
        kind = nodes[key]["type"]
        if kind == "custom.scale_factor":
            phase = _Phase.POST_MARGIN if key in post else _Phase.MARGIN
        else:
            consumers = set(downstream[key])
            if key in post:
                phase = _Phase.POST_BALANCE
            elif key not in wired and not wired.intersection(consumers):
                phase = _Phase.STANDALONE
            else:
                reads_total = key in plan["snapshot_readers"] and key not in inactive
                phase = _Phase.SNAPSHOT if reads_total else _Phase.ADDITIVE
            if upstream[0] in (_Phase.MARGIN, _Phase.POST_MARGIN) and (key not in post or configs[key]["apply_to_total"]):
                raise NodeInputError(key, "加法节点不能依赖后置裕度节点，请调整连线")
            # A pure reference transports the same total through any number of meters.
            identity = key not in inactive and plan["identities"].get(key) in balance_values
            if identity:
                balance_values.update((f"{key}.value", f"{key}.total_w"))
            if key not in wired and (collectors & consumers or (identity and configs.keys() & consumers)):
                relayed.add(key)
        phase = max(phase, upstream[0])
        depth = upstream[1] + 1 if phase == upstream[0] else 1
        ranks[key] = (phase, depth, key if kind == "custom.scale_factor" else "")

    # Stable sorting preserves the topological order of nodes sharing the same rank.
    order.sort(key=ranks.get)
    stages, levels = {}, {}
    start = 0
    for layer, (_, group) in enumerate(groupby(order, key=ranks.get)):
        for key in group:
            if key in configs:
                levels[key] = layer
            stages[key] = max(start, max((stages[p] + 1 for p in parents[key]), default=0))
        start = max(stages.values()) + 1
    return {"execution_order": order, "stages": stages, "ref_downstream": downstream,
            "custom_levels": levels, "relayed": relayed, "post": post}


def _compile_inputs(nodes: dict, registry: NodeRegistry, plan: dict) -> None:
    """Resolve aliases, numerical dependencies and required artifacts once per graph."""
    consumed: dict[str, dict[str, tuple[str, set[str]]]] = {}
    required: dict[str, set[str]] = {key: set() for key in nodes}
    snapshots, identities = set(), {}
    for key, bindings in plan["bindings"].items():
        kind = nodes[key]["type"]
        config = plan["custom_configs"][key]
        used: set[str] = set()
        root = None
        if kind == "custom.formula":
            root, names, _ = parse_expression(config["expression"])
            used = set(names)
            if used.intersection(LOADS):
                snapshots.add(key)
        consumed[key] = {}
        aliases: dict[str, str] = {}
        counts = Counter(source for source, _, _ in bindings)
        for source, port, unit in sorted(bindings):
            ref = f"{source}.{port}"
            names_for_port = _effective_aliases(source, port, counts[source])
            for name in names_for_port:
                if aliases.setdefault(name, ref) != ref:
                    raise NodeInputError(key, f"上游变量名冲突 {name}，请重命名节点 ID")
            referenced = names_for_port & used
            if referenced or kind == "custom.scale_factor":
                consumed[key][ref] = unit, referenced
                required[key].add(ref)
        if isinstance(root, ast.Name) and root.id in aliases:
            identities[key] = aliases[root.id]
    pairs = set()
    for src, port, dst, inlet in plan["endpoints"].values():
        ref = f"{src}.{port}"
        if dst in consumed and ref not in consumed[dst]:
            continue
        if dst not in consumed and registry.executor(nodes[dst]["type"]) is not None:
            spec = registry.get(nodes[dst]["type"]).port(inlet, output=False)
            if spec.cardinality == "one" and not spec.nullable:
                required[dst].add(ref)
        pairs.add((src, dst))
    plan.update(dataflow=sorted(pairs), consumed=consumed, required=required,
                identities=identities, snapshot_readers=snapshots)


def validate_workflow(
    workflow: Mapping[str, Any] | WorkflowDefinition,
    node_registry: NodeRegistry,
    *,
    project: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """Validate the structural DAG before compiling its active numerical dependencies."""
    definition = workflow if isinstance(workflow, WorkflowDefinition) else WorkflowDefinition.from_dict(workflow)
    errors: list[str] = []
    warnings: list[str] = []
    node_index: dict[str, Mapping[str, Any]] = {}
    configs: dict[str, dict] = {}
    transform_configs: dict[str, dict] = {}
    error_node = error_port = None
    handoff = definition.id == "handoff-cabin-20261220"
    builtin_types = set(builtin_node_registry()) if handoff else set()
    seen_types: dict[str, str] = {}
    for position, node in enumerate(definition.nodes):
        node_id = node["id"]
        if node_id in node_index:
            error_node = error_node or node_id
            errors.append(f"workflow.nodes[{position}].id: duplicate identifier {node_id!r}")
        node_index[node_id] = node
        node_type = node["type"]
        try:
            node_registry.get(node_type)
            if (handoff and node_type in builtin_types and node_type not in CUSTOM
                    and node_type not in TRANSFORM and node_type != "loads.equipment"):
                if node_type in seen_types:
                    raise NodeInputError(node_id, f"单例节点 {node_type} 已存在于 {seen_types[node_type]}")
                seen_types[node_type] = node_id
            if not isinstance(node.get("enabled", True), bool) or node.get("on_disabled", "skip_branch") not in (
                "skip_branch", "use_default", "error"
            ):
                raise NodeInputError(node_id, "启停或分支模式无效")
            if node_type in CUSTOM:
                configs[node_id] = custom_config(node)
            elif node_type in TRANSFORM:
                transform_configs[node_id] = custom_config(node)
        except (WorkflowError, NodeInputError) as error:
            error_node = error_node or node_id
            if is_private(node):
                errors.append(f"节点 {node_id} 参数或表达式无效，请检查本地配置")
            else:
                errors.append(f"节点 {node_id} 参数或类型无效，{error}")

    # Reject node IDs that collide with any other node's declared node.port address.
    reserved_ports: dict[str, str] = {}
    for other_id, other_node in node_index.items():
        try:
            other_spec = node_registry.get(str(other_node.get("type")))
        except WorkflowError:
            continue
        for port in (*other_spec.inputs, *other_spec.outputs):
            reserved_ports.setdefault(f"{other_id}.{port.name}", other_id)
    for nid in node_index:
        owner = reserved_ports.get(nid)
        if owner is not None and owner != nid:
            error_node = error_node or nid
            errors.append(f"节点 ID {nid!r} 与现有端口地址 {nid!r} 冲突")

    branch_states = {key: _branch_state(node, project) for key, node in node_index.items()}
    incoming: dict[str, list[tuple[str, str]]] = {key: [] for key in node_index}
    endpoints = {}
    connections: set[tuple[str, str, str, str]] = set()
    canonical_edges = []
    bindings: dict[str, list[tuple[str, str, str]]] = {key: [] for key in configs}
    actual_links: dict[tuple[str, str], tuple[str, str]] = {}
    balance_ports: dict[str, set[str]] = {}
    for position, edge in enumerate(definition.edges):
        edge_id = str(edge.get("id", f"edge_{position}"))
        try:
            source_id, source_port, target_id, target_port = edge_endpoints(edge, node_index)
        except WorkflowError as error:
            errors.append(str(error))
            continue
        if source_id not in node_index:
            error_node = error_node or source_id
            errors.append(f"workflow.edges[{position}].from: unknown node {source_id!r}")
            continue
        if target_id not in node_index:
            error_node = error_node or target_id
            errors.append(f"workflow.edges[{position}].to: unknown node {target_id!r}")
            continue
        try:
            src, dst = node_index[source_id], node_index[target_id]
            src_type, dst_type = src["type"], dst["type"]
            source_spec = node_registry.get(src_type)
            target_spec = node_registry.get(dst_type)
            output = _resolve_port(source_spec, source_port, True, src)
            target = _resolve_port(target_spec, target_port, False, dst)
            compatible, reason = output.compatible_with(target)
            if not compatible:
                raise WorkflowError(f"端口不兼容 {source_id}.{output.name} → {target_id}.{target.name}，{reason}")
            # Bare canvas links to a diagnostic consumer are dependencies, never a replacement boundary.
            dependency = source_id in configs and not target_port and dst_type == "loads.ua"
            if (handoff or src_type in TRANSFORM or dst_type in TRANSFORM) and not dependency:
                accepted = allowed_sources(dst_type, target.name)
                if accepted and f"{src_type}.{output.name}" not in accepted:
                    raise WorkflowError(
                        f"物理端口 {target_id}.{target.name} 不能接入 {source_id}.{output.name}，"
                        f"允许来源 {', '.join(accepted)}"
                    )
            connection = source_id, output.name, target_id, target.name
            if edge_id in endpoints and endpoints[edge_id] != connection:
                raise WorkflowError(f"duplicate edge identifier {edge_id!r}")
            if connection in connections:
                continue
            connections.add(connection)
            writer = target_id, target.name
            if not dependency:
                if writer in actual_links and target.cardinality != "many":
                    raise WorkflowError(f"input port {target_id}.{target.name} has multiple writers")
                actual_links[writer] = (source_id, output.name)
            if target_id in bindings:
                bindings[target_id].append((source_id, output.name, output.unit))
            canonical_edges.append(edge)
            endpoints[edge_id] = connection
            incoming[target_id].append((target.name, f"{source_id}.{output.name}"))
        except WorkflowError as error:
            error_node = error_node or (source_id if source_id in configs else target_id)
            error_port = error_port or target_port
            if is_private(node_index[source_id]) or is_private(node_index[target_id]):
                errors.append(f"workflow.edges[{position}]: 端口不兼容 (semantic_type)，请检查本地私有节点配置")
            else:
                errors.append(f"workflow.edges[{position}]: {error}")
    transform_plan, resolved = {}, {}
    if not errors:
        try:
            transform_plan, resolved = compile_transforms(
                node_index, endpoints, actual_links, transform_configs, branch_states,
            )
        except NodeInputError as error:
            error_node, error_port = error.node_id, error.port
            errors.append(str(error))
    for source, output, target, inlet in resolved.values():
        if node_index[target]["type"] == "loads.total_balance" and inlet == "heat_terms":
            ports = balance_ports.setdefault(source, set())
            if output in ports:
                error_node, error_port = error_node or source, error_port or output
                errors.append(f"节点 {source}.{output} 经多条路径重复接入总平衡")
            ports.add(output)

    # A physical input orders a margin but contributes no watts to its snapshot.
    for key, inputs in bindings.items():
        if node_index[key]["type"] != "custom.scale_factor":
            continue
        for source, output, _ in inputs:
            kind = node_index[source]["type"]
            if (kind, output) not in TOTAL_PORTS and kind != "loads.equipment":
                continue
            collected = balance_ports.get(source, set())
            if output not in collected and "equipment_heat" not in collected and not {"cockpit_w", "cabin_w"} <= collected:
                error_node, error_port = error_node or key, error_port or "input"
                errors.append(f"节点 {key} 是全局裕度，不能替代 {source}.{output} 的采集边，请使用 transform.heat_scale")
    if handoff:
        for kind in ("scenario.resolve", "environment.skin_solar", "loads.structure", "loads.total_balance"):
            if kind not in seen_types:
                error_node = error_node or kind
                errors.append(f"缺少必要节点 {kind}")
        for kind, requirements in REQUIRED_LINKS.items():
            key = seen_types.get(kind)
            if not key or branch_states[key] in {"disabled", "inactive"}:
                continue
            for port, expected in requirements.items():
                source, output = actual_links.get((key, port), ("", ""))
                if source in transform_plan.get("transform_traces", {}):
                    trace = transform_plan["transform_traces"][source]
                    source, output = trace["root_node_id"], trace["root_port"]
                if (not source or f"{node_index[source]['type']}.{output}" != expected
                        or branch_states[source] != "active"):
                    error_node, error_port = error_node or key, error_port or port
                    errors.append(f"节点 {key} 缺少必要输入端口 {port}，须连接已启用的 {expected}")
    # Every required scalar plugin input must have an actual writer.
    for nid, node in node_index.items():
        kind = str(node.get("type", ""))
        if kind in CUSTOM or kind in TRANSFORM or branch_states[nid] != "active":
            continue
        try:
            spec = node_registry.get(kind)
            node_exec = node_registry.executor(kind)
        except WorkflowError:
            continue
        if node_exec is None:
            continue
        for port in spec.inputs:
            if not port.nullable and port.cardinality == "one" and (nid, port.name) not in actual_links:
                error_node, error_port = error_node or nid, error_port or port.name
                errors.append(f"插件节点 {nid} 缺少必填输入端口 {port.name}")
    # Reject redundant simultaneous total + zone ports from the same node into loads.total_balance.
    for src_id, ports in balance_ports.items():
        total_ports = ports & {"equipment_heat", "value", "total_w"}
        zone_ports = ports & {"cockpit_w", "cabin_w"}
        if len(total_ports) > 1 or (total_ports and zone_ports):
            error_node = error_node or src_id
            errors.append(f"节点 {src_id} 不能同时将多个总热流或分舱端口重复接入总平衡")

    edge_pairs = sorted({(src, dst) for src, _, dst, _ in endpoints.values()})
    graph = TopologicalSorter()
    for src, dst in edge_pairs:
        graph.add(dst, src)
    try:
        graph.prepare()
    except CycleError as error:
        cyclic = error.args[1]
        error_node = error_node or next((key for key in cyclic if key in configs), cyclic[0])
        errors.append(f"工作流存在环路 (cycle)，涉及节点 {cyclic!r}")

    for key, state in branch_states.items():
        if state == "invalid":
            error_node = error_node or key
            errors.append(f"节点 {key} 的分支条件缺少 path 或 equals")
    if any(state == "unknown" for state in branch_states.values()):
        warnings.append("one or more branch conditions could not be resolved without project context")
    for node_id, state in branch_states.items():
        node = node_index[node_id]
        if state in {"disabled", "inactive"} and node.get("on_disabled", "skip_branch") == "error":
            warnings.append(f"node {node_id!r} is {state} and requires explicit downstream handling")

    plan = {
        "transform_plan": transform_plan, "resolved_endpoints": resolved,
        "port": error_port, "bindings": bindings, "custom_levels": {},
        "balance_ports": balance_ports, "edges": canonical_edges,
        "custom_targets": {key: sorted(balance_ports.get(key, ())) for key in configs},
        "node_id": error_node, "incoming": incoming, "endpoints": endpoints, "custom_configs": configs,
        "custom_upstream": {key: sorted({src for src, _, _ in items}) for key, items in bindings.items()},
        "errors": errors, "warnings": warnings, "execution_order": [],
        "branch_states": branch_states, "downstream_impact": _downstream(node_index, edge_pairs),
    }
    if not errors:
        try:
            _compile_inputs(node_index, node_registry, plan)
            plan["privacy"] = PrivacyContext(node_index.values(), plan["consumed"])
            # Disabled transforms remain in the dataflow as identity operations.
            inactive = frozenset(key for key, state in branch_states.items()
                                 if state != "active" and key not in transform_configs)
            plan["inactive"] = inactive
            plan.update(_schedule(node_index, plan, inactive))
        except NodeInputError as error:
            plan["node_id"] = error.node_id
            errors.append(str(error))
    plan["valid"] = not errors
    return plan


def load_plugin_module(
    module_name_or_path: str,
    node_registry: NodeRegistry,
    strategy_registry: StrategyRegistry,
    workflow_registry: WorkflowRegistry | None = None,
) -> dict[str, Any]:
    """Load one explicit trusted plugin and return its module and SHA-256 record."""
    candidate = Path(module_name_or_path)
    if candidate.suffix == ".py" or candidate.exists():
        path = candidate.resolve()
        if not path.is_file():
            raise WorkflowError(f"Plugin module is not a file: {module_name_or_path!r}")
        source = path.read_bytes()
        module_id = f"temperature_load_plugin_{hashlib.sha256(source).hexdigest()[:16]}"
        spec = importlib.util.spec_from_file_location(module_id, path)
        if spec is None or spec.loader is None:
            raise WorkflowError(f"Cannot create an import spec for plugin {str(path)!r}")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
    else:
        module = importlib.import_module(module_name_or_path)
        origin_value = getattr(module, "__file__", None)
        if not origin_value:
            raise WorkflowError(f"Plugin module has no file origin: {module_name_or_path!r}")
        path = Path(origin_value).resolve()
        source = path.read_bytes()
    register = getattr(module, "register", None)
    register_domain = getattr(module, "register_domain", None)
    if not callable(register) and not callable(register_domain):
        raise WorkflowError(f"Plugin {module_name_or_path!r} must expose register or register_domain")
    if register is not None:
        if not callable(register) or len(inspect.signature(register).parameters) != 2:
            raise WorkflowError(f"Plugin register must accept exactly two parameters: {module_name_or_path!r}")
        register(node_registry, strategy_registry)
    if register_domain is not None:
        if not callable(register_domain) or len(inspect.signature(register_domain).parameters) != 1:
            raise WorkflowError("Plugin register_domain must accept exactly one registry")
        if workflow_registry is None:
            raise WorkflowError("register_domain requires a WorkflowRegistry")
        register_domain(workflow_registry)
    return {
        "module": path.stem if candidate.suffix == ".py" or candidate.exists() else module_name_or_path,
        "sha256": hashlib.sha256(source).hexdigest(),
        "registered_nodes": node_registry.catalog(),
        "registered_strategies": [item.to_dict() for item in strategy_registry.catalog()],
    }


def builtin_node_registry() -> NodeRegistry:
    """Create the built-in catalog shared by CLI, API, and tests."""
    registry = NodeRegistry()

    def temperature_c(name: str) -> PortSpec:
        """Declare an absolute Celsius observation."""
        return PortSpec(name, "scalar", "TemperatureC", "°C")

    def heat_w(name: str, cardinality: str = "one") -> PortSpec:
        """Declare a signed heat-flow port."""
        return PortSpec(name, "scalar", "HeatW", "W", cardinality=cardinality, sign_convention="into_zone_positive")

    def area_m2(name: str) -> PortSpec:
        """Declare a nonnegative area."""
        return PortSpec(name, "scalar", "AreaM2", "m²")

    common = (
        ("compat.legacy_v1", "v1 只读兼容", "compat", "legacy", (), ()),
        ("geometry.layout", "计算区域尺寸", "geometry", "layout", (), ()),
        ("surface.inventory", "蒙皮与透明面面积", "geometry", "surface", (area_m2("gross_skin_area"),), (area_m2("opaque_skin_area"),)),
        ("geometry.frame_stringer", "逐框与长桁几何", "geometry", "frame", (), ()),
        ("surface.net_area", "净蒙皮面积", "geometry", "area", (area_m2("opaque_skin_area"),), (area_m2("net_skin_area"),)),
        ("structure.band_map", "结构分带", "structure", "band", (), ()),
        ("structure.fin_region", "框桁肋片", "structure", "fin", (temperature_c("skin_temperature"), temperature_c("cabin_temperature")), (heat_w("frame_heat"), heat_w("stringer_heat"))),
        ("structure.skin_band", "净蒙皮分带", "structure", "skin", (temperature_c("skin_temperature"), temperature_c("cabin_temperature")), (heat_w("band_heat"),)),
        ("boundary.materials", "物性与边界", "boundary", "material", (), ()),
        ("branch.floor_gate", "是否含气密地板", "branch", "branch", (), ()),
        ("floor.boundary", "地板边界", "floor", "floor", (temperature_c("ambient_temperature"), temperature_c("cabin_temperature")), ()),
        ("floor.fin_geometry", "地板肋片几何", "floor", "beam", (), ()),
        ("floor.solve", "双空腔地板", "floor", "floor", (temperature_c("ambient_temperature"), temperature_c("cabin_temperature")), (heat_w("floor_heat"),)),
        ("loads.structure", "结构热载荷", "loads", "sum", (heat_w("heat_terms", "many"),), (heat_w("structural_heat"),)),
        ("glazing.inventory", "透明面输入", "glazing", "window", (), ()),
        ("glazing.solve", "透明面与太阳", "glazing", "sun", (temperature_c("skin_temperature"), temperature_c("cabin_temperature")), (heat_w("glazing_heat"), heat_w("solar_heat"))),
        ("scenario.resolve", "工况解析", "scenario", "scenario", (), (temperature_c("ambient_temperature"), temperature_c("cabin_temperature"))),
        ("environment.skin_solar", "蒙皮温度与太阳辐照", "environment", "sun", (temperature_c("ambient_temperature"),), (temperature_c("skin_temperature"),)),
        ("partition.endwall", "端隔板", "partition", "partition", (temperature_c("ambient_temperature"), temperature_c("skin_temperature"), temperature_c("cabin_temperature")), (heat_w("endwall_heat"),)),
        ("partition.interzone", "舱间隔板", "partition", "partition", (temperature_c("cabin_temperature"),), (heat_w("partition_heat"),)),
        ("loads.personnel", "人员显热", "loads", "person", (temperature_c("cabin_temperature"),), (heat_w("personnel_heat"),)),
        ("loads.equipment", "电子设备", "loads", "equipment", (),
         (heat_w("equipment_heat"), heat_w("cockpit_w"), heat_w("cabin_w"))),
        ("loads.total_balance", "总热平衡", "loads", "total", (heat_w("heat_terms", "many"),), (heat_w("total_heat"),)),
        ("loads.ua", "逐工况 UA", "loads", "ua", (heat_w("structural_heat"), temperature_c("skin_temperature"), temperature_c("cabin_temperature")), (PortSpec("ua", "scalar", "ConductanceWPerK", "W/K", nullable=True),)),
    )
    for node_type, title, group, icon, inputs, outputs in common:
        registry.register(node_type, title, group=group, icon=icon, inputs=inputs, outputs=outputs)
    for kind, (title, icon, _, _) in CUSTOM.items():
        registry.register(kind, title, group="custom", icon=icon,
                          role="source" if kind == "custom.heat_source" else "global",
                          inputs=(heat_w("input", "many"),),
                          outputs=tuple(heat_w(key) for key in CUSTOM_HEAT_PORTS),
                          executor=partial(calculate_custom, kind))
    for kind, (title, icon, _, _) in TRANSFORM.items():
        make_port = temperature_c if kind == "transform.temperature_bias" else heat_w
        inlet = make_port("input")
        registry.register(kind, title, group="transform", icon=icon, role="transform",
                          inline_ports=(inlet.semantic_type,), inputs=(inlet,), outputs=(make_port("output"),),
                          executor=partial(calculate_transform, kind))
    slots = {
        "environment.skin_solar": (StrategySlot("skin.boundary", "蒙皮边界", "flight_recovery_table_v1"),),
        "structure.skin_band": (
            StrategySlot("insulation.effective", "隔热层厚度", "compressed_effective_thickness"),
            StrategySlot("gap.transfer", "自然对流与辐射", "natural_radiation_v1"),
        ),
        "structure.fin_region": (
            StrategySlot("insulation.effective", "肋片侧隔热层", "compressed_effective_thickness"),
            StrategySlot("gap.transfer", "肋片侧气隙换热", "natural_radiation_v1"),
        ),
        "floor.solve": (StrategySlot("floor.transfer", "地板换热", "double_cavity_fin_v1"),),
        "partition.endwall": (StrategySlot("partition.transfer", "端隔板算法", "endwall_b1_26frame_pressurized"),),
        "glazing.solve": (
            StrategySlot("solar.effective_area", "太阳投影", "max_projection_scan_1deg"),
            StrategySlot("solar.transmittance", "层间透射率", "layer_reflection_absorption"),
        ),
        "loads.personnel": (StrategySlot("personnel.sensible", "人员冷天修正", "handoff_cold_factor_0_2"),),
        "loads.ua": (StrategySlot("ua.definition", "UA 定义", "per_case_structural_delta_t"),),
    }
    for node_type, node_slots in slots.items():
        registry.set_strategy_slots(node_type, node_slots)
    return registry


def builtin_strategy_registry() -> StrategyRegistry:
    """Create the built-in strategy catalog with no third-party imports."""
    from .handoff import BUILTIN_STRATEGIES

    fields = {
        ("solar.effective_area", "direct_projection"): (
            FieldSchema("azimuth_deg", "太阳方位角", FieldBinding("node_config", "azimuth_deg", "glazing.solve"),
                        "°", min=0, max=360, default=0),
            FieldSchema("elevation_deg", "太阳高度角", FieldBinding("node_config", "elevation_deg", "glazing.solve"),
                        "°", min=0, max=90, default=0),
        ),
        ("skin.boundary", "prescribed"): (
            FieldSchema("skin_c", "指定蒙皮温度", FieldBinding("node_config", "skin_c", "environment.skin_solar"),
                        "°C", min=-273.15, max=2000),
        ),
        ("gap.transfer", "fixed_h"): (
            FieldSchema("fixed_gap_h_w_m2_k", "气隙换热系数", FieldBinding("workflow_solver", "fixed_gap_h_w_m2_k"),
                        "W/(m² K)", min=1e-12, max=1e6, default=5),
        ),
    }
    registry = StrategyRegistry()
    for (interface_id, strategy_id), method in BUILTIN_STRATEGIES.items():
        params = fields.get((interface_id, strategy_id), ())
        registry.register(
            interface_id, strategy_id, method.title, method.implementation,
            params_schema={"fields": [item.to_dict() for item in params]} if params else {},
            description=method.description, applicability=method.applicability, source=method.source,
        )
    return registry
