"""Regression tests for the cold-start P0 and P1 contract findings."""

import unittest
from copy import deepcopy
from pathlib import Path

from temperature_load.project_io import InputError, load_project
from temperature_load.workflow_application import calculate_workflow, handoff_workflow, workflow_plan, workflow_trace
from temperature_load.workflow_io import workflow_catalog
from temperature_load.workflow_report import generate_workflow_html
from temperature_load.workflow_runtime import WorkflowRunStore, compact_workflow_result


class WorkflowP0Tests(unittest.TestCase):
    """Verify real control flow, catalog completeness, and compact-result helpers."""

    def setUp(self) -> None:
        """Load the sanitized v2 fixture and select a sunny warm case."""
        self.project = load_project(Path("examples/handoff_cabin_20261220.json"))
        self.workflow = handoff_workflow()
        self.scenario_id = "air-ISAplus35-0"

    def test_catalog_contains_executable_workflow_and_default_project(self) -> None:
        """Catalog presets expose full graph metadata and an inline project object."""
        catalog = workflow_catalog()
        handoff = next(item for item in catalog["presets"] if item["id"] == "handoff-cabin-20261220")
        self.assertGreaterEqual(len(handoff["workflow"]["nodes"]), 22)
        self.assertIsInstance(handoff["default_project"], dict)
        self.assertEqual(2, handoff["default_project"]["schema_version"])
        node = next(item for item in handoff["workflow"]["nodes"] if item["id"] == "n15")
        self.assertIn("title", node)
        self.assertIn("position", node)
        self.assertTrue(node["strategy_slots"])
        catalog_node = next(item for item in catalog["node_catalog"] if item["type"] == "glazing.solve")
        strategy = catalog_node["strategy_slots"][0]["strategies"][0]
        self.assertIn("id", strategy)
        self.assertIn("badge", strategy)
        self.assertIn("params_schema", strategy)
        self.assertIn("formal_acceptance", strategy)

    def test_disabling_floor_glazing_and_personnel_changes_physics(self) -> None:
        """Disabled nodes remove their real heat paths and report skipped status."""
        baseline = calculate_workflow(self.project, self.workflow, "handoff_envelope_82", self.scenario_id)["cases"][0]
        disabled = deepcopy(self.workflow)
        for node_id in ("n12", "n15", "n19"):
            next(node for node in disabled["nodes"] if node["id"] == node_id)["enabled"] = False
        result = calculate_workflow(self.project, disabled, "handoff_envelope_82", self.scenario_id)["cases"][0]
        self.assertEqual(0.0, result["branches_w"]["floor"])
        self.assertEqual(0.0, result["branches_w"]["glazing"])
        self.assertEqual(0.0, result["personnel_w"]["cockpit"])
        self.assertEqual(0.0, result["personnel_w"]["cabin"])
        self.assertLess(result["total_w"], baseline["total_w"])
        self.assertIn(result["graph_overlay"]["nodes"]["n12"]["status"], {"disabled", "skipped"})
        self.assertIn(result["graph_overlay"]["nodes"]["n15"]["status"], {"disabled", "skipped"})

    def test_strategy_switch_is_real_in_overlay_trace_and_html(self) -> None:
        """Side-independent solar changes values and is visible in all report layers."""
        side = deepcopy(self.workflow)
        side["strategies"]["solar.effective_area"] = "side_independent"
        result = calculate_workflow(self.project, side, "handoff_envelope_82", self.scenario_id)
        case = result["cases"][0]
        self.assertAlmostEqual(1.138802, case["solar_effective_area_m2"]["total"], places=5)
        self.assertEqual("side_independent", case["graph_overlay"]["nodes"]["n15"]["active_subnodes"][0]["strategy_id"])
        self.assertEqual("side_independent", case["node_traces"]["n15"]["strategy_id"])
        html = generate_workflow_html(result).decode("utf-8")
        self.assertIn("side_independent", html)
        self.assertIn("1.138802", html)

    def test_equipment_enablement_adds_real_heat(self) -> None:
        """Enabling the equipment node adds its configured wattage to total load."""
        workflow = deepcopy(self.workflow)
        equipment = next(node for node in workflow["nodes"] if node["id"] == "n22")
        equipment["enabled"] = True
        equipment["config"] = {"equipment_w": 500.0}
        result = calculate_workflow(self.project, workflow, "handoff_envelope_82", self.scenario_id)["cases"][0]
        self.assertEqual(500.0, result["equipment_w"])
        self.assertTrue(result["total_w"] > 6946.0)
        self.assertEqual("passed", result["graph_overlay"]["nodes"]["n22"]["status"])

    def test_plan_is_distinct_from_validation(self) -> None:
        """Plan includes staged node metadata and missing-input diagnostics."""
        plan = workflow_plan(self.project, self.workflow)
        self.assertIn("plan", plan)
        self.assertTrue(plan["plan"]["execution_order"])
        self.assertTrue(plan["plan"]["nodes"])
        self.assertIn("branch_states", plan["plan"])
        self.assertIn("missing_inputs", plan["plan"])

    def test_unknown_trace_node_and_strategy_raise_input_errors(self) -> None:
        """Invalid trace selectors and strategy IDs return structured input errors."""
        result = calculate_workflow(self.project, self.workflow, "handoff_envelope_82", self.scenario_id)
        with self.assertRaises(InputError):
            workflow_trace(result, "missing.node", self.scenario_id)
        broken = deepcopy(self.workflow)
        broken["strategies"]["solar.effective_area"] = "missing_strategy"
        with self.assertRaises(InputError):
            calculate_workflow(self.project, broken, "handoff_envelope_82", self.scenario_id)

    def test_no_middle_dot_in_handoff_outputs(self) -> None:
        """Handoff labels and report HTML contain no middle-dot separator."""
        result = calculate_workflow(self.project, self.workflow, "handoff_envelope_82", self.scenario_id)
        self.assertNotIn("\u00b7", str(result))
        self.assertNotIn("\u00b7", generate_workflow_html(result).decode("utf-8"))

    def test_run_store_compacts_heavy_cases_and_supports_trace_reuse(self) -> None:
        """Run cache returns a small response with heavy detail only for the active case."""
        result = calculate_workflow(self.project, self.workflow, "handoff_envelope_82", self.scenario_id)
        store = WorkflowRunStore(max_runs=2)
        run_id = store.put(self.project, self.workflow, result)
        compact = compact_workflow_result(result, run_id)
        self.assertEqual(run_id, compact["run_id"])
        self.assertIn("active_case_detail", compact)
        self.assertNotIn("node_traces", compact["cases"][0])
        self.assertIn("node_traces", compact["active_case_detail"])
        self.assertLess(len(str(compact)), len(str(result)))


if __name__ == "__main__":
    unittest.main()
