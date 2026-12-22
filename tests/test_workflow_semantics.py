"""Conservation, snapshot ordering, zone inheritance and editor round-trips."""

import json
import subprocess
import unittest
from copy import deepcopy

from temperature_load.custom_nodes import NodeInputError, output_name
from temperature_load.handoff import SEGMENTS, calculate_handoff_case, handoff_scenarios
from temperature_load.project_io import InputError
from temperature_load.workflow import PortSpec, WorkflowExecutor, builtin_node_registry, validate_workflow
from temperature_load.workflow_application import calculate_workflow, workflow_plan, workflow_trace
from temperature_load.workflow_circuit import case_artifacts, circuit
from temperature_load.workflow_io import validate_v2_project, workflow_catalog
from temperature_load.workflow_report import generate_workflow_csv, generate_workflow_html, generate_workflow_json

HOT = "air-ISAplus35-0"


class FlowTests(unittest.TestCase):
    """Check real handoff cases rather than mocked graph data."""

    def setUp(self) -> None:
        """Load a fresh editable project and the catalog's instance graph."""
        preset = workflow_catalog()["presets"][0]
        self.catalog = workflow_catalog()["node_catalog"]
        self.project = preset["default_project"]
        self.graph = preset["workflow"]

    def point(self, graph: dict | None = None) -> dict:
        """Return the hottest airborne point."""
        return calculate_workflow(self.project, graph or self.graph, scenario_id=HOT)["cases"][0]

    def insert(self, edge_id: str, key: str, kind: str, **config: float) -> None:
        """Split an existing typed link while keeping its original destination."""
        edge = next(e for e in self.graph["edges"] if e["id"] == edge_id)
        self.graph["nodes"].append({"id": key, "type": kind, "config": config})
        self.graph["edges"].append({"id": key + "_in", "from": edge["from"], "to": key + ".input"})
        edge["from"] = key + (".value" if kind.startswith("custom.") else ".output")

    def compile_graph(self) -> dict:
        """Validate the current graph with the production branch context."""
        return validate_workflow(self.graph, builtin_node_registry(), project=self.project)

    def test_global_margin_cannot_replace_physical_collection(self) -> None:
        """A snapshot reader cannot silently disconnect a physical term from total balance."""
        for edge in ("e19_20", "e13_20", "e15s_20", "e22_20"):
            with self.subTest(edge=edge):
                self.graph = deepcopy(self.project["workflow"])
                self.insert(edge, "m", "custom.scale_factor", factor=1.1)
                report = self.compile_graph()
                self.assertFalse(report["valid"])
                self.assertEqual("m", report["node_id"])
                self.assertIn("transform.heat_scale", str(report["errors"]))
                self.graph["edges"].append({"from": self.graph["edges"][-1]["from"], "to": "n20.heat_terms"})
                self.assertTrue(self.compile_graph()["valid"])

    def test_local_global_and_disabled_bias(self) -> None:
        """Only a common chain may change skin temperatures outside the net skin branch."""
        self.insert("e17_07", "bias", "transform.temperature_bias", offset_k=5)
        report = self.compile_graph()
        self.assertTrue(report["valid"], report["errors"])
        plan = report["transform_plan"]
        self.assertEqual((0, {"skin_band": 5}), (plan["global_skin_offset_k"], plan["branch_skin_offsets"]))
        result = WorkflowExecutor(builtin_node_registry()).execute(
            self.graph, prepared=report, initial_inputs={"n17.skin_temperature": 23, "total_w": 10000})
        self.assertEqual(28, result["artifacts"]["bias.output"])
        self.graph["nodes"][-1]["enabled"] = False
        disabled = self.compile_graph()
        self.assertEqual(0, disabled["transform_plan"]["branch_skin_offsets"]["skin_band"])
        self.assertFalse(any("bias" in warning for warning in disabled["warnings"]))
        result = WorkflowExecutor(builtin_node_registry()).execute(
            self.graph, prepared=disabled, initial_inputs={"n17.skin_temperature": 23})
        self.assertEqual(23, result["artifacts"]["bias.output"])
        self.assertEqual("bypassed", result["nodes"]["bias"]["status"])
        self.graph["nodes"][-1]["on_disabled"] = "error"
        self.assertFalse(self.compile_graph()["valid"])
        self.graph["nodes"][-1]["on_disabled"] = "skip_branch"
        self.graph["nodes"][-1]["enabled"] = True
        for edge in self.graph["edges"]:
            if edge["from"] == "n17.skin_temperature" and edge["id"] != "bias_in":
                edge["from"] = "bias.output"
        self.insert("bias_in", "first", "transform.temperature_bias", offset_k=-2)
        self.graph["edges"].reverse()
        report = self.compile_graph()
        self.assertTrue(report["valid"], report["errors"])
        plan = report["transform_plan"]
        self.assertEqual((3, {}), (plan["global_skin_offset_k"], plan["branch_skin_offsets"]))
        self.assertEqual(5, len(plan["transform_traces"]["first"]["targets"]))
        nodes = {n["id"]: n for n in self.graph["nodes"]}
        states = {key: {"status": "active"} for key in nodes}
        options = circuit(nodes, report, states, self.project["aircraft"])
        options.update(segments=SEGMENTS, skin_offset_k=plan["global_skin_offset_k"])
        scenario = next(item for item in handoff_scenarios() if item.id == HOT)
        case = calculate_handoff_case(scenario, controls=options)
        initial = case_artifacts(nodes, case, options, states)
        result = WorkflowExecutor(builtin_node_registry()).execute(self.graph, prepared=report, initial_inputs=initial)
        self.assertAlmostEqual(case["t_skin_c"] - 3, initial["n17.skin_temperature"])
        self.assertAlmostEqual(case["t_skin_c"], result["artifacts"]["bias.output"])

    def test_transform_cycles_and_missing_endpoints(self) -> None:
        """A floating transform, an unbound input and a closed loop are all invalid."""
        self.graph["nodes"].extend([{"id": key, "type": "transform.heat_scale"} for key in ("a", "b")])
        self.graph["edges"].append({"from": "a.output", "to": "b.input"})
        self.assertFalse(self.compile_graph()["valid"])
        self.graph["edges"].append({"from": "b.output", "to": "n20.heat_terms"})
        self.assertFalse(self.compile_graph()["valid"])
        self.graph["edges"].append({"from": "b.output", "to": "a.input"})
        self.assertIn("cycle", str(self.compile_graph()["errors"]))

    def test_independent_zone_scaling(self) -> None:
        """Scaling one zone preserves its sibling, both for equipment and custom sources."""
        for key, kind in (("device", "loads.equipment"), ("source", "custom.heat_source")):
            self.graph["nodes"].append({"id": key, "type": kind, "config": {"cockpit_w": 20, "cabin_w": -20}})
            for zone in ("cockpit_w", "cabin_w"):
                self.graph["edges"].append({"id": key + zone, "from": f"{key}.{zone}", "to": "n20.heat_terms"})
            self.insert(key + "cockpit_w", key + "_gain", "transform.heat_scale", factor=2)
        report = self.compile_graph()
        self.assertTrue(report["valid"], report["errors"])
        nodes = {n["id"]: n for n in self.graph["nodes"]}
        options = circuit(nodes, report, {k: {"status": "active"} for k in nodes}, self.project["aircraft"])
        self.assertEqual(20, options["devices"]["device"]["cockpit_w"])
        self.assertEqual({"cockpit_w": 40, "cabin_w": -20, "equipment_heat": 20},
                         options["connected_devices"]["device"])
        result = WorkflowExecutor(builtin_node_registry()).execute(self.graph, prepared=report)
        self.assertEqual({"cockpit_w": 40, "cabin_w": -20, "total_w": 20}, result["extensions"]["source"]["applied"])

    def test_forbidden_transform_paths(self) -> None:
        """Reject partial global fanout, incorrect origins and non-terminal heat paths."""
        for edge, kind, root, target in (
            ("e17_07", "temperature_bias", "n16.ambient_temperature", None),
            ("e17_21s", "temperature_bias", None, None),
            ("e17_06", "temperature_bias", None, None),
            ("e17_07", "temperature_bias", None, "n12.ambient_temperature"),
            ("e17_07", "temperature_bias", None, "n19.cabin_temperature"),
            ("e07_13", "heat_scale", None, None),
            ("e13_21", "heat_scale", None, None),
            ("e19_20", "heat_scale", "n07.band_heat", None),
        ):
            with self.subTest(edge=edge, source=root, target=target):
                self.graph = deepcopy(self.project["workflow"])
                self.insert(edge, "t", "transform." + kind)
                if root:
                    self.graph["edges"][-1]["from"] = root
                if target:
                    self.graph["edges"].append({"from": "t.output", "to": target})
                self.assertFalse(self.compile_graph()["valid"])

    def test_compiled_collectors_preserve_root_identity(self) -> None:
        """Compile multiplicative scales by physical term and instance, retaining zone selection."""
        self.insert("e19_20", "gain", "transform.heat_scale", factor=2)
        self.insert("e19_20", "gain2", "transform.heat_scale", factor=0.55)
        self.insert("e22_20", "eq", "transform.heat_scale", factor=0.5)
        self.graph["nodes"].append({"id": "s", "type": "custom.heat_source"})
        self.graph["edges"].append({"id": "extra", "from": "s.cockpit_w", "to": "n20.heat_terms"})
        self.insert("extra", "extra_gain", "transform.heat_scale", factor=3)
        report = self.compile_graph()
        self.assertTrue(report["valid"], report["errors"])
        nodes = {n["id"]: n for n in self.graph["nodes"]}
        controls = circuit(nodes, report, {key: {"status": "active"} for key in nodes}, self.project["aircraft"])
        plan = report["transform_plan"]
        self.assertEqual(plan, controls["transform_plan"])
        self.assertEqual({"personnel": 1.1, "structural": 1, "solar": 1}, plan["total_term_scales"])
        self.assertEqual(set(plan["total_term_scales"]), controls["total_terms"])
        self.assertEqual({"n22": 0.5}, plan["equipment_scales"])
        self.assertIn("n22", controls["connected_devices"])
        self.assertEqual({"s": 3}, plan["custom_scales"])
        self.assertEqual(["cockpit_w"], report["custom_targets"]["s"])
        self.assertEqual("n19", plan["transform_traces"]["gain2"]["root_node_id"])
        self.graph["edges"].append({"from": "n19.personnel_heat", "to": "n20.heat_terms"})
        self.assertFalse(self.compile_graph()["valid"])

    def test_collector_edges_and_disabled_terminal(self) -> None:
        """Determine every collector contribution by its own source port."""
        base = self.point()
        for edge, name in (("e19_20", "personnel"), ("e15s_20", "solar"), ("e15g_13", "glazing"),
                           ("e12_13", "floor"), ("e18_13", "endwall"), ("e06_13", "frame_stringer"),
                           ("e07_13", "skin_band"), ("e13_20", "structural")):
            with self.subTest(edge=edge):
                draft = deepcopy(self.graph)
                draft["edges"] = [e for e in draft["edges"] if e["id"] != edge]
                row = self.point(draft)
                delta = {"solar": base["solar_w"], "structural": base["structural_w"],
                         "personnel": 1729.6, **base["branches_w"]}[name]
                self.assertAlmostEqual(base["total_w"] - delta, row["total_w"])
                self.assertNotIn(name, {s["id"] for s in row["sankey"]["sources"]})
                if name in base["branches_w"]:
                    self.assertAlmostEqual(base["structural_w"] - delta, row["structural_w"])
                for key in ("total_w", "cockpit_w", "cabin_w"):
                    self.assertAlmostEqual(row[key], sum(s[key] for s in row["sankey"]["sources"]))
                collector = "n13" if name in base["branches_w"] else "n20"
                self.assertFalse(any(abs(i["value"] - delta) < 1e-9 for i in row["node_traces"][collector]["substitutions"]))
        next(n for n in self.graph["nodes"] if n["id"] == "n20")["enabled"] = False
        self.graph["nodes"].append({"type": "custom.heat_source", "id": "supply"})
        row = self.point()
        self.assertEqual((0, 0, 0), (row["total_w"], row["cockpit_w"], row["cabin_w"]))
        self.assertEqual("disabled", row["node_traces"]["n20"]["status"])
        self.assertFalse(row["sankey"]["sources"])

    def test_port_selection_and_cascade(self) -> None:
        """A cabin port is distinct from a total and a disabled source is unavailable."""
        base = self.point()
        self.graph["nodes"] += [{"type": "custom.heat_source", "id": "heat_1", "config": {"apply_to_total": False}},
                                {"type": "custom.formula", "id": "gain", "config": {"expression": "heat_1"}}]
        self.graph["edges"].append({"from": "heat_1.cockpit_w", "to": "gain.input"})
        for port, expected in (("cockpit_w", 250), ("cabin_w", 150), ("value", 400), ("total_w", 400)):
            with self.subTest(port=port):
                self.graph["edges"][-1]["from"] = "heat_1." + port
                self.graph["nodes"][-1]["config"]["expression"] = f"(heat_1 + heat_1__{port}) / 2"
                result = self.point()
                self.assertAlmostEqual(base["total_w"] + expected, result["total_w"])
                self.assertEqual(expected, result["node_traces"]["gain"]["outputs"][0]["value"])
        self.graph["nodes"][-2]["enabled"] = False
        self.graph["nodes"][-1]["config"]["expression"] = "heat_1 + 100"
        row = self.point()
        self.assertEqual(base["total_w"], row["total_w"])
        self.assertEqual("skipped", row["node_traces"]["gain"]["status"])
        self.assertIn("heat_1", row["node_traces"]["gain"]["status_summary"])

    def test_equipment_instances_and_singletons(self) -> None:
        """Multiple independent equipment loads preserve unique traces and signed cabin flows."""
        for entry in self.catalog:
            self.assertEqual(entry["type"] != "loads.equipment" and entry["role"] == "builtin", entry["singleton"])
        base = self.point()
        for key, config in (("eq_a", {"power_w": 500}), ("eq_b", {"cockpit_w": 60, "cabin_w": 40})):
            self.graph["nodes"].append({"id": key, "type": "loads.equipment", "config": config})
            self.graph["edges"].append({"from": key + ".equipment_heat", "to": "n20.heat_terms"})
        result = calculate_workflow(self.project, self.graph, scenario_id=HOT)
        row = result["cases"][0]
        self.assertAlmostEqual(base["total_w"] + 600, row["total_w"])
        self.assertAlmostEqual(base["cockpit_w"] + 60, row["cockpit_w"])
        self.assertAlmostEqual(base["cabin_w"] + 540, row["cabin_w"])
        self.assertEqual({n["id"] for n in self.graph["nodes"]}, set(row["node_traces"]))
        self.assertEqual(500, row["node_traces"]["eq_a"]["outputs"][0]["value"])
        self.assertEqual("n19", workflow_trace(result, "loads.personnel", HOT)["cases"][0]["trace"]["node_id"])
        with self.assertRaises(InputError):
            workflow_trace(result, "loads.equipment", HOT)
        self.assertAlmostEqual(row["total_w"], sum(s["total_w"] for s in row["sankey"]["sources"]))
        self.graph["edges"].pop()
        self.assertAlmostEqual(self.point()["total_w"], base["total_w"] + 500)

    def test_additive_snapshots_and_stable_margin_order(self) -> None:
        """No sibling calculation sees another sibling's intermediate total."""
        base = self.point()
        self.graph["nodes"].extend([{"id": "a_margin", "type": "custom.scale_factor"},
                                    {"id": "b_source", "type": "custom.heat_source"},
                                    {"id": "c_formula", "type": "custom.formula", "config": {"expression": "total_w/10"}}])
        formula = self.graph["nodes"].pop()
        bare = calculate_workflow(self.project, self.graph)
        self.graph["nodes"][-2:] = reversed(self.graph["nodes"][-2:])
        swapped = calculate_workflow(self.project, self.graph)
        self.assertEqual([row["total_w"] for row in bare["cases"]], [row["total_w"] for row in swapped["cases"]])
        self.assertAlmostEqual((base["total_w"] + 400) * 1.1, self.point()["total_w"])
        self.graph["nodes"].append(formula)
        first = calculate_workflow(self.project, self.graph)
        self.graph["nodes"].reverse()
        self.graph["edges"].reverse()
        second = calculate_workflow(self.project, self.graph)
        self.assertEqual(82, len(first["cases"]))
        for a, b in zip(first["cases"], second["cases"], strict=True):
            for field in ("cockpit_w", "cabin_w", "total_w"):
                self.assertEqual(a[field], b[field])
        self.assertAlmostEqual((base["total_w"] * 1.1 + 400) * 1.1, self.point()["total_w"])

    def test_partition_ab_and_solver_cap(self) -> None:
        """Verify the rear partition physically disappears and failed iterations are reported."""
        comparison = {"interface_id": "partition.transfer", "strategy_a": "endwall_b1_26frame_pressurized",
                      "strategy_b": "endwall_b1_4frame"}
        both = calculate_workflow(self.project, self.graph, compare_strategies=comparison)
        self.assertNotEqual(0, both["ab_comparison"]["delta_total_w"])
        self.graph["strategies"]["partition.transfer"] = comparison["strategy_b"]
        front = calculate_workflow(self.project, self.graph)
        for a, b in zip(both["cases"], front["cases"], strict=True):
            self.assertNotEqual(a["branches_w"]["endwall"], b["branches_w"]["endwall"], a["scenario_id"])
            self.assertEqual(a["cockpit_w"], b["cockpit_w"])
            self.assertAlmostEqual(a["total_w"]-b["total_w"], a["branches_w"]["endwall"]-b["branches_w"]["endwall"])
            self.assertEqual(comparison["strategy_b"], b["node_traces"]["n18"]["strategy_id"])
        self.graph["solver"].update(max_iterations=1, gap_delta_r_tolerance=1e-20)
        case = self.point()
        trace = case["node_traces"]["n07"]
        self.assertEqual(1, len(trace["iterations"]))
        self.assertFalse(trace["converged"])
        self.assertEqual("warning", trace["status"])
        self.assertEqual("warning", case["status"])
        html = generate_workflow_html({"cases": [case]}).decode()
        first = trace["iterations"][0]
        self.assertIn(f'<td>{first["h_air"]:.4f}</td><td>{first["h_rad"]:.4f}</td><td>{first["delta_r"]:.2e}</td>', html)
        self.assertIn("endwall_b1_4frame", html)
        self.assertFalse(any(item["name"] == "Φ_B26" for item in case["node_traces"]["n18"]["outputs"]))
        self.assertEqual(first["delta_r"], json.loads(generate_workflow_json(case))["node_traces"]["n07"]["iterations"][0]["delta_r"])

    def test_explicit_default_and_multi_port_formula(self) -> None:
        """Different selected ports from a common producer remain independent scalar bindings."""
        self.graph["nodes"] += [
            {"type": "custom.heat_source", "id": "heat", "config": {"apply_to_total": False}},
            {"type": "custom.formula", "id": "difference",
             "config": {"expression": "heat__cockpit_w - heat__cabin_w"}},
        ]
        for port in ("cockpit_w", "cabin_w"):
            self.graph["edges"].append({"from": "heat." + port, "to": "difference.input"})
        self.assertEqual(100, self.point()["node_traces"]["difference"]["outputs"][0]["value"])
        self.graph["nodes"][-2]["enabled"] = False
        self.graph["nodes"][-1]["on_disabled"] = "use_default"
        self.graph["nodes"][-1]["config"]["default_outputs"] = {"value": 23}
        row = self.point()
        self.assertEqual(23, row["custom_w"])
        self.assertEqual("defaulted", row["node_traces"]["difference"]["status"])

    def test_inline_passthrough_keeps_producer_trace_consistent(self) -> None:
        """Inserting a pass-through formula on e19_20 preserves producer trace without double-counting."""
        base = self.point()
        self.graph["edges"] = [e for e in self.graph["edges"] if e["id"] != "e19_20"]
        self.graph["nodes"].append({
            "id": "pass_p", "type": "custom.formula",
            "config": {"label": "人员透传", "expression": "n19__personnel_heat",
                       "target_zone": "inherit", "apply_to_total": True},
        })
        self.graph["edges"].extend([
            {"id": "e19_pass", "from": "n19.personnel_heat", "to": "pass_p.input"},
            {"id": "epass_20", "from": "pass_p.value", "to": "n20.heat_terms"},
        ])
        result = calculate_workflow(self.project, self.graph, scenario_id=HOT)
        row = result["cases"][0]
        self.assertAlmostEqual(base["total_w"], row["total_w"])
        self.assertAlmostEqual(base["cockpit_w"], row["cockpit_w"])
        self.assertAlmostEqual(base["cabin_w"], row["cabin_w"])
        self.assertAlmostEqual(1729.6, row["node_traces"]["n19"]["outputs"][0]["value"])
        self.assertAlmostEqual(1729.6, row["node_traces"]["pass_p"]["outputs"][0]["value"])
        self.assertAlmostEqual(1729.6, row["node_traces"]["pass_p"]["substitutions"][0]["value"])
        self.assertNotIn("personnel", {s["id"] for s in row["sankey"]["sources"]})
        self.assertIn("pass_p", {s["id"] for s in row["sankey"]["sources"]})
        html = generate_workflow_html(result).decode()
        self.assertIn("1729.6 W", html)
        # Disabling n19 must still zero n19 producer trace and skip pass_p.
        next(n for n in self.graph["nodes"] if n["id"] == "n19")["enabled"] = False
        disabled = self.point()
        self.assertEqual(0.0, disabled["node_traces"]["n19"]["outputs"][0]["value"])
        self.assertEqual("skipped", disabled["node_traces"]["pass_p"]["status"])

        # Consecutive pass-through n19 -> pass_p -> pass_p2 -> n20 must never double-count.
        chain = deepcopy(self.graph)
        next(n for n in chain["nodes"] if n["id"] == "n19")["enabled"] = True
        chain["edges"] = [e for e in chain["edges"] if e["id"] != "epass_20"]
        chain["nodes"].append({
            "id": "pass_p2", "type": "custom.formula",
            "config": {"label": "人员二段透传", "expression": "pass_p__value"},
        })
        chain["edges"].extend([
            {"id": "epass_12", "from": "pass_p.value", "to": "pass_p2.input"},
            {"id": "epass2_20", "from": "pass_p2.value", "to": "n20.heat_terms"},
        ])
        chained = self.point(chain)
        self.assertAlmostEqual(base["total_w"], chained["total_w"])
        self.assertNotIn("pass_p", {s["id"] for s in chained["sankey"]["sources"]})
        self.assertIn("pass_p2", {s["id"] for s in chained["sankey"]["sources"]})

    def test_total_balance_and_post_margin_snapshots(self) -> None:
        """Post-balance meters read the pre-margin ledger exactly once."""
        base = self.point()
        self.graph["nodes"].extend([
            {"id": "extra_src", "type": "custom.heat_source"},
            {"id": "meter", "type": "custom.formula",
             "config": {"expression": "n20__total_heat", "apply_to_total": False}},
        ])
        self.graph["edges"].append({"id": "e20_meter", "from": "n20.total_heat", "to": "meter.input"})
        result = calculate_workflow(self.project, self.graph, scenario_id=HOT)
        row = result["cases"][0]
        expected = base["total_w"] + 400.0
        self.assertAlmostEqual(expected, row["total_w"])
        self.assertAlmostEqual(expected, row["node_traces"]["n20"]["outputs"][0]["value"])
        self.assertAlmostEqual(expected, row["graph_overlay"]["edges"]["e20_meter"]["heat_w"])
        self.assertAlmostEqual(expected, row["node_traces"]["meter"]["outputs"][0]["value"])
        # Adding a post-balance scale factor keeps n20 trace, edge overlay, and meter aligned at pre-margin total.
        with_post = deepcopy(self.graph)
        with_post["nodes"].append({"id": "post", "type": "custom.scale_factor"})
        with_post["edges"].append({"id": "e20_post", "from": "n20.total_heat", "to": "post.input"})
        post_row = self.point(with_post)
        self.assertAlmostEqual(expected * 1.1, post_row["total_w"])
        self.assertAlmostEqual(expected, post_row["node_traces"]["n20"]["outputs"][0]["value"])
        self.assertAlmostEqual(expected, post_row["graph_overlay"]["edges"]["e20_meter"]["heat_w"])
        self.assertAlmostEqual(expected, post_row["node_traces"]["meter"]["outputs"][0]["value"])
        self.assertAlmostEqual(expected, post_row["node_traces"]["meter"]["substitutions"][0]["value"])
        for key in ("total_w", "cockpit_w", "cabin_w"):
            self.assertAlmostEqual(post_row[key], sum(s[key] for s in post_row["sankey"]["sources"]))
        self.assertFalse(any(sub["name"] == "post" for sub in post_row["node_traces"]["n20"]["substitutions"]))
        # Explicit pre-balance margin wired to n20.heat_terms coexists with post-balance read-only meter.
        pre_m = deepcopy(self.graph)
        pre_m["nodes"] = [n for n in pre_m["nodes"] if n["id"] != "extra_src"]
        pre_m["nodes"].append({"id": "pre_margin", "type": "custom.scale_factor"})
        pre_m["edges"].append({"id": "epre_20", "from": "pre_margin.value", "to": "n20.heat_terms"})
        pre_row = self.point(pre_m)
        self.assertAlmostEqual(base["total_w"] * 1.1, pre_row["total_w"])
        self.assertAlmostEqual(base["total_w"] * 1.1, pre_row["node_traces"]["meter"]["outputs"][0]["value"])
        # Relay inserted between n20.total_heat and post scale_factor must not double-count n20.
        relayed_post = deepcopy(with_post)
        relayed_post["edges"] = [e for e in relayed_post["edges"] if e["id"] != "e20_post"]
        relayed_post["nodes"].append({"id": "relay_m", "type": "custom.formula",
                                      "config": {"expression": "n20__total_heat"}})
        relayed_post["edges"].extend([
            {"id": "e20_rm", "from": "n20.total_heat", "to": "relay_m.input"},
            {"id": "erm_post", "from": "relay_m.value", "to": "post.input"},
        ])
        self.assertAlmostEqual(expected * 1.1, self.point(relayed_post)["total_w"])

    def test_post_balance_delta_survives_read_only_consumers(self) -> None:
        """Meters do not suppress a delta or turn a zone output into the full balance."""
        base = self.point()
        for meter_enabled in (True, False):
            adj_g = deepcopy(self.graph)
            adj_g["nodes"].extend([
                {"id": "adj", "type": "custom.formula",
                 "config": {"expression": "0.1 * n20__total_heat", "apply_to_total": True}},
                {"id": "obs", "type": "custom.formula", "enabled": meter_enabled,
                 "config": {"expression": "adj__value", "apply_to_total": False}},
            ])
            adj_g["edges"].extend([
                {"id": "e20_adj", "from": "n20.total_heat", "to": "adj.input"},
                {"id": "eadj_obs", "from": "adj.value", "to": "obs.input"},
            ])
            self.assertAlmostEqual(base["total_w"] * 1.1, self.point(adj_g)["total_w"])
        # Zone port a.cockpit_w is NOT a full total_heat pass-through; attaching a meter keeps b's contribution.
        split_base = deepcopy(self.graph)
        split_base["nodes"].extend([
            {"id": "a_sp", "type": "custom.formula",
             "config": {"expression": "n20__total_heat", "target_zone": "split", "apply_to_total": False}},
            {"id": "b_ck", "type": "custom.formula", "config": {"expression": "a_sp__cockpit_w"}},
        ])
        split_base["edges"].extend([
            {"id": "e20_asp", "from": "n20.total_heat", "to": "a_sp.input"},
            {"id": "easp_bck", "from": "a_sp.cockpit_w", "to": "b_ck.input"},
        ])
        split_ref = self.point(split_base)["total_w"]
        for meter_enabled in (True, False):
            split_m = deepcopy(split_base)
            split_m["nodes"].append({"id": "m_obs", "type": "custom.formula", "enabled": meter_enabled,
                                     "config": {"expression": "b_ck__value", "apply_to_total": False}})
            split_m["edges"].append({"id": "ebck_m", "from": "b_ck.value", "to": "m_obs.input"})
            self.assertAlmostEqual(split_ref, self.point(split_m)["total_w"])

    def test_physical_identity_preserves_parallel_snapshots(self) -> None:
        """A physical pass-through preserves both producer outputs and parallel snapshots."""
        for expr, cut, src in (("0.1*personnel_w", "e19_20", "n19.personnel_heat"),
                               ("0.1*total_w", "e19_20", "n19.personnel_heat"),
                               ("0.1*solar_w", "e15s_20", "n15.solar_heat")):
            g_before = deepcopy(self.graph)
            g_before["nodes"].append({"id": "q_ind", "type": "custom.formula", "config": {"expression": expr}})
            g_after = deepcopy(g_before)
            g_after["edges"] = [e for e in g_after["edges"] if e["id"] != cut]
            g_after["nodes"].append({"id": "p_via", "type": "custom.formula",
                                     "config": {"expression": src.replace(".", "__"), "target_zone": "inherit"}})
            g_after["edges"].extend([
                {"id": "e_src_p", "from": src, "to": "p_via.input"},
                {"id": "e_p_20", "from": "p_via.value", "to": "n20.heat_terms"},
            ])
            self.assertAlmostEqual(self.point(g_before)["total_w"], self.point(g_after)["total_w"], msg=expr)

    def test_opposing_flows_preserve_a_zero_net_split(self) -> None:
        """Opposite signed zones survive a pass-through, even at zero net power."""
        z_base = deepcopy(self.graph)
        z_base["nodes"].append({"id": "hs_zero", "type": "custom.heat_source",
                                "config": {"cockpit_w": 250.0, "cabin_w": -250.0}})
        z_direct = deepcopy(z_base)
        z_direct["edges"].append({"id": "ez_20", "from": "hs_zero.value", "to": "n20.heat_terms"})
        z_via = deepcopy(z_base)
        z_via["nodes"].append({"id": "p_zero", "type": "custom.formula",
                               "config": {"expression": "hs_zero__value", "target_zone": "inherit"}})
        z_via["edges"].extend([
            {"id": "ez_p", "from": "hs_zero.value", "to": "p_zero.input"},
            {"id": "epz_20", "from": "p_zero.value", "to": "n20.heat_terms"},
        ])
        rd, rv = self.point(z_direct), self.point(z_via)
        for field_name in ("total_w", "cockpit_w", "cabin_w"):
            self.assertAlmostEqual(rd[field_name], rv[field_name])

    def test_inheritance_uses_referenced_sources_only(self) -> None:
        """Unused physical and custom sources cannot change a relay's shares."""
        base = self.point()
        unused_g = deepcopy(self.graph)
        unused_g["edges"] = [e for e in unused_g["edges"] if e["id"] != "e19_20"]
        unused_g["nodes"].append({"id": "r_p", "type": "custom.formula",
                                  "config": {"expression": "n19__personnel_heat", "target_zone": "inherit"}})
        unused_g["edges"].extend([
            {"id": "e19_rp", "from": "n19.personnel_heat", "to": "r_p.input"},
            {"id": "erp_20", "from": "r_p.value", "to": "n20.heat_terms"},
            {"id": "e15_rp_unused", "from": "n15.solar_heat", "to": "r_p.input"},
        ])
        ru = self.point(unused_g)
        self.assertAlmostEqual(base["cockpit_w"], ru["cockpit_w"])
        self.assertAlmostEqual(base["cabin_w"], ru["cabin_w"])
        # Unreferenced custom heat source wired to a pass-through formula must keep its 400 W contribution.
        unused_hs = deepcopy(unused_g)
        unused_hs["edges"] = [e for e in unused_hs["edges"] if e["id"] != "e15_rp_unused"]
        unused_hs["nodes"].append({"id": "hs_un", "type": "custom.heat_source",
                                   "config": {"cockpit_w": 100.0, "cabin_w": 300.0, "apply_to_total": True}})
        unused_hs["edges"].append({"id": "ehs_rp_unused", "from": "hs_un.value", "to": "r_p.input"})
        ruh = self.point(unused_hs)
        self.assertAlmostEqual(base["total_w"] + 400.0, ruh["total_w"])
        self.assertAlmostEqual(base["cockpit_w"] + 100.0, ruh["cockpit_w"])
        self.assertAlmostEqual(base["cabin_w"] + 300.0, ruh["cabin_w"])

    def test_unconsumed_edges_preserve_levels(self) -> None:
        """Fixed loads, defaulted formulas and unbound snapshot variables create no dependencies."""
        for kind in ("fixed_hs", "disabled_def", "snapshot_fee"):
            g0 = deepcopy(self.graph)
            g0["nodes"].append({"id": "s_ind", "type": "custom.heat_source",
                                "config": {"cockpit_w": 100.0, "cabin_w": 300.0, "apply_to_total": True}})
            if kind == "fixed_hs":
                g0["nodes"].extend([
                    {"id": "t_fix", "type": "custom.heat_source",
                     "config": {"cockpit_w": 2.0, "cabin_w": 3.0, "apply_to_total": False}},
                    {"id": "r_fix", "type": "custom.formula",
                     "config": {"expression": "t_fix__value", "target_zone": "inherit"}},
                ])
                g0["edges"].extend([
                    {"id": "et_r", "from": "t_fix.value", "to": "r_fix.input"},
                    {"id": "er_20", "from": "r_fix.value", "to": "n20.heat_terms"},
                ])
                extra_edge = {"id": "es_t", "from": "s_ind.value", "to": "t_fix.input"}
            elif kind == "disabled_def":
                g0["nodes"].append({
                    "id": "r_dis", "type": "custom.formula", "enabled": False, "on_disabled": "use_default",
                    "config": {"expression": "s_ind__value", "default_outputs": {"value": 5.0}},
                })
                g0["edges"].append({"id": "er_20", "from": "r_dis.value", "to": "n20.heat_terms"})
                extra_edge = {"id": "es_r", "from": "s_ind.value", "to": "r_dis.input"}
            else:
                g0["nodes"].append({"id": "fee_s", "type": "custom.formula", "config": {"expression": "total_w / 10"}})
                extra_edge = {"id": "es_fee", "from": "s_ind.value", "to": "fee_s.input"}
            g1 = deepcopy(g0)
            g1["edges"].append(extra_edge)
            self.assertAlmostEqual(self.point(g0)["total_w"], self.point(g1)["total_w"], msg=kind)

    def test_balance_consumer_default_is_independent_of_meter(self) -> None:
        """A disabled reader contributes its configured constant."""
        for meter_enabled in (True, False):
            def_g = deepcopy(self.graph)
            def_g["nodes"].extend([
                {"id": "f_def", "type": "custom.formula", "enabled": False, "on_disabled": "use_default",
                 "config": {"expression": "n20__total_heat", "default_outputs": {"value": 100.0},
                            "apply_to_total": True, "target_zone": "cockpit"}},
                {"id": "m_def", "type": "custom.formula", "enabled": meter_enabled,
                 "config": {"expression": "f_def__value", "apply_to_total": False}},
            ])
            def_g["edges"].extend([
                {"id": "e20_fdef", "from": "n20.total_heat", "to": "f_def.input"},
                {"id": "efdef_m", "from": "f_def.value", "to": "m_def.input"},
            ])
            self.assertAlmostEqual(100.0, self.point(def_g)["custom_w"])

    def test_pre_balance_margin_stages(self) -> None:
        """Every margin in the chain precedes the total collector."""
        chained_m = deepcopy(self.graph)
        for i in range(6):
            chained_m["nodes"].append({"id": f"m{i}", "type": "custom.scale_factor", "config": {"factor": 1.01}})
            if i > 0:
                chained_m["edges"].append({"from": f"m{i-1}.value", "to": f"m{i}.input"})
        chained_plan = workflow_plan(self.project, chained_m, scenario_id=HOT, single_case_only=True)
        stage_of = {nid: idx for idx, st in enumerate(chained_plan["plan"]["stages"]) for nid in st["node_ids"]}
        for i in range(6):
            self.assertLess(stage_of[f"m{i}"], stage_of["n20"])

    def test_plugin_after_balance(self) -> None:
        """A plugin between the balance and a meter retains topological order."""
        reg = builtin_node_registry()
        p_spec = PortSpec("v", "scalar", "HeatW", "W", sign_convention="into_zone_positive")
        reg.register("review.relay", "Relay", inputs=[p_spec], outputs=[p_spec], executor=lambda i, c, ctx: i)
        for reverse in (False, True):
            for with_src in (False, True):
                nodes = [
                    {"id": "n20", "type": "loads.total_balance"},
                    {"id": "x", "type": "review.relay"},
                    {"id": "m", "type": "custom.formula", "config": {"expression": "x__v", "apply_to_total": False}},
                ]
                if with_src:
                    nodes.append({"id": "s", "type": "custom.heat_source"})
                edges = [{"from": "n20.total_heat", "to": "x.v"}, {"from": "x.v", "to": "m.input"}]
                if reverse:
                    nodes.reverse()
                    edges.reverse()
                plug_graph = {"id": "probe", "version": 1, "nodes": nodes, "edges": edges}
                self.assertTrue(validate_workflow(plug_graph, reg)["valid"])
                plug_exec = WorkflowExecutor(reg).execute(plug_graph, case={"total_w": 100.0, "cockpit_w": 40.0, "cabin_w": 60.0})
                expected_order = ["s", "n20", "x", "m"] if with_src else ["n20", "x", "m"]
                self.assertEqual(expected_order, plug_exec["execution_order"])
                self.assertEqual("passed", plug_exec["nodes"]["m"]["status"])
                self.assertEqual(500.0 if with_src else 100.0, plug_exec["artifacts"]["m.value"])

    def test_disabled_ua_has_no_value(self) -> None:
        """Disabling UA clears both trace and export."""
        disabled_graph = deepcopy(self.graph)
        next(n for n in disabled_graph["nodes"] if n["id"] == "n21")["enabled"] = False
        disabled_graph["edges"] = [e for e in disabled_graph["edges"] if e["id"] != "e13_21"]
        disabled_res = calculate_workflow(self.project, disabled_graph, scenario_id=HOT)
        self.assertIsNone(disabled_res["cases"][0]["ua_total_w_k"])
        self.assertIsNone(disabled_res["cases"][0]["node_traces"]["n21"]["outputs"][0]["value"])
        self.assertNotIn("91.34", generate_workflow_csv(disabled_res).decode("utf-8-sig"))

    def test_non_watt_formula_never_adds_watts_even_if_apply_to_total(self) -> None:
        """Non-watt custom formulas reject apply_to_total=True, declare real plan units, and never add watts."""
        base = self.point()
        self.graph["nodes"].append({
            "id": "area_calc", "type": "custom.formula",
            "config": {"label": "面积指标", "expression": "37", "unit": "m²", "apply_to_total": True},
        })
        with self.assertRaises(NodeInputError):
            self.point()
        self.graph["nodes"][-1]["config"]["apply_to_total"] = False
        plan = workflow_plan(self.project, self.graph, scenario_id=HOT, single_case_only=True)
        area_plan = next(n for n in plan["plan"]["nodes"] if n["id"] == "area_calc")
        self.assertTrue(all(o["unit"] == "m²" and o["semantic_type"] == "AreaM2" for o in area_plan["outputs"]))
        row = self.point()
        self.assertAlmostEqual(base["total_w"], row["total_w"])
        self.assertEqual(37, row["node_traces"]["area_calc"]["outputs"][0]["value"])
        self.assertEqual("m²", row["node_traces"]["area_calc"]["outputs"][0]["unit"])
        self.assertNotIn("area_calc", {s["id"] for s in row["sankey"]["sources"]})

    def test_context_names_are_not_short_port_aliases(self) -> None:
        """Built-in snapshot names take priority over colliding suffix aliases."""
        project = self.project
        s = {"type": "custom.heat_source"}
        f = {"id": "f", "type": "custom.formula"}
        for nid, expr in (("total", "total_w / 10"), ("cabin", "cabin_w / 10"), ("personnel", "personnel_w / 10")):
            w_no = deepcopy(project["workflow"])
            w_no["nodes"].extend([{**deepcopy(s), "id": nid}, {**deepcopy(f), "config": {"expression": expr}}])
            w_no["edges"].append({"id": "ef_20", "from": "f.value", "to": "n20.heat_terms"})
            w_ed = deepcopy(w_no)
            w_ed["edges"].append({"id": "extra_link", "from": f"{nid}.value", "to": "f.input"})
            t_no = calculate_workflow(project, w_no, "handoff_envelope_82", HOT)["cases"][0]["total_w"]
            t_ed = calculate_workflow(project, w_ed, "handoff_envelope_82", HOT)["cases"][0]["total_w"]
            self.assertAlmostEqual(t_no, t_ed, places=9)

    def test_reject_colliding_graph_addresses(self) -> None:
        """Node identifiers cannot shadow ports or alias other wired sources."""
        project = self.project
        s = {"type": "custom.heat_source"}
        for hijack_id in ("n20.heat_terms", "n19.personnel_heat"):
            w_hj = deepcopy(project["workflow"])
            w_hj["nodes"].append({"id": hijack_id, "type": "custom.heat_source",
                                  "config": {"cockpit_w": 0.0, "cabin_w": 400.0, "apply_to_total": False}})
            with self.assertRaises(InputError):
                validate_v2_project({**project, "workflow": w_hj})
        w_r4 = deepcopy(project["workflow"])
        w_r4["nodes"].extend([
            {**deepcopy(s), "id": "s.v1"}, {**deepcopy(s), "id": "s-v1"},
            {"id": "f", "type": "custom.formula", "config": {"expression": "s_v1__value"}},
        ])
        w_r4["edges"].extend([
            {"id": "ec1", "from": "s.v1.value", "to": "f.input"},
            {"id": "ec2", "from": "s-v1.value", "to": "f.input"},
            {"id": "ec3", "from": "f.value", "to": "n20.heat_terms"},
        ])
        with self.assertRaises(InputError):
            workflow_plan(project, w_r4)

    def test_aliases_for_arbitrary_ids(self) -> None:
        """Long names and non-ASCII identifiers have bounded usable aliases."""
        project = self.project
        base0 = self.point()["total_w"]
        for weird_id in ("中文", "--", "__", "a" * 65, "1" * 60):
            al = output_name(weird_id)
            self.assertLessEqual(len(al), 40)
            w_w = deepcopy(project["workflow"])
            w_w["nodes"].extend([
                {"id": weird_id, "type": "custom.heat_source", "config": {"cockpit_w": 0.0, "cabin_w": 100.0}},
                {"id": "fid", "type": "custom.formula", "config": {"expression": f"{al}__value", "target_zone": "inherit"}},
            ])
            w_w["edges"].extend([
                {"id": "ew1", "from": f"{weird_id}.value", "to": "fid.input"},
                {"id": "ew2", "from": "fid.value", "to": "n20.heat_terms"},
            ])
            self.assertAlmostEqual(
                100.0,
                calculate_workflow(project, w_w, "handoff_envelope_82", HOT)["cases"][0]["total_w"] - base0,
                places=9,
            )

    def test_overlapping_balance_ports_are_rejected(self) -> None:
        """A whole load and its zone or a second total cannot both enter a collector."""
        project = self.project
        w_dup_eq = deepcopy(project["workflow"])
        w_dup_eq["edges"].append({"id": "edup", "from": "n22.cockpit_w", "to": "n20.heat_terms"})
        with self.assertRaises(InputError):
            workflow_plan(project, w_dup_eq)
        w_dup_tot = deepcopy(project["workflow"])
        w_dup_tot["nodes"].append({"id": "s_dup", "type": "custom.heat_source", "config": {"cockpit_w": 0.0, "cabin_w": 400.0}})
        w_dup_tot["edges"].extend([
            {"id": "ed1", "from": "s_dup.value", "to": "n20.heat_terms"},
            {"id": "ed2", "from": "s_dup.total_w", "to": "n20.heat_terms"},
        ])
        with self.assertRaises(InputError):
            workflow_plan(project, w_dup_tot)

    def test_editor_relay_preserves_envelope(self) -> None:
        """Round-trip real editor insertions including a short alias through all 82 cases."""
        raw = subprocess.check_output(["node", "tests/workflow_graph.mjs"], input=json.dumps(workflow_catalog()).encode())
        data = json.loads(raw)
        graphs = data["graphs"]
        envelopes = [calculate_workflow(self.project, graph)["cases"] for graph in graphs]
        base_env, sm_env, spm_env, nm_env, npm_env, a_env, short_env = envelopes
        self.assertEqual(82, len(base_env))
        for idx in range(82):
            for field_name in ("total_w", "cockpit_w", "cabin_w"):
                self.assertAlmostEqual(sm_env[idx][field_name], spm_env[idx][field_name])
                self.assertAlmostEqual(nm_env[idx][field_name], npm_env[idx][field_name])
                self.assertAlmostEqual(base_env[idx][field_name], a_env[idx][field_name])
                self.assertAlmostEqual(base_env[idx][field_name], short_env[idx][field_name])

    def test_physical_sources_and_sign_match_the_editor(self) -> None:
        """The production editor and backend agree on permitted boundaries and signed heat."""
        registry = builtin_node_registry()
        loss = PortSpec("out", "scalar", "HeatW", "W", sign_convention="outward_positive")
        registry.register("fixture.loss", "Loss", outputs=[loss])
        graph = deepcopy(self.project["workflow"])
        graph["nodes"].extend([{"id": "loss", "type": "fixture.loss"}, {"id": "read", "type": "custom.formula"}])
        links = [
            ("n17.skin_temperature", "n19.cabin_temperature", False),
            ("n16.cabin_temperature", "n19.cabin_temperature", True),
            ("n16.ambient_temperature", "n12.cabin_temperature", False),
            ("n16.cabin_temperature", "n17.ambient_temperature", False),
            ("n16.ambient_temperature", "n17.ambient_temperature", True),
            ("n19.personnel_heat", "n13.heat_terms", False),
            ("n15.solar_heat", "n13.heat_terms", False),
            ("n07.band_heat", "n13.heat_terms", True),
            ("loss.out", "read.input", False),
        ]
        payload = {**workflow_catalog(registry), "links": links, "extra": graph["nodes"][-2:]}
        actual = json.loads(subprocess.check_output(["node", "tests/workflow_graph.mjs"], input=json.dumps(payload).encode()))
        for (source, target, expected), accepted in zip(links, actual["accepted"], strict=True):
            with self.subTest(source=source, target=target):
                edges = [edge for edge in graph["edges"] if edge["to"] != target]
                edges.append({"from": source, "to": target})
                report = validate_workflow({**graph, "edges": edges}, registry, project=self.project)
                self.assertEqual(expected, report["valid"], report["errors"])
                self.assertEqual(expected, accepted)
                if source == "loss.out":
                    self.assertIn("sign_convention", report["errors"][0])
