"""Verify the frozen WorkflowResult shape and the sanitized v2 fixture."""

import json
import unittest
from pathlib import Path

from temperature_load.handoff import calculate_handoff_case, handoff_scenarios
from temperature_load.project_io import load_project
from temperature_load.workflow_application import calculate_workflow, handoff_workflow, workflow_trace
from temperature_load.workflow_io import validate_v2_project, workflow_catalog
from temperature_load.workflow_runtime import compact_workflow_result


HOT = "air-ISAplus35-0"


def insert_transform(graph: dict, edge_id: str, key: str, **config: float) -> None:
    """Split one preset edge with a temperature bias or heat scale."""
    edge = next(item for item in graph["edges"] if item["id"] == edge_id)
    kind = "transform.temperature_bias" if "offset_k" in config else "transform.heat_scale"
    graph["nodes"].append({"id": key, "type": kind, "config": config})
    graph["edges"].append({"id": key + "_in", "from": edge["from"], "to": key + ".input"})
    edge["from"] = key + ".output"


class WorkflowResultTests(unittest.TestCase):
    """Pin API fields used by the backend and the parallel frontend."""

    def setUp(self) -> None:
        """Load and validate the public v2 handoff fixture."""
        self.project = load_project(Path("examples/handoff_cabin_20261220.json"))
        validate_v2_project(self.project)

    def test_catalog_exposes_both_presets_and_strategy_slots(self) -> None:
        """The API catalog contains the handoff and legacy presets."""
        catalog = workflow_catalog()
        self.assertEqual({"handoff-cabin-20261220", "legacy-v1-compat"}, {item["id"] for item in catalog["presets"]})
        glazing = next(item for item in catalog["node_catalog"] if item["type"] == "glazing.solve")
        self.assertTrue(any(slot["interface_id"] == "solar.effective_area" for slot in glazing["strategy_slots"]))
        self.assertTrue(all("inputs" in node and "outputs" in node for node in catalog["node_catalog"]))

    def test_single_case_result_contains_graph_overlay_sankey_and_trace(self) -> None:
        """A single case exposes the frontend graph and node trace contract."""
        case_id = self.project["scenario_sets"][0]["scenarios"][31]["id"]
        result = calculate_workflow(self.project, handoff_workflow(), "handoff_envelope_82", case_id)
        required = {
            "schema_version", "workflow_id", "workflow_version", "project_hash", "scenario_set_id",
            "strategy_versions", "active_case_id", "envelope_summary", "cases", "ab_comparison", "legacy_view",
        }
        self.assertTrue(required.issubset(result))
        case = result["cases"][0]
        self.assertIn("graph_overlay", case)
        self.assertIn("sankey", case["graph_overlay"])
        self.assertIn("node_traces", case)
        self.assertEqual("environment.skin_solar", case["node_traces"]["n17"]["node_type"])
        self.assertIn("iterations", case["node_traces"]["n07"])
        trace = workflow_trace(result, "environment.skin_solar", case_id)
        self.assertEqual(case_id, trace["cases"][0]["scenario_id"])

    def test_sections_survive_preview_and_batch_focus(self) -> None:
        """The active trace retains all solver fields without bloating the summary list."""
        scenario = next(row for row in handoff_scenarios() if row.id == HOT)
        raw = calculate_handoff_case(scenario)["node_traces"]
        rows = self.project["scenario_sets"][0]["scenarios"]
        rows[:] = [rows[0], next(row for row in rows if row["id"] == HOT)]
        for single in (True, False):
            with self.subTest(single=single):
                result = calculate_workflow(self.project, scenario_id=HOT, single_case_only=single)
                compact = compact_workflow_result(result, "test")
                self.assertEqual(1 if single else 2, len(compact["cases"]))
                self.assertTrue(all("node_traces" not in row for row in compact["cases"]))
                detail = compact["active_case_detail"]
                self.assertEqual(HOT, detail["scenario_id"])
                for key in ("n07", "n12", "n15"):
                    trace = detail["node_traces"][key]
                    self.assertEqual(raw[trace["node_type"]]["section"], trace["section"])
                    self.assertEqual(result["cases"][-1]["node_traces"][key]["section"], trace["section"])

    def test_local_skin_bias_and_reference_ua(self) -> None:
        """Use the effective band temperature in substitutions, cards, section and edge."""
        graph = handoff_workflow()
        insert_transform(graph, "e17_07", "bias", offset_k=5.0)
        case = calculate_workflow(self.project, graph, scenario_id=HOT)["cases"][0]
        traces = case["node_traces"]
        band, ua, bias = (traces[key] for key in ("n07", "n21", "bias"))
        temp = case["t_skin_c"] + 5
        dt = temp - case["t_cabin_c"]
        values = {item["name"]: item["value"] for item in band["substitutions"]}
        self.assertEqual((temp, dt), (values["t_s"], values["Δt"]))
        self.assertEqual(temp, band["section"]["skin_temperature_c"])
        metrics = [item["value"] for item in band["hover_summary"]["key_metrics"]]
        self.assertIn(f"{temp:.6g} °C", metrics)
        self.assertIn(f"{dt:.6g} K", metrics)
        self.assertTrue(ua["local_boundary_modified"])
        self.assertIn("等效热导", "".join(ua["warnings"]))
        self.assertEqual(case["t_skin_c"] - case["t_cabin_c"],
                         next(v["value"] for v in ua["substitutions"] if v["name"] == "Δt"))
        self.assertIn("T_{out}", bias["formula_text"])
        self.assertEqual([case["t_skin_c"], 5], [v["value"] for v in bias["substitutions"]])
        self.assertEqual(temp, bias["outputs"][0]["value"])
        self.assertEqual(f"{temp:.6g} °C", case["graph_overlay"]["edges"]["e17_07"]["label"])

    def test_signed_heat_scales_preserve_producers_and_zone_contributions(self) -> None:
        """Both zones and the total use the same signed scales, applied once."""
        graph = handoff_workflow()
        baseline = calculate_workflow(self.project, graph, scenario_id=HOT)["cases"][0]
        scales = {"Φ_struct": 0.5, "Φ_sol": -1.25, "Φ_P": 1.1}
        for edge, key, factor in zip(("e13_20", "e15s_20", "e19_20"), ("struct", "sun", "crew"), scales.values()):
            insert_transform(graph, edge, key, factor=factor)
        case = calculate_workflow(self.project, graph, scenario_id=HOT)["cases"][0]
        traces = case["node_traces"]
        sources = {s["id"]: s for s in case["sankey"]["sources"]}
        for original in baseline["sankey"]["sources"]:
            key = original["id"]
            factor = {"personnel": 1.1, "solar": -1.25}.get(key, 0.5)
            for name in ("total_w", "cockpit_w", "cabin_w"):
                self.assertAlmostEqual(original[name] * factor, sources[key][name])
        for name in ("total_w", "cockpit_w", "cabin_w"):
            self.assertEqual(case[name], sum(row[name] for row in sources.values()))
        before = {v["name"]: v["value"] for v in baseline["node_traces"]["n20"]["substitutions"]}
        for item in traces["n20"]["substitutions"]:
            self.assertAlmostEqual(before[item["name"]] * scales[item["name"]], item["value"])
            self.assertAlmostEqual(item["value"], item["cockpit_w"] + item["cabin_w"])
        for key in ("n13", "n15", "n19", "n21"):
            self.assertEqual(baseline["node_traces"][key]["outputs"], traces[key]["outputs"])
        self.assertIn("Φ_{out}", traces["crew"]["formula_text"])
        self.assertEqual([before["Φ_P"], 1.1], [v["value"] for v in traces["crew"]["substitutions"]])
        self.assertEqual(before["Φ_P"] * 1.1, case["graph_overlay"]["edges"]["e19_20"]["heat_w"])

    def test_envelope_sankey_conserves_signed_zone_totals(self) -> None:
        """A sign reversal and a fractional gain must balance at every operating point."""
        for structure, solar in ((0.5, -1.25), (1.0, 1.0), (0.5, 1.2), (0.0, 0.0)):
            with self.subTest(structure=structure, solar=solar):
                graph = handoff_workflow()
                insert_transform(graph, "e13_20", "struct", factor=structure)
                insert_transform(graph, "e15s_20", "sun", factor=solar)
                insert_transform(graph, "e19_20", "crew", factor=1.1)
                result = calculate_workflow(self.project, graph)
                self.assertEqual(82, len(result["cases"]))
                for case in result["cases"]:
                    sources = case["sankey"]["sources"]
                    for name in ("total_w", "cockpit_w", "cabin_w"):
                        self.assertEqual(case[name], sum(row[name] for row in sources), (case["scenario_id"], name))

    def test_global_bias_and_chained_heat_edges(self) -> None:
        """The unmodified producer and each intermediate value have their own edge."""
        graph = handoff_workflow()
        insert_transform(graph, "e17_07", "bias", offset_k=5.0)
        for edge in graph["edges"]:
            if edge["from"] == "n17.skin_temperature" and edge["id"] != "bias_in":
                edge["from"] = "bias.output"
        insert_transform(graph, "e19_20", "first", factor=2.0)
        insert_transform(graph, "e19_20", "second", factor=-0.5)
        case = calculate_workflow(self.project, graph, scenario_id=HOT)["cases"][0]
        traces = case["node_traces"]
        edges = case["graph_overlay"]["edges"]
        self.assertEqual(case["t_skin_c"] - 5, traces["n17"]["outputs"][0]["value"])
        self.assertEqual(traces["n17"]["hover_summary"]["value_text"], edges["bias_in"]["label"])
        self.assertEqual(case["t_skin_c"], traces["n07"]["section"]["skin_temperature_c"])
        self.assertFalse(traces["n21"].get("local_boundary_modified"))
        raw = traces["n19"]["outputs"][0]["value"]
        self.assertEqual(raw * 2, edges["second_in"]["heat_w"])
        self.assertEqual(raw * 2, traces["second"]["substitutions"][0]["value"])
        self.assertEqual(-raw, edges["e19_20"]["heat_w"])

    def test_bypassed_transform_and_private_sections(self) -> None:
        """Bypass keeps both edges live while hidden and skipped sections stay absent."""
        graph = handoff_workflow()
        insert_transform(graph, "e17_07", "bias", offset_k=5.0)
        nodes = {node["id"]: node for node in graph["nodes"]}
        nodes["bias"]["enabled"] = False
        nodes["n07"]["visibility"] = "local"
        nodes["n09"]["enabled"] = False
        nodes["n15"]["enabled"] = False
        insert_transform(graph, "e19_20", "gain", factor=1.1)
        graph["nodes"][-1].update(visibility="local", config={"label": "secret-gain", "factor": 1.1})
        insert_transform(graph, "e19_20", "bypass", factor=-2)
        graph["nodes"][-1]["enabled"] = False
        insert_transform(graph, "e19_20", "relay", factor=0.5)
        result = calculate_workflow(self.project, graph, scenario_id=HOT)
        self.assertNotIn("secret-gain", json.dumps(result))
        case = result["cases"][0]
        traces = case["node_traces"]
        for key in ("n07", "n12", "n15"):
            self.assertIsNone(traces[key].get("section"))
        self.assertFalse(traces["gain"]["substitutions"])
        self.assertIsNone(traces["gain"]["outputs"][0]["value"])
        for key in ("bypass", "relay"):
            self.assertIsNone(traces[key]["substitutions"][0]["value"])
            self.assertIsNone(traces[key]["outputs"][0]["value"])
            self.assertIsNone(case["graph_overlay"]["edges"][key + "_in"]["heat_w"])
        self.assertIsNone(case["graph_overlay"]["edges"]["e19_20"]["heat_w"])
        self.assertIn("恒等透传", traces["bias"]["status_summary"])
        self.assertEqual(case["t_skin_c"], traces["bias"]["outputs"][0]["value"])
        self.assertFalse(traces["n21"].get("local_boundary_modified"))
        edges = case["graph_overlay"]["edges"]
        self.assertTrue(edges["bias_in"]["active"] and edges["e17_07"]["active"])
        self.assertEqual(edges["bias_in"]["label"], edges["e17_07"]["label"])

    def test_default_solar_ab_comparison_has_expected_delta_sign(self) -> None:
        """The default A/B comparison uses max projection and side independent solar."""
        case_id = self.project["scenario_sets"][0]["scenarios"][56]["id"]
        result = calculate_workflow(self.project, scenario_set_id="handoff_envelope_82", scenario_id=case_id)
        comparison = result["ab_comparison"]
        self.assertEqual("solar.effective_area", comparison["interface_id"])
        self.assertEqual("max_projection_scan_1deg", comparison["strategy_a"]["id"])
        self.assertEqual("side_independent", comparison["strategy_b"]["id"])
        self.assertGreater(comparison["delta_w"], 0.0)


if __name__ == "__main__":
    unittest.main()
