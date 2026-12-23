"""Verify dynamic entity stationing and net-area geometry."""

import unittest

from temperature_load.domains.thermal_cabin.entities import FrameEntity, ParametricCabinModel, SegmentEntity, WindowEntity, ZoneEntity
from temperature_load.domains.thermal_cabin.geometry import net_area, resolve_frame_stations, segment_length_m


class EntityGeometryTests(unittest.TestCase):
    """Check non-uniform frames and shared boundaries."""

    def test_stations_and_net_area(self) -> None:
        """Stations accumulate spacing and windows subtract once."""
        frames = resolve_frame_stations((FrameEntity.create("A", 0, spacing_to_next_m=1.0, perimeter_m=4.0),
                                         FrameEntity.create("B", 1, spacing_to_next_m=2.0, perimeter_m=4.0),
                                         FrameEntity.create("C", 2, perimeter_m=4.0)))
        zone = ZoneEntity("z", "zone")
        segment = SegmentEntity("s", "segment", frames[0].id, frames[2].id, zone.id, area_mode="gross")
        model = ParametricCabinModel("m", "model", zones=(zone,), frames=frames, segments=(segment,),
                                     windows=(WindowEntity("w", "window", segment.id, 1, 1.0),))
        self.assertEqual([frame.x_m for frame in frames], [0.0, 1.0, 3.0])
        self.assertEqual(segment_length_m(segment, frames), 3.0)
        self.assertEqual(net_area(segment, model), 11.0)

