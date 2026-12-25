"""Exercise inline physical transforms through the public v2 workflow entry points."""

import unittest
from copy import deepcopy

from temperature_load.custom_nodes import NodeInputError
from temperature_load.handoff import calculate_handoff_case, handoff_scenarios
from temperature_load.workflow import builtin_strategy_registry
from temperature_load.workflow_application import HandoffRun, calculate_workflow, workflow_plan
from temperature_load.workflow_io import workflow_catalog

HOT = next(row for row in handoff_scenarios() if row.id == "air-ISAplus35-0")


class WorkflowTransformTests(unittest.TestCase):
    """Verify the producer, physical consumer and final signed balance independently."""

    def setUp(self) -> None:
        """Start from a fresh production preset for each graph."""
        preset = workflow_catalog()["presets"][0]
        self.project = preset["default_project"]
        self.graph = preset["workflow"]

    def insert(self, edge_id: str, key: str, kind: str = "transform.heat_scale", **config: float) -> dict:
        """Insert a unary node before the destination, preserving its terminal edge ID."""
        edge = next(item for item in self.graph["edges"] if item["id"] == edge_id)
        node = {"id": key, "type": kind, "config": config}
        self.graph["nodes"].append(node)
        self.graph["edges"].append({"id": key + "_in", "from": edge["from"], "to": key + ".input"})
        edge["from"] = key + (".value" if kind.startswith("custom.") else ".output")
        return node

    def point(self) -> dict:
        """Read an audited single-point preview and require exact zone conservation."""
        case = calculate_workflow(self.project, self.graph, scenario_id=HOT.id, single_case_only=True)["cases"][0]
        self.assertEqual(case["cockpit_w"] + case["cabin_w"], case["total_w"])
        return case

    def test_local_and_global_boundaries(self) -> None:
        """Heating the net skin alone must leave the other four structural paths unchanged."""
        base = self.point()
        self.assertAlmostEqual(base["total_w"], 6946.849360374588, places=6)
        bias = self.insert("e17_07", "bias", "transform.temperature_bias", offset_k=0.0)
        self.assertEqual(self.point()["total_w"], base["total_w"])
        bias["config"]["offset_k"] = 5.0
        local = self.point()
        self.assertAlmostEqual(local["total_w"], 7146.158883172164, places=6)
        self.assertAlmostEqual(local["ua_total_w_k"], 95.9103, places=4)
        self.assertEqual(local["t_skin_c"], base["t_skin_c"])
        self.assertAlmostEqual(local["branches_w"]["floor"], 178.16, places=2)
        self.assertAlmostEqual(local["branches_w"]["frame_stringer"], 1379.58, places=2)
        for name in ("floor", "frame_stringer", "glazing", "endwall"):
            self.assertEqual(local["branches_w"][name], base["branches_w"][name])
        bias["enabled"] = False
        self.assertEqual(self.point()["total_w"], base["total_w"])
        bias["enabled"] = True
        for edge in self.graph["edges"]:
            if edge["from"] == "n17.skin_temperature" and edge["id"] != "bias_in":
                edge["from"] = "bias.output"
        warmer = self.point()
        self.assertAlmostEqual(warmer["total_w"], 7379.257971017976, places=6)
        self.assertEqual(warmer["t_skin_c"], base["t_skin_c"] + 5)
        self.assertEqual(warmer["branches_w"]["skin_band"], local["branches_w"]["skin_band"])
        self.assertNotEqual(warmer["branches_w"]["frame_stringer"], base["branches_w"]["frame_stringer"])

    def test_local_bias_uses_the_selected_boundary_once_per_point(self) -> None:
        """A strategy plugin may return a mapping and vary its result across the envelope."""
        seen = []

        def boundary(*, scenario_id: str, ambient_c: float) -> dict[str, float]:
            """Return a distinct skin reference for every ambient temperature."""
            seen.append(scenario_id)
            return {"skin_c": ambient_c + 10}

        strategies = builtin_strategy_registry()
        strategies.register("skin.boundary", "fixture.skin", "Fixture", boundary)
        self.graph["strategies"]["skin.boundary"] = "fixture.skin"
        self.insert("e17_07", "bias", "transform.temperature_bias", offset_k=-2.5)
        run = HandoffRun(self.project, self.graph, strategy_registry=strategies)
        for point in (HOT, handoff_scenarios()[0]):
            row = run.run(point, audit=False)
            actual = row["physical_outputs"]["effective_boundaries"]
            self.assertEqual(actual["skin_c"], point.ambient_c + 10)
            self.assertEqual(actual["skin_band_skin_c"], point.ambient_c + 7.5)
            self.assertTrue(actual["local_boundary_modified"])
        self.assertEqual(seen, [HOT.id, handoff_scenarios()[0].id])

    def test_personnel_chain_and_bypass(self) -> None:
        """Compose gains once and keep the original personnel output available to the DAG."""
        base = self.point()
        gain = self.insert("e19_20", "gain", factor=1.0)
        self.assertEqual(self.point()["total_w"], base["total_w"])
        gain["config"]["factor"] = 1.1
        scaled = self.point()
        self.assertAlmostEqual(scaled["total_w"], 7119.809360374588, places=6)
        for zone, raw in (("cockpit", 601.6), ("cabin", 1128.0)):
            self.assertAlmostEqual(scaled[zone + "_w"] - base[zone + "_w"], raw * 0.1)
            self.assertAlmostEqual(scaled["personnel_w"][zone], raw * 1.1)
        self.assertAlmostEqual(scaled["graph_overlay"]["edges"]["gain_in"]["heat_w"], 1729.6)
        self.assertAlmostEqual(scaled["graph_overlay"]["edges"]["e19_20"]["heat_w"], 1902.56)
        gain["enabled"] = False
        self.assertEqual(self.point()["total_w"], base["total_w"])
        gain["enabled"] = True
        self.insert("e19_20", "second", factor=-0.5)
        self.assertAlmostEqual(self.point()["total_w"], base["total_w"] - 1.55 * 1729.6)

    def test_structural_and_solar_scale_only_at_balance(self) -> None:
        """The parallel UA edge and unscaled physical outputs must remain intact."""
        base = self.point()
        structure = self.insert("e13_20", "structure", factor=0.5)
        self.assertAlmostEqual(self.point()["total_w"], 4953.42480031172, places=6)
        self.insert("e15s_20", "sun", factor=1.2)
        structure["enabled"] = False
        self.assertAlmostEqual(self.point()["total_w"], 7192.929408424358, places=6)
        structure["enabled"] = True
        case = self.point()
        self.assertAlmostEqual(case["total_w"], 5199.50484836149, places=6)
        for name in ("ua_total_w_k", "structural_w", "branches_w"):
            self.assertEqual(case[name], base[name])
        for zone in ("cockpit", "cabin"):
            delta = -0.5 * base[f"structural_{zone}_w"] + 0.2 * base["solar_by_zone_w"][zone]
            self.assertAlmostEqual(case[zone + "_w"] - base[zone + "_w"], delta)
        raw = HandoffRun(self.project, self.graph).run(HOT, audit=False)["physical_outputs"]
        self.assertEqual(raw["solar"], base["solar_w"])
        self.assertEqual(raw["structural"], base["structural_w"])
        self.assertAlmostEqual(case["solar_w"], base["solar_w"] * 1.2)

    def test_equipment_and_custom_sources_scale_once(self) -> None:
        """Signed zone flows survive a zero net source and independent custom scaling."""
        base = self.point()
        device = next(node for node in self.graph["nodes"] if node["id"] == "n22")
        device.update(enabled=True, config={"cockpit_w": 40, "cabin_w": -40})
        self.insert("e22_20", "device_gain", factor=2.0)
        equipment = self.point()
        self.assertAlmostEqual(equipment["cockpit_w"] - base["cockpit_w"], 80)
        self.assertAlmostEqual(equipment["cabin_w"] - base["cabin_w"], -80)
        self.graph["nodes"].append({"id": "source", "type": "custom.heat_source",
                                    "config": {"cockpit_w": -30, "cabin_w": 110}})
        self.graph["edges"].append({"id": "source_out", "from": "source.value", "to": "n20.heat_terms"})
        self.insert("source_out", "source_gain", factor=1.5)
        case = self.point()
        self.assertAlmostEqual(case["cockpit_w"] - base["cockpit_w"], 35)
        self.assertAlmostEqual(case["cabin_w"] - base["cabin_w"], 85)
        self.assertAlmostEqual(case["total_w"], 7066.849360374588, places=6)

    def test_separately_scaled_device_ports(self) -> None:
        """Scaling one device zone must not change the factor on the other port."""
        base = self.point()
        device = next(node for node in self.graph["nodes"] if node["id"] == "n22")
        device.update(enabled=True, config={"cockpit_w": 40, "cabin_w": -30})
        next(edge for edge in self.graph["edges"] if edge["id"] == "e22_20")["from"] = "n22.cockpit_w"
        self.graph["edges"].append({"id": "right", "from": "n22.cabin_w", "to": "n20.heat_terms"})
        self.insert("e22_20", "left_gain", factor=-2.0)
        self.insert("right", "right_gain", factor=1.5)
        case = self.point()
        self.assertEqual(case["equipment_w"], -125)
        self.assertAlmostEqual(case["cockpit_w"] - base["cockpit_w"], -80)
        self.assertAlmostEqual(case["cabin_w"] - base["cabin_w"], -45)

    def test_overflow_in_sum_of_finite_terms_is_rejected(self) -> None:
        """Individually finite physical contributions must still yield a finite total."""
        self.insert("e13_20", "structure", factor=3e304)
        self.insert("e15s_20", "sun", factor=6e304)
        for entry in (workflow_plan, calculate_workflow):
            with self.subTest(entry=entry.__name__), self.assertRaises(NodeInputError):
                entry(self.project, self.graph, scenario_id=HOT.id, single_case_only=True)

    def test_floor_gate_and_default_output(self) -> None:
        """Every upstream floor gate preserves the fallback before structural scaling."""
        self.insert("e13_20", "gain", factor=0.5)
        ref = self.point()
        nodes = {node["id"]: node for node in self.graph["nodes"]}
        nodes["n12"].update(on_disabled="use_default", config={"default_outputs": {"floor_heat": -10.0}})
        for key in ("n09", "n10", "n11", "n12"):
            with self.subTest(key=key):
                nodes[key]["enabled"] = False
                case = self.point()
                self.assertEqual(case["workflow_node_states"]["n12"]["status"], "defaulted")
                self.assertAlmostEqual(case["total_w"] - ref["total_w"], (-10 - ref["branches_w"]["floor"]) / 2)
                nodes[key]["enabled"] = True

    def test_preview_batch_plan_and_comparison(self) -> None:
        """Each execution mode must see the same transformed operating point."""
        self.insert("e17_07", "bias", "transform.temperature_bias", offset_k=5.0)
        self.insert("e15s_20", "sun", factor=1.2)
        preview = calculate_workflow(self.project, self.graph, scenario_id=HOT.id, single_case_only=True)
        batch = calculate_workflow(self.project, self.graph, scenario_id=HOT.id, single_case_only=False)
        self.assertEqual(len(batch["cases"]), 82)
        self.assertEqual(preview["ab_comparison"], batch["ab_comparison"])
        hot = next(case for case in batch["cases"] if case["scenario_id"] == HOT.id)
        self.assertEqual(preview["cases"][0], hot)
        for case in batch["cases"]:
            self.assertEqual(case["total_w"], case["cockpit_w"] + case["cabin_w"])
        for name in ("strategy_a", "strategy_b"):
            choice = preview["ab_comparison"][name]
            raw = calculate_handoff_case(HOT, choice["id"], {"branch_skin_c": {"skin_band": hot["t_skin_c"] + 5}})
            self.assertAlmostEqual(choice["total_w"], raw["total_w"] + 0.2 * raw["solar_w"])
            self.assertAlmostEqual(choice["value_w"], 1.2 * raw["solar_w"])
        self.graph["nodes"].append({"id": "guard", "type": "custom.formula",
                                    "config": {"expression": "sqrt(total_w - 7300)", "apply_to_total": False}})
        plan = workflow_plan(self.project, self.graph, scenario_id=HOT.id, single_case_only=True)
        self.assertEqual(plan["branch_states"]["guard"], "active")
        self.assertLess(plan["execution_order"].index("sun"), plan["execution_order"].index("n20"))

    def test_illegal_sources_fail_before_execution(self) -> None:
        """Reject wrong physical origins and a global margin substituted for a branch gain."""
        original = self.graph
        for edge, kind, source in (("e17_07", "transform.temperature_bias", "n16.ambient_temperature"),
                                   ("e19_20", "transform.heat_scale", "n07.band_heat"),
                                   ("e19_20", "custom.scale_factor", "n19.personnel_heat")):
            with self.subTest(kind=kind):
                self.graph = deepcopy(original)
                self.insert(edge, "bad", kind)
                self.graph["edges"][-1]["from"] = source
                for entry in (workflow_plan, calculate_workflow):
                    with self.assertRaises(NodeInputError):
                        entry(self.project, self.graph, scenario_id=HOT.id, single_case_only=True)
