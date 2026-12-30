"""Regression tests for Track 1 backend remediation (P0-01, P0-02, P0-05, P1-05..P1-09)."""

from __future__ import annotations

import hashlib
import http.client
import json
import math
import shutil
import threading
import unittest
import xml.etree.ElementTree as ET
from copy import deepcopy
from io import BytesIO
from pathlib import Path
from unittest.mock import patch
from zipfile import ZipFile

from temperature_load.blueprint import build_airframe_geometry_ir, detect_blender, render_airframe_blueprint
from temperature_load.blueprint.blender_generator import (
    CACHE_ROOT,
    COMPLETE_MARKER,
    _is_valid_artifact,
    cache_slot_name,
    resolve_cached_asset,
)
from temperature_load.domains.thermal_cabin.atmosphere import generate_handoff_envelope_scenarios, resolve_operating_point
from temperature_load.domains.thermal_cabin.entities import ParametricCabinModel
from temperature_load.domains.thermal_cabin.pack import ParametricAdapter
from temperature_load.domains.thermal_cabin.parametric_run import ParametricCabinRun
from temperature_load.domains.thermal_cabin.presets import regional_4zone_preset
from temperature_load.domains.thermal_cabin.vnext import derive_from_baseline
from temperature_load.domains.thermal_cabin.vnext.adapter import HANDOFF
from temperature_load.handoff import calculate_handoff_case, flight_skin
from temperature_load.project_io import load_project
from temperature_load.server import _bind_server
from temperature_load.workflow_application import HandoffRun
from temperature_load.workflow_parameters import _scenario_from_dict


class RemediationOperatingPointTests(unittest.TestCase):
    """Verify P0-01, P0-02, P0-05, and P1-05 operating-point & trace fixes."""

    def test_p0_01_handoff_scenario_preserves_vnext_fields_and_resolves_op(self) -> None:
        """Legacy HandoffScenario preserves vNext fields and applies unified operating point."""
        row = {
            "id": "air-isa-0-fixed",
            "label": "空中 ISA | 0 m",
            "weather": "ISA",
            "mode": "flight",
            "altitude_m": 0,
            "ambient_c": 15.0,
            "mach": 0.38,
            "cold": False,
            "cabin_c": 24.0,
            "ambient_mode": "isa_offset",
            "isa_delta_c": 0.0,
            "speed_mode": "mach",
            "speed_value": 0.38,
            "recovery_factor_mode": "fixed",
            "recovery_factor": 0.18,
            "skin_mode": "recovery",
            "solar_mode": "specified",
            "solar_irradiance_w_m2": 950.0,
            "cabin_temp_overrides_c": {"cockpit": 22.0},
        }
        sc = _scenario_from_dict(row)
        for key in (
            "ambient_mode", "isa_delta_c", "speed_mode", "speed_value",
            "recovery_factor_mode", "recovery_factor", "skin_mode",
            "solar_mode", "solar_irradiance_w_m2", "cabin_temp_overrides_c",
        ):
            self.assertEqual(getattr(sc, key), row[key], key)

        case = calculate_handoff_case(sc)
        expected_skin = (15.0 + 273.15) * (1.0 + 0.18 * 0.38 ** 2) - 273.15
        self.assertAlmostEqual(expected_skin, 22.4895948, places=6)
        self.assertAlmostEqual(case["t_skin_c"], expected_skin, places=6)
        self.assertAlmostEqual(case["q_solar_w_m2"], 950.0, places=9)
        self.assertIn("operating_point", case)
        self.assertAlmostEqual(case["operating_point"]["recovery_factor_effective"], 0.18, places=12)

        # All-None vNext fields must preserve exact legacy flight_skin() path.
        legacy = _scenario_from_dict({
            "id": "air-isa-0-legacy",
            "label": "空中 ISA | 0 m",
            "weather": "ISA",
            "mode": "flight",
            "altitude_m": 0,
            "ambient_c": 15.0,
            "mach": 0.38,
            "cold": False,
            "cabin_c": 24.0,
        })
        legacy_case = calculate_handoff_case(legacy)
        self.assertAlmostEqual(legacy_case["t_skin_c"], flight_skin(15.0, 0, 0.38, False), places=12)
        self.assertNotIn("operating_point", legacy_case)

        # Omitted ambient_c / mach can also be derived when vNext fields are supplied.
        derived = _scenario_from_dict({
            "id": "air-isa-derived",
            "label": "空中 ISA 推导",
            "mode": "flight",
            "altitude_m": 0,
            "cabin_c": 24.0,
            "ambient_mode": "isa_offset",
            "isa_delta_c": 0.0,
            "speed_mode": "mach",
            "speed_value": 0.38,
            "recovery_factor_mode": "fixed",
            "recovery_factor": 0.18,
        })
        self.assertAlmostEqual(derived.ambient_c, 15.0, places=12)
        self.assertAlmostEqual(derived.mach, 0.38, places=12)

    def test_p0_02_unified_op_propagates_to_all_branches_without_mutation(self) -> None:
        """CompiledAircraft and v3 parametric paths propagate resolved ambient/solar everywhere."""
        raw_scenario = {
            "id": "isa-override-check",
            "mode": "flight",
            "altitude_m": 11000.0,
            "ambient_mode": "isa_offset",
            "isa_delta_c": 0.0,
            "ambient_c": -37.0,  # stale caller value that MUST be overridden by ISA -56.5°C
            "mach": 0.79,
            "recovery_factor_mode": "fixed",
            "recovery_factor": 0.18,
            "cabin_c": 24.0,
        }
        snapshot = deepcopy(raw_scenario)
        opts = {
            "profile": "ch3_transient",
            "methods": {"skin_boundary": "handoff_table"},
            "switches": {"leakage": True, "transient": True},
            "transient_config": {"initial_temp_mode": "ambient", "duration_s": 60.0, "dt_s": 30.0},
        }
        expected_ambient = -56.5
        expected_skin = (expected_ambient + 273.15) * (1.0 + 0.18 * 0.79 ** 2) - 273.15

        # 1. CompiledAircraft (vnext-1) path.
        project = derive_from_baseline(HANDOFF)
        project["model"]["leakage_paths"] = [
            {"id": "door-leak", "zone_id": "cabin", "mass_flow_kg_s": 0.05, "direction": "inflow"},
        ]
        project["workflow"]["options"] = opts
        adapter = ParametricAdapter(project, project["workflow"])
        case_vnext = adapter.execute_case(raw_scenario)
        self.assertEqual(raw_scenario, snapshot)
        self.assertAlmostEqual(case_vnext["outer_temp_c"], expected_skin, places=9)
        leak_row = case_vnext["physical_outputs"]["leakage_by_id"]["door-leak"]
        self.assertAlmostEqual(leak_row["boundary_c"], expected_ambient, places=9)
        t0_pts = case_vnext["transient_series"]["points"][0]
        self.assertAlmostEqual(t0_pts["cabin_temp_c"], expected_ambient, places=9)

        # Also verify coupled/radiative skin_boundary resolves -56.5°C ambient (never stale -37°C).
        rad_project = derive_from_baseline(HANDOFF)
        rad_project["model"]["leakage_paths"] = [
            {"id": "door-leak", "zone_id": "cabin", "mass_flow_kg_s": 0.05, "direction": "inflow"},
        ]
        rad_project["workflow"]["options"] = {
            **opts,
            "methods": {"skin_boundary": "adiabatic_radiation_3_68"},
        }
        rad_case = ParametricAdapter(rad_project, rad_project["workflow"]).execute_case(raw_scenario)
        self.assertAlmostEqual(rad_case["physical_outputs"]["operating_point"]["ambient_c"], expected_ambient, places=9)
        self.assertAlmostEqual(rad_case["physical_outputs"]["leakage_by_id"]["door-leak"]["boundary_c"], expected_ambient, places=9)
        self.assertAlmostEqual(rad_case["transient_series"]["points"][0]["cabin_temp_c"], expected_ambient, places=9)

        # 2. Non-CompiledAircraft v3 ParametricCabinModel path.
        base_model = regional_4zone_preset()
        v3_model = ParametricCabinModel.from_dict({
            **base_model.to_dict(),
            "leakage_paths": [
                {"id": "door-leak", "zone_id": base_model.zones[0].id, "mass_flow_kg_s": 0.05, "direction": "inflow"},
            ],
        })
        runner = ParametricCabinRun(v3_model, physics_options=opts)
        case_v3 = runner.execute_case(raw_scenario)
        self.assertEqual(raw_scenario, snapshot)
        self.assertAlmostEqual(case_v3["outer_temp_c"], expected_skin, places=9)
        self.assertAlmostEqual(case_v3["physical_outputs"]["leakage_by_id"]["door-leak"]["boundary_c"], expected_ambient, places=9)
        self.assertAlmostEqual(case_v3["transient_series"]["points"][0]["cabin_temp_c"], expected_ambient, places=9)
        self.assertGreater(case_v3["physical_outputs"]["solar_irradiance_w_m2"], 500.0)
        self.assertIn("operating_point", case_v3["physical_outputs"])

    def test_p0_05_batch_generator_uses_resolved_recovery_mode(self) -> None:
        """Generator selects cabin setpoint from resolved skin_c under fixed recovery factor."""
        rows = generate_handoff_envelope_scenarios(
            {
                "mach_profile": "cruise_max",
                "cabin_preset": "case2_21_27",
                "recovery_factor_mode": "fixed",
            },
            recovery_factor=0.18,
        )
        air_0 = next(r for r in rows if r["id"] == "air-ISA-0")
        self.assertEqual(air_0["recovery_factor_mode"], "fixed")
        self.assertAlmostEqual(air_0["recovery_factor"], 0.18, places=12)
        self.assertEqual(air_0["cabin_c"], 21.0)

        with _bind_server(0) as server:
            server.workflow_plugins = []
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                conn = http.client.HTTPConnection("127.0.0.1", server.server_port)
                body = json.dumps({
                    "mach_profile": "cruise_max",
                    "cabin_preset": "case2_21_27",
                    "recovery_factor_mode": "fixed",
                    "recovery_factor": 0.18,
                }).encode("utf-8")
                conn.request("POST", "/api/aircraft/scenarios/generate-handoff", body, {"Content-Type": "application/json"})
                resp = conn.getresponse()
                data = json.loads(resp.read().decode("utf-8"))
                conn.close()
                self.assertEqual(resp.status, 200)
                row_http = next(r for r in data["scenarios"] if r["id"] == "air-ISA-0")
                self.assertEqual(row_http["cabin_c"], 21.0)

                for bad_rf in (2.5, -0.1, True):
                    conn = http.client.HTTPConnection("127.0.0.1", server.server_port)
                    conn.request(
                        "POST",
                        "/api/aircraft/scenarios/generate-handoff",
                        json.dumps({"recovery_factor_mode": "fixed", "recovery_factor": bad_rf}).encode("utf-8"),
                        {"Content-Type": "application/json"},
                    )
                    resp = conn.getresponse()
                    resp.read()
                    conn.close()
                    self.assertEqual(resp.status, 422, bad_rf)
            finally:
                server.shutdown()
                server.server_close()
                thread.join(timeout=2)

    def test_p1_05_adiabatic_recovery_trace_uses_lumped_f_and_r_equiv(self) -> None:
        """Unified adiabatic_recovery trace displays f and r_equiv instead of 0.2 * r * Ma^2."""
        project = derive_from_baseline(HANDOFF)
        project["workflow"]["options"] = {"methods": {"skin_boundary": "adiabatic_recovery"}}
        adapter = ParametricAdapter(project, project["workflow"])
        scenario = {
            "id": "rec-8k",
            "mode": "flight",
            "altitude_m": 8000.0,
            "ambient_mode": "isa_offset",
            "isa_delta_c": 0.0,
            "speed_mode": "mach",
            "speed_value": 0.79,
            "recovery_factor_mode": "fixed",
            "recovery_factor": 0.18,
            "cabin_c": 24.0,
        }
        case = adapter.execute_case(scenario)
        expected_skin = (-37.0 + 273.15) * (1.0 + 0.18 * 0.79 ** 2) - 273.15
        self.assertAlmostEqual(expected_skin, -10.4713813, places=6)
        self.assertAlmostEqual(case["outer_temp_c"], expected_skin, places=6)

        trace = case["node_traces"]["boundary"]
        self.assertIn("f", trace["formula_text"])
        self.assertNotIn("0.2 r", trace["formula_text"])
        by_name = {item["name"]: item for item in trace["inputs"]}
        self.assertEqual(by_name["recovery_factor"]["symbol"], "f")
        self.assertAlmostEqual(by_name["recovery_factor"]["value"], 0.18, places=12)
        self.assertAlmostEqual(by_name["r_equiv"]["value"], 0.9, places=12)
        recomputed = (by_name["ambient_c"]["value"] + 273.15) * (1.0 + by_name["recovery_factor"]["value"] * by_name["mach"]["value"] ** 2) - 273.15
        self.assertAlmostEqual(recomputed, case["outer_temp_c"], places=9)

        # Legacy non-unified scenario still emits classic 0.2 * r * Ma^2.
        legacy_case = adapter.execute_case({
            "id": "rec-legacy",
            "mode": "flight",
            "altitude_m": 8000.0,
            "ambient_c": -37.0,
            "mach": 0.79,
            "recovery_factor": 0.89,
            "cabin_c": 24.0,
        })
        legacy_trace = legacy_case["node_traces"]["boundary"]
        self.assertIn("0.2 r", legacy_trace["formula_text"])

    def test_p0_r2_01_handoff_specified_skin_and_zone_overrides(self) -> None:
        """Handoff preserves skin_c, honors skin_mode='specified', and applies zone temperature overrides."""
        specified_row = {
            "id": "spec-skin-35",
            "label": "指定蒙皮 35C",
            "weather": "ISA",
            "mode": "flight",
            "altitude_m": 6000,
            "ambient_c": -24.0,
            "mach": 0.63,
            "cold": False,
            "cabin_c": 24.0,
            "skin_mode": "specified",
            "skin_c": 35.0,
        }
        sc_spec = _scenario_from_dict(specified_row)
        self.assertEqual(sc_spec.skin_c, 35.0)
        case_spec = calculate_handoff_case(sc_spec)
        self.assertAlmostEqual(case_spec["t_skin_c"], 35.0, places=9)

        # Also works when skin_boundary='ground_envelope_v1'.
        case_spec_override = calculate_handoff_case(sc_spec, controls={"skin_boundary": "ground_envelope_v1"})
        self.assertAlmostEqual(case_spec_override["t_skin_c"], 35.0, places=9)

        # Zone temperature overrides must actually change cockpit vs cabin thermal loads.
        base_row = {
            "id": "zone-ov-base",
            "label": "分舱覆写基准",
            "weather": "ISA",
            "mode": "flight",
            "altitude_m": 6000,
            "ambient_c": -24.0,
            "mach": 0.63,
            "cold": False,
            "cabin_c": 24.0,
        }
        base_case = calculate_handoff_case(_scenario_from_dict(base_row))
        ov_case = calculate_handoff_case(_scenario_from_dict({
            **base_row,
            "cabin_temp_overrides_c": {"cockpit": 20.0, "cabin": 26.0},
        }))
        self.assertIn("zone_temperatures", ov_case)
        self.assertEqual(ov_case["zone_temperatures"]["cockpit"], 20.0)
        self.assertEqual(ov_case["zone_temperatures"]["cabin"], 26.0)
        # Warmer cabin loses more heat (more negative structural heat) while cooler cockpit has higher structural heat.
        self.assertGreater(ov_case["structural_cockpit_w"], base_case["structural_cockpit_w"])
        self.assertLess(ov_case["structural_cabin_w"], base_case["structural_cabin_w"])
        self.assertNotAlmostEqual(ov_case["branches_w"]["floor"], base_case["branches_w"]["floor"], places=3)
        self.assertNotAlmostEqual(ov_case["personnel_w"]["cockpit"], base_case["personnel_w"]["cockpit"], places=3)
        self.assertNotAlmostEqual(ov_case["personnel_w"]["cabin"], base_case["personnel_w"]["cabin"], places=3)
        b4_base = base_case["detail_breakdown"]["partitions"]["B4"]["total_w"]
        b4_ov = ov_case["detail_breakdown"]["partitions"]["B4"]["total_w"]
        b26_base = base_case["detail_breakdown"]["partitions"]["B26"]["total_w"]
        b26_ov = ov_case["detail_breakdown"]["partitions"]["B26"]["total_w"]
        self.assertNotAlmostEqual(b4_ov, b4_base, places=3)
        self.assertNotAlmostEqual(b26_ov, b26_base, places=3)
        glz_base = {g["id"]: g["heat_w"] for g in base_case["detail_breakdown"]["glazing_conduction"]}
        glz_ov = {g["id"]: g["heat_w"] for g in ov_case["detail_breakdown"]["glazing_conduction"]}
        self.assertGreater(glz_ov["windshield"], glz_base["windshield"])
        self.assertLess(glz_ov["cabin"], glz_base["cabin"])

        # zone_temperatures takes precedence over cabin_temp_overrides_c.
        prec_case = calculate_handoff_case(_scenario_from_dict({
            **base_row,
            "cabin_temp_overrides_c": {"cockpit": 18.0, "cabin": 26.0},
            "zone_temperatures": {"cockpit": 22.0},
        }))
        self.assertEqual(prec_case["zone_temperatures"]["cockpit"], 22.0)
        self.assertEqual(prec_case["zone_temperatures"]["cabin"], 26.0)

    def test_p0_r2_02_handoff_skin_band_offset_uses_unified_recovery(self) -> None:
        """Handoff skin_band local +5C offset uses unified recovery (f=0.18), not legacy table."""
        project = load_project(Path("examples/handoff_cabin_20261220.json"))
        workflow = deepcopy(project["workflow"])
        edge = next(item for item in workflow["edges"] if item["id"] == "e17_07")
        workflow["nodes"].append({
            "id": "bias_band",
            "type": "transform.temperature_bias",
            "config": {"offset_k": 5.0},
        })
        workflow["edges"].append({"id": "bias_band_in", "from": edge["from"], "to": "bias_band.input"})
        edge["from"] = "bias_band.output"
        sc = _scenario_from_dict({
            "id": "air-isa-0-band-offset",
            "label": "空中 ISA | 0 m",
            "weather": "ISA",
            "mode": "flight",
            "altitude_m": 0.0,
            "ambient_c": 15.0,
            "mach": 0.38,
            "cold": False,
            "cabin_c": 24.0,
            "ambient_mode": "isa_offset",
            "isa_delta_c": 0.0,
            "speed_mode": "mach",
            "speed_value": 0.38,
            "recovery_factor_mode": "fixed",
            "recovery_factor": 0.18,
        })
        run = HandoffRun(project, workflow)
        case = run.run(sc)
        expected_base = (15.0 + 273.15) * (1.0 + 0.18 * 0.38 ** 2) - 273.15
        self.assertAlmostEqual(expected_base, 22.4895948, places=6)
        self.assertAlmostEqual(case["t_skin_c"], expected_base, places=5)
        eff = case["physical_outputs"]["effective_boundaries"]
        self.assertAlmostEqual(eff["skin_c"], expected_base, places=5)
        self.assertAlmostEqual(eff["skin_band_skin_c"], expected_base + 5.0, places=5)
        self.assertTrue(eff["local_boundary_modified"])

    def test_p0_r2_03_compat_branch_uses_effective_scenario_and_solar(self) -> None:
        """Compatibility radiative/coupled/leakage/transient paths use resolved ambient & specified solar."""
        project = load_project(Path("examples/handoff_cabin_20261220.json"))
        project["aircraft"]["leakage_paths"] = [
            {"id": "seal-leak", "zone_id": "cabin", "mass_flow_kg_s": 0.05, "direction": "inflow"},
        ]
        workflow = deepcopy(project["workflow"])
        workflow["options"] = {
            "profile": "ch3_transient",
            "methods": {"skin_boundary": "adiabatic_radiation_3_68"},
            "switches": {"leakage": True, "transient": True},
            "transient_config": {"initial_temp_mode": "ambient", "duration_s": 60.0, "dt_s": 30.0},
        }
        sc = _scenario_from_dict({
            "id": "compat-eff-check",
            "label": "兼容分支统一工况",
            "weather": "ISA",
            "mode": "flight",
            "altitude_m": 11000.0,
            "ambient_c": -37.0,  # stale caller value; ISA at 11 km is -56.5 C
            "mach": 0.79,
            "cold": False,
            "cabin_c": 24.0,
            "ambient_mode": "isa_offset",
            "isa_delta_c": 0.0,
            "speed_mode": "mach",
            "speed_value": 0.79,
            "recovery_factor_mode": "fixed",
            "recovery_factor": 0.18,
            "solar_mode": "specified",
            "solar_irradiance_w_m2": 612.5,
        })
        case = HandoffRun(project, workflow).run(sc)
        self.assertAlmostEqual(case["ambient_c"], -56.5, places=9)
        self.assertAlmostEqual(case["q_solar_w_m2"], 612.5, places=9)
        self.assertAlmostEqual(case["physical_outputs"]["skin_balance"]["absorbed_solar_w_m2"], 0.2 * 612.5, places=6)
        self.assertAlmostEqual(case["physical_outputs"]["leakage_by_id"]["seal-leak"]["boundary_c"], -56.5, places=9)
        self.assertAlmostEqual(case["transient_series"]["points"][0]["cabin_temp_c"], -56.5, places=9)
        self.assertIn("T_a+273.15", case["physical_outputs"]["skin_balance"]["recovery_formula"].replace(" ", ""))

    def test_p0_r2_04_and_r2_08_ambient_mode_single_resolve_and_kelvin_formula(self) -> None:
        """skin_mode='ambient' triggers unified OP on v3, resolves once per case, and trace includes +273.15."""
        base_model = regional_4zone_preset()
        runner = ParametricCabinRun(base_model)
        v3_case = runner.execute_case({
            "id": "v3-ambient-skin",
            "mode": "flight",
            "altitude_m": 8000.0,
            "ambient_c": -37.0,
            "mach": 0.79,
            "skin_mode": "ambient",
            "cabin_c": 24.0,
        })
        self.assertAlmostEqual(v3_case["outer_temp_c"], -37.0, places=9)
        self.assertEqual(v3_case["physical_outputs"]["outer_temperature_source"], "ambient_c")
        self.assertIn("operating_point", v3_case["physical_outputs"])

        # Verify resolve_operating_point is called ONCE during coupled_balance_3_67 execution.
        project = derive_from_baseline(HANDOFF)
        project["workflow"]["options"] = {"methods": {"skin_boundary": "coupled_balance_3_67"}}
        adapter = ParametricAdapter(project, project["workflow"])
        scenario = {
            "id": "single-resolve-check",
            "mode": "flight",
            "altitude_m": 8000.0,
            "ambient_mode": "isa_offset",
            "isa_delta_c": 0.0,
            "speed_mode": "mach",
            "speed_value": 0.79,
            "recovery_factor_mode": "fixed",
            "recovery_factor": 0.18,
            "cabin_c": 24.0,
        }
        with patch(
            "temperature_load.domains.thermal_cabin.parametric_run.resolve_operating_point",
            wraps=resolve_operating_point,
        ) as spy:
            coupled_case = adapter.execute_case(scenario)
        self.assertEqual(spy.call_count, 1)
        any_balance = next(iter(coupled_case["physical_outputs"]["skin_balances_by_id"].values()))
        self.assertIn("+ 273.15", any_balance["recovery_formula"])
        self.assertIn("- 273.15", any_balance["recovery_formula"])

        # Verify R2-08 Kelvin conversion in compatibility.py adiabatic_recovery trace.
        handoff_proj = load_project(Path("examples/handoff_cabin_20261220.json"))
        handoff_wf = deepcopy(handoff_proj["workflow"])
        handoff_wf["options"] = {"profile": "ch3_steady_full", "methods": {"skin_boundary": "adiabatic_recovery"}}
        rec_sc = _scenario_from_dict({
            "id": "r2-08-trace",
            "label": "R2-08 追踪公式",
            "weather": "ISA",
            "mode": "flight",
            "altitude_m": 8000.0,
            "ambient_c": -37.0,
            "mach": 0.79,
            "cold": False,
            "cabin_c": 24.0,
            "recovery_factor_mode": "fixed",
            "recovery_factor": 0.18,
        })
        rec_case = HandoffRun(handoff_proj, handoff_wf).run(rec_sc)
        env_trace = next(t for t in rec_case["node_traces"].values() if t["node_type"] == "environment.skin_solar")
        self.assertIn("T_a+273.15", env_trace["formula_text"])
        self.assertIn("273.15", env_trace["formula_mathml"])


class RemediationIRAndBlenderTests(unittest.TestCase):
    """Verify P1-06/07 canonical IR digest, P1-08 Blender caching/sections, and P1-09 DOCX embedding."""

    def test_p1_06_07_envelope_controls_zero_values_and_canonical_digest(self) -> None:
        """Honor enabled flags, upsweep=0, span_m, shape factors, bounds aliases, and pure-geometry digest."""
        base = derive_from_baseline(HANDOFF)
        ir_base = build_airframe_geometry_ir(base)
        b = ir_base["bounds"]
        self.assertEqual(b["x_min_m"], b["min"][0])
        self.assertEqual(b["x_max_m"], b["max"][0])
        self.assertEqual(b["y_min_m"], b["min"][1])
        self.assertEqual(b["y_max_m"], b["max"][1])
        self.assertEqual(b["z_min_m"], b["min"][2])
        self.assertEqual(b["z_max_m"], b["max"][2])

        # Verify floor thermal method does NOT affect model_digest.
        floor_edit = deepcopy(base)
        for seg in floor_edit["model"]["segments"]:
            if seg["floor"]["enabled"]:
                seg["floor"]["method"] = "specified_u"
                seg["floor"]["specified_u_w_m2_k"] = 1.75
        self.assertEqual(build_airframe_geometry_ir(floor_edit)["model_digest"], ir_base["model_digest"])

        # Verify upsweep_deg == 0 stays 0.0 (never replaced by default 11.0).
        zero_upsweep = deepcopy(base)
        zero_upsweep["model"]["airframe_envelope"] = {"tail_section": {"upsweep_deg": 0}}
        ir_zero = build_airframe_geometry_ir(zero_upsweep)
        tail_shell = next(s for s in ir_zero["loft_shells"] if s["role"] == "tail_cone")
        self.assertEqual(tail_shell["upsweep_deg"], 0.0)

        # Verify disabled nose, tail, and vertical tail are omitted from geometry, bounds, and digest.
        disabled = deepcopy(base)
        disabled["model"]["airframe_envelope"] = {
            "nose_section": {"enabled": False},
            "tail_section": {"enabled": False},
            "vertical_tail_ref": {"enabled": False},
        }
        ir_dis = build_airframe_geometry_ir(disabled)
        self.assertFalse(any(s["role"] == "radome" for s in ir_dis["loft_shells"]))
        self.assertFalse(any(s["role"] == "tail_cone" for s in ir_dis["loft_shells"]))
        self.assertIsNone(ir_dis["components"]["empennage"]["vertical_tail"])
        self.assertNotEqual(ir_dis["model_digest"], ir_base["model_digest"])
        self.assertLess(ir_dis["bounds"]["length_m"], ir_base["bounds"]["length_m"])

        # Verify span_m fallback and root_frame_id anchoring on vertical_tail_ref.
        vt_custom = deepcopy(base)
        anchor_frame = base["model"]["frame_stations"][-3]["id"]
        vt_custom["model"]["airframe_envelope"] = {
            "vertical_tail_ref": {"span_m": 3.45, "root_frame_id": anchor_frame},
        }
        ir_vt = build_airframe_geometry_ir(vt_custom)
        anchor_x = next(st["x_m"] for st in ir_vt["stations"] if st["id"] == anchor_frame)
        self.assertAlmostEqual(ir_vt["components"]["empennage"]["vertical_tail"]["height_m"], 3.45, places=9)
        self.assertAlmostEqual(ir_vt["components"]["empennage"]["vertical_tail"]["root_x_start_m"], anchor_x, places=9)

        # Verify ellipse & double_bubble cross-section aspect ratios on smooth anti-pinch OML.
        for shape, aw, ah in (("ellipse", 0.94, 1.06), ("double_bubble", 1.0, 1.07)):
            proj = deepcopy(base)
            for f in proj["model"]["frame_stations"]:
                f.pop("section_width_m", None)
                f.pop("section_height_m", None)
            proj["model"]["airframe_envelope"] = {"cross_section_default": shape}
            ir_s = build_airframe_geometry_ir(proj)
            st_mid = ir_s["stations"][10]
            barrel_diam = max(float(f["perimeter_m"]) for f in base["model"]["frame_stations"]) / math.pi
            self.assertAlmostEqual(st_mid["width_m"], barrel_diam * aw, places=9)
            self.assertAlmostEqual(st_mid["height_m"], barrel_diam * ah, places=9)
            st0 = ir_s["stations"][0]
            self.assertAlmostEqual(st0["width_m"] / st0["height_m"], aw / ah, places=9)
            self.assertGreater(st0["width_m"], base["model"]["frame_stations"][0]["perimeter_m"] / math.pi * aw)

        # Verify canonical digest matches independent SHA-256 computation.
        def norm(v):
            if isinstance(v, bool) or v is None or isinstance(v, str):
                return v
            if isinstance(v, (int, float)):
                r = math.floor(float(v) * 10000.0 + 0.5) / 10000.0
                return 0 if r == 0.0 else (int(r) if float(r).is_integer() else r)
            if isinstance(v, dict):
                return {str(k): norm(val) for k, val in v.items()}
            return [norm(i) for i in v]

        em = ir_dis["envelope_meta"]
        wb = ir_dis["components"]["wing_box"]
        canonical_obj = {
            "schema_version": "airframe-ir-1",
            "ring_samples": ir_dis["ring_samples"],
            "envelope": {
                "layout_class": em["layout_class"],
                "tail_config": em["tail_config"],
                "engine_mount": em["engine_mount"],
                "cross_section_default": em["cross_section_default"],
                "nose_enabled": False,
                "nose_profile": None,
                "nose_length_m": None,
                "nose_z_offset_m": None,
                "tail_enabled": False,
                "tail_upsweep_deg": None,
                "tail_length_m": None,
                "tail_tip_height_ratio": None,
                "vertical_tail_enabled": False,
                "vertical_tail_height_m": None,
                "vertical_tail_root_x_m": None,
                "vertical_tail_root_chord_m": None,
                "vertical_tail_tip_chord_m": None,
                "vertical_tail_sweep_m": None,
                "vertical_tail_z_root_m": None,
            },
            "stations": [
                {
                    k: st[k]
                    for k in (
                        "id", "label", "order", "x_m", "z_center_m", "width_m", "height_m", "shape",
                        "crease_z_m", "lower_radius_ratio", "pressurized", "rib_height_m", "rib_thickness_m",
                    )
                }
                for st in ir_dis["stations"]
            ],
            "segments": [
                {
                    "id": seg["id"],
                    "start_frame_id": (seg.get("bounds") or {}).get("start_frame_id") or seg.get("start_frame_id"),
                    "end_frame_id": (seg.get("bounds") or {}).get("end_frame_id") or seg.get("end_frame_id"),
                    "stringer_count": sum(
                        max(1, int(sr.get("count") or 1))
                        for sr in (seg.get("stringers") or [])
                        if isinstance(sr, dict)
                    ),
                }
                for seg in disabled["model"]["segments"]
            ],
            "bulkheads": [
                {"id": bk["id"], "frame_id": bk.get("frame_id"), "x_m": bk["x_m"], "shape": bk.get("shape", "flat"), "dome_depth_m": bk.get("dome_depth_m", 0.0)}
                for bk in ir_dis["components"]["bulkheads"]
            ],
            "floors": [
                {"id": fl["id"], "segment_id": fl.get("segment_id"), "start_x_m": fl["x_start_m"], "end_x_m": fl["x_end_m"], "z_m": fl["z_m"]}
                for fl in ir_dis["components"]["floors"]
            ],
            "wing_box": None if not (wb and wb.get("active")) else {
                "start_x_m": wb["x_start_m"], "end_x_m": wb["x_end_m"], "z_top_m": wb["z_top_m"], "z_bottom_m": wb["z_bottom_m"],
            },
            "cargo_bays": [
                {"segment_id": cb.get("segment_id"), "start_x_m": cb["x_start_m"], "end_x_m": cb["x_end_m"], "z_top_m": cb["z_top_m"], "z_bottom_m": cb["z_bottom_m"]}
                for cb in ir_dis["components"]["cargo_bays"]
            ],
            "windows": [
                {
                    "id": str(w.get("id")),
                    "segment_id": seg["id"],
                    "count": max(1, int(w.get("count") or 1)),
                    "area_m2": max(0.01, float(w.get("area_m2") or 0.08)),
                    "normal": [
                        float(v) for v in (
                            w.get("normal")
                            if isinstance(w.get("normal"), (list, tuple)) and len(w.get("normal")) == 3
                            else [0.0, 1.0, 0.0]
                        )
                    ],
                    "symmetric": bool(w.get("symmetric", True)) and abs(float(
                        (w.get("normal") if isinstance(w.get("normal"), (list, tuple)) and len(w.get("normal")) == 3 else [0.0, 1.0, 0.0])[1]
                    )) > 0.05,
                }
                for seg in disabled["model"]["segments"]
                for w in (seg.get("windows") or [])
            ],
        }
        expected_digest = hashlib.sha256(
            json.dumps(norm(canonical_obj), sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
        ).hexdigest()[:16]
        self.assertEqual(ir_dis["model_digest"], expected_digest)

        # R2-09 & R2-10: rib_height_m, vertical-tail chords/sweep, tail tip_height_ratio, and nose z_offset_m affect digest.
        rib_edit = deepcopy(base)
        rib_edit["model"]["frame_stations"][0]["height_m"] = float(rib_edit["model"]["frame_stations"][0].get("height_m") or 0.05) + 0.02
        self.assertNotEqual(build_airframe_geometry_ir(rib_edit)["model_digest"], ir_base["model_digest"])

        vt_chord_edit = deepcopy(base)
        vt_chord_edit["model"]["airframe_envelope"] = {"vertical_tail_ref": {"root_chord_m": 2.9}}
        self.assertNotEqual(build_airframe_geometry_ir(vt_chord_edit)["model_digest"], ir_base["model_digest"])

        nose_z_edit = deepcopy(base)
        nose_z_edit["model"]["airframe_envelope"] = {"nose_section": {"z_offset_m": -0.42}}
        self.assertNotEqual(build_airframe_geometry_ir(nose_z_edit)["model_digest"], ir_base["model_digest"])

        # R2-09: verify exact sweep_deg -> tan(radians(sweep_deg)) and 0.42 * height_m z_root parity.
        vt_parity = deepcopy(base)
        vt_parity["model"]["airframe_envelope"] = {"vertical_tail_ref": {"height_m": 2.5, "sweep_deg": 30.0}}
        ir_parity = build_airframe_geometry_ir(vt_parity)
        vt_obj = ir_parity["components"]["empennage"]["vertical_tail"]
        self.assertAlmostEqual(
            vt_obj["tip_x_start_m"] - vt_obj["root_x_start_m"],
            2.5 * math.tan(math.radians(30.0)),
            places=9,
        )

    def test_p1_08_cache_keys_atomic_publication_and_distinct_sections(self) -> None:
        """Cache key includes frame_id across views, failed rebuild preserves cache, and section renders differ."""
        self.assertEqual(cache_slot_name("blueprint", "side", 640, 360, "frame-12"), "blueprint_side_frame-12_640x360")
        self.assertEqual(cache_slot_name("blueprint", "iso", 640, 360, "frame-12"), "blueprint_iso_frame-12_640x360")
        self.assertEqual(cache_slot_name("blueprint", "section", 640, 360, "frame-12"), "blueprint_section_frame-12_640x360")
        unsafe_slot = cache_slot_name("blueprint", "section", 640, 360, "框/12")
        self.assertNotIn("/", unsafe_slot)
        self.assertRegex(unsafe_slot, r"^blueprint_section_h[0-9a-f]{12}_640x360$")

        project = derive_from_baseline(HANDOFF)
        ir = build_airframe_geometry_ir(project)
        digest = ir["model_digest"]
        slot = "blueprint_side_frame-test-atomic_320x240"
        out_dir = CACHE_ROOT / digest / slot
        if out_dir.exists():
            shutil.rmtree(out_dir)
        out_dir.mkdir(parents=True, exist_ok=True)
        good_png = b"\x89PNG\r\n\x1a\n" + b"VALID" * 20
        (out_dir / "render.png").write_bytes(good_png)
        (out_dir / COMPLETE_MARKER).write_text("{}", encoding="utf-8")
        self.addCleanup(lambda: shutil.rmtree(out_dir, ignore_errors=True))

        # Force rebuild failure via subprocess error -> existing valid cache stays intact and no .tmp leaks.
        fake_blender = {"available": True, "path": "blender", "version": "Blender 4.5.0"}
        with patch("temperature_load.blueprint.blender_generator.detect_blender", return_value=fake_blender), \
             patch("temperature_load.blueprint.blender_generator.subprocess.run", side_effect=OSError("boom")):
            failed = render_airframe_blueprint(
                project, style="blueprint", view="side", frame_id="frame-test-atomic",
                formats=("png",), width=320, height=240, force=True,
            )
        self.assertFalse(failed["available"])
        self.assertEqual((out_dir / "render.png").read_bytes(), good_png)
        self.assertTrue((out_dir / COMPLETE_MARKER).is_file())
        self.assertEqual(list(out_dir.parent.glob(f"{slot}.tmp.*")), [])

        # Missing .complete marker must reject asset lookup.
        (out_dir / COMPLETE_MARKER).unlink()
        self.assertIsNone(resolve_cached_asset(digest, f"{slot}__render.png"))

        # Live Blender distinct cross-section check.
        if detect_blender().get("available"):
            s_fwd = render_airframe_blueprint(
                project, style="blueprint", view="section", frame_id=ir["stations"][0]["id"],
                formats=("png",), width=480, height=360, force=True,
            )
            s_mid = render_airframe_blueprint(
                project, style="blueprint", view="section", frame_id=ir["stations"][14]["id"],
                formats=("png",), width=480, height=360, force=True,
            )
            self.assertTrue(s_fwd["available"], s_fwd.get("message"))
            self.assertTrue(s_mid["available"], s_mid.get("message"))
            p_fwd = (CACHE_ROOT / digest / cache_slot_name("blueprint", "section", 480, 360, ir["stations"][0]["id"]) / "render.png").read_bytes()
            p_mid = (CACHE_ROOT / digest / cache_slot_name("blueprint", "section", 480, 360, ir["stations"][14]["id"]) / "render.png").read_bytes()
            self.assertTrue(p_fwd.startswith(b"\x89PNG"))
            self.assertTrue(p_mid.startswith(b"\x89PNG"))
            self.assertNotEqual(p_fwd, p_mid)

    def test_r2_11_17_18_mixed_section_artifact_integrity_and_double_underscore_frame(self) -> None:
        """Mixed png+glb section renders true slice, truncated caches fail validation, and frame__12 round-trips."""
        # R2-18: frame_id containing '__' is hashed to avoid delimiter ambiguity.
        slot_du = cache_slot_name("blueprint", "section", 480, 360, "frame__12")
        self.assertRegex(slot_du, r"^blueprint_section_h[0-9a-f]{12}_480x360$")
        self.assertNotIn("__", slot_du)

        project = derive_from_baseline(HANDOFF)
        ir = build_airframe_geometry_ir(project)
        digest = ir["model_digest"]

        # R2-17: truncated/corrupt artifacts must fail _is_valid_artifact.
        tmp_dir = CACHE_ROOT / digest / "blueprint_side_r2_17_test_320x240"
        if tmp_dir.exists():
            shutil.rmtree(tmp_dir)
        tmp_dir.mkdir(parents=True, exist_ok=True)
        self.addCleanup(lambda: shutil.rmtree(tmp_dir, ignore_errors=True))

        trunc_png = tmp_dir / "trunc.png"
        trunc_png.write_bytes(b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x10\x00\x00\x00\x10\x08\x02\x00\x00\x00\x00\x00\x00\x00")
        self.assertFalse(_is_valid_artifact(trunc_png, "png"))

        trunc_glb = tmp_dir / "trunc.glb"
        trunc_glb.write_bytes(b"glTF\x02\x00\x00\x00\x00\x10\x00\x00abcd")
        self.assertFalse(_is_valid_artifact(trunc_glb, "glb"))

        trunc_svg = tmp_dir / "trunc.svg"
        trunc_svg.write_text("<svg xmlns='http://www.w3.org/2000/svg'><rect/>", encoding="utf-8")
        self.assertFalse(_is_valid_artifact(trunc_svg, "svg"))

        tiny_blend = tmp_dir / "tiny.blend"
        tiny_blend.write_bytes(b"BLENDER-v405" + b"\x00" * 32)
        self.assertFalse(_is_valid_artifact(tiny_blend, "blend"))

        # R2-18: asset lookup and HTTP serve round-trip for frame__12.
        du_dir = CACHE_ROOT / digest / slot_du
        if du_dir.exists():
            shutil.rmtree(du_dir)
        du_dir.mkdir(parents=True, exist_ok=True)
        self.addCleanup(lambda: shutil.rmtree(du_dir, ignore_errors=True))
        valid_svg = "<svg xmlns='http://www.w3.org/2000/svg'></svg>"
        (du_dir / "render.svg").write_text(valid_svg, encoding="utf-8")
        (du_dir / COMPLETE_MARKER).write_text("{}", encoding="utf-8")
        resolved = resolve_cached_asset(digest, f"{slot_du}__render.svg")
        self.assertIsNotNone(resolved)
        with _bind_server(0) as server:
            server.workflow_plugins = []
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                conn = http.client.HTTPConnection("127.0.0.1", server.server_port)
                conn.request("GET", f"/api/aircraft/blueprint-asset/{digest}/{slot_du}__render.svg")
                resp = conn.getresponse()
                body = resp.read().decode("utf-8")
                conn.close()
                self.assertEqual(resp.status, 200)
                self.assertEqual(body, valid_svg)
            finally:
                server.shutdown()
                server.server_close()
                thread.join(timeout=2)

        # R2-11: live Blender mixed (png + glb) section render produces identical PNG to PNG-only section slice.
        if detect_blender().get("available"):
            fid = ir["stations"][14]["id"]
            slot_sec = cache_slot_name("blueprint", "section", 480, 360, fid)
            png_only = render_airframe_blueprint(
                project, style="blueprint", view="section", frame_id=fid,
                formats=("png",), width=480, height=360, force=True,
            )
            self.assertTrue(png_only["available"], png_only.get("message"))
            png_only_bytes = (CACHE_ROOT / digest / slot_sec / "render.png").read_bytes()
            mixed = render_airframe_blueprint(
                project, style="blueprint", view="section", frame_id=fid,
                formats=("png", "glb"), width=480, height=360, force=True,
            )
            self.assertTrue(mixed["available"], mixed.get("message"))
            mixed_png_path = CACHE_ROOT / digest / slot_sec / "render.png"
            mixed_glb_path = CACHE_ROOT / digest / slot_sec / "model.glb"
            mixed_png_bytes = mixed_png_path.read_bytes()
            self.assertTrue(_is_valid_artifact(mixed_png_path, "png"))
            self.assertTrue(_is_valid_artifact(mixed_glb_path, "glb"))
            def _idat_bytes(png: bytes) -> bytes:
                import struct
                out = bytearray()
                off = 8
                while off + 12 <= len(png):
                    clen, ctype = struct.unpack(">I4s", png[off:off + 8])
                    if ctype == b"IDAT":
                        out.extend(png[off + 8:off + 8 + clen])
                    off += 12 + clen
                return bytes(out)

            self.assertEqual(_idat_bytes(mixed_png_bytes), _idat_bytes(png_only_bytes))

    def test_p1_09_workflow_export_docx_embeds_blueprint_for_vnext_and_handoff(self) -> None:
        """HTTP /api/workflow/export format=docx outputs pure engineering reports without fake blueprint/3D models."""
        vnext_project = derive_from_baseline(HANDOFF)
        handoff_project = load_project(Path("examples/handoff_cabin_20261220.json"))

        with _bind_server(0) as server:
            server.workflow_plugins = []
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                for label, proj in (("vnext", vnext_project), ("handoff", handoff_project)):
                    with self.subTest(project=label):
                        conn = http.client.HTTPConnection("127.0.0.1", server.server_port)
                        body = json.dumps({
                            "project": proj,
                            "single_case_only": True,
                            "scenario_id": proj["scenario_sets"][0]["scenarios"][0]["id"],
                        }).encode("utf-8")
                        conn.request("POST", "/api/workflow/calculate", body, {"Content-Type": "application/json"})
                        resp = conn.getresponse()
                        calc = json.loads(resp.read().decode("utf-8"))
                        conn.close()
                        self.assertEqual(resp.status, 200)

                        conn = http.client.HTTPConnection("127.0.0.1", server.server_port)
                        exp_body = json.dumps({"run_id": calc["run_id"], "format": "docx"}).encode("utf-8")
                        conn.request("POST", "/api/workflow/export", exp_body, {"Content-Type": "application/json"})
                        resp = conn.getresponse()
                        raw = resp.read()
                        conn.close()
                        self.assertEqual(resp.status, 200)

                        with ZipFile(BytesIO(raw)) as archive:
                            self.assertIsNone(archive.testzip())
                            names = archive.namelist()
                            media = [n for n in names if n.startswith("word/media/")]
                            self.assertEqual(media, [], names)
                            rels = ET.fromstring(archive.read("word/_rels/document.xml.rels"))
                            self.assertFalse(any(el.get("Id") in ("rIdBlueprint", "rIdBlueprintIso") for el in rels))
            finally:
                server.shutdown()
                server.server_close()
                thread.join(timeout=2)

    def test_r3_p0_01_legacy_recovery_and_textbook_solar_preserved(self) -> None:
        """Legacy recovery_factor + zone_temperatures stays classic 0.2*r*Ma^2, and textbook 1348 W/m2 is preserved."""
        base_model = regional_4zone_preset()
        runner = ParametricCabinRun(base_model)
        legacy_case = runner.execute_case({
            "id": "r3-legacy-recovery",
            "mode": "flight",
            "altitude_m": 8000.0,
            "ambient_c": 0.0,
            "mach": 0.8,
            "recovery_factor": 0.9,
            "cabin_c": 24.0,
            "zone_temperatures": {"cockpit": 22.0},
        })
        # Classic adiabatic recovery: (0 + 273.15) * (1 + 0.2 * 0.9 * 0.8^2) - 273.15 = 31.46688 C
        expected_classic = (0.0 + 273.15) * (1.0 + 0.2 * 0.9 * (0.8 ** 2)) - 273.15
        self.assertAlmostEqual(legacy_case["outer_temp_c"], expected_classic, places=6)
        self.assertNotIn("operating_point", legacy_case["physical_outputs"])

        # Textbook model metadata solar_irradiance_w_m2 (1348.0) must not be overwritten when solar_mode is omitted.
        tb_model = regional_4zone_preset()
        tb_model.metadata["solar_irradiance_w_m2"] = 1348.0
        tb_runner = ParametricCabinRun(tb_model)
        tb_case = tb_runner.execute_case({
            "id": "r3-textbook-solar",
            "mode": "flight",
            "altitude_m": 8000.0,
            "ambient_mode": "isa_offset",
            "isa_delta_c": 0.0,
            "speed_mode": "mach",
            "speed_value": 0.78,
            "cabin_c": 24.0,
        })
        self.assertAlmostEqual(tb_case["physical_outputs"]["solar_irradiance_w_m2"], 1348.0, places=6)

    def test_r3_p0_02_cabin_temp_overrides_honored_in_compiled_and_v3(self) -> None:
        """cabin_temp_overrides_c updates per-zone temperatures in both CompiledAircraft and v3 ParametricCabinRun."""
        # 1) CompiledAircraft (vNext)
        proj = derive_from_baseline(HANDOFF)
        adapter = ParametricAdapter(proj, proj["workflow"])
        compiled_case = adapter.execute_case({
            "id": "r3-compiled-zone-override",
            "mode": "flight",
            "altitude_m": 8000.0,
            "ambient_c": -37.0,
            "mach": 0.79,
            "cabin_c": 24.0,
            "cabin_temp_overrides_c": {"cockpit": 19.5, "cabin": 26.5},
        })
        zt_compiled = compiled_case["physical_outputs"]["zone_temperatures"]
        self.assertAlmostEqual(zt_compiled["cockpit"], 19.5, places=6)
        self.assertAlmostEqual(zt_compiled["cabin"], 26.5, places=6)

        # zone_temperatures takes higher priority over cabin_temp_overrides_c when both exist.
        priority_case = adapter.execute_case({
            "id": "r3-priority-override",
            "mode": "flight",
            "altitude_m": 8000.0,
            "ambient_c": -37.0,
            "mach": 0.79,
            "cabin_c": 24.0,
            "cabin_temp_overrides_c": {"cockpit": 19.5, "cabin": 26.5},
            "zone_temperatures": {"cockpit": 21.0},
        })
        zt_prio = priority_case["physical_outputs"]["zone_temperatures"]
        self.assertAlmostEqual(zt_prio["cockpit"], 21.0, places=6)
        self.assertAlmostEqual(zt_prio["cabin"], 26.5, places=6)

        # 2) v3 ParametricCabinRun
        v3_model = regional_4zone_preset()
        v3_runner = ParametricCabinRun(v3_model)
        z0_id = v3_model.zones[0].id
        z1_id = v3_model.zones[1].id
        v3_case = v3_runner.execute_case({
            "id": "r3-v3-zone-override",
            "mode": "flight",
            "altitude_m": 8000.0,
            "ambient_c": -37.0,
            "mach": 0.79,
            "cabin_c": 24.0,
            "cabin_temp_overrides_c": {z0_id: 18.0, z1_id: 25.5},
        })
        zt_v3 = v3_case["physical_outputs"]["zone_temperatures"]
        self.assertAlmostEqual(zt_v3[z0_id], 18.0, places=6)
        self.assertAlmostEqual(zt_v3[z1_id], 25.5, places=6)

    def test_r3_p1_01_02_custom_skin_plugin_single_resolve_and_trace_equations(self) -> None:
        """HandoffRun resolves operating point once per case, honors custom skin plugin + skin_band, and emits accurate trace equations."""
        project = load_project(Path("examples/handoff_cabin_20261220.json"))
        workflow = deepcopy(project["workflow"])
        workflow["options"] = {"profile": "ch3_steady_full", "methods": {"skin_boundary": "adiabatic_recovery"}}
        sc_spec = _scenario_from_dict({
            "id": "r3-specified-skin-solar",
            "label": "R3 指定蒙皮与太阳辐射",
            "weather": "ISA",
            "mode": "flight",
            "altitude_m": 8000.0,
            "ambient_c": -37.0,
            "mach": 0.79,
            "cold": False,
            "cabin_c": 24.0,
            "skin_mode": "specified",
            "skin_c": 12.5,
            "solar_mode": "specified",
            "solar_irradiance_w_m2": 550.0,
        })
        with patch(
            "temperature_load.domains.thermal_cabin.atmosphere.resolve_operating_point",
            wraps=resolve_operating_point,
        ) as spy_op:
            case = HandoffRun(project, workflow).run(sc_spec)
        self.assertEqual(spy_op.call_count, 1)
        self.assertAlmostEqual(case["t_skin_c"], 12.5, places=6)
        self.assertAlmostEqual(case["q_solar_w_m2"], 550.0, places=6)
        env_trace = next(t for t in case["node_traces"].values() if t["node_type"] == "environment.skin_solar")
        self.assertIn("t_s=t_{input}", env_trace["formula_text"])
        self.assertIn("q_s=q_{s,input}", env_trace["formula_text"])

        # Local skin_band offset with prescribed skin_mode propagates base 12.5 C + 4.0 C offset.
        wf_band = deepcopy(project["workflow"])
        edge = next(item for item in wf_band["edges"] if item["id"] == "e17_07")
        wf_band["nodes"].append({
            "id": "bias_band_r3",
            "type": "transform.temperature_bias",
            "config": {"offset_k": 4.0},
        })
        wf_band["edges"].append({"id": "bias_band_r3_in", "from": edge["from"], "to": "bias_band_r3.input"})
        edge["from"] = "bias_band_r3.output"
        case_band = HandoffRun(project, wf_band).run(sc_spec)
        self.assertAlmostEqual(case_band["physical_outputs"]["effective_boundaries"]["skin_c"], 12.5, places=5)
        self.assertAlmostEqual(case_band["physical_outputs"]["effective_boundaries"]["skin_band_skin_c"], 16.5, places=5)

    def test_r3_p1_03_window_normal_symmetric_digest_and_p2_blender_cache_merge(self) -> None:
        """Window normal/symmetric alter IR digest, and Blender cache merges newly requested formats without erasing existing PNG."""
        base = derive_from_baseline(HANDOFF)
        ir0 = build_airframe_geometry_ir(base)

        mod_normal = deepcopy(base)
        target_win = next(w for seg in mod_normal["model"]["segments"] for w in (seg.get("windows") or []))
        target_win["normal"] = [0.25, 0.9, 0.35]
        ir_normal = build_airframe_geometry_ir(mod_normal)
        self.assertNotEqual(ir_normal["model_digest"], ir0["model_digest"])

        mod_sym = deepcopy(base)
        target_win_sym = next(w for seg in mod_sym["model"]["segments"] for w in (seg.get("windows") or []))
        target_win_sym["symmetric"] = False
        ir_sym = build_airframe_geometry_ir(mod_sym)
        self.assertNotEqual(ir_sym["model_digest"], ir0["model_digest"])

        # P2 cache merge: pre-existing valid render.png survives when a subsequent call renders formats=("glb",).
        digest = ir0["model_digest"]
        slot = "blueprint_side_frame-r3-merge_320x240"
        out_dir = CACHE_ROOT / digest / slot
        if out_dir.exists():
            shutil.rmtree(out_dir)
        out_dir.mkdir(parents=True, exist_ok=True)
        self.addCleanup(lambda: shutil.rmtree(out_dir, ignore_errors=True))
        import struct
        import zlib
        ihdr_data = struct.pack(">IIBBBBB", 1, 1, 8, 2, 0, 0, 0)
        ihdr = struct.pack(">I", len(ihdr_data)) + b"IHDR" + ihdr_data + struct.pack(">I", zlib.crc32(b"IHDR" + ihdr_data) & 0xFFFFFFFF)
        idat_data = zlib.compress(b"\x00\xff\xff\xff")
        idat = struct.pack(">I", len(idat_data)) + b"IDAT" + idat_data + struct.pack(">I", zlib.crc32(b"IDAT" + idat_data) & 0xFFFFFFFF)
        iend = struct.pack(">I", 0) + b"IEND" + struct.pack(">I", zlib.crc32(b"IEND") & 0xFFFFFFFF)
        valid_png = b"\x89PNG\r\n\x1a\n" + ihdr + idat + iend
        (out_dir / "render.png").write_bytes(valid_png)
        (out_dir / COMPLETE_MARKER).write_text(json.dumps({"formats": ["png"]}), encoding="utf-8")

        def _fake_blender_run(cmd, **_kwargs):
            # Extract positional stage_dir arg after "--" (ir_file, stage_dir, opts_file) and emit valid GLB.
            dash_idx = cmd.index("--")
            stage = Path(cmd[dash_idx + 2])
            glb_body = b'{"asset":{"version":"2.0"}} '
            total_len = 12 + 8 + len(glb_body)
            import struct
            glb_bytes = struct.pack("<4sII", b"glTF", 2, total_len) + struct.pack("<I4s", len(glb_body), b"JSON") + glb_body
            (stage / "model.glb").write_bytes(glb_bytes)

            class _Proc:
                returncode = 0
                stdout = ""
                stderr = ""
            return _Proc()

        fake_blender = {"available": True, "path": "blender", "version": "Blender 4.5.0"}
        with patch("temperature_load.blueprint.blender_generator.detect_blender", return_value=fake_blender), \
             patch("temperature_load.blueprint.blender_generator.subprocess.run", side_effect=_fake_blender_run):
            res = render_airframe_blueprint(
                base, style="blueprint", view="side", frame_id="frame-r3-merge",
                formats=("glb",), width=320, height=240, force=False,
            )
        self.assertTrue(res["available"], res.get("message"))
        self.assertTrue((out_dir / "model.glb").is_file())
        self.assertTrue((out_dir / "render.png").is_file())
        self.assertEqual((out_dir / "render.png").read_bytes(), valid_png)
        marker = json.loads((out_dir / COMPLETE_MARKER).read_text(encoding="utf-8"))
        self.assertIn("png", marker["formats"])
        self.assertIn("glb", marker["formats"])

    def test_r4_textbook_recalc_ch3_ambient_and_zone_group_overrides(self) -> None:
        """Round-4 fixes: zero drift on textbook scenario recalc, Ch3 ambient/specified/solar audit, and distinct zone.group."""
        from temperature_load.domains.thermal_cabin.presets import example_3_1_preset

        # 1) P0: example_3_1_preset() recalculation from returned case["scenario"] must have zero drift.
        ex31 = example_3_1_preset()
        runner = ParametricCabinRun(ex31)
        first = runner.execute_case({
            "id": "r4-ex31-recalc",
            "mode": "flight",
            "altitude_m": 8000.0,
            "ambient_mode": "isa_offset",
            "isa_delta_c": 0.0,
            "speed_mode": "mach",
            "speed_value": 0.78,
            "cabin_c": 24.0,
        })
        self.assertAlmostEqual(first["physical_outputs"]["solar_irradiance_w_m2"], 1348.0, places=6)
        self.assertAlmostEqual(first["physical_outputs"]["operating_point"]["solar_irradiance_w_m2"], 1348.0, places=6)
        self.assertAlmostEqual(first["scenario"]["solar_irradiance_w_m2"], 1348.0, places=6)
        recalc = runner.execute_case(first["scenario"])
        self.assertAlmostEqual(recalc["physical_outputs"]["solar_irradiance_w_m2"], 1348.0, places=6)
        self.assertAlmostEqual(recalc["final_totals"]["total_w"], first["final_totals"]["total_w"], places=9)

        # 2) P0: Ch3 adiabatic_recovery with skin_mode="ambient", "specified", and recovery + specified solar.
        project = load_project(Path("examples/handoff_cabin_20261220.json"))
        workflow = deepcopy(project["workflow"])
        workflow["options"] = {"profile": "ch3_steady_full", "methods": {"skin_boundary": "adiabatic_recovery"}}

        amb_sc = _scenario_from_dict({
            "id": "r4-ch3-ambient",
            "label": "R4 第三章环境蒙皮",
            "weather": "ISA",
            "mode": "flight",
            "altitude_m": 8000.0,
            "ambient_c": -37.0,
            "mach": 0.79,
            "cold": False,
            "cabin_c": 24.0,
            "skin_mode": "ambient",
        })
        amb_case = HandoffRun(project, workflow).run(amb_sc)
        self.assertAlmostEqual(amb_case["t_skin_c"], -37.0, places=6)
        amb_trace = next(t for t in amb_case["node_traces"].values() if t["node_type"] == "environment.skin_solar")
        self.assertAlmostEqual(amb_trace["section"]["skin_temperature_c"], -37.0, places=6)
        self.assertTrue(amb_trace["formula_text"].startswith("t_s=t_a"), amb_trace["formula_text"])
        self.assertFalse(any(s["name"] == "t_input" for s in amb_trace["substitutions"]))

        spec_sc = _scenario_from_dict({
            "id": "r4-ch3-specified",
            "label": "R4 第三章指定蒙皮",
            "weather": "ISA",
            "mode": "flight",
            "altitude_m": 8000.0,
            "ambient_c": -37.0,
            "mach": 0.79,
            "cold": False,
            "cabin_c": 24.0,
            "skin_mode": "specified",
            "skin_c": 12.5,
            "solar_mode": "specified",
            "solar_irradiance_w_m2": 550.0,
        })
        spec_case = HandoffRun(project, workflow).run(spec_sc)
        self.assertAlmostEqual(spec_case["t_skin_c"], 12.5, places=6)
        spec_trace = next(t for t in spec_case["node_traces"].values() if t["node_type"] == "environment.skin_solar")
        self.assertAlmostEqual(spec_trace["section"]["skin_temperature_c"], 12.5, places=6)
        t_input_sub = next(s for s in spec_trace["substitutions"] if s["name"] == "t_input")
        self.assertAlmostEqual(t_input_sub["value"], 12.5, places=6)
        self.assertEqual(spec_trace["formula_text"], "t_s=t_{input}, q_s=q_{s,input}")

        rec_solar_sc = _scenario_from_dict({
            "id": "r4-ch3-rec-solar",
            "label": "R4 恢复温度加指定太阳",
            "weather": "ISA",
            "mode": "flight",
            "altitude_m": 8000.0,
            "ambient_c": -37.0,
            "mach": 0.79,
            "cold": False,
            "cabin_c": 24.0,
            "recovery_factor_mode": "fixed",
            "recovery_factor": 0.18,
            "solar_mode": "specified",
            "solar_irradiance_w_m2": 612.5,
        })
        rec_solar_case = HandoffRun(project, workflow).run(rec_solar_sc)
        rec_solar_trace = next(t for t in rec_solar_case["node_traces"].values() if t["node_type"] == "environment.skin_solar")
        self.assertIn("T_s=(T_a+273.15)(1+f Ma²)−273.15", rec_solar_trace["formula_text"])
        self.assertIn("q_s=q_{s,input}", rec_solar_trace["formula_text"])

        # 3) P1: ZoneEntity.group distinct from zone.id works in BOTH CompiledAircraft (vNext) and v3 ParametricCabinRun.
        vnext_proj = derive_from_baseline(HANDOFF)
        vnext_proj["model"]["zones"][0]["group"] = "flightdeck"
        cockpit_zid = vnext_proj["model"]["zones"][0]["id"]
        self.assertNotEqual(cockpit_zid, "flightdeck")
        adapter = ParametricAdapter(vnext_proj, vnext_proj["workflow"])
        grp_case = adapter.execute_case({
            "id": "r4-group-compiled",
            "mode": "flight",
            "altitude_m": 8000.0,
            "ambient_c": -37.0,
            "mach": 0.79,
            "cabin_c": 24.0,
            "cabin_temp_overrides_c": {"flightdeck": 19.0},
        })
        self.assertAlmostEqual(grp_case["physical_outputs"]["zone_temperatures"][cockpit_zid], 19.0, places=6)

        v3_dict = regional_4zone_preset().to_dict()
        v3_dict["zones"][0]["group"] = "flightdeck"
        v3_z0 = v3_dict["zones"][0]["id"]
        self.assertNotEqual(v3_z0, "flightdeck")
        v3_reloaded = ParametricCabinModel.from_dict(v3_dict)
        v3_grp_case = ParametricCabinRun(v3_reloaded).execute_case({
            "id": "r4-group-v3",
            "mode": "flight",
            "altitude_m": 8000.0,
            "ambient_c": -37.0,
            "mach": 0.79,
            "cabin_c": 24.0,
            "cabin_temp_overrides_c": {"flightdeck": 19.0},
        })
        self.assertAlmostEqual(v3_grp_case["physical_outputs"]["zone_temperatures"][v3_z0], 19.0, places=6)


if __name__ == "__main__":
    unittest.main()
