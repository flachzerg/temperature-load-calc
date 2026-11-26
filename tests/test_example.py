"""Check the textbook example against its printed and independently audited figures."""

import unittest

from temperature_load.example_3_1 import verify_example


class TextbookExampleTests(unittest.TestCase):
    """Distinguish the book's arithmetic from recalculation with its stated inputs."""

    def test_printed_entries_sum_to_the_printed_total(self) -> None:
        """Preserve the published numbers and count the interior-wall subtotal once."""
        printed = verify_example()["printed"]
        self.assertEqual(printed["loads_w"], {
            "wall": 3226.0,
            "bulkhead": 218.5,
            "floor": 634.5,
            "inner_wall": 853.0,
            "solar": 2464.8,
            "radiation": 233.4,
            "people": 232.0,
            "equipment": 4200.0,
            "anti_ice": 0.0,
            "leakage": 108.8,
        })
        self.assertEqual(printed["total_w"], 11318.0)
        self.assertAlmostEqual(printed["sum_w"], 11318.0, places=9)
        self.assertAlmostEqual(printed["sum_residual_w"], 0.0, places=9)

    def test_recalculated_loads_and_differences(self) -> None:
        """Catch changes to any branch or use of the wrong Kelvin conversion."""
        result = verify_example()
        expectations = {
            "textbook_recalculation": (
                273.0, 11350.106358115419, 3224.563676320087,
                206.796055919090, 636.893175766051, 233.176650203765,
            ),
            "si_recalculation": (
                273.15, 11328.421746469347, 3208.100934056893,
                205.757870338145, 633.704453965595, 232.181688202285,
            ),
        }
        for case_name, expected in expectations.items():
            offset, total, wall, bulkhead, floor, radiation = expected
            with self.subTest(case=case_name):
                case = result[case_name]
                self.assertEqual(case["kelvin_offset"], offset)
                self.assertAlmostEqual(case["total_w"], total, places=8)
                self.assertEqual(case["loads_w"].keys(), result["printed"]["loads_w"].keys())
                for name, load in {
                    "wall": wall,
                    "bulkhead": bulkhead,
                    "floor": floor,
                    "inner_wall": bulkhead + floor,
                    "solar": 2507.910133239761,
                    "radiation": radiation,
                    "people": 232.0,
                    "equipment": 4200.0,
                    "anti_ice": 0.0,
                    "leakage": 108.766666666667,
                }.items():
                    with self.subTest(load=name):
                        self.assertAlmostEqual(case["loads_w"][name], load, places=8)
                        self.assertAlmostEqual(
                            case["delta_from_printed_w"][name],
                            load - result["printed"]["loads_w"][name],
                            places=8,
                        )
                self.assertAlmostEqual(
                    case["delta_from_printed_w"]["total"], total - 11318.0, places=8,
                )

    def test_floor_uses_the_stated_neighbor_air_speed_and_converges(self) -> None:
        """Verify that the neighboring film and the floor longwave solve are evaluated."""
        case = verify_example()["textbook_recalculation"]
        self.assertAlmostEqual(case["intermediates"]["neighbor_h_w_m2_k"], 2.682712521975, places=9)
        initial, final = case["floor_iterations"][0], case["floor_iterations"][-1]
        self.assertEqual(initial["h_r_w_m2_k"], 0.0)
        self.assertAlmostEqual(initial["floor_underside_c"], 35.477399240988, places=9)
        self.assertAlmostEqual(final["floor_underside_c"], 42.246278497242, places=9)
        self.assertAlmostEqual(final["next_h_r_w_m2_k"], 2.471324446788, places=9)
        self.assertLess(abs(final["next_h_r_w_m2_k"] - final["h_r_w_m2_k"]), 1e-12)
        self.assertLess(abs(final["continuity_residual_w"]), 1e-10)


if __name__ == "__main__":
    unittest.main()
