"""Verify wall conduction, internal power, traceability and subset exports."""

import csv
import io
import json
import unittest
from copy import deepcopy
from xml.etree import ElementTree

from temperature_load.project_io import InputError
from temperature_load.workbench import builtin_workflow_registry
from temperature_load.workbench.application import WorkflowApplication
from temperature_load.workbench.bindings import write_binding
from temperature_load.workflow_privacy import redact


class EquipmentBayTests(unittest.TestCase):
    """Use edited input dimensions and powers to verify the physical model."""

    def setUp(self) -> None:
        """Load a public preset without importing a thermal workflow fixture."""
        self.app = WorkflowApplication(builtin_workflow_registry())
        self.preset = self.app.registry.list_presets("equipment_bay")[0]
        self.project = self.preset["default_project"]
        self.graph = self.project["workflow"]
        self.request = {"project": self.project}

    def test_signed_balance_and_dynamic_equipment(self) -> None:
        """Check analytic series resistance, a zero temperature difference and cooling."""
        model = self.project["model"]
        model.update(area_m2=4.25, inside_h_w_m2_k=10, outside_h_w_m2_k=20,
                     layers=[{"id": "a", "thickness_m": 0.05, "conductivity_w_m_k": 0.1},
                             {"id": "b", "thickness_m": 0.03, "conductivity_w_m_k": 0.3}])
        model["devices"] = [{"id": f"dev-{i}", "power_w": i, "duty_factor": 0.25} for i in range(7)]
        result = self.app.calculate(self.request)
        for case in result["cases"]:
            wall = 4.25 * (case["ambient_c"] - case["target_c"]) / (0.1 + 0.05 + 0.5 + 0.1)
            self.assertAlmostEqual(case["wall_w"], wall)
            self.assertAlmostEqual(case["total_w"], wall + 5.25)
            self.assertEqual(len(case["node_traces"]), 4)
            for trace in case["node_traces"].values():
                self.assertTrue(ElementTree.fromstring(trace["formula_mathml"]).tag.endswith("math"))
        model["devices"].clear()
        self.assertEqual(self.app.resolve(self.request)["resolved"]["equipment_w"], 0)

    def test_strategy_binding_and_comparison(self) -> None:
        """Write through the actual schema and compare true outputs at the chosen point."""
        slot = next(node["strategy_slots"][0] for node in self.preset["node_catalog"] if node["strategy_slots"])
        self.assertEqual(len(slot["strategies"]), 2)
        for method in slot["strategies"]:
            self.assertTrue(method["params_schema"]["fields"])
            self.assertEqual(redact(method), method)
        method = next(item for item in slot["strategies"] if item["id"] == "specified_u")
        binding = method["params_schema"]["fields"][0]["binding"]
        write_binding(binding, self.project, self.graph, 2.75)
        self.graph["strategies"][slot["interface_id"]] = method["id"]
        selection = {"interface_id": slot["interface_id"], "strategy_a": "layered_resistance",
                     "strategy_b": "specified_u"}
        request = {**self.request, "scenario_id": "cold", "single_case_only": True,
                   "comparison_enabled": True, "compare_strategies": selection}
        before = deepcopy(self.project)
        result = self.app.calculate(request)
        self.assertEqual(before, self.project)
        self.assertEqual(len(result["cases"]), 1)
        case = result["cases"][0]
        self.assertAlmostEqual(case["wall_w"], 2.75 * self.project["model"]["area_m2"] * case["delta_t_k"])
        comparison = result["ab_comparison"]
        self.assertEqual(comparison["strategy_b"]["total_w"], case["total_w"])
        self.assertAlmostEqual(comparison["delta_w"], case["total_w"] - comparison["strategy_a"]["total_w"])
        self.assertIsNone(self.app.calculate({**request, "comparison_enabled": False})["ab_comparison"])
        write_binding(binding, self.project, self.graph, 0)
        with self.assertRaisesRegex(InputError, "u_w_m2_k"):
            self.app.plan(request)

    def test_retained_batch_exports_and_renamed_nodes(self) -> None:
        """Instance names are arbitrary and selecting a case cannot mutate the full batch."""
        self.graph["nodes"][0]["id"] = "s-42"
        self.graph["edges"][0]["from"] = "s-42.delta_t_k"
        result = self.app.calculate(self.request, retain=True)
        run = {"run_id": result["run_id"]}
        self.assertEqual(self.app.trace({**run, "node_id": "bay.scenario"})["instance_id"], "s-42")
        self.assertNotIn("node_traces", result["cases"][0])
        _, _, single = self.app.export({**run, "format": "json", "scope": "case", "scenario_id": "nominal"})
        self.assertEqual(json.loads(single)["envelope_summary"]["total_cases"], 1)
        _, _, envelope = self.app.export({**run, "format": "csv", "scope": "envelope"})
        rows = list(csv.DictReader(io.StringIO(envelope.decode("utf-8-sig"))))
        self.assertEqual(len(rows), len(result["cases"]))
        self.assertEqual(float(rows[0]["total_w"]), result["cases"][0]["total_w"])
        with self.assertRaises(InputError):
            self.app.export({**run, "format": "docx"})
        self.assertNotRegex(single.decode() + envelope.decode(), "aircraft|cockpit|cabin")

    def test_invalid_table_does_not_mutate_project(self) -> None:
        """Check duplicate stable IDs and invalid duty factors before accepting imported edits."""
        original = deepcopy(self.project)
        _, _, content = self.app.parameters({**self.request, "format": "json"}, importing=False)
        for change in ({"id": self.project["model"]["devices"][0]["id"]}, {"duty_factor": 1.1}):
            table = json.loads(content)
            table["model"]["devices"][1].update(change)
            with self.assertRaises(InputError):
                self.app.parameters({**self.request, "format": "json", "text": json.dumps(table)}, importing=True)
            self.assertEqual(original, self.project)

    def test_node_parameters_round_trip(self) -> None:
        """Include companion inputs without allowing a table to inject nodes."""
        _, _, content = self.app.parameters({**self.request, "format": "json"}, importing=False)
        table = json.loads(content)
        table["node_configs"]["wall"]["u_w_m2_k"] = 3.25
        table["workflow"]["strategies"]["wall.transfer"] = "specified_u"
        updated = self.app.parameters({**self.request, "format": "json", "text": json.dumps(table)}, importing=True)
        self.assertEqual(self.app.resolve(updated)["resolved"]["u_w_m2_k"], 3.25)
        table["node_configs"]["new-node"] = {}
        with self.assertRaises(InputError):
            self.app.parameters({**self.request, "format": "json", "text": json.dumps(table)}, importing=True)
