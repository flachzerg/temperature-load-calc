"""Verify physical and plugin defaults against explicitly wired and disabled equivalents."""

import unittest
from copy import deepcopy

from temperature_load.project_io import InputError
from temperature_load.workflow import PortSpec, WorkflowError, builtin_node_registry
from temperature_load.workflow_application import calculate_workflow, workflow_plan
from temperature_load.workflow_io import validate_v2_project, workflow_catalog

HOT = "air-ISAplus35-0"


class DefaultTests(unittest.TestCase):
    """Defaults have the same contract as live outputs and must never swallow an independent term."""

    def setUp(self) -> None:
        """Use a real single-point baseline and fresh registries for each graph."""
        self.project = workflow_catalog()["presets"][0]["default_project"]
        self.registry = builtin_node_registry()
        self.registry.register("fixture.relay", "Relay",
                    inputs=(PortSpec("x", "scalar", "HeatW", "W", sign_convention="into_zone_positive"),),
                    outputs=(PortSpec("v", "scalar", "HeatW", "W", sign_convention="into_zone_positive"),),
                    executor=lambda i, c, k: {"v": float(i["x"]) + 5.0})
        self.base = calculate_workflow(self.project, scenario_id=HOT)["cases"][0]["total_w"]

    def point(self, graph: dict) -> dict:
        """Run a graph against the hot point with test-local plugin implementations."""
        return calculate_workflow(self.project, graph, scenario_id=HOT, node_registry=self.registry)["cases"][0]

    def test_floor_gate_does_not_consume_independent_heat(self) -> None:
        """A missing floor input leaves the other contributor live at any gate."""
        s = {"id": "s", "type": "custom.heat_source", "config": {"cockpit_w": 0.0, "cabin_w": 400.0}}
        d = {"id": "d", "type": "custom.formula", "on_disabled": "use_default",
             "config": {"expression": "s + n12__floor_heat", "default_outputs": {"value": 5.0}}}
        for off_id in ("n09", "n10", "n11", "n12"):
            w_base = deepcopy(self.project["workflow"])
            for node in w_base["nodes"]:
                if node["id"] == off_id:
                    node["enabled"] = False
            b_val = self.point(w_base)["total_w"]
            w_case = deepcopy(w_base)
            w_case["nodes"].extend([deepcopy(s), deepcopy(d)])
            w_case["edges"].extend([
                {"id": "es_d", "from": "s.value", "to": "d.input"},
                {"id": "e12_d", "from": "n12.floor_heat", "to": "d.input"},
                {"id": "ed_20", "from": "d.value", "to": "n20.heat_terms"},
            ])
            val = self.point(w_case)["total_w"]
            self.assertAlmostEqual(405.0, val - b_val, places=9)

    def test_direct_and_relayed_defaults(self) -> None:
        """Both disabled equipment and plugins expose defaults exactly once."""
        for kind, port in (("loads.equipment", "equipment_heat"), ("fixture.constant", "v")):
            if kind == "fixture.constant":
                self.registry.register(kind, "Constant", outputs=[PortSpec(port, "scalar", "HeatW", "W",
                                       sign_convention="into_zone_positive")], executor=lambda i, c, k: {"v": 99})
            graph = deepcopy(self.project["workflow"])
            graph["nodes"].extend([
                {"id": "s", "type": "custom.heat_source"},
                {"id": "u", "type": kind, "enabled": False, "on_disabled": "use_default",
                 "config": {"default_outputs": {port: 5}}},
                {"id": "f", "type": "custom.formula", "config": {"expression": "s + u"}},
            ])
            graph["edges"].extend([{"from": "s.value", "to": "f.input"}, {"from": "u." + port, "to": "f.input"},
                                   {"from": "f.value", "to": "n20.heat_terms"}])
            self.assertAlmostEqual(self.base + 405, self.point(graph)["total_w"])

    def test_equipment_and_floor_default_artifacts(self) -> None:
        """Both a directly collected default and a cascaded one remain queryable."""
        w_eq_def = deepcopy(self.project["workflow"])
        for n in w_eq_def["nodes"]:
            if n["id"] == "n22":
                n.update(enabled=False, on_disabled="use_default", config={"default_outputs": {"equipment_heat": 5.0}})
        c_eq_def = self.point(w_eq_def)
        self.assertAlmostEqual(5.0, c_eq_def["total_w"] - self.base, places=9)
        self.assertEqual("defaulted", c_eq_def["node_traces"]["n22"]["status"])
        self.assertEqual(5.0, c_eq_def["graph_overlay"]["edges"]["e22_20"]["heat_w"])

        w_fl_def = deepcopy(self.project["workflow"])
        for n in w_fl_def["nodes"]:
            if n["id"] == "n09":
                n["enabled"] = False
            elif n["id"] == "n12":
                n.update(on_disabled="use_default", config={"default_outputs": {"floor_heat": 5.0}})
        w_fl_def["nodes"].append({"id": "fid", "type": "custom.formula", "config": {"expression": "n12__floor_heat", "apply_to_total": False}})
        w_fl_def["edges"].append({"id": "efid", "from": "n12.floor_heat", "to": "fid.input"})
        self.assertEqual("defaulted", workflow_plan(self.project, w_fl_def)["branch_states"]["n12"])
        self.assertEqual(5.0, self.point(w_fl_def)["node_traces"]["fid"]["outputs"][0]["value"])

    def test_identity_relay_preserves_physical_defaults(self) -> None:
        """Forwarding personnel or solar output preserves the original total."""
        for nid, port, edge_id in (("n19", "personnel_heat", "e19_20"), ("n15", "solar_heat", "e15s_20")):
            w_dir = deepcopy(self.project["workflow"])
            for n in w_dir["nodes"]:
                if n["id"] == nid:
                    n.update(enabled=False, on_disabled="use_default", config={"default_outputs": {port: 5.0}})
            w_ins = deepcopy(w_dir)
            w_ins["edges"] = [e for e in w_ins["edges"] if e["id"] != edge_id]
            w_ins["nodes"].append({"id": "fid", "type": "custom.formula",
                                   "config": {"expression": f"{nid}__{port}", "target_zone": "inherit", "apply_to_total": True}})
            w_ins["edges"].extend([
                {"id": "ea", "from": f"{nid}.{port}", "to": "fid.input"},
                {"id": "eb", "from": "fid.value", "to": "n20.heat_terms"},
            ])
            self.assertAlmostEqual(
                self.point(w_dir)["total_w"],
                self.point(w_ins)["total_w"],
                places=9,
            )

    def test_equipment_default_must_conserve_power(self) -> None:
        """Reject split values inconsistent with the equipment total."""
        for bad_eq in ({"equipment_heat": 500, "cockpit_w": 200, "cabin_w": 100}, {"equipment_heat": 5, "cockpit_w": 400}):
            w_eq = deepcopy(self.project["workflow"])
            for n in w_eq["nodes"]:
                if n["id"] == "n22":
                    n.update(enabled=False, on_disabled="use_default", config={"default_outputs": bad_eq})
            with self.assertRaises(InputError):
                calculate_workflow(self.project, w_eq, "handoff_envelope_82", HOT)

    def test_floor_default_is_idempotent(self) -> None:
        """An already disabled floor cannot be disabled twice."""
        w_n9_on = deepcopy(self.project["workflow"])
        w_n9_off = deepcopy(self.project["workflow"])
        for n in w_n9_off["nodes"]:
            if n["id"] == "n09":
                n["enabled"] = False
        for wg in (w_n9_on, w_n9_off):
            for n in wg["nodes"]:
                if n["id"] == "n12":
                    n.update(enabled=False, on_disabled="use_default", config={"default_outputs": {"floor_heat": 5.0}})
        self.assertAlmostEqual(
            self.point(w_n9_on)["total_w"],
            self.point(w_n9_off)["total_w"],
            places=9,
        )

    def test_separate_frame_and_stringer_defaults(self) -> None:
        """Only the collected frame port contributes to the structural sum."""
        w_n06 = deepcopy(self.project["workflow"])
        for n in w_n06["nodes"]:
            if n["id"] == "n06":
                n.update(enabled=False, on_disabled="use_default",
                         config={"default_outputs": {"frame_heat": 5.0, "stringer_heat": 7.0}})
        w_n06["nodes"].append({"id": "probe", "type": "custom.formula",
                               "config": {"expression": "n06__frame_heat", "apply_to_total": False}})
        w_n06["edges"].append({"id": "ep", "from": "n06.frame_heat", "to": "probe.input"})
        c_n06 = self.point(w_n06)
        self.assertAlmostEqual(5.0, c_n06["node_traces"]["probe"]["outputs"][0]["value"], places=9)
        self.assertAlmostEqual(5.0, c_n06["branches_w"]["frame_stringer"], places=9)

    def test_missing_plugin_input_and_output(self) -> None:
        """Validate both required ports and enforce the same contract for defaults."""
        self.registry.register("fixture.partial", "Partial",
                    inputs=(),
                    outputs=(PortSpec("v", "scalar", "HeatW", "W"), PortSpec("u", "scalar", "HeatW", "W")),
                    executor=lambda i, c, k: {"v": 12.0})
        partial_graph = deepcopy(self.project["workflow"])
        partial_graph["nodes"].append({"id": "p", "type": "fixture.partial"})
        with self.assertRaises((WorkflowError, InputError)):
            workflow_plan(self.project, partial_graph, scenario_id=HOT, single_case_only=True, node_registry=self.registry)

        w_unwired = deepcopy(self.project["workflow"])
        w_unwired["nodes"].append({"id": "fp", "type": "fixture.relay"})
        with self.assertRaises(InputError):
            workflow_plan(self.project, w_unwired, scenario_id=HOT, single_case_only=True, node_registry=self.registry)

        for mode, expected_status in (("skip_branch", "skipped"), ("use_default", "defaulted")):
            w_m = deepcopy(self.project["workflow"])
            cfg = {"default_outputs": {"v": 7.0}} if mode == "use_default" else {}
            w_m["nodes"].append({"id": "fp", "type": "fixture.relay", "on_disabled": mode, "config": cfg})
            w_m["edges"].append({"id": "em", "from": "n22.equipment_heat", "to": "fp.x"})
            c_m = self.point(w_m)
            self.assertEqual(expected_status, c_m["node_traces"]["fp"]["status"])
        self.registry.register("fixture.two", "Two", inputs=(),
                    outputs=(PortSpec("v", "scalar", "HeatW", "W"), PortSpec("u", "scalar", "HeatW", "W")),
                    executor=lambda i, c, k: {"v": 12.0, "u": 3.0})
        incomplete_default = deepcopy(self.project["workflow"])
        incomplete_default["nodes"].append({"id": "p", "type": "fixture.two", "enabled": False,
                              "on_disabled": "use_default", "config": {"default_outputs": {"v": 12.0}}})
        with self.assertRaises((WorkflowError, InputError)):
            workflow_plan(self.project, incomplete_default, scenario_id=HOT, single_case_only=True, node_registry=self.registry)

    def test_disabled_plugin_inputs_are_not_relayed(self) -> None:
        """A plugin using its default cannot remove upstream power."""
        s = {"id": "s", "type": "custom.heat_source", "config": {"cockpit_w": 0.0, "cabin_w": 400.0}}
        graph = deepcopy(self.project["workflow"])
        graph["nodes"].extend([
            deepcopy(s),
            {"id": "u", "type": "fixture.relay", "enabled": False, "on_disabled": "use_default",
             "config": {"default_outputs": {"v": 5.0}}},
            {"id": "f", "type": "custom.formula", "config": {"expression": "u__v"}},
        ])
        graph["edges"].extend([
            {"id": "er1", "from": "s.value", "to": "u.x"},
            {"id": "er2", "from": "u.v", "to": "f.input"},
            {"id": "er3", "from": "f.value", "to": "n20.heat_terms"},
        ])
        case = self.point(graph)
        self.assertAlmostEqual(405.0, case["total_w"] - self.base, places=9)
        self.assertEqual("defaulted", case["node_traces"]["u"]["status"])
        self.assertEqual(5.0, case["node_traces"]["u"]["outputs"][0]["value"])

    def test_nullable_output_is_missing(self) -> None:
        """An absent output and an explicit null trigger the same fallback."""
        for tag, ret in (("omit", {}), ("none", {"v": None})):
            ptype = f"fixture.null_{tag}"
            self.registry.register(ptype, ptype, inputs=(),
                        outputs=(PortSpec("v", "scalar", "HeatW", "W", nullable=True, sign_convention="into_zone_positive"),),
                        executor=lambda i, c, k, _r=ret: dict(_r))
            w = deepcopy(self.project["workflow"])
            w["nodes"].extend([
                {"id": "s", "type": "custom.heat_source", "config": {"cockpit_w": 0.0, "cabin_w": 400.0}},
                {"id": "u", "type": ptype},
                {"id": "d", "type": "custom.formula", "on_disabled": "use_default",
                 "config": {"expression": "s + u__v", "default_outputs": {"value": 5.0}}},
            ])
            w["edges"].extend([
                {"id": "e1", "from": "s.value", "to": "d.input"},
                {"id": "e2", "from": "u.v", "to": "d.input"},
                {"id": "e3", "from": "d.value", "to": "n20.heat_terms"},
            ])
            c = self.point(w)
            self.assertAlmostEqual(405.0, c["total_w"] - self.base, places=9)

    def test_runtime_fallback_matches_explicit_default(self) -> None:
        """A fallback changes the live snapshot layer just like an explicit disable."""
        s = {"id": "s", "type": "custom.heat_source"}
        u_off = {"id": "u", "type": "loads.equipment", "enabled": False}
        d_on = {"id": "d", "type": "custom.formula", "enabled": True, "on_disabled": "use_default",
                "config": {"expression": "s + u", "default_outputs": {"value": 5.0}}}
        fee = {"id": "fee", "type": "custom.formula", "config": {"expression": "total_w / 10"}}
        edges = [
            {"id": "e1", "from": "s.value", "to": "d.input"},
            {"id": "e2", "from": "u.equipment_heat", "to": "d.input"},
            {"id": "e3", "from": "d.value", "to": "n20.heat_terms"},
        ]
        w_on = deepcopy(self.project["workflow"])
        w_on["nodes"].extend([deepcopy(s), deepcopy(u_off), deepcopy(d_on), deepcopy(fee)])
        w_on["edges"].extend(deepcopy(edges))
        w_off = deepcopy(self.project["workflow"])
        w_off["nodes"].extend([deepcopy(s), deepcopy(u_off), {**deepcopy(d_on), "enabled": False}, deepcopy(fee)])
        w_off["edges"].extend(deepcopy(edges))
        self.assertAlmostEqual(
            self.point(w_on)["total_w"],
            self.point(w_off)["total_w"],
            places=9,
        )

    def test_conditional_defaults_share_status(self) -> None:
        """Both disabled and conditional branches publish their real execution state."""
        self.registry.register("fixture.u_null", "UNull", inputs=(),
                    outputs=(PortSpec("v", "scalar", "HeatW", "W", nullable=True, sign_convention="into_zone_positive"),),
                    executor=lambda i, c, k: {"v": None})
        graph = deepcopy(self.project["workflow"])
        graph["nodes"].extend([
            {"id": "f_dis", "type": "custom.formula", "enabled": False, "on_disabled": "use_default",
             "config": {"expression": "10", "default_outputs": {"value": 5.0}}},
            {"id": "f_cond", "type": "custom.formula", "when": {"path": "schema_version", "equals": 999}, "on_disabled": "use_default",
             "config": {"expression": "10", "default_outputs": {"value": 6.0}}},
            {"id": "p_dis", "type": "fixture.u_null", "enabled": False, "on_disabled": "use_default",
             "config": {"default_outputs": {"v": 7.0}}},
        ])
        case = self.point(graph)
        for k in ("f_dis", "f_cond", "p_dis"):
            self.assertEqual("defaulted", case["workflow_node_states"][k]["status"])
        plan = workflow_plan(self.project, graph, scenario_id=HOT, single_case_only=True, node_registry=self.registry)
        for key in ("f_dis", "f_cond", "p_dis"):
            self.assertEqual("defaulted", plan["branch_states"][key])

    def test_project_shape_and_floor_flag(self) -> None:
        """Reject duplicate segments and invalid versions or flags, and publish the floor gate."""
        dup_proj = deepcopy(self.project)
        dup_proj["aircraft"]["segments"].append({**dup_proj["aircraft"]["segments"][0], "opaque_skin_area_m2": 100.0})
        with self.assertRaises(InputError):
            validate_v2_project(dup_proj)
        with self.assertRaises(InputError):
            workflow_plan(dup_proj, dup_proj["workflow"])
        for bad_ver in (0, -1, 1.5, True, "2"):
            bad_proj = deepcopy(self.project)
            bad_proj["workflow"]["version"] = bad_ver
            with self.assertRaises(InputError):
                validate_v2_project(bad_proj)

        # C-segment has_airtight_floor=False must report I_C=0 on n09
        nf_proj = deepcopy(self.project)
        for seg in nf_proj["aircraft"]["segments"]:
            if seg["id"] == "C":
                seg["has_airtight_floor"] = False
        tr_n09 = calculate_workflow(nf_proj, nf_proj["workflow"], "handoff_envelope_82", HOT)["cases"][0]["node_traces"]["n09"]
        ic_val = next(item["value"] for item in tr_n09["substitutions"] if item["name"] == "I_C")
        self.assertEqual(0, ic_val)
        for segment in self.project["aircraft"]["segments"]:
            segment["has_airtight_floor"] = "false"
            with self.assertRaises(InputError):
                validate_v2_project(self.project)
            segment["has_airtight_floor"] = True
