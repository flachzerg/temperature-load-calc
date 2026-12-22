"""Privacy of graph identities, typed aliases, numerical disclosures and rendered reports."""

import json
import unittest
from copy import deepcopy
from io import BytesIO
from zipfile import ZipFile

from temperature_load.custom_nodes import NodeInputError, output_name
from temperature_load.workflow import PortSpec, builtin_node_registry
from temperature_load.workflow_application import calculate_workflow, workflow_plan
from temperature_load.workflow_io import workflow_catalog
from temperature_load.workflow_privacy import opaque_private_id, redact
from temperature_load.workflow_report import (
    generate_workflow_csv, generate_workflow_docx, generate_workflow_html, generate_workflow_json,
)

HOT = "air-ISAplus35-0"


class PrivacyTests(unittest.TestCase):
    """Inspect the published graph and audit surfaces, including office documents."""

    def setUp(self) -> None:
        """Start with a fresh graph so publication never mutates the editable draft."""
        self.project = workflow_catalog()["presets"][0]["default_project"]
        self.graph = self.project["workflow"]

    def test_path_and_url_components(self) -> None:
        """Inspect decoded values without treating ordinary document hierarchies as local files."""
        base = "https://example.org/"
        private = [r"C:\Projects\team\file", r"\\server\share\report", "file:///tmp/report", "/Team O'Neil/log",
                   "/Team (One)/file.json", "/Private Team", "资料 /机密 文件/报告", "资料/data/team/report"]
        private.extend(base + tail for tail in (
            "docs?tags=a,b&file=%2FTeam%20A%2Freport.docx", "docs?file=/report", "docs?/etc/passwd",
            "docs?tags=红，蓝&file=%252Fprivate%252Ffile", "docs#file=/Users/local", "docs?page=2,/tmp/file",
            "docs/(C:/user/file.pdf)", "docs/%5C%5Cserver%5Cteam%5Cfile", "docs/a.pdf（/Team One/file）",
            "docs/a.pdf(//server/team/file)", "docs/a.pdf%2C/home/team/file", "docs/%2Fprivate%2Ffile",
            "docs%7Cfile%3A%2F%2F%2FUsers%2Ftest", "docs%3AC%3A%5Cfolder%5Cfile", "docs,/%2Fprivate",
        ))
        for value in private:
            with self.subTest(private=value):
                self.assertEqual("[local path omitted]", redact(value))
        for tail in ("home/design", "Users/design", "docs/(v2)/intro.pdf", "docs/(v1)/home/design",
                     "docs/Model%20%28v1%29/report.pdf", "docs/section(a,b)/book.pdf", "version%2C/review/manual.pdf",
                     "plan,review/docs/design.pdf?tags=a,b&page=2"):
            self.assertEqual(base + tail, redact(base + tail))
        self.graph["nodes"].append({"type": "custom.formula", "id": "half",
                                    "config": {"expression": "structural_w /solar_w/3"}})
        result = calculate_workflow(self.project, scenario_id=HOT)
        trace = json.loads(generate_workflow_json(result))["cases"][0]["node_traces"]["half"]
        self.assertIn("http://www.w3.org/1998/Math/MathML", trace["formula_mathml"])
        self.assertEqual("structural_w /solar_w/3", trace["formula_text"])

    def test_private_nodes_only_publish_identity_and_numeric_coordinates(self) -> None:
        """An invalid location or extension metadata cannot cross the private node boundary."""
        for visibility in ({"visibility": "local"}, {"config": {"visibility": "internal"}}):
            for position in ({"x": 1, "y": 2, "memo": "confidential"}, ["confidential"]):
                node = {"id": "/teams/confidential/file", "type": "custom.heat_source", "position": position, **visibility}
                graph = {**self.graph, "nodes": [*self.graph["nodes"], node]}
                plan = workflow_plan(self.project, graph, scenario_id=HOT, single_case_only=True)
                result = calculate_workflow(self.project, graph, scenario_id=HOT)
                self.assertNotIn("confidential", json.dumps([plan, result]))
                self.assertEqual({"x": 1, "y": 2} if isinstance(position, dict) else None,
                                 result["workflow"]["nodes"][-1].get("position"))

    def test_identifiers_are_bound_per_consumer(self) -> None:
        """Dotted IDs, colliding normalized names and short aliases all use the wired source."""
        for first, second, suffix1, suffix2 in (("/team/A-B", "/team/A_B", "__value", "__value"),
                                                ("/team/A", "/team/A_w", "_w", ""),
                                                ("/team/A", "/team/A_value", "_value", "")):
            for react in (False, True):
                graph = deepcopy(self.graph)
                expected = {}
                for idx, (source, suffix) in enumerate(((first, suffix1), (second, suffix2)), 1):
                    reader = f"read.{idx}"
                    expected[reader] = opaque_private_id(source) + suffix
                    graph["nodes"].extend([
                        {"id": source, "type": "custom.heat_source", "visibility": "local"},
                        {"id": reader, "type": "custom.formula", "config": {"expression": output_name(source) + suffix}},
                    ])
                    edge = ({"source": source, "sourceHandle": "value", "target": reader, "targetHandle": "input"}
                            if react else {"from": source + ".value", "to": reader + ".input"})
                    graph["edges"].append(edge)
                plan = workflow_plan(self.project, graph, scenario_id=HOT, single_case_only=True)
                result = calculate_workflow(self.project, graph, scenario_id=HOT)
                for reader, alias in expected.items():
                    trace = result["cases"][0]["node_traces"][reader]
                    for published in (plan["plan"], result["workflow"]):
                        node = next(n for n in published["nodes"] if n["id"] == reader)
                        self.assertEqual(alias, node["config"]["expression"])
                    self.assertEqual(alias, trace["substitutions"][0]["name"])
                    self.assertEqual(alias, trace["formula_text"])
                    self.assertIn(alias.split("_")[1], trace["formula_notation"])
                self.assertNotIn("team", json.dumps([result, plan]))

    def test_unrelated_private_alias_cannot_rename_public_variables(self) -> None:
        """Local variables, physical context and public sources retain their own names."""
        for path, expression in (("/total", "total_w/10"), ("/A/k", "A_k*3"), ("/rack/flow", "rack_flow__value")):
            graph = deepcopy(self.graph)
            graph["nodes"].extend([
                {"id": path, "type": "custom.heat_source", "visibility": "local"},
                {"id": "rack_flow", "type": "custom.heat_source"},
                {"id": "read", "type": "custom.formula", "config": {
                    "expression": expression, "variables": [{"name": "A_k", "value": 2}]}},
            ])
            graph["edges"].append({"from": "rack_flow.value", "to": "read.input"})
            case = calculate_workflow(self.project, graph, scenario_id=HOT)["cases"][0]
            self.assertEqual(expression, case["node_traces"]["read"]["formula_text"])

    def test_reserved_public_identity(self) -> None:
        """An existing public identifier wins a collision with a private digest."""
        project = self.project
        p_id1 = "/teams/private/first"
        colliding_pub_id = opaque_private_id(p_id1)
        w_col = deepcopy(project["workflow"])
        w_col["nodes"].extend([
            {"id": colliding_pub_id, "type": "custom.heat_source", "config": {"cockpit_w": 0.0, "cabin_w": 50.0}},
            {"id": p_id1, "type": "custom.heat_source", "visibility": "local", "config": {"cockpit_w": 0.0, "cabin_w": 111.0}},
        ])
        res_col = calculate_workflow(project, w_col, "handoff_envelope_82", HOT)
        self.assertEqual(24, len(res_col["cases"][0]["node_traces"]))
        self.assertIn(colliding_pub_id, res_col["cases"][0]["node_traces"])
        self.assertIn(f"{colliding_pub_id}_1", res_col["cases"][0]["node_traces"])

    def test_long_expression_notation(self) -> None:
        """Rename the original AST once without reparsing a longer masked expression."""
        project = self.project
        p_orch = r"C:\Orchid\A"
        al_orch = output_name(p_orch)
        for expr in (f"{al_orch}__value".ljust(1024), " + ".join([f"{al_orch}__value"] * 39)):
            w1 = deepcopy(project["workflow"])
            w1["nodes"].extend([
                {"id": p_orch, "type": "custom.heat_source", "visibility": "local", "config": {"cockpit_w": 0.0, "cabin_w": 10.0}},
                {"id": "pub", "type": "custom.formula", "config": {"expression": expr}},
            ])
            w1["edges"].append({"id": "eo", "from": f"{p_orch}.value", "to": "pub.input"})
            res1 = calculate_workflow(project, w1, "handoff_envelope_82", HOT)
            with ZipFile(BytesIO(generate_workflow_docx(res1))) as zf:
                docx_xml = "\n".join(zf.read(n).decode("utf-8", errors="ignore") for n in zf.namelist() if n.endswith(".xml"))
            for blob in (json.dumps(res1, ensure_ascii=False), generate_workflow_json(res1).decode("utf-8"),
                         generate_workflow_html(res1).decode("utf-8"), docx_xml):
                self.assertNotIn("Orchid", blob)

    def test_physical_path_ids(self) -> None:
        """Built-in producers participate in the same opaque identity mapping."""
        project = self.project
        for orig_id in ("n19", "n06"):
            new_id = rf"C:\MarkerX\{orig_id}.json"
            w2 = deepcopy(project["workflow"])
            for n in w2["nodes"]:
                if n["id"] == orig_id:
                    n["id"] = new_id
                    n["visibility"] = "local"
            for e in w2["edges"]:
                for k in ("from", "to"):
                    if e[k].startswith(orig_id + "."):
                        e[k] = new_id + e[k][len(orig_id):]
            self.assertTrue(workflow_plan(project, w2)["valid"])
            res2 = calculate_workflow(project, w2, "handoff_envelope_82", HOT)
            self.assertNotIn("MarkerX", json.dumps(res2, ensure_ascii=False))

    def test_plugin_relay_propagates_private_node_taint(self) -> None:
        """Plugin nodes relaying private equipment or unapplied private sources must redact tainted values."""

        project = workflow_catalog()["presets"][0]["default_project"]
        nodes = builtin_node_registry()
        nodes.register(
            "fixture.relay", "中继插件", group="plugin",
            inputs=(PortSpec("x", "scalar", "HeatW", "W", sign_convention="into_zone_positive"),),
            outputs=(PortSpec("v", "scalar", "HeatW", "W", sign_convention="into_zone_positive"),),
            executor=lambda inputs, cfg, ctx: {"v": float(inputs.get("x", 0.0)) + 10.0},
        )
        for src_node, src_port in (
            ({"id": "s.v1", "type": "loads.equipment", "enabled": True, "visibility": "local",
              "config": {"cockpit_w": 10.0, "cabin_w": 123.45678}}, "equipment_heat"),
            ({"id": "s.v1", "type": "custom.heat_source", "enabled": True, "visibility": "local",
              "config": {"cockpit_w": 0.0, "cabin_w": 123.45678, "apply_to_total": False}}, "value"),
        ):
            graph = deepcopy(project["workflow"])
            graph["nodes"].extend([
                src_node,
                {"id": "fp", "type": "fixture.relay", "enabled": True, "config": {}},
                {"id": "m", "type": "custom.formula", "enabled": True,
                 "config": {"expression": "0 * fp__v", "target_zone": "cabin"}},
            ])
            graph["edges"].extend([
                {"id": "es_fp", "from": f"s.v1.{src_port}", "to": "fp.x"},
                {"id": "efp_m", "from": "fp.v", "to": "m.input"},
            ])
            case = calculate_workflow(project, graph, "handoff_envelope_82", HOT, node_registry=nodes)["cases"][0]
            serialized = json.dumps(case, ensure_ascii=False)
            for secret in ("123.45678", "133.45678", "143.45678"):
                self.assertNotIn(secret, serialized)
            self.assertIsNone(case["node_traces"]["fp"]["outputs"][0]["value"])
            self.assertIsNone(case["node_traces"]["m"]["substitutions"][0]["value"])
            src_node.update(visibility="public")
            graph["nodes"][-2]["config"]["visibility"] = "internal"
            private_plugin = calculate_workflow(project, graph, scenario_id=HOT, node_registry=nodes)["cases"][0]
            self.assertIsNone(private_plugin["node_traces"]["m"]["substitutions"][0]["value"])

    def assert_private(self, tokens: tuple[str, ...]) -> dict:
        """Inspect all publication paths, including rounded values in the Office document."""
        plan = workflow_plan(self.project, self.graph, scenario_id=HOT, single_case_only=True)
        result = calculate_workflow(self.project, self.graph, scenario_id=HOT)
        csv_text = generate_workflow_csv(result).decode("utf-8-sig")
        with ZipFile(BytesIO(generate_workflow_docx(result))) as archive:
            document = archive.read("word/document.xml").decode()
        for data in (json.dumps(plan, ensure_ascii=False), json.dumps(result, ensure_ascii=False),
                     generate_workflow_html(result).decode(), generate_workflow_json(result).decode(),
                     csv_text, document):
            for token in tokens:
                self.assertNotIn(token, data)
        return result["cases"][0]["node_traces"]

    def test_private_metadata_never_reaches_results_or_documents(self) -> None:
        """Inspect raw snapshots and every rendered format, including nested provenance."""
        secret = "never-export-this"
        inputs = [r"D:\sensitive\private.txt", r"\\storage\confidential\private.txt",
                  "file:///Users/name/private.txt", "/home/name/private.txt", "/tmp/private.txt"]
        self.project["provenance"] = {"source_id": secret, "visibility": "local", "content_hash": "a"*64}
        self.graph["metadata"] = {"notes": ["input " + value for value in inputs],
                                  "nested": [{"visibility": "local", "title": secret}]}
        self.graph["nodes"].append({"type": "custom.heat_source", "id": "source",
                                    "config": {"label": "file:///tmp/private.txt"}})
        self.graph["nodes"].append({"type": "custom.heat_source", "id": "local_src", "visibility": "local",
                                    "config": {"label": "机密C:\\secret\\a.json " + secret, "cockpit_w": 10, "cabin_w": 20}})
        self.graph["nodes"].append({
            "type": "custom.formula", "id": "plain_local", "visibility": "local",
            "disabled_reason": "PLAIN_SECRET_REASON",
            "config": {"label": "PLAIN_LOCAL_LABEL", "expression": "PLAIN_SECRET_VAR / 2",
                       "variables": [{"name": "PLAIN_SECRET_VAR", "value": 123.45678}]},
        })
        self.graph["nodes"].append({
            "type": "custom.formula", "id": "cfg_internal", "enabled": False,
            "disabled_reason": "CFG_SECRET_REASON",
            "config": {"visibility": "internal", "label": "CFG_INTERNAL_LABEL", "expression": "CFG_SECRET_VAR * 2",
                       "variables": [{"name": "CFG_SECRET_VAR", "value": 98.76543}]},
        })
        self.graph["nodes"].append({
            "type": "custom.formula", "id": "priv_id",
            "config": {"visibility": "internal", "apply_to_total": False, "unit": "PRIVATE_UNIT",
                       "label": "PRIV_ID_LABEL", "expression": "PRIV_ID_VAR",
                       "variables": [{"name": "PRIV_ID_VAR", "value": 123.45678}]},
        })
        self.graph["nodes"].append({
            "type": "custom.formula", "id": "priv_w", "visibility": "local",
            "config": {"apply_to_total": False, "expression": "PRIV_W_VAR",
                       "variables": [{"name": "PRIV_W_VAR", "value": 765.4321}]},
        })
        self.graph["nodes"].append({
            "type": "custom.formula", "id": "pub_consumer",
            "config": {"apply_to_total": False, "expression": "0 * priv_w__value"},
        })
        self.graph["edges"].append({"id": "e_priv_pub", "from": "priv_w.value", "to": "pub_consumer.input"})
        self.graph["nodes"].append({
            "type": "loads.equipment", "id": "priv_eq", "visibility": "local",
            "config": {"power_w": 543.21987},
        })
        self.assert_private((secret, "private.txt", "file://", "sensitive", "confidential", "a.json",
                             "PLAIN_LOCAL_LABEL", "PLAIN_SECRET_VAR", "PLAIN_SECRET_REASON", "123.45678", "123.457",
                             "CFG_INTERNAL_LABEL", "CFG_SECRET_VAR", "CFG_SECRET_REASON", "98.76543",
                             "PRIVATE_UNIT", "PRIV_ID_LABEL", "PRIV_ID_VAR", "PRIV_W_VAR", "765.4321",
                             "765.432", "543.21987", "543.22"))

    def test_private_variable_errors(self) -> None:
        """Invalid private expressions must not leak names in diagnostics."""
        self.graph["nodes"].append({"id": "private", "type": "custom.formula", "visibility": "local",
                                    "config": {"expression": "PRIV_ID_VAR", "variables": []}})
        with self.assertRaises(NodeInputError) as ctx:
            workflow_plan(self.project, self.graph, scenario_id=HOT, single_case_only=True)
        self.assertNotIn("PRIV_ID_VAR", str(ctx.exception))

    def test_only_applied_zones_cross_the_privacy_boundary(self) -> None:
        """Hide the uncollected share through equipment, formulas and all downstream observers."""
        self.graph["nodes"].append({
            "type": "loads.equipment", "id": "priv_eq_partial", "visibility": "local",
            "config": {"cockpit_w": 10.0, "cabin_w": 432.19876},
        })
        self.graph["edges"].append({"id": "e_peq_p", "from": "priv_eq_partial.cockpit_w", "to": "n20.heat_terms"})
        self.graph["nodes"].append({
            "type": "custom.heat_source", "id": "priv_hs_partial", "visibility": "local",
            "config": {"cockpit_w": 10.0, "cabin_w": 321.98765},
        })
        self.graph["edges"].append({"id": "e_phs_p", "from": "priv_hs_partial.cockpit_w", "to": "n20.heat_terms"})
        self.graph["nodes"].extend([
            {
                "type": "custom.formula", "id": "relay_partial",
                "config": {"apply_to_total": False, "target_zone": "inherit",
                           "expression": "priv_hs_partial__value"},
            },
            {
                "type": "loads.equipment", "id": "hidden_device", "visibility": "local",
                "config": {"cockpit_w": 10.0, "cabin_w": 234.56789},
            },
            {
                "type": "custom.formula", "id": "device_relay",
                "config": {"apply_to_total": False, "target_zone": "inherit",
                           "expression": "hidden_device__equipment_heat"},
            },
            {
                "type": "custom.formula", "id": "obs_partial",
                "config": {"apply_to_total": False,
                           "expression": "0 * priv_eq_partial__equipment_heat + 0 * relay_partial__value + 0 * priv_hs_partial__total_w + 0 * device_relay__value"},
            },
        ])
        self.graph["edges"].extend([
            {"id": "e_peq_obs", "from": "priv_eq_partial.equipment_heat", "to": "obs_partial.input"},
            {"id": "e_phs_rel", "from": "priv_hs_partial.value", "to": "relay_partial.input"},
            {"id": "e_rel_obs", "from": "relay_partial.value", "to": "obs_partial.input"},
            {"id": "e_phs_obs_t", "from": "priv_hs_partial.total_w", "to": "obs_partial.input"},
            {"id": "device_rel", "from": "hidden_device.equipment_heat", "to": "device_relay.input"},
            {"id": "device_ck", "from": "device_relay.cockpit_w", "to": "n20.heat_terms"},
            {"id": "device_obs", "from": "device_relay.value", "to": "obs_partial.input"},
        ])
        traces = self.assert_private(("432.19876", "432.199", "442.198", "442.199", "442.2",
                                      "321.98765", "321.988", "331.987", "331.988", "331.99",
                                      "234.567", "234.568", "244.567", "244.568"))
        self.assertEqual([None, None, None], [out["value"] for out in traces["relay_partial"]["outputs"]])
        self.assertEqual([10.0, 10.0, None], [out["value"] for out in traces["device_relay"]["outputs"]])
        for sub in traces["obs_partial"]["substitutions"]:
            self.assertIsNone(sub["value"], sub["name"])
