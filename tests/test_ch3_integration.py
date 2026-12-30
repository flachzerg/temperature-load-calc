"""Verify Chapter 3 orchestration across HTTP, historical DAGs and editable aircraft."""

from __future__ import annotations

import json
import unittest
from copy import deepcopy
from dataclasses import fields, is_dataclass
from http.client import HTTPConnection
from math import fsum, isfinite
from threading import Thread
from typing import Any

from temperature_load.domains.thermal_cabin import entities
from temperature_load.domains.thermal_cabin.pack import FIELD_METADATA, ParametricAdapter, parametric_catalog
from temperature_load.domains.thermal_cabin.physics_options import normalize_physics_options
from temperature_load.domains.thermal_cabin.vnext import derive_from_baseline, resolve_vnext_model
from temperature_load.handoff import run_handoff_envelope
from temperature_load.project_io import DEMO_PATH, load_project
from temperature_load.server import _bind_server
from temperature_load.workbench.application import WorkflowApplication
from temperature_load.workbench.registry import builtin_workflow_registry
from temperature_load.workflow_application import HandoffRun
from temperature_load.workflow_parameters import _scenario_from_dict

Row = dict[str, Any]


def historical() -> Row:
    """Load a fresh 22-node project."""
    return load_project(DEMO_PATH.with_name("handoff_cabin_20261220.json"))


def solve(project: Row, options: Row, **scenario: Any) -> Row:
    """Run a request-local graph without modifying the embedded graph."""
    graph = {**project["workflow"], "options": options}
    return ParametricAdapter(project, graph).execute_case(
        {"id": "hot", "ambient_c": 42., "solar_irradiance_w_m2": 900., **scenario})


class IntegrationTests(unittest.TestCase):
    """Exercise transport validation, compatibility, and signed energy accounting."""

    def test_http(self) -> None:
        """Publish metadata only on editable thermal workflows and reject invalid options."""
        with _bind_server(0) as server:
            worker = Thread(target=server.serve_forever, daemon=True)
            worker.start()

            def request(route: str, body: Row | None = None, status: int = 200) -> Row:
                """Read the actual HTTP status and response payload."""
                connection = HTTPConnection("127.0.0.1", server.server_port, timeout=20)
                try:
                    connection.request("POST" if body else "GET", "/api/" + route,
                                       json.dumps(body) if body else None, {"Content-Type": "application/json"})
                    response = connection.getresponse()
                    payload = response.read()
                    self.assertEqual(response.status, status, payload[:350])
                    return json.loads(payload)
                finally:
                    connection.close()

            try:
                for preset in request("workflows?api_version=5")["presets"]:
                    enabled = preset["domain_id"] == "thermal_cabin" and preset["schema_version"] != 1
                    self.assertEqual("physics_options_schema" in preset, enabled, preset["id"])
                    if enabled:
                        self.assertEqual(len(preset["physics_options_schema"]["switches"]), 12)
                for project in (historical(), derive_from_baseline("preset:airliner-78")):
                    project["workflow"]["options"] = {"profile": "ch3_transient"}
                    opened = request("open", {"text": json.dumps(project)})
                    self.assertEqual(opened["project"]["workflow"]["options"], {"profile": "ch3_transient"})
                    self.assertTrue(request("workflow/validate", opened)["valid"])
                    for options in ({"methods": {"skin_boundary": "bad"}}, {"switches": {"wall": 1}},
                                    {"methods": {"air_gap": "ventilated_gap_3_36_39"}}, {"bad": True}):
                        project["workflow"]["options"] = options
                        request("open", {"text": json.dumps(project)}, 422)
                        request("workflow/validate", {"project": project}, 422)
                project = historical()
                project["workflow"]["options"] = {"switches": {"equipment": True}}
                request("open", {"text": json.dumps(project)}, 422)
                request("workflow/validate", {"project": project}, 422)
            finally:
                server.shutdown()
                worker.join()

    def test_default_envelopes(self) -> None:
        """Match both handoff strategies and all thirteen signed airliner zone ledgers."""
        project = historical()
        for strategy in ("max_projection_scan_1deg", "side_independent"):
            graph = deepcopy(project["workflow"])
            graph["strategies"]["solar.effective_area"] = strategy
            graph["options"] = normalize_physics_options(None)
            run = HandoffRun(project, graph)
            reference = run_handoff_envelope(strategy)["cases"]
            for scenario, expected in zip(project["scenario_sets"][0]["scenarios"], reference, strict=True):
                actual = run.run(_scenario_from_dict(scenario))
                for name in ("cockpit_w", "cabin_w", "total_w"):
                    self.assertLess(abs(actual[name] - expected[name]), 5e-9)
        project = derive_from_baseline("preset:airliner-78")
        plain = ParametricAdapter(project, project["workflow"])
        explicit = ParametricAdapter(project, {**project["workflow"], "options": {"profile": "handoff_compat"}})
        rows = project["scenario_sets"][0]["scenarios"]
        self.assertEqual(len(rows), 13)
        for row in rows:
            actual = explicit.execute_case(row)
            self.assertEqual(actual["final_totals"], plain.execute_case(row)["final_totals"])
            self.assert_balance(actual)

    def assert_balance(self, case: Row) -> None:
        """Reconstruct each zone separately from sources and directed transfers."""
        sankey = case["sankey"]
        self.assertTrue(sankey["balance"]["passed"])
        self.assertAlmostEqual(case["final_totals"]["partition_conservation_w"], 0.)
        for zone, total in case["final_totals"]["by_zone"].items():
            value = fsum(source["by_zone"][zone] for source in sankey["sources"])
            for transfer in sankey["transfers"]:
                value += transfer["heat_w"] * ((transfer["to_zone"] == zone) - (transfer["from_zone"] == zone))
            self.assertAlmostEqual(value, total)
        if "segment_breakdown" in case["final_totals"]:
            self.assertAlmostEqual(fsum(row["total_w"] for row in case["final_totals"]["segment_breakdown"].values()),
                                   case["total_w"])

    def test_display_aircraft_envelopes_and_missions(self) -> None:
        """Balance all 25 cases in each profile and verify every mission knot on the default time grid."""
        projects = {p["id"]: p["default_project"] for p in parametric_catalog()["presets"]}
        for key in ("preset:bizjet-4zone", "preset:supersonic-demo", "preset:widebody-280"):
            self.assertIn(key, set(projects))
            project = projects[key]
            for profile in ("handoff_compat", "ch3_steady_full", "ch3_transient"):
                run = ParametricAdapter(project, {**project["workflow"], "options": {"profile": profile}})
                for group in project["scenario_sets"]:
                    for scenario in group["scenarios"]:
                        with self.subTest(aircraft=key, profile=profile, scenario=scenario["id"]):
                            case = run.execute_case(scenario)
                            self.assert_balance(case)
                            if scenario["mode"] == "flight":
                                self.assertGreater(scenario["cabin_pressure_pa"], 0.)
                                self.assertLess(scenario["cabin_pressure_pa"], 101325.)
                            balance = case["sankey"]["balance"]
                            self.assertEqual(set(balance["zone_residuals_w"]), set(case["final_totals"]["by_zone"]))
                            self.assertLessEqual(abs(balance["residual_w"]), 1e-4)
                            for residual in balance["zone_residuals_w"].values():
                                self.assertLessEqual(abs(residual), 1e-4)
                            if profile != "handoff_compat":
                                for table in ("internal_radiations_by_id", "anti_icing_by_id", "leakage_by_id",
                                              "bulkhead_edge_by_id"):
                                    self.assertTrue(case["physical_outputs"][table])
                            if profile == "ch3_transient" and scenario.get("profile"):
                                points = case["transient_series"]["points"]
                                self.assertEqual([p["time_s"] for p in points], list(range(0, 3601, 60)))
                                self.assertTrue(all(isfinite(v) for p in points for v in p.values()))
                                self.assertGreater(len({p["cabin_temp_c"] for p in points}), 2)
                                self.assertGreater(len({p["total_heat_w"] for p in points}), 2)
                                for knot in scenario["profile"]:
                                    self.assertAlmostEqual(points[knot["time_s"] // 60]["outer_temp_c"],
                                                           knot["outer_temp_c"])

    def test_profiles_and_compaction(self) -> None:
        """Keep the model immutable and retain histories only in the focused detail and run store."""
        app = WorkflowApplication(builtin_workflow_registry())
        project = derive_from_baseline("preset:airliner-78")
        original = deepcopy(project)
        base = solve(project, {"profile": "handoff_compat"})
        steady = solve(project, {"profile": "ch3_steady_full"})
        self.assertNotEqual(steady["total_w"], base["total_w"])
        self.assert_balance(steady)
        physical = steady["physical_outputs"]
        for sid, balance in physical["skin_balances_by_id"].items():
            row = physical["segments"][sid]
            self.assertAlmostEqual(balance["wall_w_m2"], row["heat_w"] / row["area_m2"], delta=1e-4)
        for source in (project, historical()):
            graph = {**source["workflow"], "options": {"profile": "ch3_transient",
                     "transient_config": {"duration_s": 120, "dt_s": 30}}}
            source = {**source, "scenario_sets": [deepcopy(source["scenario_sets"][0])]}
            source["scenario_sets"][0]["scenarios"] = source["scenario_sets"][0]["scenarios"][:2]
            result = app.calculate({"project": source, "workflow": graph}, retain=True)
            detail = result["active_case_detail"]
            self.assertTrue(detail["sankey"]["balance"]["passed"])
            series = detail["transient_series"]
            self.assertEqual(series["solver"], "implicit_fdm_profile")
            self.assertEqual(len(series["points"]), 5)
            self.assertTrue(all(isfinite(value) for point in series["points"] for value in point.values()))
            self.assertEqual(series["summary"]["final_cabin_c"], series["points"][-1]["cabin_temp_c"])
            for row in result["cases"]:
                self.assertNotIn("points", row.get("transient_series", {}))
            self.assertEqual(len(app.cache.get(result["run_id"]).result["cases"][1]["transient_series"]["points"]), 5)
        self.assertEqual(original, project)

    def test_switches(self) -> None:
        """Isolate each switched term from unaffected thermal channels."""
        project = derive_from_baseline("handoff-cabin-20261220")
        project["model"]["internal_loads"][0]["equipment_w"] = 200.
        base = solve(project, {})
        for switch, names in (("wall", ("net_skin", "rib")), ("floor", ("floor",)),
                              ("partitions", ("bulkhead_ext",)), ("glazing_conduction", ("glazing",)),
                              ("solar_radiation", ("solar",)), ("equipment", ("internal",)),
                              ("personnel", ("internal",))):
            with self.subTest(switch=switch):
                case = solve(project, {"switches": {switch: False}})
                self.assert_balance(case)
                self.assertNotEqual(base["total_w"], case["total_w"])
                for source in case["sankey"]["sources"]:
                    if source["id"] in names and source["id"] != "internal":
                        self.assertEqual(source["total_w"], 0.)
                if switch in ("equipment", "personnel"):
                    key = "equipment_w" if switch == "equipment" else "people_w"
                    self.assertTrue(all(row[key] == 0 for row in case["physical_outputs"]["internal_loads_by_id"].values()))

    def test_auxiliary_loads(self) -> None:
        """Credit only inward heat, separate edge fins, and expose signed kernel diagnostics."""
        project = derive_from_baseline("preset:airliner-78")
        model = project["model"]
        zone = model["zones"][0]["id"]
        model.update(internal_radiations=[dict(id="r", zone_id=zone, area_m2=2., t_source_c=42., t_target_c=24.)],
                     deicing_systems=[dict(id="d", zone_id=zone, type="electric_film", inward_fraction=.25)],
                     leakage_paths=[dict(id="l", zone_id=zone, direction="outflow", cabin_volume_m3=40.)])
        partition = next(p for p in model["partitions"] if p.get("left_zone_id") and p.get("right_zone_id"))
        partition.update(perimeter_m=4., metal_thickness_m=.002, metal_conductivity_w_m_k=130.)
        model["internal_loads"].append(dict(zone_id=zone, people_count=2, per_person_w=80., equipment_w=0.,
                                           rated_power_w=500., efficiency=.2, duty_cycle=.5, activity_level="light"))
        graph = {**project["workflow"], "options": {"profile": "ch3_steady_full"}}
        run = ParametricAdapter(project, graph)
        for row in project["scenario_sets"][0]["scenarios"]:
            case = run.execute_case({**row, "deicing_active": True, "electric_heat_power_w": 400.,
                                     "leak_mass_flow_kg_s": .01, "leak_boundary_temp_c": 0.,
                                     "occupancy_fraction": .5, "avionics_load_fraction": .5})
            self.assert_balance(case)
            phys = case["physical_outputs"]
            self.assertEqual(phys["anti_icing_by_id"]["d"]["heat_w"], 100.)
            self.assertGreater(phys["leakage_by_id"]["l"]["allowable_american_kg_s"], 0.)
            self.assertGreater(phys["internal_radiations_by_id"]["r"]["heat_w"], 0.)
            self.assertIn("舱内温度", {s["label"] for s in case["node_traces"]["leakage"]["substitutions"]})
            self.assertIn("inward_fraction", phys["anti_icing_by_id"]["d"])
            self.assertTrue(all(abs(r) <= 1e-4 for r in case["sankey"]["balance"]["zone_residuals_w"].values()))
            last = list(phys["internal_loads_by_id"].values())[-1]
            self.assertEqual((last["people_w"], last["equipment_w"], last["latent_w"]), (80., 100., 60.))
            for key in ("anti_icing", "internal_radiation", "leakage", "bulkhead_edge"):
                self.assertIn(key, {source["id"] for source in case["sankey"]["sources"]})
                self.assertIn("<math", case["node_traces"][key]["formula_mathml"])

    def test_historical_switches(self) -> None:
        """Exercise independent v2 conduction and solar bypasses before DAG evaluation."""
        project = historical()
        row = _scenario_from_dict(project["scenario_sets"][0]["scenarios"][0])
        for switch, fields in (("wall", ("skin_band", "frame_stringer")), ("floor", ("floor",)),
                               ("partitions", ("endwall",)), ("glazing_conduction", ("glazing",)),
                               ("solar_radiation", ("solar",)), ("personnel", ("personnel",))):
            graph = {**project["workflow"], "options": {"switches": {switch: False}}}
            case = HandoffRun(project, graph).run(row)
            for key in fields:
                self.assertEqual(case["physical_outputs"][key], 0., key)
            self.assertTrue(case["sankey"]["balance"]["passed"])
            self.assertAlmostEqual(case["node_traces"]["n20"]["outputs"][0]["value"], case["total_w"])

    def test_handoff_hardware(self) -> None:
        """Collect v2 hardware before the balance and preserve it in wrapped v3 projects."""
        project = historical()
        project["aircraft"].update(
            deicing_systems=[dict(id="film", zone_id="cockpit", type="electric_wire", inward_fraction=.2)],
            leakage_paths=[dict(id="seal", zone_id="cabin", direction="inflow")],
            internal_radiations=[dict(id="r", zone_id="cabin", area_m2=1., t_source_c=40., t_target_c=24.)])
        project["workflow"]["options"] = {"profile": "ch3_steady_full"}
        rows = project["scenario_sets"][0]["scenarios"]
        for row in rows:
            row.update(deicing_active=True, electric_heat_power_w=100., leak_mass_flow_kg_s=.01, leak_boundary_temp_c=0.)
        run = HandoffRun(project, project["workflow"])
        for row in rows:
            case = run.run(_scenario_from_dict(row))
            self.assertEqual(case["anti_icing_applied_w"], 20.)
            self.assertTrue(case["sankey"]["balance"]["passed"])
            self.assertEqual(case["final_totals"]["total_w"], case["total_w"])
            self.assertAlmostEqual(case["node_traces"]["n20"]["outputs"][0]["value"], case["total_w"])
            for zone in ("cockpit_w", "cabin_w"):
                self.assertAlmostEqual(fsum(source[zone] for source in case["sankey"]["sources"]), case[zone])
        project.update(schema_version=3, domain_id="thermal_cabin", physics_profile="handoff_20261220_v1",
                       model=project.pop("aircraft"))
        result = WorkflowApplication(builtin_workflow_registry()).calculate(
            {"project": project, "scenario_id": rows[-1]["id"], "single_case_only": True})
        self.assertEqual(result["cases"][0]["total_w"], case["total_w"])

    def test_methods_and_profiles(self) -> None:
        """Exercise plate regimes, supply air, cavity flow, secondary absorption and profile interpolation."""
        project = derive_from_baseline("handoff-cabin-20261220")
        segment = project["model"]["segments"][0]
        segment["wall"]["ventilation"] = dict(channel_width_m=.5, flow_length_m=1., flow_direction="supply",
                                               thickness_m=.02)
        segment["wall"]["net_skin"]["inner_gap"].update(orientation="inclined", tilt_deg=30., cavity_height_m=.65)
        window = segment["windows"][0]
        window.update(optical_layers=[dict(tau=.6, rho=.2), dict(tau=.7, rho=.1)], secondary_inward_fraction=.3)
        scenario = dict(mode="flight", mach=.5, altitude_m=1000., vent_gap_flow_kg_s=.05,
                        vent_gap_inlet_temp_c=14., supply_flow_kg_h=300.,
                        profile_points=[dict(time_s=0., outer_temp_c=40.), dict(time_s=120., outer_temp_c=10.)])
        options = dict(profile="ch3_transient", methods=dict(interior_h="cabin_flow_3_73"),
                       transient_config=dict(duration_s=120., dt_s=30.))
        case = solve(project, options, **scenario)
        self.assert_balance(case)
        physical = case["physical_outputs"]
        self.assertGreater(physical["windows_by_id"][window["id"]]["secondary_inward_w"], 0.)
        gap = physical["segments"][segment["id"]]["gap_solver"]["ventilation"]
        self.assertEqual(gap["flow_mass_kg_s"], .05)
        self.assertIn("ventilated_gap", case["node_traces"].keys())
        self.assertIn("glazing_optics", case["node_traces"].keys())
        self.assertIn("transient", case["node_traces"].keys())
        self.assertEqual(case["transient_series"]["points"][2]["outer_temp_c"], 25.)
        options["methods"].update(exterior_h="laminar_plate_3_76")
        laminar = solve(project, options, **scenario)
        self.assertNotEqual(case["outer_temp_c"], laminar["outer_temp_c"])
        self.assert_balance(laminar)
        for method in ("adiabatic_recovery", "adiabatic_radiation_3_68", "coupled_balance_3_67"):
            self.assert_balance(solve(project, {"methods": {"skin_boundary": method}}, **scenario))

    def test_scenario_extensions(self) -> None:
        """Preserve scenario-owned inputs independently from installed aircraft data."""
        row = historical()["scenario_sets"][0]["scenarios"][0]
        extra = dict(sky_effective_temp_k=230., ground_temp_k=290., ground_wind_speed_m_s=2., supply_flow_kg_h=240.,
                     vent_gap_flow_kg_s=.05, vent_gap_inlet_temp_c=15., deicing_active=False, jet_mass_flow_kg_s=.01,
                     jet_inlet_temp_c=75., electric_heat_power_w=50., leak_mass_flow_kg_s=.003,
                     leak_boundary_temp_c=-10., occupancy_fraction=.5, avionics_load_fraction=.7,
                     profile_points=[dict(time_s=0., ambient_c=20.)], transient_excitation="profile", cooling_capacity_w=100.)
        scenario = _scenario_from_dict({**row, **extra})
        self.assertEqual({name: getattr(scenario, name) for name in extra}, extra)

    def test_metadata_and_named_loads(self) -> None:
        """Cover the complete typed catalog and isolate older named personnel and equipment entries."""
        for entity in vars(entities).values():
            if isinstance(entity, type) and is_dataclass(entity):
                self.assertFalse({f.name for f in fields(entity)} - FIELD_METADATA.keys())
        project = parametric_catalog()["presets"][1]["default_project"]
        base = solve(project, {})
        for switch, heat in (("personnel", 232.), ("equipment", 4200.)):
            case = solve(project, {"switches": {switch: False}})
            self.assertAlmostEqual(base["total_w"] - case["total_w"], heat)
            self.assert_balance(case)

    def test_rated_power_and_jet(self) -> None:
        """Accept equipment rows without artificial personnel and retain only cabin-directed heat."""
        project = derive_from_baseline("preset:airliner-78")
        model = project["model"]
        zone = model["zones"][0]["id"]
        model["internal_loads"] = [dict(zone_id=zone, rated_power_w=500., efficiency=.35, duty_cycle=.5,
                                        cooling_routing="exhausted", people_count=None, cold_factor=None)]
        resolved_alt = resolve_vnext_model(model)
        self.assertTrue(resolved_alt["valid"], resolved_alt["diagnostics"])
        model["deicing_systems"] = [dict(id="jet", zone_id=zone, type="hot_air_jet", heat_area_m2=.3)]
        options = {"profile": "ch3_steady_full"}
        case = solve(project, options, deicing_active=True, jet_mass_flow_kg_s=.02, jet_inlet_temp_c=90.)
        self.assert_balance(case)
        load = case["physical_outputs"]["internal_loads_by_id"]["internal:0"]
        self.assertEqual((load["equipment_w"], load["exhausted_w"]), (0., 162.5))
        self.assertGreater(case["anti_icing_w"], 0.)
        self.assertEqual(solve(project, options, deicing_active=False)["anti_icing_w"], 0.)

        # P2-3 -> P1: explicit null on optional cold_factor/temperature_slope_w_k validates AND solves cleanly
        # in both ch3_steady_full and handoff_compat (defaulting slope=0, cold_factor=1), while explicit 0.0 is preserved.
        model["internal_loads"] = [dict(zone_id=zone, people_count=2, per_person_w=100., equipment_w=50.,
                                        cold_factor=None, temperature_slope_w_k=None)]
        self.assertTrue(resolve_vnext_model(model)["valid"])
        for profile in ("ch3_steady_full", "handoff_compat"):
            c_cold = solve(project, {"profile": profile}, cold=True, cabin_c=20.)
            load_cold = c_cold["physical_outputs"]["internal_loads_by_id"]["internal:0"]
            self.assertAlmostEqual(load_cold["people_w"], 200.0, places=9)
            self.assertAlmostEqual(load_cold["equipment_w"], 50.0, places=9)
        model["internal_loads"] = [dict(zone_id=zone, people_count=2, per_person_w=100., equipment_w=50.,
                                        cold_factor=0.0, temperature_slope_w_k=0.0)]
        self.assertTrue(resolve_vnext_model(model)["valid"])
        for profile in ("ch3_steady_full", "handoff_compat"):
            c_zero = solve(project, {"profile": profile}, cold=True, cabin_c=20.)
            load_zero = c_zero["physical_outputs"]["internal_loads_by_id"]["internal:0"]
            self.assertAlmostEqual(load_zero["people_w"], 0.0, places=9)
            self.assertAlmostEqual(load_zero["equipment_w"], 50.0, places=9)
        model["internal_loads"] = [dict(zone_id=zone, people_count=1, per_person_w=100., equipment_w=0.,
                                        cold_factor=-0.2)]
        self.assertFalse(resolve_vnext_model(model)["valid"])

    def test_transient_equilibrium(self) -> None:
        """A balanced steady initial state remains fixed until the first forcing change."""
        project = derive_from_baseline("preset:airliner-78")
        options = {"profile": "ch3_transient"}
        base = solve(project, options)
        series = solve(project, options, cooling_capacity_w=base["total_w"])["transient_series"]
        self.assertAlmostEqual(series["summary"]["delta_t_cabin_k"], 0.)
        self.assertAlmostEqual(series["points"][0]["total_heat_w"], 0.)

    def test_solver_selection(self) -> None:
        """Use all three time integrators on the original non-vnext model."""
        project = next(p["default_project"] for p in parametric_catalog()["presets"] if p["id"] == "preset:airliner-78")
        for method in ("lumped_bi_lt_01", "insulated_series_bi_gt_01", "implicit_fdm_profile"):
            case = solve(project, {"switches": {"transient": True}, "methods": {"transient_solver": method}})
            self.assert_balance(case)
            self.assertEqual(case["transient_series"]["solver"], method)
            self.assertEqual(case["transient_series"]["points"][-1]["time_s"], 3600.)
