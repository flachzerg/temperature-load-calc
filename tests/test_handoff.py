"""Verify the 2026-12-20 handoff formulas and envelope anchors."""

import unittest

from temperature_load.handoff import (
    DELTA_P,
    HandoffScenario,
    _segment_structure,
    calculate_handoff_case,
    effective_solar_areas,
    handoff_scenarios,
    run_handoff_envelope,
    solar_strategy_areas,
)

HOT = next(case for case in handoff_scenarios() if case.id == "air-ISAplus35-0")


class HandoffModelTests(unittest.TestCase):
    """Pin structural, solar and 82-case results to the handoff reference."""

    def test_skin_offsets_change_only_their_physical_consumers(self) -> None:
        """Local heating changes the net skin and UA numerator, leaving the global reference intact."""
        base = calculate_handoff_case(HOT)
        warmer = base["t_skin_c"] + 5.0
        global_case = calculate_handoff_case(HOT, controls={"skin_offset_k": 5.0})
        local = calculate_handoff_case(HOT, controls={"branch_skin_c": {"skin_band": warmer}})
        self.assertAlmostEqual(base["total_w"], 6946.849517, places=6)
        self.assertAlmostEqual(global_case["total_w"], 7379.26, places=2)
        self.assertAlmostEqual(global_case["t_skin_c"], 72.6466, places=4)
        self.assertAlmostEqual(global_case["branches_w"]["frame_stringer"], 1538.16, places=2)
        self.assertAlmostEqual(global_case["ua_total_w_k"], 90.8442, places=4)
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


if __name__ == "__main__":
    unittest.main()
