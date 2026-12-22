"""Exercise frozen workflow HTTP endpoints with UTF-8 request bodies."""

import http.client
import json
import threading
import unittest
from pathlib import Path
from http.server import ThreadingHTTPServer

from temperature_load.project_io import load_project
from temperature_load.server import WorkbenchHandler
from temperature_load.workflow import StrategyRegistry, builtin_strategy_registry
from temperature_load.workflow_application import handoff_workflow


class WorkflowHTTPTests(unittest.TestCase):
    """Verify compact calculate, run-id trace/export, plan, and structured 422."""

    def setUp(self) -> None:
        """Start an in-process loopback HTTP server."""
        self.project = load_project(Path("examples/handoff_cabin_20261220.json"))
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), WorkbenchHandler)
        self.server.workflow_plugins = []
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self) -> None:
        """Stop the in-process server."""
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=2)

    def request(self, path: str, body: dict) -> tuple[int, dict, bytes]:
        """Send one UTF-8 JSON request and decode its JSON response."""
        connection = http.client.HTTPConnection("127.0.0.1", self.server.server_port)
        payload = json.dumps(body, ensure_ascii=False).encode("utf-8")
        connection.request("POST", path, body=payload, headers={"Content-Type": "application/json"})
        response = connection.getresponse()
        content = response.read()
        connection.close()
        try:
            body = json.loads(content.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            body = {}
        return response.status, body, content

    def test_strategy_references_reach_every_catalog_slot(self) -> None:
        """Check every HTTP slot against the registry, including shared interfaces."""
        registry = builtin_strategy_registry()
        expected = {(s.interface_id, s.strategy_id): s for s in registry.catalog()}
        self.assertEqual(len(expected), 19)
        connection = http.client.HTTPConnection("127.0.0.1", self.server.server_port)
        self.addCleanup(connection.close)
        connection.request("GET", "/api/workflows")
        response = connection.getresponse()
        self.assertEqual(response.status, 200)
        published = set()
        for node in json.load(response)["node_catalog"]:
            for slot in node["strategy_slots"]:
                for item in slot["strategies"]:
                    key = slot["interface_id"], item["id"]
                    published.add(key)
                    self.assertEqual(item, expected[key].to_dict())
                    for field in ("description", "applicability", "source"):
                        self.assertTrue(item[field].strip(), (key, field))
        self.assertEqual(published, set(expected))

    def test_legacy_strategy_registration_needs_no_reference(self) -> None:
        """Preserve existing plugin calls when only a description is supplied."""
        spec = StrategyRegistry().register("demo", "old", "Demo", abs, description="Absolute value")
        self.assertEqual((spec.description, spec.applicability, spec.source), ("Absolute value", "", ""))

    def test_calculate_returns_run_id_and_small_case_summaries(self) -> None:
        """Calculate stores heavy traces and returns compact cases with active detail."""
        status, result, content = self.request("/api/workflow/calculate", {
            "project": self.project, "workflow": handoff_workflow(), "scenario_set_id": "handoff_envelope_82",
            "scenario_id": "air-ISAplus35-0",
        })
        self.assertEqual(200, status)
        self.assertTrue(result["run_id"])
        self.assertIn("active_case_detail", result)
        self.assertNotIn("node_traces", result["cases"][0])
        self.assertLess(len(content), 12 * 1024 * 1024)

    def test_full_envelope_response_stays_under_request_limit(self) -> None:
        """The 82-case compact response stays well below the 12 MiB body limit."""
        status, result, content = self.request("/api/workflow/calculate", {
            "project": self.project, "workflow": handoff_workflow(), "scenario_set_id": "handoff_envelope_82",
        })
        self.assertEqual(200, status)
        self.assertEqual(82, len(result["cases"]))
        self.assertLess(len(content), 12 * 1024 * 1024)

    def test_run_id_trace_export_and_plan(self) -> None:
        """Cached run IDs drive trace and all four export formats."""
        _, result, _ = self.request("/api/workflow/calculate", {
            "project": self.project, "workflow": handoff_workflow(), "scenario_set_id": "handoff_envelope_82",
            "scenario_id": "air-ISAplus35-0",
        })
        run_id = result["run_id"]
        status, trace, _ = self.request("/api/workflow/trace", {"run_id": run_id, "scenario_id": "air-ISAplus35-0", "node_id": "glazing.solve"})
        self.assertEqual(200, status)
        self.assertEqual("glazing.solve", trace["node_id"])
        status, plan, _ = self.request("/api/workflow/plan", {"project": self.project, "workflow": handoff_workflow()})
        self.assertEqual(200, status)
        self.assertIn("execution_order", plan["plan"])
        for format_name in ("docx", "html", "csv", "json"):
            status, _, content = self.request("/api/workflow/export", {"run_id": run_id, "format": format_name})
            self.assertEqual(200, status)
            self.assertTrue(content)

    def test_repeated_edges_conserve_each_zone_and_exported_balance(self) -> None:
        """The same resolved source port counts once per consumer, including React Flow handles."""
        graph = self.project["workflow"]
        for name, left, right in (("a", 100, 0), ("b", 0, 100)):
            graph["nodes"].append({"id": name, "type": "custom.heat_source", "config": {
                "cockpit_w": left, "cabin_w": right, "apply_to_total": False}})
        graph["nodes"].append({"id": "reader", "type": "custom.formula", "config": {
            "expression": "a+b", "target_zone": "inherit"}})
        inputs = [{"from": f"{node}.value", "to": "reader.input"} for node in ("a", "b")]
        original = graph["edges"] + inputs
        duplicates = [{"from": "a.out", "to": "reader.input"}, dict(inputs[0]),
                      {"source": "a", "sourceHandle": "value", "target": "reader", "targetHandle": "input"}]
        request = {"project": self.project, "scenario_id": "air-ISAplus35-0", "single_case_only": True}
        for ports, left, right in ((["value"], 100, 100), (["cockpit_w", "cabin_w"], 100, 100),
                                   (["cockpit_w"], 100, 0), (["cabin_w"], 0, 100)):
            wires = [{"from": "reader." + name, "to": "n20.heat_terms"} for name in ports]
            baseline = None
            for extra in ([], duplicates + wires + [original[0]]):
                with self.subTest(ports=ports, redundant=bool(extra)):
                    graph["edges"] = original + wires + extra
                    status, result, _ = self.request("/api/workflow/calculate", request)
                    self.assertEqual(200, status, result.get("errors"))
                    status, export, _ = self.request("/api/workflow/export", {
                        "run_id": result["run_id"], "format": "json"})
                    self.assertEqual(200, status)
                    self.assertEqual(original + wires, export["workflow"]["edges"])
                    self.assertEqual(result["workflow"], export["workflow"])
                    for case in (result["active_case_detail"], export["cases"][0]):
                        terms = case["node_traces"]["n20"]["substitutions"]
                        self.assertEqual([left + right], [t["value"] for t in terms if t["name"] == "reader"])
                        self.assertAlmostEqual(case["total_w"], sum(t["value"] for t in terms))
                        sources = case["sankey"]["sources"]
                        gain = next(s for s in sources if s["node_id"] == "reader")
                        self.assertEqual((left, right), (gain["cockpit_w"], gain["cabin_w"]))
                        values = [case[key] for key in ("cockpit_w", "cabin_w", "total_w", "custom_w")]
                        baseline = baseline or values
                        self.assertEqual(baseline, values)
                        for zone in ("cockpit_w", "cabin_w"):
                            self.assertAlmostEqual(case[zone], sum(s[zone] for s in sources))

    def test_unknown_trace_and_strategy_return_structured_422(self) -> None:
        """Invalid selectors return JSON 422 responses instead of disconnecting."""
        status, error, _ = self.request("/api/workflow/trace", {"run_id": "missing", "scenario_id": "x", "node_id": "y"})
        self.assertEqual(422, status)
        self.assertIn("errors", error)
        workflow = handoff_workflow()
        workflow["strategies"]["solar.effective_area"] = "missing"
        status, error, _ = self.request("/api/workflow/calculate", {"project": self.project, "workflow": workflow, "scenario_set_id": "handoff_envelope_82", "scenario_id": "air-ISAplus35-0"})
        self.assertEqual(422, status)
        self.assertIn("errors", error)


if __name__ == "__main__":
    unittest.main()
