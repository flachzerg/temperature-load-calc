"""Exercise workflow diagnostics, retention, downloads and plugin loading over HTTP and CLI."""

import http.client
import json
import subprocess
import sys
import threading
import unittest
from copy import deepcopy
from http.server import ThreadingHTTPServer
from io import BytesIO
from zipfile import ZipFile

from temperature_load.custom_nodes import output_name
from temperature_load.server import WorkbenchHandler
from temperature_load.workflow_io import workflow_catalog

HOT = "air-ISAplus35-0"


class WorkflowTransportTests(unittest.TestCase):
    """Verify actual HTTP diagnostics and independent retention of preview runs."""

    @classmethod
    def setUpClass(cls) -> None:
        """Start one isolated listener."""
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), WorkbenchHandler)
        cls.worker = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.worker.start()

    @classmethod
    def tearDownClass(cls) -> None:
        """Stop only this test listener."""
        cls.server.shutdown()
        cls.server.server_close()
        cls.worker.join()

    def request(self, route: str, body: dict, status: int = 200) -> bytes:
        """Return bytes for any selected download or a JSON response."""
        conn = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=45)
        try:
            conn.request("POST", "/api/workflow/" + route, json.dumps(body).encode(),
                         {"Content-Type": "application/json"})
            response = conn.getresponse()
            data = response.read()
            self.assertEqual(status, response.status, data[:100])
            return data
        finally:
            conn.close()

    def test_invalid_graphs_return_actionable_422(self) -> None:
        """Missing required ports, duplicate singleton and cross-unit links identify the instance."""
        project = workflow_catalog()["presets"][0]["default_project"]
        for case in ("empty", "e16_17", "e17_07", "duplicate", "unit"):
            graph = deepcopy(project["workflow"])
            if case == "duplicate":
                graph["nodes"].append({"id": "extra", "type": "loads.personnel"})
            elif case == "unit":
                graph["nodes"].append({"id": "extra", "type": "custom.formula"})
                graph["edges"] = [e for e in graph["edges"] if e["id"] != "e02_04"]
                graph["edges"].extend([{"from": "n02.opaque_skin_area", "to": "extra.input"},
                                       {"from": "extra.value", "to": "n04.opaque_skin_area"}])
            else:
                graph["edges"] = [e for e in graph["edges"] if case != "empty" and e["id"] != case]
            for route in ("validate", "plan", "calculate"):
                with self.subTest(case=case, route=route):
                    error = json.loads(self.request(route, {"project": project, "workflow": graph}, 422))
                    self.assertTrue(error["node_id"])
                    if case not in ("duplicate", "unit"):
                        self.assertTrue(error["port"])
                    if case == "unit":
                        self.assertIn("semantic_type", error["error"])

    def test_non_watt_formula_ports_and_ua_structural_input_return_422(self) -> None:
        """Non-watt formula zone ports cannot feed heat_terms and loads.ua requires loads.structure."""
        project = workflow_catalog()["presets"][0]["default_project"]
        for port in ("cabin_w", "cockpit_w", "total_w", "value"):
            graph = deepcopy(project["workflow"])
            graph["nodes"].append({
                "id": "area_f", "type": "custom.formula",
                "config": {"expression": "37", "unit": "m²", "apply_to_total": False},
            })
            graph["edges"].append({"id": "e_bad_unit", "from": f"area_f.{port}", "to": "n20.heat_terms"})
            for route in ("validate", "plan", "calculate"):
                with self.subTest(kind="non_watt", port=port, route=route):
                    error = json.loads(self.request(route, {"project": project, "workflow": graph}, 422))
                    self.assertEqual("area_f", error["node_id"])
                    self.assertIn("semantic_type", error["error"])
        for kind in ("disconnect_ua", "wrong_source_ua", "when_null_ua"):
            graph = deepcopy(project["workflow"])
            graph["edges"] = [e for e in graph["edges"] if e["id"] != "e13_21"]
            if kind in ("wrong_source_ua", "when_null_ua"):
                graph["edges"].append({"id": "e_wrong_ua", "from": "n19.personnel_heat", "to": "n21.structural_heat"})
            if kind == "when_null_ua":
                next(n for n in graph["nodes"] if n["id"] == "n21")["when"] = {"path": "aircraft.not_set", "equals": None}
            for route in ("validate", "plan", "calculate"):
                with self.subTest(kind=kind, route=route):
                    error = json.loads(self.request(route, {"project": project, "workflow": graph}, 422))
                    self.assertEqual("n21", error["node_id"])
                    self.assertEqual("structural_heat", error["port"])
        for unit, target in (("m²", "n02.gross_skin_area"), ("°C", "n19.cabin_temperature")):
            graph = deepcopy(project["workflow"])
            graph["nodes"].append({
                "id": "custom_phys", "type": "custom.formula",
                "config": {"expression": "37", "unit": unit, "apply_to_total": False},
            })
            graph["edges"].append({"id": "e_custom_phys", "from": "custom_phys.value", "to": target})
            for route in ("validate", "plan", "calculate"):
                with self.subTest(kind="custom_to_builtin", unit=unit, route=route):
                    error = json.loads(self.request(route, {"project": project, "workflow": graph}, 422))
                    self.assertEqual("custom_phys", error["node_id"])

    def test_private_diagnostics_never_echo_inputs(self) -> None:
        """Mask invalid private variables and port units on all routes."""
        project = workflow_catalog()["presets"][0]["default_project"]
        for kind in ("missing_var", "private_unit_wire"):
            graph = deepcopy(project["workflow"])
            if kind == "missing_var":
                graph["nodes"].append({
                    "id": "p_err", "type": "custom.formula", "visibility": "local",
                    "config": {"expression": "SECRET_VAR_422", "variables": [], "apply_to_total": False},
                })
                routes = ("validate", "plan", "calculate")
            else:
                graph["nodes"].append({
                    "id": "p_err", "type": "custom.formula", "visibility": "local",
                    "config": {"expression": "1", "unit": "SECRET_UNIT_422", "apply_to_total": False},
                })
                graph["edges"].append({"id": "e_p_err", "from": "p_err.value", "to": "n20.heat_terms"})
                routes = ("validate", "plan", "calculate")
            for route in routes:
                with self.subTest(kind=kind, route=route):
                    raw = self.request(route, {"project": project, "workflow": graph}, 422).decode("utf-8")
                    self.assertNotIn("SECRET_VAR_422", raw)
                    self.assertNotIn("SECRET_UNIT_422", raw)

    def test_arithmetic_round_trip(self) -> None:
        """Division and scientific notation survive a public workflow round trip."""
        project = workflow_catalog()["presets"][0]["default_project"]
        for expr in ("structural_w /solar_w/3.0", "structural_w /solar_w/3/2",
                     "structural_w //solar_w/3", "structural_w /solar_w/3.e0", "structural_w /solar_w/3.e1"):
            graph = deepcopy(project["workflow"])
            graph["nodes"].append({"id": "div_f", "type": "custom.formula",
                                   "config": {"expression": expr, "apply_to_total": False}})
            first = json.loads(self.request("calculate", {"project": project, "workflow": graph,
                                                          "scenario_id": HOT, "single_case_only": True}))
            self.assertEqual(expr, first["active_case_detail"]["node_traces"]["div_f"]["formula_text"])
            second = json.loads(self.request("calculate", {"project": project, "workflow": first["workflow"],
                                                           "scenario_id": HOT, "single_case_only": True}))
            self.assertEqual(expr, second["active_case_detail"]["node_traces"]["div_f"]["formula_text"])

    def test_local_visibility_node_exports_all_formats_without_error(self) -> None:
        """A custom node marked visibility=local exports CSV/DOCX/HTML/JSON cleanly with secrets redacted."""
        project = workflow_catalog()["presets"][0]["default_project"]
        graph = deepcopy(project["workflow"])
        secret = "local-secret-title"
        graph["nodes"].append({
            "id": "priv_heat", "type": "custom.heat_source", "visibility": "local",
            "config": {"label": f"机密C:\\secret\\{secret}.json", "cockpit_w": 50, "cabin_w": 50},
        })
        run = json.loads(self.request("calculate", {"project": project, "workflow": graph, "scenario_id": HOT}))
        for fmt in ("csv", "docx", "html", "json"):
            data = self.request("export", {"run_id": run["run_id"], "format": fmt})
            self.assertTrue(data, fmt)
            text = data.decode("utf-8", errors="ignore") if fmt != "docx" else ZipFile(BytesIO(data)).read("word/document.xml").decode()
            self.assertNotIn(secret, text, fmt)
            self.assertNotIn(r"C:\secret", text, fmt)

    def test_previews_cannot_evict_formal_export(self) -> None:
        """Twenty previews still leave the original full result available for every renderer."""
        project = workflow_catalog()["presets"][0]["default_project"]
        run = json.loads(self.request("calculate", {"project": project}))
        for _ in range(20):
            preview = json.loads(self.request("calculate", {"project": project, "single_case_only": True,
                                                             "scenario_id": HOT}))
            self.assertEqual(1, len(preview["cases"]))
        for selected in (run, preview):
            data = self.request("trace", {"run_id": selected["run_id"], "scenario_id": HOT, "node_id": "n19"})
            self.assertEqual("n19", json.loads(data)["cases"][0]["trace"]["node_id"])
        for kind in ("docx", "html", "csv", "json"):
            data = self.request("export", {"run_id": run["run_id"], "format": kind})
            self.assertTrue(data)
            if kind == "csv":
                self.assertEqual(83, len(data.decode("utf-8-sig").splitlines()))

    def test_plugin_nodes_work_end_to_end_and_cli_run_checks_plugins(self) -> None:
        """Startup plugins appear in /api/workflows and execute on validate, plan, and calculate."""
        from tests import test_workflow_core as fixture
        from temperature_load.cli import _load_plugins
        from temperature_load.workflow import NodeRegistry, StrategyRegistry

        def register(n: NodeRegistry, s: StrategyRegistry) -> None:
            """Expose the fixture through the startup loader."""
            n.register("fixture.plugin_e2e", "E2E Plugin")

        fixture.register = register
        try:
            self.server.workflow_plugins = _load_plugins([fixture.__name__])
            conn = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=15)
            try:
                conn.request("GET", "/api/workflows")
                resp = conn.getresponse()
                cat = json.loads(resp.read())
                self.assertEqual(200, resp.status)
            finally:
                conn.close()
            self.assertTrue(any(n["type"] == "fixture.plugin_e2e" for n in cat["node_catalog"]))
            project = workflow_catalog()["presets"][0]["default_project"]
            graph = deepcopy(project["workflow"])
            graph["nodes"].append({"id": "fp", "type": "fixture.plugin_e2e"})
            for route in ("validate", "plan", "calculate"):
                res = json.loads(self.request(route, {"project": project, "workflow": graph,
                                                      "scenario_id": HOT, "single_case_only": True}))
                self.assertTrue(res)
        finally:
            self.server.workflow_plugins = []
            for attr in ("_plugin_registry_key", "_plugin_node_registry", "_plugin_strategy_registry"):
                if hasattr(self.server, attr):
                    delattr(self.server, attr)
            if hasattr(fixture, "register"):
                delattr(fixture, "register")
        proc = subprocess.run([sys.executable, "-m", "temperature_load", "run",
                               "--plugin-module", "nonexistent_plugin_for_test.py"],
                              capture_output=True, text=True)
        self.assertEqual(2, proc.returncode)

    def test_embedded_plugin_workflow_http_and_cli_round_trip(self) -> None:
        """Embedded plugin nodes inside project['workflow'] must work across HTTP and CLI without top-level workflow."""
        import tempfile
        from pathlib import Path
        from temperature_load.workflow import builtin_node_registry, builtin_strategy_registry, load_plugin_module

        project = workflow_catalog()["presets"][0]["default_project"]
        with tempfile.TemporaryDirectory() as td:
            plug_path = Path(td) / "embed_plugin.py"
            plug_path.write_text(
                "from temperature_load.workflow import PortSpec\n"
                "def register(nodes: object, strategies: object) -> None:\n"
                "    '''Register a heat relay.'''\n"
                "    nodes.register('fixture.embed_plugin', '嵌入插件', group='plugin',\n"
                "        inputs=(PortSpec('x', 'scalar', 'HeatW', 'W', sign_convention='into_zone_positive'),),\n"
                "        outputs=(PortSpec('v', 'scalar', 'HeatW', 'W', sign_convention='into_zone_positive'),),\n"
                "        executor=lambda inputs, cfg, ctx: {'v': float(inputs.get('x', 0.0)) + 1.0})\n",
                encoding="utf-8",
            )
            embedded = deepcopy(project)
            embedded["workflow"]["nodes"].append({"id": "fp", "type": "fixture.embed_plugin", "enabled": True, "config": {}})
            embedded["workflow"]["edges"].append({"id": "e19_fp", "from": "n19.personnel_heat", "to": "fp.x"})
            n_reg, s_reg = builtin_node_registry(), builtin_strategy_registry()
            record = load_plugin_module(str(plug_path), n_reg, s_reg)
            self.server.workflow_plugins = [record]
            self.server.node_registry = n_reg
            self.server.strategy_registry = s_reg
            try:
                conn = http.client.HTTPConnection("127.0.0.1", self.server.server_port)
                try:
                    conn.request("POST", "/api/open", json.dumps({"text": json.dumps(embedded)}).encode("utf-8"),
                                 {"Content-Type": "application/json"})
                    resp = conn.getresponse()
                    resp.read()
                    self.assertEqual(200, resp.status)
                finally:
                    conn.close()
                for route in ("validate", "plan", "calculate"):
                    res = json.loads(self.request(route, {"project": embedded, "scenario_id": HOT, "single_case_only": True}))
                    self.assertTrue(res)
            finally:
                self.server.workflow_plugins = []
                for attr in ("node_registry", "strategy_registry", "_plugin_registry_key",
                             "_plugin_node_registry", "_plugin_strategy_registry"):
                    if hasattr(self.server, attr):
                        delattr(self.server, attr)
            for sub in (["workflow", "validate", "--project", "-", "--plugin-module", str(plug_path)],
                        ["workflow", "run", "--project", "-", "--scenario", HOT, "--plugin-module", str(plug_path)]):
                proc = subprocess.run(
                    [sys.executable, "-m", "temperature_load", *sub],
                    input=json.dumps(embedded), text=True, capture_output=True, encoding="utf-8",
                )
                self.assertEqual(0, proc.returncode, proc.stderr)

    def test_invalid_structures_return_json(self) -> None:
        """Reject invalid arrays, versions, node types and configurations before resolving edges."""
        project = workflow_catalog()["presets"][0]["default_project"]
        graph = project["workflow"]
        invalid = [{"nodes": "no"}, {"nodes": [None]}, {"edges": {}}, {"edges": [1]},
                   {"id": []}, {"strategies": []}, {"solver": False}]
        invalid.extend({"version": value} for value in (0, -1, True, 1.5, "2"))
        invalid.extend({"nodes": [node]} for node in (
            {"id": "bad"}, {"id": 2, "type": "custom.formula"}, {"id": "bad", "type": []},
            *({"id": "bad", "type": "custom.formula", "config": cfg} for cfg in (None, "bad", False, 7, [])),
        ))
        for change in invalid:
            for route in ("plan", "validate", "calculate"):
                with self.subTest(change=change, route=route):
                    error = json.loads(self.request(route, {"project": project, "workflow": {**graph, **change}}, 422))
                    self.assertTrue(error["errors"])
                    self.assertIn(error["detail"], {"InputError", "NodeInputError", "WorkflowError"})

    def test_disconnected_private_alias_in_diagnostic(self) -> None:
        """A missing wire cannot expose a local path via an undefined expression variable."""
        project = workflow_catalog()["presets"][0]["default_project"]
        key = "/private/team/secret.json"
        project["workflow"]["nodes"].extend([
            {"id": key, "type": "custom.heat_source", "visibility": "local"},
            {"id": "reader", "type": "custom.formula", "config": {"expression": output_name(key) + "__value"}},
        ])
        error = self.request("calculate", {"project": project, "scenario_id": HOT, "single_case_only": True}, 422)
        self.assertNotIn(b"secret", error)
