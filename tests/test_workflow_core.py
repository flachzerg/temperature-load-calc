"""Verify the v2 workflow contracts before the implementation is added."""

import hashlib
import json
import tempfile
import unittest
from pathlib import Path

from temperature_load.workflow import (
    NodeRegistry,
    PortSpec,
    StrategyRegistry,
    WorkflowDefinition,
    WorkflowExecutor,
    builtin_node_registry,
    load_plugin_module,
    validate_workflow,
)


def port(name: str, semantic_type: str, unit: str) -> PortSpec:
    """Build a required scalar port for compact graph fixtures."""
    return PortSpec(name=name, value_type="scalar", semantic_type=semantic_type, unit=unit)


class WorkflowCoreTests(unittest.TestCase):
    """Cover registry, topology and trusted plugin behavior."""

    def test_transform_catalog_and_numeric_limits(self) -> None:
        """Publish inline semantics separately from snapshot extensions and reject invalid parameters."""
        registry = builtin_node_registry()
        entries = {item["type"]: item for item in registry.catalog()}
        for kind, role in (("custom.formula", "global"), ("custom.scale_factor", "global"),
                           ("custom.heat_source", "source"), ("loads.ua", "builtin")):
            self.assertEqual((role, []), (entries[kind]["role"], entries[kind]["inline_ports"]))
        for kind, semantic, parameter, default in (
            ("transform.temperature_bias", "TemperatureC", "offset_k", 0.0),
            ("transform.heat_scale", "HeatW", "factor", 1.0),
        ):
            entry = entries[kind]
            self.assertEqual(("transform", [semantic]), (entry["role"], entry["inline_ports"]))
            self.assertFalse(entry["custom"] or entry["singleton"])
            self.assertEqual(default, entry["default_config"][parameter])
            for port, name in (("inputs", "input"), ("outputs", "output")):
                self.assertEqual([name], [item["name"] for item in entry[port]])
                self.assertEqual(semantic, entry[port][0]["semantic_type"])
            for bad in [True, "2", float("nan"), float("inf")] + ([151, -151] if parameter == "offset_k" else []):
                with self.subTest(kind=kind, bad=bad):
                    graph = {"id": "bad", "version": 1, "edges": [],
                             "nodes": [{"id": "t", "type": kind, "config": {parameter: bad}}]}
                    report = validate_workflow(graph, registry)
                    self.assertIn("参数", report["errors"][0])

    def test_signed_transform_artifacts_and_bypass(self) -> None:
        """A disabled middle step keeps its writer dependency and opposing zone flows."""
        graph = {"id": "inline", "version": 1, "nodes": [
            {"id": "s", "type": "custom.heat_source", "config": {"cockpit_w": -10, "cabin_w": 10}},
            {"id": "a", "type": "transform.heat_scale", "config": {"factor": 3}},
            {"id": "b", "type": "transform.heat_scale", "enabled": False, "config": {"factor": 10}},
            {"id": "c", "type": "transform.heat_scale", "config": {"factor": -2}},
            {"id": "sink", "type": "loads.total_balance"}],
            "edges": [{"from": "s.value", "to": "a.input"}, {"from": "a.output", "to": "b.input"},
                      {"from": "b.output", "to": "c.input"}, {"from": "c.output", "to": "sink.heat_terms"}]}
        result = WorkflowExecutor(builtin_node_registry()).execute(graph)
        self.assertEqual(0, result["artifacts"]["c.output"])
        self.assertEqual((-30, 30), result["artifact_splits"]["b.output"])
        self.assertEqual((60, -60), result["artifact_splits"]["c.output"])
        self.assertEqual({"cockpit_w": 60, "cabin_w": -60, "total_w": 0}, result["balance_totals"]["sink"])
        self.assertEqual({"s"}, set(result["extensions"]))

    def graph(self) -> dict:
        """Return a small typed graph with a branch and a downstream node."""
        return {
            "id": "fixture",
            "version": 1,
            "nodes": [
                {"id": "source", "type": "fixture.source", "enabled": True},
                {"id": "branch", "type": "fixture.branch", "enabled": True,
                 "when": {"path": "flags.enabled", "equals": True}, "on_disabled": "skip_branch"},
                {"id": "sink", "type": "fixture.sink", "enabled": True},
            ],
            "edges": [
                {"id": "e1", "from": "source.out", "to": "branch.in"},
                {"id": "e2", "from": "branch.out", "to": "sink.in"},
            ],
        }

    def setUp(self) -> None:
        """Register only fixture contracts for isolated graph tests."""
        self.nodes = NodeRegistry()
        self.nodes.register(
            "fixture.source", "Source", inputs=(), outputs=(port("out", "TemperatureC", "°C"),)
        )
        self.nodes.register(
            "fixture.branch", "Branch", inputs=(port("in", "TemperatureC", "°C"),),
            outputs=(port("out", "TemperatureC", "°C"),)
        )
        self.nodes.register(
            "fixture.sink", "Sink", inputs=(port("in", "TemperatureC", "°C"),), outputs=()
        )

    def test_kahn_plan_exposes_order_branch_state_and_impact(self) -> None:
        """A valid graph returns deterministic execution and branch diagnostics."""
        report = validate_workflow(self.graph(), self.nodes, project={"flags": {"enabled": True}})
        self.assertTrue(report["valid"])
        self.assertEqual(["source", "branch", "sink"], report["execution_order"])
        self.assertEqual("active", report["branch_states"]["branch"])
        self.assertEqual(["branch", "sink"], report["downstream_impact"]["source"])

    def test_temperature_cannot_connect_to_temperature_k(self) -> None:
        """Ports with different semantic temperature types must fail validation."""
        self.nodes.register(
            "fixture.k_sink", "Kelvin sink", inputs=(port("in", "TemperatureK", "K"),), outputs=()
        )
        graph = self.graph()
        graph["nodes"][-1]["type"] = "fixture.k_sink"
        report = validate_workflow(graph, self.nodes)
        self.assertFalse(report["valid"])
        self.assertTrue(any("semantic_type" in error for error in report["errors"]))

    def test_cycle_and_missing_port_are_reported(self) -> None:
        """A cycle and a dangling edge are rejected with field-specific errors."""
        graph = self.graph()
        self.nodes.register(
            "fixture.loop", "Loop", inputs=(port("in", "TemperatureC", "°C"),),
            outputs=(port("out", "TemperatureC", "°C"),)
        )
        graph["nodes"].extend([
            {"id": "loop_a", "type": "fixture.loop", "enabled": True},
            {"id": "loop_b", "type": "fixture.loop", "enabled": True},
        ])
        graph["edges"] = [
            {"id": "e1", "from": "branch.out", "to": "loop_a.in"},
            {"id": "e2", "from": "loop_a.out", "to": "loop_b.in"},
            {"id": "e3", "from": "loop_b.out", "to": "branch.in"},
            {"id": "e4", "from": "sink.missing", "to": "source.in"},
        ]
        report = validate_workflow(graph, self.nodes)
        self.assertFalse(report["valid"])
        self.assertTrue(any("port" in error for error in report["errors"]))
        self.assertTrue(any("cycle" in error.lower() for error in report["errors"]))

    def test_definition_round_trip_preserves_strategy_slots(self) -> None:
        """Workflow definitions retain node flags, conditions and edge IDs."""
        workflow = self.graph()
        workflow["strategies"] = {"fixture.interface": "fixture.strategy"}
        definition = WorkflowDefinition.from_dict(workflow)
        self.assertEqual(workflow, definition.to_dict())

    def test_plugin_module_is_loaded_with_sha256(self) -> None:
        """An explicit local plugin is registered and its file hash is returned."""
        plugin_source = (
            "def register(node_registry, strategy_registry):\n"
            "    node_registry.register('fixture.plugin', 'Plugin', inputs=(), outputs=())\n"
        )
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "plugin.py"
            path.write_text(plugin_source, encoding="utf-8")
            record = load_plugin_module(str(path), self.nodes, StrategyRegistry())
            expected = hashlib.sha256(path.read_bytes()).hexdigest()
            self.assertEqual(expected, record["sha256"])
            self.assertIn("fixture.plugin", self.nodes)

    def test_executor_runs_registered_nodes_in_topological_order(self) -> None:
        """Registered callables receive typed artifacts from upstream nodes."""
        registry = NodeRegistry()
        registry.register(
            "fixture.exec_source", "Executable source", outputs=(port("out", "TemperatureC", "°C"),),
            executor=lambda inputs, config, context: {"out": 21.0},
        )
        registry.register(
            "fixture.exec_sink", "Executable sink", inputs=(port("in", "TemperatureC", "°C"),),
            executor=lambda inputs, config, context: {},
        )
        workflow = {
            "id": "executor", "version": 1,
            "nodes": [{"id": "source", "type": "fixture.exec_source"}, {"id": "sink", "type": "fixture.exec_sink"}],
            "edges": [{"id": "e", "from": "source.out", "to": "sink.in"}],
        }
        result = WorkflowExecutor(registry).execute(workflow)
        self.assertEqual(["source", "sink"], result["execution_order"])
        self.assertEqual(21.0, result["artifacts"]["source.out"])
        self.assertEqual("passed", result["nodes"]["sink"]["status"])


if __name__ == "__main__":
    unittest.main()
