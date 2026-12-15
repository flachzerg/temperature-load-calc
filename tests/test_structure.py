"""结构传热模型：68 mm 气隙判据、肋片效率与热流方向。"""

import unittest

from temperature_load.structure import Settings, compute, total_heat


def structure(band_area=10.0, skin_insulation=0.0508, frame_insulation=0.0254,
              frame_height=0.06481, frame_count=1, stringer_length=5.0):
    return {
        "depth_m": 0.068,
        "skin": {"thickness_m": 0.0015, "conductivity_w_m_k": 120},
        "insulation": {"conductivity_w_m_k": 0.038},
        "liner": {"thickness_m": 0.003, "conductivity_w_m_k": 0.24},
        "gap": {"emissivity_hot": 0.55, "emissivity_cold": 0.75},
        "bands": [{"id": "gt17", "name": "17 长桁以上", "area_m2": band_area,
                   "skin_insulation_m": skin_insulation, "frame_insulation_m": frame_insulation}],
        "frames": [{"id": "11-23", "count": frame_count, "height_m": frame_height,
                    "thickness_m": 0.00125, "perimeter_m": 3.71}],
        "stringers": {"count": 54, "height_m": 0.0198, "thickness_m": 0.0012, "length_m": stringer_length},
    }


class StructureTests(unittest.TestCase):
    """Guard the requirement-1205 depth rule and the textbook fin chain."""

    def test_net_skin_gap_is_depth_minus_insulation(self) -> None:
        """50.8 mm insulation leaves 17.2 mm of air behind the lining."""
        result = compute(structure(), 43.76, 24.0, 9.0, Settings())
        band = result["bands"][0]
        self.assertAlmostEqual(band["gap_m"] * 1000, 17.2, places=6)
        self.assertAlmostEqual(band["insulation_m"], 0.0508, places=9)

    def test_frame_insulation_is_compressed_to_the_remaining_space(self) -> None:
        """A 64.81 mm frame cannot hold 25.4 mm of insulation inside 68 mm."""
        result = compute(structure(), 43.76, 24.0, 9.0, Settings())
        segment = result["frames"][0]["segments"][0]
        self.assertAlmostEqual(segment["gap_m"], 0.0, places=12)
        self.assertAlmostEqual(segment["insulation_m"], 0.068 - 0.06481, places=9)

    def test_frame_efficiency_stays_below_one(self) -> None:
        """The fin chain returns 0 < η_f < 1 and a positive efficiency argument."""
        result = compute(structure(), 43.76, 24.0, 9.0, Settings())
        fin = result["frames"][0]["segments"][0]["fin"]
        self.assertGreater(fin["parameter"], 0.0)
        self.assertGreater(fin["ml"], 0.0)
        self.assertLess(fin["efficiency"], 1.0)

    def test_heat_follows_the_temperature_direction(self) -> None:
        """Hot skin drives heat inward; a cold skin reverses every branch."""
        hot = compute(structure(), 43.76, 24.0, 9.0, Settings())
        cold = compute(structure(), -41.29, 22.0, 9.0, Settings())
        self.assertGreater(hot["total_w"], 0.0)
        self.assertLess(cold["total_w"], 0.0)
        self.assertAlmostEqual(hot["total_w"], total_heat(structure(), 43.76, 24.0, 9.0, Settings()), places=6)
        self.assertAlmostEqual(hot["total_w"], hot["net_w"] + hot["frame_w"] + hot["stringer_w"], places=6)

    def test_area_scales_the_net_skin_branch(self) -> None:
        """Doubling the band area doubles the net-skin heat, not the frame heat."""
        one = compute(structure(band_area=10.0), 43.76, 24.0, 9.0, Settings())
        two = compute(structure(band_area=20.0), 43.76, 24.0, 9.0, Settings())
        self.assertAlmostEqual(two["net_w"], 2.0 * one["net_w"], places=6)
        self.assertAlmostEqual(two["frame_w"], one["frame_w"], places=6)


if __name__ == "__main__":
    unittest.main()
