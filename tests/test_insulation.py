"""Check thickness strategies against project geometry and the handoff physics."""

import unittest
from dataclasses import replace
from pathlib import Path

from temperature_load.handoff import SEGMENTS, calculate_handoff_case, handoff_scenarios
from temperature_load.project_io import InputError, load_project
from temperature_load.workflow_application import calculate_workflow


class InsulationTests(unittest.TestCase):
    """Exercise real heat paths under different nominal thicknesses and floor configurations."""

    def setUp(self) -> None:
        """Load a fresh project for each parameter sweep."""
        self.project = load_project(Path("examples/handoff_cabin_20261220.json"))

    def test_identical_gaps_at_different_wall_temperatures(self) -> None:
        """A shared layer geometry must not let a hot skin replace the cooler frame iteration."""
        def uniform_layer(nominal: float, clearance: float) -> tuple[float, float]:
            """Give the skin and frame identical, nonzero gas gaps."""
            return nominal, 0.01

        scenario = next(row for row in handoff_scenarios() if row.id == "air-ISAplus35-0")
        controls = {"kernels": {"insulation.effective": uniform_layer}}
        base = calculate_handoff_case(scenario, controls=controls)
        local = calculate_handoff_case(scenario, controls={**controls, "branch_skin_c": {"skin_band": 80.0}})
        paths = local["node_traces"]
        self.assertNotEqual(paths["structure.skin_band"]["paths"]["A/above_floor"],
                            paths["structure.fin_region"]["paths"]["A/above_floor/frame_4"])
        self.assertEqual(paths["structure.fin_region"], base["node_traces"]["structure.fin_region"])
        self.assertEqual(local["branches_w"]["frame_stringer"], base["branches_w"]["frame_stringer"])

    def test_section_identifies_a_real_dominant_cold_band(self) -> None:
        """Match the signed maximum-magnitude band to its actual constrained geometry."""
        cold = next(row for row in handoff_scenarios() if row.id == "air-ISA-6000")
        case = calculate_handoff_case(cold, controls={
            "segments": tuple(replace(s, area_m2=60.0) if s.id == "C" else s for s in SEGMENTS),
            "insulation_thickness_m": 0.10, "branch_skin_c": {"skin_band": -30.0},
        })
        trace = case["node_traces"]["structure.skin_band"]
        self.assertIn("section", trace)
        section = trace["section"]
        bands = [(segment["segment_id"], band) for segment in case["segments"] for band in segment["traces"]]
        segment_id, band = min(bands, key=lambda pair: pair[1]["heat_w"])
        self.assertEqual((segment_id, band["band_id"]), ("C", "lt10"))
        self.assertEqual(section, {
            "segment_id": segment_id, "band_id": band["band_id"], "band_label": band["band_label"],
            "nominal_thickness_m": 0.10, "effective_thickness_m": band["insulation_eff_m"],
            "clearance_m": 0.0872, "gap_m": 0.0,
            "skin_temperature_c": -30.0, "cabin_temperature_c": cold.cabin_c, "heat_w": band["heat_w"],
            "strategy_id": "compressed_effective_thickness",
        })

    def case(self, strategy: str, thickness: float) -> dict:
        """Calculate one hot scenario and confirm its trace records the engineering input."""
        self.project["aircraft"]["insulation"]["nominal_thickness_m"] = thickness
        self.project["workflow"]["strategies"]["insulation.effective"] = strategy
        case = calculate_workflow(self.project, scenario_id="air-ISAplus35-0")["cases"][0]
        terms = case["node_traces"]["n07"]["substitutions"]
        self.assertEqual(thickness, next(t["value"] for t in terms if t["name"] == "δ_i"))
        return case

    def test_clearance_limits_only_compressed_paths(self) -> None:
        """Thin layers fit both models and taller layers encounter the frame before the skin."""
        for area, floor in ((18.272, True), (25.75, False)):
            segments = self.project["aircraft"]["segments"]
            segments[0]["opaque_skin_area_m2"] = area
            segments[2]["has_airtight_floor"] = floor
            previous = {}
            for depth in (0.0127, 0.0254, 0.0508, 0.10):
                with self.subTest(area=area, floor=floor, depth=depth):
                    nominal = self.case("nominal", depth)
                    compressed = self.case("compressed_effective_thickness", depth)
                    for strategy, row in (("nominal", nominal), ("compressed", compressed)):
                        self.assertLess(row["total_w"], previous.get(strategy, float("inf")))
                        previous[strategy] = row["total_w"]
                        self.assertEqual(floor, row["branches_w"]["floor"] > 0)
                        trace = row["segments"][0]["traces"][0]
                        expected = depth if strategy == "nominal" else min(depth, 0.08339)
                        self.assertEqual(expected, trace["insulation_eff_m"])
                    if depth < 0.019:
                        self.assertEqual(nominal["total_w"], compressed["total_w"])
                    else:
                        self.assertLess(nominal["total_w"], compressed["total_w"])

    def test_conductivity_is_shared_by_all_insulated_branches(self) -> None:
        """A more conductive material increases each hot-side load without changing glazing."""
        insulation = self.project["aircraft"]["insulation"]
        for key in ("nominal", "compressed_effective_thickness"):
            insulation["conductivity_w_m_k"] = 0.038
            before = self.case(key, 0.0508)["branches_w"]
            insulation["conductivity_w_m_k"] = 0.045
            after = self.case(key, 0.0508)["branches_w"]
            for branch in ("skin_band", "frame_stringer", "floor", "endwall"):
                self.assertGreater(after[branch], before[branch])
            self.assertEqual(before["glazing"], after["glazing"])

    def test_invalid_thickness_never_reaches_a_strategy(self) -> None:
        """Reject bad project input even if an override could otherwise replace it."""
        for key in ("nominal", "compressed_effective_thickness"):
            for value in (-0.01, 0, True, None, float("inf")):
                with self.subTest(strategy=key, thickness=value), self.assertRaises(InputError):
                    self.case(key, value)
