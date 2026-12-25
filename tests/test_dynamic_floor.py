"""Verify floor gate and beam field audit."""

import unittest

from temperature_load.domains.thermal_cabin.entities import FloorEntity
from temperature_load.domains.thermal_cabin.floor import solve_floor


class DynamicFloorTests(unittest.TestCase):
    """Check skipped and layered floor paths."""

    def test_gate_and_layered_model(self) -> None:
        """Closed gates skip physics and layered floors expose active fields."""
        skipped = solve_floor(FloorEntity("f0", "off", "s", project_floor_enabled=False, area_m2=2.0), 40.0, 20.0)
        self.assertEqual(skipped.status, "skipped")
        solved = solve_floor(FloorEntity("f1", "on", "s", model="layered_floor_v1", area_m2=2.0, beam_u=0.2), 40.0, 20.0)
        self.assertEqual(solved.status, "solved")
        self.assertIn("beam_u", solved.active_beam_fields)

    def test_textbook_ch3_exercise_10_beam_fin_model(self) -> None:
        """Textbook §3.1.1(3)(2) Eq. (3-47)-(3-58) converges for Exercise 10 parameters."""
        floor = FloorEntity(
            "f-ex10", "textbook exercise 10 floor", "s",
            model="double_cavity_fin_v1",
            area_m2=0.627,
            insulation_m=0.003,
            insulation_conductivity_w_m_k=0.0208,
            u=0.658,
            L=1.372,
            lambda_=17.31,
            A1=0.043,
            A2=0.043,
            A3=0.783,
            A4=7.54e-4,
        )
        result = solve_floor(floor, -44.0, 21.0, lower_bay_temperature_c=7.2)
        self.assertEqual(result.status, "solved")
        self.assertIn("textbook_ch3_eq_3_47_to_3_58_kelvin_weighted", result.diagnostics)
        for symbol in ("u", "L", "lambda", "A1", "A2", "A3", "A4"):
            self.assertIn(symbol, result.active_beam_fields)
        self.assertGreater(len(result.iterations), 0)
        final_t_as = result.iterations[-1]["t_as_c"]
        self.assertLess(final_t_as, 21.0)
        self.assertGreater(final_t_as, -44.0)
        self.assertLess(result.heat_w, 0.0)
        self.assertTrue(result.converged)
        self.assertLess(result.balance_residual_w, 1e-5)

    def test_zero_area_and_out_of_bounds_floor_do_not_diverge(self) -> None:
        """Zero floor area skips cleanly and unphysical cavity balance never marks solved."""
        zero_floor = FloorEntity(
            "f-zero", "zero", "s", model="double_cavity_fin_v1", area_m2=0.0,
            u=0.32, L=1.2, lambda_=120.8, A1=0.1, A2=0.1, A3=0.4, A4=0.001,
        )
        zero_res = solve_floor(zero_floor, 68.1, 24.0)
        self.assertEqual(zero_res.status, "skipped")
        self.assertEqual(zero_res.heat_w, 0.0)

        tiny_floor = FloorEntity(
            "f-tiny", "tiny", "s", model="double_cavity_fin_v1", area_m2=0.001,
            u=0.32, L=1.2, lambda_=120.8, A1=0.1, A2=0.1, A3=0.4, A4=0.001,
        )
        tiny_res = solve_floor(tiny_floor, 68.1, 24.0)
        self.assertEqual(tiny_res.status, "unconverged")
        self.assertFalse(tiny_res.converged)

    def test_layered_floor_beam_fraction_changes_heat_load(self) -> None:
        """Nonzero beam_u in layered_floor_v1 models a real thermal bridge."""
        no_beam = solve_floor(FloorEntity("f-a", "a", "s", model="layered_floor_v1", area_m2=4.0, beam_u=0.0), 50.0, 20.0)
        with_beam = solve_floor(FloorEntity("f-b", "b", "s", model="layered_floor_v1", area_m2=4.0, beam_u=0.3), 50.0, 20.0)
        self.assertGreater(with_beam.heat_w, no_beam.heat_w)

