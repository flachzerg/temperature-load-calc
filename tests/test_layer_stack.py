"""Verify layer-stack closure and compression diagnostics."""

import unittest

from temperature_load.domains.thermal_cabin.layers import LayerSpec, LayerStack, resolve_stack


class LayerStackTests(unittest.TestCase):
    """Check residual gaps and compressed insulation."""

    def test_residual_gap_closes_clearance(self) -> None:
        """A residual gap receives the remaining geometric clearance."""
        stack = LayerStack("s", "wall", (LayerSpec("skin", "skin", thickness_m=0.002),
                                           LayerSpec("ins", "insulation", thickness_m=0.04, thickness_mode="compressible"),
                                           LayerSpec("gap", "air", kind="air_gap", thickness_mode="residual")), 0.05)
        result = resolve_stack(stack)
        self.assertAlmostEqual(result.used_thickness_m, 0.05)
        self.assertGreaterEqual(result.compression_ratio, 0.0)
        self.assertTrue(any(row["id"] == "gap" for row in result.resolved_layers))

    def test_equivalent_resistance_does_not_consume_clearance_and_preserves_order(self) -> None:
        """An 8 mm skin-side model assumption does not shrink primary residual clearance."""
        r_skin = 1.0 / (0.02622 / 0.008 + 5.0)
        stack = LayerStack(
            "s8", "net_skin",
            (
                LayerSpec("skin", "skin", thickness_m=0.002),
                LayerSpec("r_skin", "8mm model assumption", kind="equivalent_resistance",
                          thickness_m=0.008, resistance_m2_k_w=r_skin),
                LayerSpec("ins", "insulation", thickness_m=0.050, thickness_mode="compressible"),
                LayerSpec("gap", "primary air gap", kind="air_gap", thickness_mode="residual"),
                LayerSpec("liner", "liner", thickness_m=0.002),
            ),
            0.072,
        )
        result = resolve_stack(stack)
        self.assertEqual([row["id"] for row in result.resolved_layers], ["skin", "r_skin", "ins", "gap", "liner"])
        gap = next(row for row in result.resolved_layers if row["id"] == "gap")
        self.assertAlmostEqual(gap["thickness_m"], 0.018, places=6)
        self.assertAlmostEqual(result.used_thickness_m, 0.072, places=6)
        self.assertAlmostEqual(result.compression_ratio, 0.0, places=6)
        self.assertEqual(result.diagnostics, ())

    def test_compressible_layer_reserves_subsequent_fixed_layers(self) -> None:
        """Fixed liner after compressible insulation is reserved before computing compression."""
        stack = LayerStack(
            "s50", "compressed",
            (
                LayerSpec("skin", "skin", thickness_m=0.002),
                LayerSpec("ins", "insulation", thickness_m=0.050, thickness_mode="compressible"),
                LayerSpec("gap", "gap", kind="air_gap", thickness_mode="residual"),
                LayerSpec("liner", "liner", thickness_m=0.002),
            ),
            0.050,
        )
        result = resolve_stack(stack)
        self.assertTrue(result.valid)
        self.assertAlmostEqual(result.effective_insulation_m, 0.046, places=6)
        self.assertAlmostEqual(result.used_thickness_m, 0.050, places=6)
        self.assertAlmostEqual(result.closure_residual_m, 0.0, places=6)

