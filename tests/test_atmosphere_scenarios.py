"""Tests for unified atmosphere operating points, recovery factors, generator, and REST endpoints."""

from __future__ import annotations

import json
import unittest
from threading import Thread
from typing import Any
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from temperature_load.domains.thermal_cabin.atmosphere import (
    F_POLY_COEFFS,
    generate_handoff_envelope_scenarios,
    recovery_factor_poly,
    resolve_operating_point,
    speed_of_sound_ms,
)
from temperature_load.domains.thermal_cabin.pack import ParametricAdapter
from temperature_load.domains.thermal_cabin.parametric_run import _outer_boundary_temperature_c
from temperature_load.domains.thermal_cabin.vnext import derive_from_baseline
from temperature_load.domains.thermal_cabin.vnext.adapter import AIRLINER, HANDOFF
from temperature_load.handoff import (
    MACH_PROFILES,
    flight_skin,
    ground_skin,
    handoff_project_scenarios,
    recovery_factor,
    solar_flux,
)
from temperature_load.server import _bind_server
from temperature_load.workflow_parameters import pressure_at_altitude


class AtmosphereScenarioTests(unittest.TestCase):
    """Verify operating-point physics, lumped f convention, generator, and HTTP endpoints."""

    def test_handoff_82_exact_parity(self) -> None:
        """Default handoff_table matches all 82 handoff scenarios within 1e-12."""
        rows = handoff_project_scenarios()
        self.assertEqual(len(rows), 82)
        for row in rows:
            with self.subTest(case=row["id"]):
                op = resolve_operating_point(row)
                alt = row["altitude_m"]
                amb = row["ambient_c"]
                cold = row["cold"]
                self.assertAlmostEqual(op["pressure_pa"], pressure_at_altitude(alt), delta=1e-12)
                self.assertAlmostEqual(op["solar_irradiance_w_m2"], solar_flux(alt, cold), delta=1e-12)
                if row["mode"] == "ground":
                    expected_skin = ground_skin(amb, alt, cold)
                else:
                    expected_f = 0.18 if cold else recovery_factor(alt)
                    self.assertAlmostEqual(op["recovery_factor_effective"], expected_f, delta=1e-12)
                    expected_skin = flight_skin(amb, alt, row["mach"], cold)
                self.assertAlmostEqual(op["skin_c"], expected_skin, delta=1e-12)

    def test_fixed_lumped_factor_never_double_multiplies_0_2(self) -> None:
        """Fixed f=0.18 enters T_s = T_env_K * (1 + 0.18 * M^2) - 273.15 directly."""
        scenario = {
            "id": "cruise-fixed-f",
            "mode": "flight",
            "altitude_m": 8000,
            "ambient_mode": "isa_offset",
            "isa_delta_c": 0.0,
            "speed_mode": "mach",
            "speed_value": 0.79,
            "recovery_factor_mode": "fixed",
            "recovery_factor": 0.18,
            "cabin_c": 24.0,
        }
        op = resolve_operating_point(scenario)
        t_env_k = (15.0 - 0.0065 * 8000.0) + 273.15
        expected_skin = t_env_k * (1.0 + 0.18 * 0.79 ** 2) - 273.15
        self.assertAlmostEqual(op["ambient_c"], -37.0, delta=1e-12)
        self.assertAlmostEqual(op["recovery_factor_effective"], 0.18, delta=1e-12)
        self.assertAlmostEqual(op["r_equiv"], 0.9, delta=1e-12)
        self.assertAlmostEqual(op["skin_c"], expected_skin, delta=1e-12)

        # Confirm end-to-end execution through ParametricAdapter matches exactly.
        project = derive_from_baseline(HANDOFF)
        case = ParametricAdapter(project, project["workflow"]).execute_case(scenario)
        self.assertAlmostEqual(case["outer_temp_c"], expected_skin, delta=1e-12)
        self.assertAlmostEqual(case["physical_outputs"]["operating_point"]["r_equiv"], 0.9, delta=1e-12)

        # Confirm legacy adiabatic_recovery path keeps 0.2 * r * M^2 untouched.
        legacy_t, legacy_src = _outer_boundary_temperature_c({"ambient_c": -37.0, "mach": 0.79, "recovery_factor": 0.89})
        self.assertEqual(legacy_src, "adiabatic_recovery")
        self.assertAlmostEqual(legacy_t, t_env_k * (1.0 + 0.89 * 0.2 * 0.79 ** 2) - 273.15, delta=1e-12)

    def test_speed_conversions_and_poly_bounds(self) -> None:
        """Convert m/s, km/h, and kt consistently and enforce Eq. (9) polynomial domain."""
        base = resolve_operating_point({
            "mode": "flight", "altitude_m": 4000, "ambient_mode": "isa_offset", "isa_delta_c": 0.0,
            "speed_mode": "mach", "speed_value": 0.62, "recovery_factor_mode": "handoff_poly",
        })
        a_ms = speed_of_sound_ms(base["ambient_c"])
        self.assertAlmostEqual(base["tas_ms"], 0.62 * a_ms, delta=1e-12)
        for mode, val in (("tas_ms", base["tas_ms"]), ("tas_kmh", base["tas_kmh"]), ("tas_kt", base["tas_kt"])):
            other = resolve_operating_point({
                "mode": "flight", "altitude_m": 4000, "ambient_mode": "isa_offset", "isa_delta_c": 0.0,
                "speed_mode": mode, "speed_value": val, "recovery_factor_mode": "handoff_poly",
            })
            self.assertAlmostEqual(other["mach"], 0.62, delta=1e-12)
            self.assertAlmostEqual(other["skin_c"], base["skin_c"], delta=1e-12)

        # Exact Eq. (9) polynomial evaluation at 3.5 km.
        h_km = 3.5
        expected_poly = sum(c * (h_km ** (6 - i)) for i, c in enumerate(F_POLY_COEFFS))
        f_mid, warn_mid = recovery_factor_poly(3500.0)
        self.assertAlmostEqual(f_mid, expected_poly, delta=1e-12)
        self.assertEqual(warn_mid, [])

        # < 1000 m falls back to F_TABLE with warning.
        f_low, warn_low = recovery_factor_poly(500.0)
        self.assertAlmostEqual(f_low, recovery_factor(500.0), delta=1e-12)
        self.assertTrue(warn_low)

        # >= 7620 m returns 0.18.
        for alt in (7620.0, 8000.0, 12000.0):
            f_hi, warn_hi = recovery_factor_poly(alt)
            self.assertEqual(f_hi, 0.18)
            self.assertEqual(warn_hi, [])

    def test_generate_handoff_envelope_scenarios(self) -> None:
        """Generator produces exact 82 default cases and supports profiles, presets, and merge."""
        default_rows = generate_handoff_envelope_scenarios()
        self.assertEqual(len(default_rows), 82)
        self.assertEqual(sum(1 for r in default_rows if r["mode"] == "ground"), 30)
        self.assertEqual(sum(1 for r in default_rows if r["mode"] == "flight"), 52)
        self.assertTrue(all(r["cabin_c"] == 24.0 for r in default_rows))

        with_m115 = generate_handoff_envelope_scenarios({"include_air_minus_115": True})
        self.assertEqual(len(with_m115), 86)

        cruise_min = generate_handoff_envelope_scenarios({"mach_profile": "cruise_min", "cabin_preset": "case2_21_27"})
        air_8k = next(r for r in cruise_min if r["id"] == "air-ISA-8000")
        self.assertEqual(air_8k["mach"], MACH_PROFILES["cruise_min"][8000])
        self.assertEqual(air_8k["cabin_c"], 21.0)
        ground_hot = next(r for r in cruise_min if r["id"] == "ground-ISAplus40-0")
        self.assertEqual(ground_hot["cabin_c"], 27.0)

        takeoff_max = generate_handoff_envelope_scenarios({"mach_profile": "takeoff_max"})
        self.assertTrue(all(r["altitude_m"] <= 4000 for r in takeoff_max if r["mode"] == "flight"))
        self.assertEqual(sum(1 for r in takeoff_max if r["mode"] == "flight"), 20)

        existing = [{"id": "custom-1", "mode": "ground", "altitude_m": 0, "ambient_c": 25.0, "cabin_c": 24.0},
                    {"id": default_rows[0]["id"], "mode": "ground", "altitude_m": -115, "ambient_c": -40.0, "cabin_c": 20.0}]
        merged = generate_handoff_envelope_scenarios({"merge_mode": "append_new", "existing_scenarios": existing})
        self.assertEqual(len(merged), 83)
        self.assertEqual(merged[1]["ambient_c"], -40.0)

    def test_http_scenario_endpoints(self) -> None:
        """Preview and generate endpoints return valid results and 422 on invalid input."""
        with _bind_server(0) as server:
            worker = Thread(target=server.serve_forever, daemon=True)
            worker.start()

            def post(route: str, payload: dict[str, Any]) -> tuple[int, dict[str, Any]]:
                req = Request(
                    f"http://127.0.0.1:{server.server_port}/api/{route}",
                    json.dumps(payload).encode("utf-8"),
                    {"Content-Type": "application/json"},
                )
                try:
                    with urlopen(req, timeout=20) as resp:
                        return resp.status, json.load(resp)
                except HTTPError as err:
                    return err.code, json.load(err)

            try:
                code, prev = post("aircraft/scenarios/preview-skin", {
                    "scenario": {
                        "mode": "flight",
                        "altitude_m": 8000,
                        "ambient_mode": "isa_offset",
                        "isa_delta_c": 0,
                        "speed_mode": "mach",
                        "speed_value": 0.79,
                        "recovery_factor_mode": "fixed",
                        "recovery_factor": 0.18,
                    }
                })
                self.assertEqual(code, 200)
                self.assertAlmostEqual(prev["r_equiv"], 0.9, delta=1e-12)
                self.assertAlmostEqual(prev["recovery_factor_effective"], 0.18, delta=1e-12)

                code_gen, gen = post("aircraft/scenarios/generate-handoff", {
                    "mach_profile": "cruise_max", "cabin_preset": "case1_24",
                })
                self.assertEqual(code_gen, 200)
                self.assertEqual(gen["count"], 82)
                self.assertEqual(gen["ground_count"], 30)
                self.assertEqual(gen["air_count"], 52)

                code_bad, _ = post("aircraft/scenarios/generate-handoff", {"mach_profile": "invalid"})
                self.assertEqual(code_bad, 422)
            finally:
                server.shutdown()
                worker.join()
