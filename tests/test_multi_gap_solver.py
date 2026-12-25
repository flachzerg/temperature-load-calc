"""Verify coupled multi-gap iteration and analytic no-gap path."""

import unittest

from temperature_load.domains.thermal_cabin.gap_solver import solve_gap_stack
from temperature_load.domains.thermal_cabin.layers import LayerSpec, LayerStack


class MultiGapSolverTests(unittest.TestCase):
    """Check independent gaps and no fabricated no-gap iterations."""

    def test_two_gaps_and_no_gap(self) -> None:
        """Two gaps converge with separate records and no-gap is analytic."""
        stack = LayerStack("s", "double", (LayerSpec("a", "skin", thickness_m=0.001, conductivity_w_m_k=120.0),
                                            LayerSpec("g1", "gap", kind="air_gap", thickness_m=0.01),
                                            LayerSpec("i", "ins", thickness_m=0.02, conductivity_w_m_k=0.04),
                                            LayerSpec("g2", "gap", kind="air_gap", thickness_m=0.01),
                                            LayerSpec("b", "liner", thickness_m=0.001, conductivity_w_m_k=120.0)), 0.042)
        result = solve_gap_stack(stack, 40.0, 20.0)
        self.assertIn("g1", result.gap_resistances_m2_k_w)
        self.assertIn("g2", result.gap_resistances_m2_k_w)
        no_gap = LayerStack("n", "solid", (LayerSpec("i", "ins", thickness_m=0.02, conductivity_w_m_k=0.04),), 0.02)
        analytic = solve_gap_stack(no_gap, 40.0, 20.0)
        self.assertEqual(analytic.iterations, ())

    def test_residual_gap_and_compressible_insulation_drive_thermal_solve(self) -> None:
        """Thermal resistance uses resolved compressed insulation and residual air gap."""
        # Open clearance: 0.072 m clearance, 0.050 m insulation -> 0.022 m residual gap.
        open_stack = LayerStack(
            "open", "open",
            (
                LayerSpec("ins", "insulation", thickness_m=0.050, thickness_mode="compressible", conductivity_w_m_k=0.035),
                LayerSpec("gap", "air", kind="air_gap", thickness_mode="residual"),
            ),
            0.072,
        )
        solved_open = solve_gap_stack(open_stack, 60.0, 24.0)
        self.assertTrue(solved_open.converged)
        self.assertIn("gap", solved_open.gap_resistances_m2_k_w)
        self.assertAlmostEqual(solved_open.layer_resistances_m2_k_w[0], 0.050 / 0.035, places=6)

        # Tight clearance: 0.030 m clearance compresses 0.050 m insulation to 0.030 m and closes residual gap.
        tight_stack = LayerStack(
            "tight", "tight",
            (
                LayerSpec("ins", "insulation", thickness_m=0.050, thickness_mode="compressible", conductivity_w_m_k=0.035),
                LayerSpec("gap", "air", kind="air_gap", thickness_mode="residual"),
            ),
            0.030,
        )
        solved_tight = solve_gap_stack(tight_stack, 60.0, 24.0)
        self.assertTrue(solved_tight.converged)
        self.assertEqual(solved_tight.gap_resistances_m2_k_w, {})
        self.assertAlmostEqual(solved_tight.layer_resistances_m2_k_w[0], 0.030 / 0.035, places=6)
        self.assertGreater(solved_tight.heat_flux_w_m2, solved_open.heat_flux_w_m2)

    def test_invalid_clearance_and_bad_conductivity_rejected(self) -> None:
        """C < 0 stacks and non-positive conductivities raise ValueError instead of silent success."""
        overflow = LayerStack(
            "bad-h", "bad",
            (
                LayerSpec("skin", "skin", thickness_m=0.040, conductivity_w_m_k=120.0),
                LayerSpec("liner", "liner", thickness_m=0.040, conductivity_w_m_k=0.25),
            ),
            0.050,
        )
        with self.assertRaises(ValueError):
            solve_gap_stack(overflow, 60.0, 24.0)
        bad_k = LayerStack("bad-k", "bad", (LayerSpec("ins", "ins", thickness_m=0.02, conductivity_w_m_k=0.0),), 0.02)
        with self.assertRaises(ValueError):
            solve_gap_stack(bad_k, 60.0, 24.0)

