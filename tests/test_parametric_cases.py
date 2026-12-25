"""Verify the three Track B presets and batch APIs."""

import unittest

from temperature_load.domains.thermal_cabin.parametric_run import ParametricCabinRun
from temperature_load.domains.thermal_cabin.presets import (
    airliner_78_preset, airliner_78_scenario_sets, example_3_1_preset,
    migrate_v2_handoff_to_v3, regional_4zone_preset,
)


class ParametricCaseTests(unittest.TestCase):
    """Check realistic preset shape and migration metadata."""

    def test_presets_and_migration(self) -> None:
        """Example, regional, and 78-seat airliner presets execute through the same runner."""
        example = example_3_1_preset()
        self.assertEqual(len(example.frames), 10)
        regional = regional_4zone_preset()
        self.assertEqual(len(regional.zones), 4)
        cases = ParametricCabinRun(example).run_batch(({"id": "a", "ambient_c": 15.0}, {"id": "b", "ambient_c": -20.0}))
        self.assertEqual(len(cases), 2)
        migrated = migrate_v2_handoff_to_v3({"schema_version": 2, "aircraft": {"model_id": "v2", "frame_range": {"first": 4, "last": 6}, "segments": [{"id": "A", "frame_range": [4, 6], "opaque_skin_area_m2": 2.0}]}})
        self.assertEqual(migrated.metadata["migration_summary"]["source_schema"], 2)
        self.assertEqual([frame.label for frame in migrated.frames], ["4", "5", "6"])
        self.assertIn("migrated_fields", migrated.metadata["migration_summary"])
        self.assertNotIn("lossless_fields", migrated.metadata["migration_summary"])

    def test_example_3_1_positive_supersonic_recovery_and_totals(self) -> None:
        """Supersonic Example 3-1 preset computes positive cooling load matching textbook direction."""
        example = example_3_1_preset()
        result = ParametricCabinRun(example).execute_case({
            "id": "cruise", "mach": 1.67, "altitude_m": 15000, "ambient_c": 216.65 - 273.15, "cabin_c": 21.0,
        })
        self.assertGreater(result["physical_outputs"]["outer_temperature_c"], 50.0)
        wall_sum = (result["physical_outputs"]["segments"]["segment:outer_wall"]["heat_w"]
                    + result["physical_outputs"]["segments"]["segment:bare_wall"]["heat_w"]
                    + sum(row["conduction_w"] for row in result["physical_outputs"]["windows_by_id"].values()))
        self.assertGreater(wall_sum, 2400.0)
        self.assertGreater(result["final_totals"]["total_w"], 10000.0)
        self.assertLess(result["final_totals"]["total_w"], 12000.0)

    def test_airliner_78_perturbation_and_zone_overrides(self) -> None:
        """Stringer/window edits affect heat load and zone overrides + floor gates propagate to all branches."""
        from dataclasses import replace

        airliner = airliner_78_preset()
        scenario = airliner_78_scenario_sets()[0]["scenarios"][0]
        base = ParametricCabinRun(airliner).execute_case(scenario)["final_totals"]["total_w"]

        fewer_stringers = replace(
            airliner,
            stringer_runs=(replace(airliner.stringer_runs[0], count=1),),
        )
        self.assertNotAlmostEqual(ParametricCabinRun(fewer_stringers).execute_case(scenario)["final_totals"]["total_w"], base, places=3)

        more_windows = replace(
            airliner,
            windows=(replace(airliner.windows[0], count=20), *airliner.windows[1:]),
        )
        self.assertNotAlmostEqual(ParametricCabinRun(more_windows).execute_case(scenario)["final_totals"]["total_w"], base, places=3)

        # Zone temperature equal to outer skin (68.1 C) + SegmentEntity.floor_enabled=False -> zero wall, bypassed floor, zero radar bulkhead.
        gated_airliner = replace(
            airliner,
            segments=(replace(airliner.segments[0], floor_enabled=False), *airliner.segments[1:]),
        )
        matched = ParametricCabinRun(gated_airliner).execute_case({
            **scenario,
            "zone_temperatures": {"zone:cockpit": 68.1},
        })
        self.assertAlmostEqual(matched["physical_outputs"]["segments"]["segment:cockpit"]["heat_w"], 0.0, places=6)
        self.assertEqual(matched["physical_outputs"]["floors_by_id"]["floor:cockpit"]["status"], "skipped")
        self.assertAlmostEqual(matched["physical_outputs"]["partitions_by_id"]["bulkhead:radar-cockpit"]["heat_w"], 0.0, places=6)

        # 0.0 C override must not be discarded by falsy fallback.
        zero_zone = ParametricCabinRun(airliner).execute_case({
            **scenario,
            "zone_temperatures": {"zone:cockpit": 0.0},
        })
        self.assertAlmostEqual(zero_zone["physical_outputs"]["partitions_by_id"]["bulkhead:radar-cockpit"]["left_temperature_c"], 0.0, places=6)

    def test_airliner_78_preset_geometry_and_batch(self) -> None:
        """The 65-frame 78-seat airliner resolves frame 5a, K=850 mm datum, and 13 reference cases."""
        airliner = airliner_78_preset()
        self.assertEqual(len(airliner.frames), 65)
        self.assertIn("5a", {frame.label for frame in airliner.frames})
        self.assertEqual(len(airliner.zones), 4)
        self.assertEqual(len(airliner.segments), 5)
        self.assertEqual(len(airliner.bulkheads), 6)
        runner = ParametricCabinRun(airliner)
        resolved = runner.resolve_geometry()
        self.assertAlmostEqual(resolved.frames[0].x_m or 0.0, 0.85, places=6)
        self.assertAlmostEqual(resolved.frames[-1].x_m or 0.0, 29.675, places=3)
        scenarios = airliner_78_scenario_sets()[0]["scenarios"]
        self.assertEqual(len(scenarios), 13)
        results = runner.run_batch(scenarios)
        self.assertEqual(len(results), 13)
        self.assertGreater(results[0]["final_totals"]["total_w"], 0.0)
        self.assertLess(results[-1]["final_totals"]["total_w"], 0.0)
        cockpit_trace = results[0]["physical_outputs"]["segments"]["segment:cockpit"]["gap_solver"]
        self.assertIn("primary_gap", cockpit_trace["gap_resistances_m2_k_w"])

