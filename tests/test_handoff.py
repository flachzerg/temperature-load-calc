"""Verify the 2026-12-20 handoff formulas and envelope anchors."""

import os
from pathlib import Path
import runpy
import sys
import unittest
from unittest.mock import patch

from temperature_load.project_io import load_project
from temperature_load.workflow_application import calculate_workflow
from temperature_load.workflow_parameters import PRESSURE_TABLE, pressure_at_altitude

from temperature_load.handoff import (
    DELTA_P,
    HandoffScenario,
    _segment_structure,
    calculate_handoff_case,
    effective_solar_areas,
    handoff_scenarios,
    recovery_factor,
    run_handoff_envelope,
    solar_strategy_areas,
)

HOT = next(case for case in handoff_scenarios() if case.id == "air-ISAplus35-0")


class HandoffModelTests(unittest.TestCase):
    """Pin structural, solar and 82-case results to the handoff reference."""

    def test_pressure_knots_and_historical_envelopes(self) -> None:
        """Match all original pressures and all 164 solutions with direct table lookup."""
        self.assertEqual(len(PRESSURE_TABLE), 14)
        for height, pressure in PRESSURE_TABLE.items():
            for value in (height, float(height)):
                self.assertIsInstance(pressure_at_altitude(value), float)
                self.assertEqual(pressure_at_altitude(value), pressure)
        for strategy in ("max_projection_scan_1deg", "side_independent"):
            with patch("temperature_load.handoff.pressure_at_altitude", PRESSURE_TABLE.__getitem__):
                original = run_handoff_envelope(strategy)["cases"]
            current = run_handoff_envelope(strategy)["cases"]
            self.assertEqual(len(current), 82)
            for case, baseline in zip(current, original, strict=True):
                with self.subTest(strategy=strategy, case=case["scenario_id"]):
                    self.assertEqual(case["physical_outputs"], baseline["physical_outputs"])
                    for key in ("cockpit_w", "cabin_w", "total_w", "ua_cockpit_w_k", "ua_cabin_w_k", "ua_total_w_k"):
                        self.assertEqual(case[key], baseline[key])

    def test_recovery_factor_historical_boundaries(self) -> None:
        """Freeze the negative-height clamp and discontinuity at 7620 m."""
        for height in (-305, -115, -0.305):
            self.assertEqual(recovery_factor(height), 0.384905)
        self.assertAlmostEqual(recovery_factor(7619.99), 0.196410 + 0.003121 * 0.01 / 620, places=15)
        for height in (7620, 7620.01, 7999.99, 8000):
            self.assertEqual(recovery_factor(height), 0.18)

    def test_unrounded_reference_envelopes(self) -> None:
        """Compare 164 points before the optional local reference script rounds its rows."""
        script = next(Path("docs").glob("*20261220/04_*/tmp/1205/envelope_sweep.py"), None)
        if script is None:
            self.skipTest("Local handoff scripts are absent from public checkouts")
        project = load_project(Path("examples/handoff_cabin_20261220.json"))
        for variant, strategy in (("max", "max_projection_scan_1deg"), ("side", "side_independent")):
            with patch.dict(os.environ, INS_OVERRIDE_MM="50.8", SOLAR_CASE=variant), \
                    patch.object(sys, "path", sys.path.copy()), patch.object(sys, "dont_write_bytecode", True), \
                    patch.object(Path, "write_text"), patch("builtins.print"):
                ref = runpy.run_path(str(script), init_globals={"round": float_without_rounding})
            project["workflow"]["strategies"]["solar.effective_area"] = strategy
            rows = calculate_workflow(project)["cases"]
            self.assertEqual(len(rows), 82)
            errors = {}
            for case, expected in zip(rows, ref["rows_ground"] + ref["rows_air"], strict=True):
                self.assertEqual((case["weather"], case["altitude_m"]), (expected["weather"], expected["altitude_m"]))
                actual = dict(struct_total=case["structural_w"], total_all=case["total_w"], ua=case["ua_total_w_k"])
                for zone in ("cockpit", "cabin"):
                    actual.update({f"struct_{zone}": case[f"structural_{zone}_w"], f"total_{zone}": case[f"{zone}_w"],
                                   f"solar_{zone}": case["solar_by_zone_w"][zone], f"crew_{zone}": case["personnel_w"][zone],
                                   f"ua_{zone}": case[f"ua_{zone}_w_k"]})
                for key, value in actual.items():
                    errors[key] = max(errors.get(key, 0), abs(value - expected[key]))
            print(strategy, errors)
            self.assertLess(max(errors.values()), 1e-7)

    def test_pressure_and_front_plate(self) -> None:
        """Ground pressure is independent of elevation unless explicitly selected."""
        scenario = handoff_scenarios()[0]
        for mode, expected in (("sea_level_101325", 101325), ("ambient_altitude", 102710),
                               ("pressurized", 102710 + DELTA_P)):
            case = calculate_handoff_case(scenario, controls={"ground_pressure_mode": mode})
            self.assertEqual(case["pressure_pa"], expected)
            front = case["node_traces"]["partition.endwall"]["outputs"]["B4"]
            self.assertAlmostEqual(front["k_c"], 1 / (0.0508 / 0.038 + 0.002 / 130 + 1 / 12.354), places=14)

    def test_skin_offsets_change_only_their_physical_consumers(self) -> None:
        """Local heating changes the net skin and UA numerator, leaving the global reference intact."""
        base = calculate_handoff_case(HOT)
        warmer = base["t_skin_c"] + 5.0
        global_case = calculate_handoff_case(HOT, controls={"skin_offset_k": 5.0})
        local = calculate_handoff_case(HOT, controls={"branch_skin_c": {"skin_band": warmer}})
        self.assertAlmostEqual(base["total_w"], 6946.849360374588, places=6)
        self.assertAlmostEqual(global_case["total_w"], 7379.26, places=2)
        self.assertAlmostEqual(global_case["t_skin_c"], 72.6466, places=4)
        self.assertAlmostEqual(global_case["branches_w"]["frame_stringer"], 1538.16, places=2)
        self.assertAlmostEqual(global_case["ua_total_w_k"], 90.84414745105828, places=4)
        self.assertAlmostEqual(local["total_w"], 7146.16, places=2)
        self.assertAlmostEqual(local["branches_w"]["skin_band"], 1925.71, places=2)
        self.assertAlmostEqual(local["branches_w"]["frame_stringer"], 1379.58, places=2)
        self.assertAlmostEqual(local["branches_w"]["floor"], 178.16, places=2)
        self.assertAlmostEqual(local["ua_total_w_k"], 95.9103, places=4)
        self.assertEqual(local["branches_w"]["skin_band"], global_case["branches_w"]["skin_band"])
        self.assertEqual(global_case["branches_w"]["floor"], base["branches_w"]["floor"])
        for branch in ("frame_stringer", "glazing", "endwall", "floor"):
            self.assertEqual(local["branches_w"][branch], base["branches_w"][branch])
        for case, global_c, band_c, modified in (
            (base, base["t_skin_c"], base["t_skin_c"], False),
            (global_case, warmer, warmer, False),
            (local, base["t_skin_c"], warmer, True),
        ):
            self.assertEqual(case["physical_outputs"]["effective_boundaries"], {
                "skin_c": global_c, "skin_band_skin_c": band_c, "cabin_c": HOT.cabin_c,
                "ambient_c": HOT.ambient_c, "local_boundary_modified": modified,
            })

    def test_invalid_temperature_controls(self) -> None:
        """Reject invalid offsets and branch temperatures before solving a path."""
        for value in (True, "5", float("nan"), float("inf")):
            for controls in ({"skin_offset_k": value}, {"branch_skin_c": {"skin_band": value}}):
                with self.subTest(controls=controls), self.assertRaises(ValueError):
                    calculate_handoff_case(HOT, controls=controls)
        with self.assertRaises(ValueError):
            calculate_handoff_case(HOT, controls={"branch_skin_c": []})

    def test_floor_section_preserves_both_cavities_in_legacy_mode(self) -> None:
        """Both strategies iterate the same panel, with the legacy fin removed only at summation."""
        traces = []
        for strategy in ("double_cavity_fin_v1", "legacy_series_floor"):
            case = calculate_handoff_case(HOT, controls={"floor_strategy": strategy, "skin_offset_k": 5.0})
            trace = case["node_traces"]["floor.solve"]
            traces.append(trace)
            self.assertIn("section", trace)
            section = trace["section"]
            self.assertEqual(section["strategy_id"], strategy)
            self.assertEqual((section["ambient_c"], section["cabin_c"]), (HOT.ambient_c, HOT.cabin_c))
            self.assertEqual(section["cavity_count"], 2)
            self.assertIs(section["fin_included"], strategy != "legacy_series_floor")
            self.assertEqual(section["floor_heat_w"], case["branches_w"]["floor"])
            self.assertEqual([path["heat_w"] for path in section["paths"]],
                             [trace["outputs"]["bay_heat_w"], trace["outputs"]["fin_heat_w"]])
        self.assertTrue(traces[0]["iterations"])
        self.assertEqual(traces[0]["iterations"], traces[1]["iterations"])
        self.assertGreater(traces[0]["outputs"]["fin_heat_w"], 0)
        self.assertEqual(traces[1]["outputs"]["fin_heat_w"], 0)

    def test_glazing_section_reports_production_before_total_selection(self) -> None:
        """Use global glass temperature and physical solar production even when deselected."""
        case = calculate_handoff_case(HOT, "direct_projection", {
            "skin_offset_k": 2.0, "branch_skin_c": {"skin_band": 80.0},
            "azimuth_deg": 12, "elevation_deg": 30, "total_terms": {"structural"},
        })
        self.assertEqual(case["solar_w"], 0.0)
        self.assertGreater(case["physical_outputs"]["solar"], 0.0)
        trace = case["node_traces"]["glazing.solve"]
        self.assertIn("section", trace)
        self.assertEqual(trace["section"], {
            "skin_temperature_c": case["t_skin_c"], "cabin_temperature_c": HOT.cabin_c,
            "glazing_heat_w": case["branches_w"]["glazing"], "solar_heat_w": case["physical_outputs"]["solar"],
            "solar_effective_area_m2": case["solar_effective_area_m2"]["total"], "direction": (12, 30),
            "q_solar_w_m2": case["q_solar_w_m2"], "strategy_id": "direct_projection",
        })

    def test_absolute_band_override_with_zero_global_delta(self) -> None:
        """A local override remains absolute even if the global offset makes UA undefined."""
        case = calculate_handoff_case(HOT, controls={
            "skin_boundary": "prescribed", "prescribed_skin_c": 19.0,
            "skin_offset_k": 5.0, "branch_skin_c": {"skin_band": 30.0},
        })
        self.assertEqual(case["t_skin_c"], HOT.cabin_c)
        self.assertIsNone(case["ua_total_w_k"])
        self.assertEqual(case["branches_w"]["glazing"], 0.0)
        self.assertEqual(case["branches_w"]["frame_stringer"], 0.0)
        self.assertGreater(case["branches_w"]["skin_band"], 0.0)
        self.assertEqual(case["node_traces"]["structure.skin_band"]["section"]["skin_temperature_c"], 30.0)

    def test_hot_stop_and_6000m_structural_ua(self) -> None:
        """The thick-insulation structure produces the two required UA anchors."""
        hot = _segment_structure(40.0, 43.76, 24.0, 101325.0 + DELTA_P)
        self.assertAlmostEqual(hot["cockpit_w"] / 19.76, 29.7, delta=0.05)
        self.assertAlmostEqual(hot["cabin_w"] / 19.76, 63.4, delta=0.1)
        self.assertAlmostEqual(hot["structural_w"] / 19.76, 93.0, delta=0.1)
        case = HandoffScenario("air-isa-6000", "6000 m ISA", "ISA", "flight", 6000, -24.0, 0.63, False)
        result = calculate_handoff_case(case)
        self.assertAlmostEqual(result["cockpit_w"] - result["personnel_w"]["cockpit"] - result["solar_effective_area_m2"]["cockpit"] * result["q_solar_w_m2"], -839.0, delta=1.5)
        self.assertAlmostEqual(result["cabin_w"] - result["personnel_w"]["cabin"] - result["solar_effective_area_m2"]["cabin"] * result["q_solar_w_m2"], -1992.0, delta=2.0)
        self.assertAlmostEqual(result["ua_cockpit_w_k"], 29.8, delta=0.1)
        self.assertAlmostEqual(result["ua_cabin_w_k"], 70.7, delta=0.1)

    def test_solar_strategies_match_equivalent_areas(self) -> None:
        """Side and one-degree maximum projection values match the handoff."""
        side = solar_strategy_areas("side_independent")
        maximum = solar_strategy_areas("max_projection_scan_1deg")
        self.assertAlmostEqual(side[0], 0.890, places=3)
        self.assertAlmostEqual(side[1], 0.249, delta=0.0006)
        self.assertAlmostEqual(side[0] + side[1], 1.139, places=3)
        self.assertAlmostEqual(maximum[0], 0.945, places=3)
        self.assertAlmostEqual(maximum[1], 0.144, places=3)
        self.assertAlmostEqual(maximum[0] + maximum[1], 1.089, places=3)
        self.assertEqual((51, 42), maximum[2])
        self.assertEqual(effective_solar_areas(51, 42), (maximum[0], maximum[1]))

    def test_envelope_has_82_cases_and_required_extremes(self) -> None:
        """The max-projection envelope returns the three published extrema."""
        envelope = run_handoff_envelope("max_projection_scan_1deg")
        self.assertEqual((82, 30, 52), (envelope["total_cases"], envelope["ground_cases"], envelope["air_cases"]))
        self.assertAlmostEqual(envelope["extremes"]["ground_hot"]["total_w"], 6803.0, delta=1.0)
        self.assertAlmostEqual(envelope["extremes"]["air_hot"]["total_w"], 6947.0, delta=1.0)
        self.assertAlmostEqual(envelope["extremes"]["cold_extreme"]["total_w"], -6622.0, delta=1.0)
        for case in envelope["cases"]:
            self.assertAlmostEqual(sum(case["branches_w"].values()), case["structural_w"], places=7)

    def test_side_envelope_changes_only_solar_branch(self) -> None:
        """Changing solar strategy leaves the structural branch unchanged."""
        maximum = run_handoff_envelope("max_projection_scan_1deg")
        side = run_handoff_envelope("side_independent")
        self.assertEqual(maximum["cases"][0]["structural_w"], side["cases"][0]["structural_w"])
        self.assertNotEqual(maximum["cases"][56]["total_w"], side["cases"][56]["total_w"])


def float_without_rounding(value: float, digits: int = 0) -> float:
    """Preserve unrounded script values without modifying Python builtins."""
    return value


if __name__ == "__main__":
    unittest.main()
