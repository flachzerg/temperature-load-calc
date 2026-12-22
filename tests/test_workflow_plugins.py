"""Exercise real registered kernels, plugin contracts and dynamic scheduling."""

import unittest
from copy import deepcopy
from unittest.mock import Mock

from temperature_load.project_io import InputError
from temperature_load.workflow import PortSpec, StrategyRegistry, builtin_node_registry, builtin_strategy_registry
from temperature_load.workflow_application import calculate_workflow, workflow_plan
from temperature_load.workflow_io import workflow_catalog

HOT = "air-ISAplus35-0"


class PluginTests(unittest.TestCase):
    """Verify plugin execution, inactive branches, snapshot ordering and focused states."""

    def setUp(self) -> None:
        """Build the real project with a nullable, altitude-dependent plugin."""
        self.project = workflow_catalog()["presets"][0]["default_project"]
        self.registry = builtin_node_registry()
        self.registry.register("fixture.alt", "Alt",
                               inputs=[PortSpec("x", "scalar", "HeatW", "W", sign_convention="into_zone_positive")],
                               outputs=[PortSpec("v", "scalar", "HeatW", "W", nullable=True, sign_convention="into_zone_positive")],
                               executor=lambda i, c, k: {"v": None if i["x"] == 0 else 123.0})

    def test_all_catalog_strategies_reach_their_kernels(self) -> None:
        """Instrument every registered implementation and compare actual calls with catalog slots."""
        registry = builtin_strategy_registry()
        observed = StrategyRegistry()
        calls = {}
        for entry in registry.catalog():
            pair = entry.interface_id, entry.strategy_id
            calls[pair] = Mock(wraps=registry.get(*pair)[1])
            observed.register(*pair, entry.title, calls[pair])
        catalog = workflow_catalog()["node_catalog"]
        published = {(slot["interface_id"], item["id"]) for node in catalog
                     for slot in node["strategy_slots"] for item in slot["strategies"]}
        self.assertEqual(set(calls), published)
        self.assertEqual((19, 9), (len(published), len({key for key, _ in published})))
        for (key, strategy), counter in calls.items():
            graph = deepcopy(self.project["workflow"])
            graph["strategies"][key] = strategy
            next(n for n in graph["nodes"] if n["id"] == "n17")["config"] = {"skin_c": 45}
            counter.reset_mock()
            with self.subTest(interface=key, strategy=strategy):
                compare = {"interface_id": key, "strategy_a": strategy, "strategy_b": strategy}
                result = calculate_workflow(self.project, graph, scenario_id=HOT,
                                            strategy_registry=observed, compare_strategies=compare)
                self.assertTrue(counter.called)
                self.assertEqual(strategy, result["strategy_versions"][key])

    def test_each_interface_runs_a_replacement_strategy(self) -> None:
        """Every extension point receives real operands and changes a measured physical result."""
        replacements = {
            "skin.boundary": 33.0, "gap.transfer": (4.0, 1.0), "insulation.effective": 0.03,
            "solar.effective_area": (0.1, 0.2, (30, 40)), "solar.transmittance": (10.0, 20.0),
            "floor.transfer": {"total_w": 2.0}, "partition.transfer": (3.0, 4.0),
            "personnel.sensible": (5.0, 6.0), "ua.definition": (10.0, 20.0),
        }
        baseline = calculate_workflow(self.project, scenario_id=HOT)["cases"][0]
        for interface, replacement in replacements.items():
            with self.subTest(interface=interface):
                implementation = Mock(return_value=replacement)
                strategies = builtin_strategy_registry()
                strategies.register(interface, "fixture.override", "Override", implementation)
                graph = deepcopy(self.project["workflow"])
                graph["strategies"][interface] = "fixture.override"
                comparison = {"interface_id": interface, "strategy_a": "fixture.override",
                              "strategy_b": self.project["workflow"]["strategies"][interface]}
                result = calculate_workflow(self.project, graph, scenario_id=HOT,
                                            strategy_registry=strategies, compare_strategies=comparison)
                self.assertTrue(implementation.call_args.args)
                metric = "ua_total_w_k" if interface == "ua.definition" else "total_w"
                self.assertNotEqual(baseline[metric], result["cases"][0][metric])
                self.assertEqual(baseline[metric], result["ab_comparison"]["strategy_b"][metric])

    def test_plugin_project_identity(self) -> None:
        """Planning, calculation and A/B all pass the same unmodified project object to a plugin."""
        seen = []

        def observe(inputs: dict, config: dict, context: dict) -> dict:
            """Record reference identity while emitting a deterministic observation."""
            seen.append(context["project"] is self.project)
            return {}

        self.registry.register("fixture.context", "Observer", executor=observe)
        graph = deepcopy(self.project["workflow"])
        graph["nodes"].append({"id": "probe", "type": "fixture.context"})
        workflow_plan(self.project, graph, scenario_id=HOT, single_case_only=True, node_registry=self.registry)
        calculate_workflow(self.project, graph, scenario_id=HOT, node_registry=self.registry)
        self.assertEqual([True, True, True], seen)

    def test_automatic_and_explicit_focus(self) -> None:
        """Batch order never chooses the state of a different point."""
        p_batch = deepcopy(self.project)
        all_rows = p_batch["scenario_sets"][0]["scenarios"]
        pair = [next(r for r in all_rows if r["id"] == HOT), next(r for r in all_rows if r["altitude_m"] > 0)]
        w_batch = deepcopy(p_batch["workflow"])
        w_batch["nodes"].extend([
            {"id": "alt", "type": "custom.formula", "config": {"expression": "altitude_m"}},
            {"id": "gate", "type": "fixture.alt"},
            {"id": "d", "type": "custom.formula", "on_disabled": "use_default",
             "config": {"expression": "gate__v", "default_outputs": {"value": 7.0}}},
            {"id": "tail", "type": "custom.formula", "config": {"expression": "gate__v", "apply_to_total": False}},
        ])
        w_batch["edges"].extend([
            {"id": "eb1", "from": "alt.value", "to": "gate.x"},
            {"id": "eb2", "from": "gate.v", "to": "d.input"},
            {"id": "eb3", "from": "gate.v", "to": "tail.input"},
        ])
        for ordered_pair in (pair, pair[::-1]):
            p_batch["scenario_sets"][0]["scenarios"] = ordered_pair
            for scenario in (HOT, None, pair[1]["id"]):
                kwargs = dict(scenario_id=scenario, single_case_only=False, node_registry=self.registry)
                plan = workflow_plan(p_batch, w_batch, **kwargs)
                result = calculate_workflow(p_batch, w_batch, **kwargs)
                case = next(row for row in result["cases"] if row["scenario_id"] == result["active_case_id"])
                for key, fallback in (("d", "defaulted"), ("tail", "skipped")):
                    expected = fallback if case["altitude_m"] == 0 else "active"
                    self.assertEqual(expected, plan["branch_states"][key])
                    self.assertEqual(expected, plan["plan"]["branch_states"][key])
                    self.assertEqual(expected, case["workflow_node_states"][key]["status"])
                    for surface in (case["node_traces"], case["graph_overlay"]["nodes"]):
                        self.assertEqual("passed" if expected == "active" else expected, surface[key]["status"])

    def test_unreferenced_plugin_wire(self) -> None:
        """An unused plugin output cannot invert the order of a constant and a snapshot."""
        totals = []
        for add_unused in (False, True):
            w = deepcopy(self.project["workflow"])
            w["nodes"].extend([
                {"id": "fee", "type": "custom.formula", "config": {"expression": "total_w / 10"}},
                {"id": "flat", "type": "custom.formula", "config": {"expression": "100"}},
                {"id": "pass", "type": "fixture.alt"},
            ])
            w["edges"].extend([
                {"id": "ef1", "from": "fee.value", "to": "pass.x"},
                {"id": "ef2", "from": "fee.value", "to": "n20.heat_terms"},
                {"id": "ef3", "from": "flat.value", "to": "n20.heat_terms"},
            ])
            if add_unused:
                w["edges"].append({"id": "ef_unused", "from": "pass.v", "to": "flat.input"})
            c = calculate_workflow(self.project, w, "handoff_envelope_82", HOT, node_registry=self.registry)["cases"][0]
            plan = workflow_plan(self.project, w, scenario_id=HOT, single_case_only=True, node_registry=self.registry)
            if not add_unused:
                ordering = plan["execution_order"]
            self.assertEqual(ordering, plan["execution_order"])
            totals.append((c["total_w"], c["node_traces"]["fee"]["outputs"][0]["value"]))
        self.assertAlmostEqual(totals[0][0], totals[1][0], places=9)
        self.assertAlmostEqual(totals[0][1], totals[1][1], places=9)

    def test_disabled_strategies_skip_callbacks(self) -> None:
        """Inactive consumers must not invoke their plugin strategy."""
        for iface, off_nodes, fn in (
            ("skin.boundary", ("n17", "n07", "n06", "n15", "n18", "n21"), lambda *a, **k: 25.0),
            ("insulation.effective", ("n07", "n06", "n12"), lambda *a, **k: 0.0254),
            ("gap.transfer", ("n07", "n06"), lambda *a, **k: (5.0, 0.0)),
            ("solar.effective_area", ("n15",), lambda *a, **k: (0.1, 0.1, (0, 0))),
        ):
            calls: list[int] = []
            sr = builtin_strategy_registry()
            sr.register(iface, "fixture.cb", "CB", lambda *a, _f=fn, _c=calls, **k: (_c.append(1), _f(*a, **k))[1])
            w = deepcopy(self.project["workflow"])
            for node in w["nodes"]:
                if node["id"] in off_nodes:
                    node["enabled"] = False
            w["strategies"][iface] = "fixture.cb"
            calculate_workflow(self.project, w, "handoff_envelope_82", HOT, strategy_registry=sr)
            self.assertEqual(0, len(calls), f"{iface} invoked while disabled")

    def test_custom_floor_and_ua_audit(self) -> None:
        """Audit custom floor results and compare real conductances in W/K."""
        sr_fl = builtin_strategy_registry()
        sr_fl.register("floor.transfer", "fixture.zero_fl", "ZeroFloor", lambda *a, **k: {"total_w": 0.0})
        w_fl0 = deepcopy(self.project["workflow"])
        w_fl0["strategies"]["floor.transfer"] = "fixture.zero_fl"
        tr_fl0 = calculate_workflow(self.project, w_fl0, "handoff_envelope_82", HOT, strategy_registry=sr_fl)["cases"][0]["node_traces"]["n12"]
        self.assertEqual([], tr_fl0["iterations"])
        self.assertEqual(0.0, next(x["value"] for x in tr_fl0["outputs"] if x["name"] == "Φ_bay"))
        sr_ua = builtin_strategy_registry()
        sr_ua.register("ua.definition", "fixture.ua84", "UA84", lambda *a, **k: (24.0, 60.0))
        ab_ua = calculate_workflow(
            self.project, self.project["workflow"], "handoff_envelope_82", HOT,
            compare_strategies={"interface_id": "ua.definition", "strategy_a": "per_case_structural_delta_t", "strategy_b": "fixture.ua84"},
            strategy_registry=sr_ua,
        )["ab_comparison"]
        self.assertEqual("W/K", ab_ua["unit"])
        self.assertAlmostEqual(84.0, ab_ua["strategy_b"]["ua_total_w_k"], places=9)
        self.assertAlmostEqual(84.0 - ab_ua["strategy_a"]["ua_total_w_k"], ab_ua["delta_ua_w_k"], places=9)

    def test_physical_output_bindings(self) -> None:
        """Typed physical ports supply real scalar values to plugins."""
        for port_spec, src_port in (
            (PortSpec("x", "scalar", "TemperatureC", "°C"), "n17.skin_temperature"),
            (PortSpec("x", "scalar", "TemperatureC", "°C"), "n16.cabin_temperature"),
            (PortSpec("x", "scalar", "ConductanceWPerK", "W/K", nullable=True), "n21.ua"),
            (PortSpec("x", "scalar", "AreaM2", "m²"), "n02.opaque_skin_area"),
        ):
            ptype = f"fixture.p_{src_port.replace('.', '_')}"
            self.registry.register(ptype, ptype, inputs=(port_spec,), outputs=(port_spec,), executor=lambda i, c, k: i)
            w_p = deepcopy(self.project["workflow"])
            w_p["nodes"].append({"id": "fp", "type": ptype})
            w_p["edges"].append({"id": "ep", "from": src_port, "to": "fp.x"})
            self.assertTrue(workflow_plan(self.project, w_p, node_registry=self.registry)["valid"])
            val_p = calculate_workflow(self.project, w_p, "handoff_envelope_82", HOT, node_registry=self.registry)["cases"][0]["node_traces"]["fp"]["outputs"][0]["value"]
            self.assertIsNotNone(val_p)

    def test_changing_inputs_invalidate_plugin_cache(self) -> None:
        """A nullable output can release an upstream contribution and change a downstream balance."""
        self.registry.register("fixture.u_none", "UNone", inputs=(),
                    outputs=(PortSpec("v", "scalar", "HeatW", "W", nullable=True, sign_convention="into_zone_positive"),),
                    executor=lambda i, c, k: {"v": None})
        self.registry.register("fixture.relay", "Relay",
                    inputs=(PortSpec("x", "scalar", "HeatW", "W", sign_convention="into_zone_positive"),),
                    outputs=(PortSpec("v", "scalar", "HeatW", "W", sign_convention="into_zone_positive"),),
                    executor=lambda i, c, k: {"v": float(i["x"])})
        self.registry.register("fixture.c100", "C100",
                    inputs=(PortSpec("x", "scalar", "HeatW", "W", nullable=False, sign_convention="into_zone_positive"),),
                    outputs=(PortSpec("v", "scalar", "HeatW", "W", sign_convention="into_zone_positive"),),
                    executor=lambda i, c, k: {"v": 100.0})

        w1 = deepcopy(self.project["workflow"])
        w1["nodes"].extend([
            {"id": "s", "type": "custom.heat_source", "config": {"cockpit_w": 0.0, "cabin_w": 400.0}},
            {"id": "u", "type": "fixture.u_none"},
            {"id": "d", "type": "custom.formula", "on_disabled": "use_default",
             "config": {"expression": "s + u__v", "default_outputs": {"value": 5.0}}},
            {"id": "relay", "type": "fixture.relay"},
            {"id": "diff", "type": "custom.formula", "config": {"expression": "relay__v - total_w"}},
        ])
        w1["edges"].extend([
            {"id": "e1", "from": "s.value", "to": "d.input"},
            {"id": "e2", "from": "u.v", "to": "d.input"},
            {"id": "e3", "from": "d.value", "to": "n20.heat_terms"},
            {"id": "e4", "from": "n20.total_heat", "to": "relay.x"},
            {"id": "e5", "from": "relay.v", "to": "diff.input"},
        ])
        c1 = calculate_workflow(self.project, w1, "handoff_envelope_82", HOT, node_registry=self.registry)["cases"][0]
        self.assertAlmostEqual(405.0, c1["total_w"] - calculate_workflow(self.project, scenario_id=HOT)["cases"][0]["total_w"], places=9)

        for mode, exp_delta in (("skip_branch", 0.0), ("use_default", 5.0)):
            w2 = deepcopy(self.project["workflow"])
            cfg = {"default_outputs": {"v": 5.0}} if mode == "use_default" else {}
            w2["nodes"].extend([
                {"id": "u", "type": "fixture.u_none"},
                {"id": "fp", "type": "fixture.c100", "on_disabled": mode, "config": cfg},
                {"id": "d", "type": "custom.formula", "config": {"expression": "fp__v"}},
            ])
            w2["edges"].extend([
                {"id": "e1", "from": "u.v", "to": "fp.x"},
                {"id": "e2", "from": "fp.v", "to": "d.input"},
                {"id": "e3", "from": "d.value", "to": "n20.heat_terms"},
            ])
            c2 = calculate_workflow(self.project, w2, "handoff_envelope_82", HOT, node_registry=self.registry)["cases"][0]
            self.assertAlmostEqual(exp_delta, c2["total_w"] - calculate_workflow(self.project, scenario_id=HOT)["cases"][0]["total_w"], places=9)

        w2_err = deepcopy(self.project["workflow"])
        w2_err["nodes"].extend([
            {"id": "u", "type": "fixture.u_none"},
            {"id": "fp", "type": "fixture.c100", "on_disabled": "error"},
        ])
        w2_err["edges"].append({"id": "e1", "from": "u.v", "to": "fp.x"})
        with self.assertRaises(InputError):
            calculate_workflow(self.project, w2_err, "handoff_envelope_82", HOT, node_registry=self.registry)

    def test_multiple_rounds_of_fallback(self) -> None:
        """A second nullable dependency changes after the first snapshot is recomputed."""
        threshold = (calculate_workflow(self.project, scenario_id=HOT)["cases"][0]["total_w"] + 2.5) / 10
        self.registry.register("fixture.u_null", "UNull", inputs=(),
                    outputs=(PortSpec("v", "scalar", "HeatW", "W", nullable=True, sign_convention="into_zone_positive"),),
                    executor=lambda i, c, k: {"v": None})
        self.registry.register("fixture.p_cond", "PCond",
                    inputs=(PortSpec("x", "scalar", "HeatW", "W", sign_convention="into_zone_positive"),),
                    outputs=(PortSpec("v", "scalar", "HeatW", "W", nullable=True, sign_convention="into_zone_positive"),),
                    executor=lambda i, c, k: {"v": None} if float(i["x"]) > threshold else {"v": 1.0})

        def make_conv(d_enabled: bool) -> dict:
            """Build the same dataflow with the first fallback explicit or dynamic."""
            w = deepcopy(self.project["workflow"])
            w["nodes"].extend([
                {"id": "a", "type": "custom.formula", "config": {"expression": "total_w", "apply_to_total": False}},
                {"id": "u", "type": "fixture.u_null"},
                {"id": "d", "type": "custom.formula", "enabled": d_enabled, "on_disabled": "use_default",
                 "config": {"expression": "a + u__v", "default_outputs": {"value": 5.0}}},
                {"id": "fee", "type": "custom.formula", "config": {"expression": "total_w / 10"}},
                {"id": "p", "type": "fixture.p_cond"},
                {"id": "s", "type": "custom.heat_source", "config": {"cockpit_w": 0.0, "cabin_w": 400.0}},
                {"id": "z", "type": "custom.formula", "on_disabled": "use_default",
                 "config": {"expression": "s + p__v", "default_outputs": {"value": 10.0}}},
            ])
            w["edges"].extend([
                {"id": "e_ad", "from": "a.value", "to": "d.input"},
                {"id": "e_ud", "from": "u.v", "to": "d.input"},
                {"id": "e_dn", "from": "d.value", "to": "n20.heat_terms"},
                {"id": "e_fn", "from": "fee.value", "to": "n20.heat_terms"},
                {"id": "e_fp", "from": "fee.value", "to": "p.x"},
                {"id": "e_sz", "from": "s.value", "to": "z.input"},
                {"id": "e_pz", "from": "p.v", "to": "z.input"},
                {"id": "e_zn", "from": "z.value", "to": "n20.heat_terms"},
            ])
            return w

        c_dyn = calculate_workflow(self.project, make_conv(True), "handoff_envelope_82", HOT, node_registry=self.registry)["cases"][0]
        c_off = calculate_workflow(self.project, make_conv(False), "handoff_envelope_82", HOT, node_registry=self.registry)["cases"][0]
        self.assertAlmostEqual(c_off["total_w"], c_dyn["total_w"], places=9)

    def test_plugin_strategy_callable_is_executed_by_physics_kernel(self) -> None:
        """Plugin-registered strategies must execute their callables rather than being ignored."""

        base = calculate_workflow(self.project, self.project["workflow"], "handoff_envelope_82", HOT)["cases"][0]
        calls: list[tuple] = []

        def zero_personnel(cabin_c: float, cold: bool) -> tuple[float, float]:
            """Observe the true kernel inputs and return zero sensible heat."""
            calls.append((cabin_c, cold))
            return 0.0, 0.0

        strategies = builtin_strategy_registry()
        strategies.register("personnel.sensible", "fixture.zero", "零人员策略", zero_personnel)
        graph = deepcopy(self.project["workflow"])
        graph["strategies"]["personnel.sensible"] = "fixture.zero"
        case = calculate_workflow(
            self.project, graph, "handoff_envelope_82", HOT, strategy_registry=strategies
        )["cases"][0]
        self.assertGreaterEqual(len(calls), 1)
        self.assertEqual(0.0, case["personnel_w"]["cockpit"])
        self.assertEqual(0.0, case["personnel_w"]["cabin"])
        expected_drop = base["personnel_w"]["cockpit"] + base["personnel_w"]["cabin"]
        self.assertAlmostEqual(base["total_w"] - expected_drop, case["total_w"], places=9)
        trace = case["node_traces"]["n19"]
        self.assertIn("plugin", trace["formula_text"])
        self.assertNotIn("N_d", [item["name"] for item in trace["substitutions"]])
