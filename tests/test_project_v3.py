"""Exercise versioned project validation and workflow transports."""

import http.client
import json
import subprocess
import sys
import threading
import unittest
from copy import deepcopy
from pathlib import Path
from typing import Any

from temperature_load.project_io import DEMO_PATH, PROJECT_V3_SCHEMA, InputError, load_project, validate_project
from temperature_load.server import _bind_server
from temperature_load.workbench import builtin_workflow_registry
from temperature_load.workbench.application import WorkflowApplication
from temperature_load.workflow_io import effective_workflow


class ProjectV3Tests(unittest.TestCase):
    """Check the same identity from disk, HTTP catalog, CLI and retained runs."""

    def setUp(self) -> None:
        """Use fresh input for each validation test."""
        self.registry = builtin_workflow_registry()
        self.project = self.registry.list_presets("equipment_bay")[0]["default_project"]

    def test_versions_and_domain_validation(self) -> None:
        """Retain legacy identities and validate each modern graph before accepting input."""
        for file, version in ((DEMO_PATH, 1), (DEMO_PATH.with_name("handoff_cabin_20261220.json"), 2)):
            self.assertEqual(load_project(file)["schema_version"], version)
        self.assertEqual(load_project(json.dumps(self.project)), self.project)
        self.assertEqual(effective_workflow(self.project), self.project["workflow"])
        for key in PROJECT_V3_SCHEMA["required"]:
            with self.subTest(missing=key), self.assertRaises(InputError):
                validate_project({k: v for k, v in self.project.items() if k != key})
        for mutation in ("duplicate", "coefficient", "edge"):
            project = deepcopy(self.project)
            if mutation == "duplicate":
                rows = project["scenario_sets"][0]["scenarios"]
                rows.append(rows[0])
            elif mutation == "coefficient":
                project["model"]["layers"][0]["conductivity_w_m_k"] = False
            else:
                project["workflow"]["edges"].pop()
            with self.subTest(mutation=mutation), self.assertRaises(InputError):
                load_project(json.dumps(project))

    def test_all_available_v3_presets(self) -> None:
        """Compile and run one real point per published modern preset, without special-case IDs."""
        app = WorkflowApplication(self.registry)
        for preset in self.registry.list_presets():
            if preset["schema_version"] != 3:
                continue
            with self.subTest(preset=preset["id"]):
                project = load_project(json.dumps(preset["default_project"]))
                row = project["scenario_sets"][0]["scenarios"][0]
                request = {"project": project, "scenario_id": row["id"], "single_case_only": True}
                self.assertTrue(app.resolve(request)["valid"])
                self.assertTrue(app.plan(request)["valid"])
                result = app.calculate(request, retain=True)
                self.assertEqual(result["active_case_id"], row["id"])
                self.assertEqual(len(result["cases"]), 1)
                self.assertTrue(app.trace({"run_id": result["run_id"], "node_id": project["workflow"]["nodes"][0]["id"]}))

    def test_cli(self) -> None:
        """Route an explicit v3 file and --domain through the command-line registry."""
        preset = Path("temperature_load/domains/equipment_bay/preset.json")
        command = [sys.executable, "-m", "temperature_load", "workflow", "run", "--domain", "equipment_bay",
                   "--project", str(preset), "--scenario", "cold"]
        result = subprocess.run(command, text=True, encoding="utf-8", capture_output=True, check=True)
        payload = json.loads(result.stdout)
        self.assertEqual(payload["domain_id"], "equipment_bay")
        self.assertEqual([row["scenario_id"] for row in payload["cases"]], ["cold"])

    def test_http_round_trip(self) -> None:
        """Verify both API versions, all common workflow routes and parameter exchange over HTTP."""
        with _bind_server(0) as server:
            worker = threading.Thread(target=server.serve_forever, daemon=True)
            worker.start()
            def request(route: str, data: dict[str, Any] | None = None) -> Any:
                """Return decoded JSON or CSV and assert an actual success status."""
                connection = http.client.HTTPConnection("127.0.0.1", server.server_port, timeout=20)
                try:
                    connection.request("POST" if data is not None else "GET", "/api/" + route,
                                       None if data is None else json.dumps(data), {"Content-Type": "application/json"})
                    response = connection.getresponse()
                    body = response.read()
                    self.assertEqual(response.status, 200, body[:400])
                    return body.decode("utf-8-sig") if "csv" in response.getheader("Content-Type") else json.loads(body)
                finally:
                    connection.close()

            try:
                self.assertEqual(request("workflows")["api_version"], 4)
                catalog = request("workflows?api_version=5")
                self.assertEqual(catalog["api_version"], 5)
                self.assertEqual(request("schema/v3"), PROJECT_V3_SCHEMA)
                preset = next(p for p in catalog["presets"] if p["domain_id"] == "equipment_bay")
                data = request("open", {"text": json.dumps(preset["default_project"])})
                self.assertEqual(request("workflow/catalog", data)["node_catalog"], preset["node_catalog"])
                for action in ("resolve", "plan", "validate"):
                    self.assertTrue(request("workflow/" + action, data)["valid"])
                result = request("workflow/calculate", data)
                run = {"run_id": result["run_id"]}
                self.assertTrue(request("workflow/trace", {**run, "node_id": "bay.wall"})["cases"])
                for kind in ("csv", "json"):
                    self.assertTrue(request("workflow/export", {**run, "format": kind}))
                    table = request("workflow/parameters/export", {**data, "format": kind})
                    text = json.dumps(table) if kind == "json" else table
                    imported = request("workflow/parameters/import", {**data, "format": kind, "text": text})
                    self.assertEqual(imported["project"], data["project"])
            finally:
                server.shutdown()
                worker.join()
