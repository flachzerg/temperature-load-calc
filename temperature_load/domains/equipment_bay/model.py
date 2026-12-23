"""Steady heat into a controlled volume from a series wall and internal devices."""

from __future__ import annotations

from math import fsum, isfinite
from typing import Any

from ...formula import mathml
from ...project_io import InputError, index_by_id
from ...workbench.contracts import FieldBinding, FieldSchema, Row
from ...workbench.runtime import run_cases, selected_cases
from ...workflow import NodeSpec, PortSpec, StrategyRegistry, StrategySlot, WorkflowDefinition, edge_endpoints

INTERFACE = "wall.transfer"
LAYERED = "layered_resistance"
SPECIFIED = "specified_u"
AREA = FieldSchema("area_m2", "换热面积", FieldBinding("model", "area_m2"), "m²", min=1e-12)
FILMS = tuple(FieldSchema(name, label, FieldBinding("model", name), "W/(m² K)", min=1e-12)
              for name, label in (("inside_h_w_m2_k", "内表面换热系数"), ("outside_h_w_m2_k", "外表面换热系数")))
U_FIELD = FieldSchema("u_w_m2_k", "传热系数", FieldBinding("node_config", "u_w_m2_k", "bay.wall"),
                      "W/(m² K)", min=1e-12)


def number(row: Row, key: str, low: float = 1e-12, high: float = float("inf")) -> float:
    """Read a finite scalar in physical bounds without treating booleans as numbers."""
    value = row.get(key)
    if type(value) not in (float, int) or not isfinite(value) or not low <= value <= high:
        raise InputError(f"{row.get('id', 'model')}.{key} must be finite in [{low}, {high}], got {value!r}")
    return float(value)


def entities(model: Row, key: str) -> list[Row]:
    """Validate unique nonempty row identities for variable-length collections."""
    rows = model.get(key)
    if not isinstance(rows, list) or any(not isinstance(row, dict) or not isinstance(row.get("id"), str)
                                        or not row["id"].strip() for row in rows):
        raise InputError(f"model.{key} must contain objects with stable IDs")
    index_by_id(rows, key)
    return rows


def layered_resistance(model: Row, config: Row) -> float:
    """Combine both film resistances and all homogeneous layers in series."""
    terms = [1 / number(model, film.name) for film in FILMS]
    terms.extend(number(layer, "thickness_m") / number(layer, "conductivity_w_m_k")
                 for layer in entities(model, "layers"))
    return 1 / fsum(terms)


def specified_u(model: Row, config: Row) -> float:
    """Use an overall coefficient already incorporating both surface films."""
    return number(config, U_FIELD.name)


def strategies() -> StrategyRegistry:
    """Bind each strategy's actual computation and editor fields together."""
    registry = StrategyRegistry()
    registry.register(INTERFACE, LAYERED, "分层热阻", layered_resistance,
                      description="内外表面热阻与各材料层导热热阻串联",
                      params_schema={"fields": [field.to_dict() for field in FILMS]})
    registry.register(INTERFACE, SPECIFIED, "指定传热系数", specified_u,
                      description="使用已包含两侧表面热阻的总传热系数",
                      params_schema={"fields": [U_FIELD.to_dict()]})
    return registry


def node_catalog(registry: StrategyRegistry) -> list[Row]:
    """Declare all three directed dependencies and the replaceable wall algorithm."""
    delta = PortSpec("delta_t_k", "scalar", "TemperatureDifferenceK", "K")
    wall, power, total = (PortSpec(name, "scalar", "HeatW", "W")
                          for name in ("wall_w", "equipment_w", "total_w"))
    slot = StrategySlot(INTERFACE, "壁面换热", LAYERED, tuple(registry.catalog(INTERFACE)))
    specs = (NodeSpec("bay.scenario", "工况输入", "scenario", "scenario", outputs=(delta,)),
             NodeSpec("bay.wall", "壁面换热", "wall", "wall", (delta,), (wall,), (slot,)),
             NodeSpec("bay.power", "设备功率", "power", "equipment", outputs=(power,)),
             NodeSpec("bay.balance", "热平衡", "loads", "total", (wall, power), (total,)))
    return [spec.to_dict() for spec in specs]


def summarize(cases: list[Row]) -> Row:
    """Select signed extremes from unrounded net power."""
    extremes = {}
    for name, choose in (("maximum", max), ("minimum", min)):
        row = choose(cases, key=lambda item: item["total_w"])
        extremes[name] = {key: row[key] for key in ("scenario_id", "label", "total_w")}
    return {"total_cases": len(cases), "passed_cases": len(cases), "warning_cases": 0, "extremes": extremes}


def _is_private_item(item: Any) -> bool:
    """Return whether a node, config, or model entity requests redaction."""
    return isinstance(item, dict) and item.get("visibility") in ("internal", "local", "redacted")


class EquipmentBayRun:
    """Compile a typed four-node graph once per edited model."""

    def __init__(self, project: Row, workflow: Row, registry: StrategyRegistry) -> None:
        """Validate graph connectivity, physical parameters and every scenario."""
        self.project, self.workflow, self.registry = project, workflow, registry
        self.model = project["model"]
        graph = WorkflowDefinition.from_dict(workflow)
        self.specs = {spec["type"]: spec for spec in node_catalog(registry)}
        self.nodes = {node["type"]: node for node in graph.nodes}
        by_id = index_by_id(list(graph.nodes), "nodes")
        if len(graph.nodes) != len(self.specs) or self.nodes.keys() != self.specs.keys():
            raise InputError("Expected exactly one instance of each equipment workflow node")
        if any(node.get("enabled", True) is not True for node in graph.nodes):
            raise InputError("All four heat balance nodes must be enabled")
        producers = {port["name"]: kind for kind, spec in self.specs.items() for port in spec["outputs"]}
        required = {(self.nodes[producers[p["name"]]]["id"], p["name"], self.nodes[kind]["id"], p["name"])
                    for kind, spec in self.specs.items() for p in spec["inputs"]}
        edges = [edge_endpoints(edge, by_id) for edge in graph.edges]
        if set(edges) != required or len(edges) != len(required):
            raise InputError("workflow.edges must connect each required input to its unique producer")
        if graph.strategies.keys() - {INTERFACE}:
            raise InputError(f"Unknown strategy interface in {graph.strategies!r}")
        self.strategy = graph.strategies.get(INTERFACE, LAYERED)
        self.area = number(self.model, AREA.name)
        self.u = self.coefficient(self.strategy)
        wall_node = self.nodes["bay.wall"]
        power_node = self.nodes["bay.power"]
        layers = entities(self.model, "layers")
        devices = entities(self.model, "devices")
        self._wall_private = (_is_private_item(wall_node) or _is_private_item(wall_node.get("config"))
                              or any(_is_private_item(layer) for layer in layers))
        self._power_private = _is_private_item(power_node) or _is_private_item(power_node.get("config"))
        self._private_devices = {d["id"] for d in devices if _is_private_item(d)}
        self.powers = {d["id"]: number(d, "power_w", 0) * number(d, "duty_factor", 0, 1) for d in devices}
        self.power = fsum(self.powers.values())
        for group in project["scenario_sets"]:
            for row in group["scenarios"]:
                for key in ("ambient_c", "target_c"):
                    number(row, key, -273.15)

    def coefficient(self, strategy: str) -> float:
        """Resolve and validate only the inputs required by the selected method."""
        _, compute = self.registry.get(INTERFACE, strategy)
        return compute(self.model, self.nodes["bay.wall"]["config"])

    def comparison(self, request: Row | None) -> tuple[str, str]:
        """Validate both strategy choices before observing any operating point."""
        if request is None:
            return LAYERED, SPECIFIED
        if not isinstance(request, dict) or request.get("interface_id") != INTERFACE:
            raise InputError(f"Expected comparison for {INTERFACE}")
        a, b = request.get("strategy_a"), request.get("strategy_b")
        for key in (a, b):
            if not isinstance(key, str):
                raise InputError("Expected strategy_a and strategy_b")
            self.coefficient(key)
        return a, b

    def plan(self, **options: Any) -> Row:
        """Expose the fixed topology using the actual instance IDs."""
        _, rows = selected_cases(self.project, **options)
        if options.get("comparison_enabled") is not False and options.get("compare_strategies") is not None:
            self.comparison(options["compare_strategies"])
        if options.get("validation_mode") == "observed":
            for row in rows:
                self.execute_case(row)
        nodes = [{**spec, **self.nodes[kind], "branch_state": "active",
                  "strategy_id": self.strategy if spec["strategy_slots"] else None} for kind, spec in self.specs.items()]
        levels = (("bay.scenario", "bay.power"), ("bay.wall",), ("bay.balance",))
        stages = [{"id": f"stage-{i}", "node_ids": [self.nodes[k]["id"] for k in level]}
                  for i, level in enumerate(levels, 1)]
        order = [key for stage in stages for key in stage["node_ids"]]
        report = {"valid": True, "errors": [], "warnings": [], "execution_order": order,
                  "branch_states": dict.fromkeys(order, "active")}
        return {**report, "plan": {**report, "nodes": nodes, "stages": stages, "missing_inputs": []}}

    def execute_case(self, scenario: Row) -> Row:
        """Evaluate signed flux and emit a typed MathML trace for every node."""
        delta = scenario["ambient_c"] - scenario["target_c"]
        wall = self.area * self.u * delta
        total = fsum((wall, self.power))
        if not isfinite(total):
            raise InputError(f"Nonfinite heat balance in {scenario['id']!r}")
        traces = {}
        def trace(kind: str, formula: str, inputs: list[Row], value: float) -> None:
            """Link public substitutions and output units to a graph instance."""
            node_id = self.nodes[kind]["id"]
            spec = self.specs[kind]
            port = spec["outputs"][0]
            traces[node_id] = {"node_id": node_id, "node_type": kind, "title": spec["title"], "status": "passed",
                               "formula_text": formula, "formula_mathml": mathml(formula), "substitutions": inputs,
                               "inputs": inputs, "outputs": [{**port, "value": value}], "iterations": []}

        trace("bay.scenario", "ΔT = T_o - T_i", [
            {"name": "T_o", "value": scenario["ambient_c"], "unit": "°C"},
            {"name": "T_i", "value": scenario["target_c"], "unit": "°C"},
        ], delta)
        if self._power_private:
            power_inputs: list[Row] = [{"name": "P_devices", "visibility": "redacted"}]
        else:
            power_inputs = [
                {"name": key, "value": value, "unit": "W"}
                for key, value in self.powers.items()
                if key not in self._private_devices
            ]
            if self._private_devices:
                power_inputs.append({"name": "redacted_devices", "visibility": "redacted"})
        trace("bay.power", "P = Σ P_j d_j", power_inputs, self.power)
        wall_inputs: list[Row] = [
            {"name": "U", "visibility": "redacted"} if self._wall_private else {"name": "U", "value": self.u, "unit": "W/(m² K)"},
            {"name": "A", "value": self.area, "unit": "m²"},
            {"name": "ΔT", "value": delta, "unit": "K"},
        ]
        trace("bay.wall", "Q = U A ΔT", wall_inputs, wall)
        trace("bay.balance", "Q_t = Q + P", [
            {"name": "Q", "value": wall, "unit": "W"},
            {"name": "P", "value": self.power, "unit": "W"},
        ], total)
        return {"scenario_id": scenario["id"], "label": scenario.get("label", scenario["id"]),
                "ambient_c": scenario["ambient_c"], "target_c": scenario["target_c"], "delta_t_k": delta,
                **({} if self._wall_private else {"u_w_m2_k": self.u}),
                "wall_w": wall, "equipment_w": self.power, "total_w": total,
                "status": "passed", "node_traces": traces}

    def compare_case(self, scenario: Row, request: Row | None, active: Row) -> Row | None:
        """Hold device duty and both temperatures fixed while replacing the wall."""
        if request is None:
            return None
        response = {"interface_id": INTERFACE, "unit": "W"}
        for field, strategy in zip(("strategy_a", "strategy_b"), self.comparison(request), strict=True):
            u = self.coefficient(strategy)
            wall = u * self.area * active["delta_t_k"]
            response[field] = {"id": strategy, "title": self.registry.get(INTERFACE, strategy)[0].title,
                               "value_w": wall, "total_w": wall + self.power,
                               **({} if self._wall_private else {"u_w_m2_k": u})}
        response["delta_w"] = response["strategy_b"]["value_w"] - response["strategy_a"]["value_w"]
        response["delta_total_w"] = response["delta_w"]
        return response

    def summarize(self, cases: list[Row]) -> Row:
        """Summarize the currently selected cases."""
        return summarize(cases)

    def build_snapshot(self, cases: list[Row], representative: str) -> Row:
        """Keep only public model and device contributions in the exportable snapshot."""
        public_powers = {} if self._power_private else {
            key: value for key, value in self.powers.items() if key not in self._private_devices
        }
        snapshot: Row = {"model": self.model, "device_power_w": public_powers, "representative_scenario_id": representative}
        if self._private_devices or self._power_private:
            snapshot["redacted_device_count"] = len(self.powers) if self._power_private else len(self._private_devices)
        return snapshot

    def calculate(self, **options: Any) -> Row:
        """Execute the selected operating points with an optional A/B comparison."""
        return run_cases(self, self.project, self.workflow, **options)
