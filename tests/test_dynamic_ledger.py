"""Verify dual ledger outputs and inter-zone conservation."""

import unittest

from temperature_load.domains.thermal_cabin.parametric_run import ParametricCabinRun
from temperature_load.domains.thermal_cabin.presets import regional_4zone_preset


class DynamicLedgerTests(unittest.TestCase):
    """Check physical, applied, excluded, and final ledgers."""

    def test_ledgers_and_conservation(self) -> None:
        """Inter-zone bulkhead credits cancel in the partition ledger."""
        result = ParametricCabinRun(regional_4zone_preset()).execute_case({"id": "case", "ambient_c": -5.0})
        self.assertIn("physical_outputs", result)
        self.assertIn("applied_contributions", result)
        self.assertIn("excluded", result)
        self.assertAlmostEqual(result["final_totals"]["partition_conservation_w"], 0.0)

