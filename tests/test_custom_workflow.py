"""End-to-end checks for the editable graph, signed heat ledger and formula rendering."""

import http.client
import json
import threading
import unittest
from http.server import ThreadingHTTPServer
from io import BytesIO
from statistics import median
from time import perf_counter
from typing import Any
from xml.etree import ElementTree as ET
from zipfile import ZipFile

from temperature_load.formula import MATHML, OMML
from temperature_load.handoff import OPTICS, prepared_geometry, solar_strategy_areas
from temperature_load.server import WorkbenchHandler
from temperature_load.workflow import WorkflowExecutor, builtin_node_registry
from temperature_load.workflow_application import calculate_workflow, workflow_trace
from temperature_load.workflow_io import workflow_catalog
from temperature_load.workflow_report import generate_workflow_docx, generate_workflow_html

HOT = "air-ISAplus35-0"


def node(identifier: str, kind: str, **config: Any) -> dict:
    """Build a canvas node with a position and partial configuration."""
    return {"id": identifier, "type": "custom." + kind, "config": config,
            "enabled": True, "position": {"x": 20, "y": -7}}


class CustomWorkflowTests(unittest.TestCase):
    """Exercise the same graph snapshots used by the browser and by exports."""

    def setUp(self) -> None:
        """Start from the editable catalog preset rather than test-only metadata."""
        preset = workflow_catalog()["presets"][0]
        self.project = preset["default_project"]
        self.graph = preset["workflow"]

    def run_point(self, identifier: str = HOT) -> dict:
        """Run an isolated point with the current editor draft."""
        return calculate_workflow(self.project, self.graph, scenario_id=identifier)

    def test_registry_and_standalone_execution(self) -> None:
        """The registry has real executors and complete editor metadata."""
        registry = builtin_node_registry()
        for entry in registry.catalog():
            self.assertTrue({"category", "custom", "icon", "description", "default_config",
                             "config_schema", "available_variables"} <= entry.keys())
            if entry["custom"]:
                self.assertIsNotNone(registry.executor(entry["type"]))
        graph = {"id": "draft", "version": 1, "nodes": [
            node("b", "formula", expression="a / 2"), node("a", "heat_source")],
            "edges": [{"source": "a", "target": "b"}]}
        result = WorkflowExecutor(registry).execute(graph)
        self.assertEqual(200, result["artifacts"]["b.value"])

    def test_ordered_chain_and_no_duplicate_heat(self) -> None:
        """A diagnostic output feeds a split heat gain followed by a signed margin."""
        baseline = self.run_point()["cases"][0]
        self.graph["nodes"].extend([
            node("custom_3", "scale_factor", factor=1.1, offset_w=24),
            node("custom_2", "formula", expression="custom_1 * k / 2 + sqrt(4) ** 2",
                 target_zone="split", variables=[{"name": "k", "value": 0.5, "unit": "-"}]),
            node("custom_1", "heat_source", apply_to_total=False),
        ])
        self.graph["edges"].extend([
            {"from": "n15.out", "to": "custom_1.in"},
            {"source": "custom_1", "target": "custom_2"},
            {"from": "custom_2.value", "to": "custom_3.input"},
            {"from": "custom_3.out", "to": "n20.heat_terms"}])
        result = self.run_point()
        case = result["cases"][0]
        self.assertAlmostEqual((baseline["total_w"] + 104) * 1.1 + 24, case["total_w"])
        self.assertEqual(baseline["structural_w"], case["structural_w"])
        for zone in ("cockpit_w", "cabin_w"):
            self.assertAlmostEqual((baseline[zone] + 52) * 1.1 + 12, case[zone])
            self.assertAlmostEqual(sum(s[zone] for s in case["sankey"]["sources"]), case[zone])
        self.assertEqual(case["total_w"], result["envelope_summary"]["extremes"]["air_hot"]["total_w"])
        self.assertEqual(self.graph["nodes"][-1]["position"], result["workflow"]["nodes"][-1]["position"])
        trace = case["node_traces"]["custom_2"]
        self.assertEqual({"custom_1", "k"}, {item["name"] for item in trace["substitutions"]})
        for tag in ("mfrac", "msup", "msqrt"):
            self.assertIn("<" + tag, trace["formula_mathml"])
        self.assertIn("×", trace["formula_mathml"])
        self.assertIn("custom_2", generate_workflow_html(result).decode())
        with ZipFile(BytesIO(generate_workflow_docx(result))) as archive:
            xml = archive.read("word/document.xml")
            self.assertIn(b"custom_2", xml)
            document = ET.fromstring(xml)
            for tag in ("f", "sSup", "rad"):
                self.assertIsNotNone(document.find(f".//{{{OMML}}}{tag}"))

    def test_cold_gain_disabled_formula_and_post_total_edge(self) -> None:
        """Cold scaling and graph flags affect the actual signed balance."""
        cold = self.project["scenario_sets"][0]["scenarios"][0]["id"]
        base = self.run_point(cold)["cases"][0]
        self.graph["nodes"].extend([node("supply", "heat_source", cold_factor=0.2), node("gain", "formula")])
        self.graph["edges"].extend([{"from": "n20", "to": "gain"}, {"source": "gain", "target": "n21"}])
        row = self.run_point(cold)["cases"][0]
        self.assertAlmostEqual(base["total_w"] + 80 + 0.1 * abs(base["structural_w"]) + 80, row["total_w"])
        self.graph["nodes"][-1]["enabled"] = False
        row = self.run_point(cold)["cases"][0]
        self.assertAlmostEqual(base["total_w"] + 80, row["total_w"])
        self.assertNotEqual("passed", row["node_traces"]["gain"]["status"])

    def test_all_math_functions_and_typed_context(self) -> None:
        """Evaluate the complete whitelist, point variables and direct executor initial values."""
        registry = builtin_node_registry()
        expression = ("abs(-3) + min(2, 3) + max(3, 2) + round(1.25, 1) + sqrt(4) + exp(0) + "
                      "log(8, 2) + log10(100) + sin(0) + cos(0) + tan(0) + tanh(0) + degrees(radians(90)) "
                      "+ pow(2, 3) + 5 // 2 + 5 % 2 + +structural_w")
        graph = {"id": "calculation", "version": 1,
                 "nodes": [node("gain", "formula", expression=expression)], "edges": []}
        output = WorkflowExecutor(registry).execute(graph, initial_inputs={"structural_w": 14.0})
        self.assertAlmostEqual(133.2, output["artifacts"]["gain.value"])
        names = next(s for s in registry.catalog() if s["type"] == "custom.formula")["available_variables"]
        self.assertEqual(16, len(names))
        formula = "+".join(v["name"] for v in names)
        self.graph["nodes"].append(node("test_inputs", "formula", expression=formula, apply_to_total=False))
        case = self.run_point()["cases"][0]
        self.assertEqual(16, len(case["node_traces"]["test_inputs"]["substitutions"]))

    def test_signed_offset_copy_and_cache_invalidation(self) -> None:
        """A duplicate instance counts independently and moved cards do not affect watts."""
        base = self.run_point()["cases"][0]
        self.graph["nodes"].extend([node("step_a", "heat_source", cockpit_w=-20, cabin_w=0),
                                    node("step_b", "heat_source", cockpit_w=-20, cabin_w=0)])
        row = self.run_point()["cases"][0]
        self.assertAlmostEqual(base["total_w"] - 40, row["total_w"])
        self.graph["nodes"].pop()
        self.graph["nodes"][-1]["position"]["x"] = -120
        updated = self.run_point()["cases"][0]
        self.assertAlmostEqual(base["total_w"] - 20, updated["total_w"])
        self.project["aircraft"]["segments"][0]["opaque_skin_area_m2"] += 1
        self.assertNotEqual(updated["structural_w"], self.run_point()["cases"][0]["structural_w"])

    def test_solar_and_static_geometry_cache_keys(self) -> None:
        """Verify a new optical input triggers a scan while changing only a case does not."""
        solar_strategy_areas.cache_clear()
        prepared_geometry.cache_clear()
        calculate_workflow(self.project, self.graph)
        self.assertEqual(2, solar_strategy_areas.cache_info().misses)  # Main scan and alternate side case.
        self.assertEqual(1, prepared_geometry.cache_info().misses)
        self.assertGreater(solar_strategy_areas.cache_info().hits, 80)
        altered = OPTICS._replace(cabin_tau=0.5)
        first = solar_strategy_areas("max_projection_scan_1deg", altered, (0, 0))
        self.assertNotEqual(first, solar_strategy_areas("max_projection_scan_1deg", OPTICS, (0, 0)))
        self.assertEqual(3, solar_strategy_areas.cache_info().misses)

    def test_all_nodes_have_native_math_and_hover(self) -> None:
        """Every built-in node, including an excluded one, exposes meaningful engineering data."""
        result = self.run_point()
        case = result["cases"][0]
        tags = set()
        for item in self.graph["nodes"]:
            trace = workflow_trace(result, item["id"], HOT)["cases"][0]["trace"]
            card = case["graph_overlay"]["nodes"][item["id"]]["hover_card"]
            self.assertEqual(card["formula_mathml"], trace["formula_mathml"])
            self.assertTrue(all(card.values()), item["id"])
            self.assertTrue(all(trace[k] for k in ("symbols", "substitutions", "outputs", "hover_summary")))
            xml = ET.fromstring(card["formula_mathml"])
            self.assertEqual(f"{{{MATHML}}}math", xml.tag)
            tags.update(e.tag.split("}")[-1] for e in xml.iter())
        self.assertTrue({"msub", "msup", "mfrac", "msqrt"} <= tags)


class CustomHTTPTests(unittest.TestCase):
    """Test the network contract and latency on the loopback service."""

    @classmethod
    def setUpClass(cls) -> None:
        """Start a private server with ordinary production request handlers."""
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), WorkbenchHandler)
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls) -> None:
        """Stop the test listener after all connections close."""
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join()

    def setUp(self) -> None:
        """Create a fresh graph per test."""
        preset = workflow_catalog()["presets"][0]
        self.body = {"project": preset["default_project"], "workflow": preset["workflow"], "scenario_id": HOT}
        self.graph = self.body["workflow"]

    def post(self, route: str, status: int = 200) -> dict:
        """Send real JSON and check that every error is serialized."""
        conn = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=15)
        try:
            conn.request("POST", "/api/workflow/" + route, json.dumps(self.body).encode(),
                         {"Content-Type": "application/json"})
            response = conn.getresponse()
            raw = response.read()
            self.assertEqual(status, response.status, raw[:250])
            self.assertLess(len(raw), 6 * 1024 * 1024)
            self.assertEqual(0, raw.count("\u00b7".encode()))
            return json.loads(raw)
        finally:
            conn.close()

    def test_sandbox_validation_plan_and_calculation(self) -> None:
        """All three routes identify bad nodes, including runtime zero denominators."""
        self.body["single_case_only"] = True
        custom = node("danger", "formula")
        self.graph["nodes"].append(custom)
        for expression in ("1 +", "open('x')", "x.__class__", "__import__('os')", "_x", "1/0", "True",
                           "1 / (altitude_m - 0)", "2 ** 999999999", "sqrt(-1)", "[1][0]", "1e999"):
            custom["config"]["expression"] = expression
            for route in ("validate", "plan", "calculate"):
                with self.subTest(expression=expression, route=route):
                    err = self.post(route, 422)
                    self.assertEqual("danger", err["node_id"])
                    self.assertRegex(err["error"], "[\u4e00-\u9fff]")

    def test_graph_errors_and_reconnection(self) -> None:
        """Changing one connection updates dependencies without invalidating unrelated ports."""
        self.graph["nodes"].append(node("extra", "formula"))
        self.graph["edges"].extend([{"source": "n20", "target": "extra"},
                                    {"source": "extra", "target": "n20"}])
        for route in ("validate", "plan", "calculate"):
            self.assertIn(self.post(route, 422)["node_id"], ("extra", "n20"))
        self.graph["edges"][-1]["target"] = "n21"
        self.assertTrue(self.post("validate")["valid"])
        self.graph["nodes"][-1]["type"] = "custom.unknown"
        self.assertEqual("extra", self.post("plan", 422)["node_id"])

    def test_full_scope_and_cached_custom_trace(self) -> None:
        """A focused full run retains every point, config and previous custom results after editing."""
        extra = node("step_1234", "formula", expression="100 + k * solar_w", target_zone="cockpit")
        self.graph["nodes"].append(extra)
        result = self.post("calculate")
        self.assertEqual(82, len(result["cases"]))
        self.assertEqual(extra, result["workflow"]["nodes"][-1])
        hot = max(result["cases"], key=lambda row: row["total_w"])
        self.assertAlmostEqual(6946.849360374588 + 100 + 123.04002402488513, hot["total_w"])
        for row in result["cases"]:
            for key in ("cockpit_w", "cabin_w", "total_w"):
                self.assertAlmostEqual(row[key], sum(s[key] for s in row["sankey"]["sources"]))
        self.assertEqual(hot["total_w"], result["envelope_summary"]["extremes"]["air_hot"]["total_w"])
        self.assertAlmostEqual(result["ab_comparison"]["delta_w"] * 1.1, result["ab_comparison"]["delta_total_w"])
        self.body = {"run_id": result["run_id"], "node_id": extra["id"],
                     "scenario_id": result["cases"][0]["scenario_id"]}
        self.assertEqual(100, self.post("trace")["cases"][0]["trace"]["outputs"][0]["value"])
        self.body["format"] = "json"
        snapshot = self.post("export")
        self.assertEqual(1, snapshot["envelope_summary"]["total_cases"])
        self.assertEqual(1, len(snapshot["cases"]))
        self.assertEqual(1, len(snapshot["legacy_view"]["cases"]))
        self.assertEqual(100, snapshot["cases"][0]["custom_w"])
        self.assertEqual(extra, snapshot["workflow"]["nodes"][-1])
        self.body.update(scenario_id=HOT)
        self.assertAlmostEqual(223.04002402488513, self.post("trace")["cases"][0]["trace"]["outputs"][0]["value"])

    def test_preview_scope_and_latency(self) -> None:
        """Check warm HTTP times inclusive of serialization, transfer and client decoding."""
        self.graph["nodes"].append(node("gain", "formula"))
        for single, count, limit in ((True, 1, 0.15), (False, 82, 1.5)):
            self.body["single_case_only"] = single
            samples = []
            for _ in range(3):
                start = perf_counter()
                result = self.post("calculate")
                samples.append(perf_counter() - start)
                self.assertEqual(count, len(result["cases"]))
                self.assertEqual(HOT, result["active_case_detail"]["scenario_id"])
                self.assertIn("gain", result["active_case_detail"]["node_traces"])
            self.assertLess(median(samples), limit, samples)
