"""Protect numerical repeatability and privacy across repeated weather and trace rows."""

import unittest
from copy import deepcopy

from temperature_load.domains.thermal_cabin.pack import ParametricAdapter
from temperature_load.domains.thermal_cabin.vnext import derive_from_baseline
from temperature_load.workflow_privacy import redact


class BatchIsolationTests(unittest.TestCase):
    """Exercise shared batch inputs with independently mutable results."""

    def test_weather_order_and_trace_mutation(self) -> None:
        """A previous solve or a caller editing its trace cannot seed the next gap iteration."""
        project = derive_from_baseline("handoff-cabin-20261220")
        runner = ParametricAdapter(project, project["workflow"])
        scenarios = project["scenario_sets"][0]["scenarios"]
        hot = next(row for row in scenarios if row["id"] == "air-ISAplus35-0")
        first = runner.execute_case(hot)
        self.assertAlmostEqual(first["total_w"], 6998.57855438952, delta=1e-9)
        expected = deepcopy(first)
        for segment in first["physical_outputs"]["segments"].values():
            for band in segment["bands"]:
                for path in [band["gap_solver"], *band["rib_paths"]]:
                    path["layer_resistances_m2_k_w"].clear()
                    path["iterations"].clear()
        runner.execute_case(scenarios[-1])
        self.assertEqual(runner.execute_case(hot), expected)

    def test_repeated_keys_preserve_privacy_and_aliases(self) -> None:
        """Recheck values and node visibility even when earlier rows had public keys."""
        shared = {"values": [1.0, 2.0]}
        rows = [
            {"id": "a", "type": "node", "config": {}, "value": 1.0},
            {"id": "b", "type": "node", "config": {"visibility": "local"}, "value": "private"},
            {"id": "c", "type": "node", "config": shared, "value": "/private/file"},
            {"id": "d", "type": "node", "config": shared, "value": "/private/file"},
            {"path": "one"}, {"path": "two"}, {"path": "field", "equals": 1},
        ]
        public = redact(rows)
        self.assertEqual(public[1], {"id": "b", "type": "node", "visibility": "redacted", "enabled": True})
        self.assertIs(public[2]["config"], public[3]["config"])
        self.assertIsNot(public[2]["config"]["values"], shared["values"])
        self.assertEqual([row["value"] for row in public[2:4]], ["[local path omitted]"] * 2)
        self.assertEqual([row["path"] for row in public[4:]], ["[local path omitted]"] * 2 + ["field"])
