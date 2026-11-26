"""Check steady-state calculation against independent thermal balances."""

import unittest

from temperature_load.loads import calculate_case
from temperature_load.thermal import ThermalError, gap_transfer


def solid(name: str, thickness: float, conductivity: float) -> dict:
    """Describe a solid layer for an analytic calculation fixture."""
    return {
        "type": "solid", "name": name, "thickness_m": thickness,
        "conductivity_w_m_k": conductivity,
    }


def gap(name: str, thickness: float = 0.01, mode: str = "conductive") -> dict:
    """Describe an air gap with positive radiative exchange."""
    return {
        "type": "gap", "name": name, "thickness_m": thickness,
        "conductivity_w_m_k": 0.025, "emissivity_hot": 0.8,
        "emissivity_cold": 0.6, "mode": mode, "orientation": "vertical",
        "height_m": 0.5, "nu_m2_s": 1e-5,
    }


def zone(zone_id: str = "cabin") -> dict:
    """Return one cabin with a 10 m² wall of U = 5 W/(m² K)."""
    return {
        "id": zone_id, "name": zone_id, "h_inside_w_m2_k": 10.0,
        "length_m": 3.0, "volume_m3": 10.0,
        "wall": {"area_m2": 10.0, "layers": [solid("Wall", 0.02, 0.2)], "fins": []},
        "glazing": [],
    }


def aircraft(*zones: dict, partitions: list[dict] | None = None) -> dict:
    """Assemble a minimal two-boundary aircraft input."""
    return {
        "name": "Analytic fixture", "sources": [], "assumptions": [],
        "zones": list(zones), "partitions": [] if partitions is None else partitions,
    }


def scenario(**changes: object) -> dict:
    """Set a repeatable ground case and apply individual test changes."""
    return {
        "id": "test", "label": "Test", "mode": "ground", "altitude_m": 0.0,
        "ambient_c": 40.0, "cabin_c": 20.0, "skin_c": 30.0,
        "solar_w_m2": 0.0, **changes,
    }


class SteadyCalculationTests(unittest.TestCase):
    """Exercise the calculation through its normal case entry point."""

    def test_analytic_single_layer_and_sign(self) -> None:
        """A prescribed skin yields the signed heat from two series resistances."""
        for skin, expected in [(30.0, 500.0), (20.0, 0.0), (10.0, -500.0)]:
            with self.subTest(skin=skin):
                result = calculate_case(aircraft(zone()), scenario(skin_c=skin))
                self.assertAlmostEqual(result["zones"][0]["loads_w"]["wall"], expected)
                self.assertAlmostEqual(result["total_w"], expected)
                self.assertAlmostEqual(result["cooling_w"], max(expected, 0.0))
                self.assertAlmostEqual(result["heating_w"], max(-expected, 0.0))

    def test_ground_skin_includes_structural_flux(self) -> None:
        """The exterior film and insulated wall form a closed series circuit."""
        result = calculate_case(aircraft(zone()), scenario(
            skin_c=None, h_outside_w_m2_k=10.0, skin_emissivity=0.0,
        ))
        cabin = result["zones"][0]
        self.assertAlmostEqual(cabin["skin_c"], 100.0 / 3.0, places=5)
        self.assertAlmostEqual(cabin["loads_w"]["wall"], 2000.0 / 3.0, places=4)
        balance = next(step for step in cabin["steps"] if step.get("iterations"))
        self.assertLessEqual(abs(balance["iterations"][-1]["residual_w"]), 1e-4)

    def test_integral_json_float_is_a_valid_iteration_limit(self) -> None:
        """JSON numbers with integral value are accepted regardless of their spelling."""
        data = aircraft(zone())
        args = {"skin_c": None, "h_outside_w_m2_k": 10.0, "skin_emissivity": 0.0}
        whole = calculate_case(data, scenario(**args, solver={"max_iterations": 100}))
        decimal = calculate_case(data, scenario(**args, solver={"max_iterations": 100.0}))
        self.assertEqual(decimal, whole)

    def test_ground_skin_balances_external_longwave_and_solar(self) -> None:
        """Use a known root and synthesize incident solar from its heat loss."""
        skin_k, sky_k, ground_k = 303.15, 230.0, 285.0
        sky_flux = 0.5 * 0.8 * 5.67e-8 * (skin_k**4 - sky_k**4)
        ground_flux = 0.5 * 0.8 * 0.9 * 5.67e-8 * (skin_k**4 - ground_k**4)
        # 50 W/m² enters the wall and 100 W/m² enters through exterior convection.
        incident = (50.0 + sky_flux + ground_flux - 100.0) / (0.8 * 0.3)
        result = calculate_case(aircraft(zone()), scenario(
            skin_c=None, h_outside_w_m2_k=10.0, skin_emissivity=0.8,
            sky_k=sky_k, ground_k=ground_k, ground_emissivity=0.9,
            solar_absorptivity=0.8, skin_projection_ratio=0.3, solar_w_m2=incident,
        ))
        self.assertAlmostEqual(result["zones"][0]["skin_c"], 30.0, places=5)

    def test_recovery_uses_absolute_temperature_and_true_airspeed(self) -> None:
        """Mach and its equivalent true airspeed select the same recovery boundary."""
        for speed in [{"mach": 1.0}, {"true_airspeed_m_s": (1.4 * 287 * 223.15)**0.5}]:
            with self.subTest(speed=speed):
                result = calculate_case(aircraft(zone()), scenario(
                    skin_c=None, mode="flight", altitude_m=10000.0, ambient_c=-50.0, **speed,
                ))
                self.assertAlmostEqual(result["zones"][0]["skin_c"], -10.2793, places=3)

    def test_flight_outside_recovery_range_needs_exterior_film(self) -> None:
        """Do not extrapolate the prescribed recovery-skin approximation at its boundary."""
        flight = scenario(skin_c=None, mode="flight", altitude_m=16000.0, mach=1.0,
                          ambient_c=-50.0, skin_emissivity=0.0)
        with self.assertRaisesRegex(ThermalError, "h_outside_w_m2_k"):
            calculate_case(aircraft(zone()), flight)
        flight["h_outside_w_m2_k"] = 10.0
        result = calculate_case(aircraft(zone()), flight)
        self.assertAlmostEqual(result["zones"][0]["skin_c"], -0.1862, places=5)

    def test_two_air_gaps_preserve_continuity(self) -> None:
        """Both serial gaps converge at their own surfaces with a shared heat flux."""
        cabin = zone()
        cabin["wall"]["layers"] = [gap("Outer air"), solid("Wall", 0.02, 0.2), gap("Inner air", 0.02)]
        result = calculate_case(aircraft(cabin), scenario(skin_c=50.0))["zones"][0]
        gaps = [step for step in result["steps"] if step["section"] == "wall" and step.get("iterations")]
        self.assertEqual(len(gaps), 2)
        self.assertAlmostEqual(gaps[0]["iterations"][-1]["heat_w"], result["loads_w"]["wall"])
        for step in gaps:
            final = step["iterations"][-1]
            self.assertLessEqual(abs(final["residual_w"]), 1e-4)
            self.assertLessEqual(abs(final["residual_h_w_m2_k"]), 1e-6)
            self.assertGreater(final["h_r_w_m2_k"], 0.0)
        self.assertLess(gaps[0]["iterations"][-1]["left_c"], 50.00001)
        self.assertGreater(gaps[0]["iterations"][-1]["right_c"], gaps[1]["iterations"][-1]["left_c"])

    def test_gap_range_and_equal_temperature(self) -> None:
        """Check supported Gr regimes, a textbook gap in coverage, and the equal-T limit."""
        layer = gap("Vertical", mode="correlation")
        self.assertEqual(gap_transfer(layer, 20.0, 20.0).h_air, 2.5)
        self.assertAlmostEqual(gap_transfer(layer, 26.0, 20.0).h_air, 2.5)
        with self.assertRaisesRegex(ThermalError, "Gr"):
            gap_transfer(layer, 40.0, 20.0)
        layer["thickness_m"] = 0.03
        self.assertGreater(gap_transfer(layer, 40.0, 20.0).nu, 1.0)
        layer["orientation"] = "horizontal_hot_below"
        with self.assertRaisesRegex(ThermalError, "horizontal_hot_above"):
            gap_transfer(layer, 20.0, 40.0)
        layer.update(mode="fixed", fixed_h_w_m2_k=3.25)
        self.assertEqual(gap_transfer(layer, 20.0, 40.0).h_air, 3.25)

    def test_gap_solver_reports_iteration_limit(self) -> None:
        """A one-step solve with tight tolerances identifies its unfinished air gap."""
        cabin = zone()
        cabin["wall"]["layers"].insert(0, gap("Outer air"))
        with self.assertRaisesRegex(ThermalError, "Outer air"):
            calculate_case(aircraft(cabin), scenario(
                skin_c=60.0, solver={"max_iterations": 1, "h_tolerance": 1e-12, "heat_tolerance_w": 1e-12},
            ))

    def test_gap_correlation_never_accepts_a_result_in_the_uncovered_range(self) -> None:
        """Require an explicit alternative if a converged air gap falls outside the book."""
        cabin = zone()
        cabin["wall"]["layers"] = [gap("Unsupported", mode="correlation")]
        with self.assertRaisesRegex(ThermalError, "Unsupported.*Gr"):
            calculate_case(aircraft(cabin), scenario(skin_c=40.0))

    def test_glazing_and_fins_subtract_non_overlapping_footprint(self) -> None:
        """Count each window and fin once and recover the high-conductivity fin limit."""
        cabin = zone()
        cabin["wall"].update(fins=[{
            "name": "Frame", "count": 2, "span_m": 2.0, "height_m": 0.01,
            "thickness_m": 0.001, "conductivity_w_m_k": 1e12, "base_width_m": 0.25,
        }], fin_overlap_m2=0.2)
        cabin["glazing"] = [{
            "name": "Window", "count": 2, "area_m2": 1.0, "projected_area_m2": 0.5,
            "transmittance": 0.5, "layers": [solid("Pane", 0.01, 0.2)],
        }]
        result = calculate_case(aircraft(cabin), scenario(solar_w_m2=400.0))["zones"][0]
        self.assertAlmostEqual(result["loads_w"]["wall"], 368.004, places=5)
        self.assertAlmostEqual(result["loads_w"]["glazing"], 400.0 / 3.0)
        self.assertAlmostEqual(result["loads_w"]["solar"], 200.0)

    def test_zero_area_avoids_irrelevant_gap_correlation(self) -> None:
        """A zero-area surface carries no heat irrespective of unused layer properties."""
        cabin = zone()
        cabin["wall"].update(area_m2=0.0, layers=[gap("Unused", mode="correlation")])
        result = calculate_case(aircraft(cabin), scenario(skin_c=40.0))["zones"][0]
        self.assertEqual(result["loads_w"]["wall"], 0.0)

    def test_solar_zero_at_night_or_for_back_facing_window(self) -> None:
        """Only positive irradiance and positive projection create solar transmission."""
        for incident, projection, expected in [(0.0, 0.5, 0.0), (400.0, 0.0, 0.0), (400.0, 0.5, 125.0)]:
            with self.subTest(incident=incident, projection=projection):
                cabin = zone()
                cabin["glazing"] = [{
                    "name": "Window", "count": 1, "area_m2": 1.0, "projected_area_m2": projection,
                    "optical_layers": [{"transmittance": 0.75, "reflectance": 0.2},
                                       {"transmittance": 0.8, "reflectance": 0.2}],
                    "layers": [solid("Pane", 0.01, 0.2)],
                }]
                result = calculate_case(aircraft(cabin), scenario(solar_w_m2=incident))
                self.assertAlmostEqual(result["zones"][0]["loads_w"]["solar"], expected)

    def test_zero_irradiance_keeps_profile_interpolation_trace(self) -> None:
        """Keep the full altitude interpolation record even on a windowless dark case."""
        result = calculate_case(aircraft(zone()), scenario(solar_interpolation={
            "altitude_basis": "agl", "evaluation_altitude_m": 1500.0,
            "lower_altitude_m": 1000.0, "upper_altitude_m": 3000.0,
            "lower_solar_w_m2": 0.0, "upper_solar_w_m2": 0.0,
            "weight": 0.25, "source": "Measured night profile", "profile_id": "night",
        }))["zones"][0]
        traces = [step for step in result["steps"] if step["section"] == "solar"]
        self.assertEqual(len(traces), 1)
        self.assertEqual(traces[0]["value"], 0.0)
        self.assertEqual(traces[0]["unit"], "W/m²")
        for detail in ("1000", "1500", "3000", "0.25", "agl", "Measured night profile", "night"):
            self.assertIn(detail, traces[0]["substitution"])

    def test_zone_window_projection_override_changes_only_solar(self) -> None:
        """Apply a per-window daylight projection override, including a zero projection."""
        cabin = zone()
        cabin["glazing"] = [{
            "name": "Cabin window", "count": 2, "area_m2": 1.0, "projected_area_m2": 0.5,
            "transmittance": 0.5, "layers": [solid("Pane", 0.01, 0.2)],
        }]
        project = aircraft(cabin)
        base = calculate_case(project, scenario(solar_w_m2=400.0))["zones"][0]
        for projection, expected in [(0.25, 100.0), (0.0, 0.0)]:
            with self.subTest(projection=projection):
                result = calculate_case(project, scenario(solar_w_m2=400.0, zone_overrides={
                    "cabin": {"window_projection_m2": {"Cabin window": projection}},
                }))["zones"][0]
                self.assertAlmostEqual(result["loads_w"]["solar"], expected)
                self.assertEqual(result["loads_w"]["glazing"], base["loads_w"]["glazing"])
                step = next(item for item in result["steps"] if item["id"] == "solar.1.heat")
                self.assertIn("工况覆盖", step["substitution"])

    def test_partitions_cancel_and_double_layer_floor_counts(self) -> None:
        """Assign one partition to both zones with opposite signs and floor resistance in series."""
        front, aft = zone("front"), zone("aft")
        front["floor"] = {"area_m2": 2.0, "h_below_w_m2_k": 5.0,
                          "layers": [solid("Panel", 0.05, 0.5), solid("Carpet", 0.01, 0.1)]}
        partition = {"id": "wall", "from_zone": "front", "to_zone": "aft", "area_m2": 4.0,
                     "layers": [solid("Bulkhead", 0.03, 0.1)]}
        result = calculate_case(aircraft(front, aft, partitions=[partition]), scenario(
            below_c=5.0, zone_overrides={"aft": {"cabin_c": 30.0}},
        ))
        front_loads, aft_loads = (item["loads_w"] for item in result["zones"])
        self.assertAlmostEqual(front_loads["partition"], 80.0)
        self.assertAlmostEqual(aft_loads["partition"], -80.0)
        self.assertAlmostEqual(front_loads["floor"], -60.0)
        self.assertAlmostEqual(result["total_w"], 440.0)

    def test_heating_and_cooling_are_summed_per_controlled_zone(self) -> None:
        """The plant may need simultaneous heating and cooling even at net zero load."""
        result = calculate_case(aircraft(zone("cold"), zone("hot")), scenario(
            zone_overrides={"cold": {"cabin_c": 20.0}, "hot": {"cabin_c": 40.0}},
        ))
        self.assertAlmostEqual(result["total_w"], 0.0)
        self.assertAlmostEqual(result["cooling_w"], 500.0)
        self.assertAlmostEqual(result["heating_w"], 500.0)

    def test_personnel_equipment_leakage_and_anti_ice(self) -> None:
        """Resolve zone overrides and keep leakage off unless a mass flow is provided."""
        cabin = zone()
        cabin.update(crew=2, attendants=1, passengers=3, equipment_w=140.0)
        base = calculate_case(aircraft(cabin), scenario())["zones"][0]["loads_w"]
        self.assertEqual(base["personnel"], 627.0)
        self.assertEqual(base["leakage"], 0.0)
        enabled = calculate_case(aircraft(cabin), scenario(zone_overrides={"cabin": {
            "crew": 0, "attendants": 0, "passengers": 0, "equipment_w": 0.0,
            "leak_kg_s": 0.01, "leak_c": 10.0, "anti_ice_w": 30.0,
        }}))["zones"][0]["loads_w"]
        self.assertEqual(enabled["personnel"], 0.0)
        self.assertEqual(enabled["equipment"], 0.0)
        self.assertAlmostEqual(enabled["leakage"], 100.4)
        self.assertEqual(enabled["anti_ice"], 30.0)

    def test_inner_radiation_only_adds_incremental_convection(self) -> None:
        """Separate the receiving surface energy balance from the baseline wall load."""
        cabin = zone()
        cabin["inner_radiation"] = {
            "source_area_m2": 1.0, "receiver_area_m2": 2.0, "emissivity": 0.7, "source_c": 60.0,
        }
        result = calculate_case(aircraft(cabin), scenario())["zones"][0]
        self.assertAlmostEqual(result["loads_w"]["wall"], 500.0)
        step = next(step for step in result["steps"] if step["section"] == "radiation" and step.get("iterations"))
        final = step["iterations"][-1]
        receiver_c = final["receiver_c"]
        expected_radiation_w = 0.7 * 5.67e-8 * (333.15**4 - (receiver_c + 273.15)**4)
        self.assertAlmostEqual(20 * (30 - receiver_c) + expected_radiation_w, 20 * (receiver_c - 20), delta=1e-4)
        self.assertAlmostEqual(result["loads_w"]["radiation"], 20 * (receiver_c - 25), places=5)

    def test_inner_radiation_records_its_receiving_wall_layers(self) -> None:
        """Keep the irradiated wall's air-gap temperatures distinct from the baseline wall."""
        cabin = zone()
        cabin["wall"]["layers"].insert(0, gap("Outer air"))
        cabin["inner_radiation"] = {
            "source_area_m2": 1.0, "receiver_area_m2": 2.0, "emissivity": 0.7, "source_c": 60.0,
        }
        result = calculate_case(aircraft(cabin), scenario())["zones"][0]
        wall = next(item for item in result["steps"] if item["section"] == "wall" and item.get("iterations"))
        receiving = next(item for item in result["steps"]
                         if item["section"] == "radiation" and "Outer air" in item["title"])
        self.assertGreater(receiving["iterations"][-1]["right_c"], wall["iterations"][-1]["right_c"])
        self.assertLessEqual(abs(receiving["iterations"][-1]["residual_w"]), 1e-4)

    def test_skin_connected_radiation_source_has_distinct_uninsulated_wall_path(self) -> None:
        """Allocate the bare source area to its direct interior air film."""
        cabin = zone()
        cabin["inner_radiation"] = {"source_area_m2": 1.0, "receiver_area_m2": 2.0, "emissivity": 0.7}
        result = calculate_case(aircraft(cabin), scenario())["zones"][0]
        self.assertAlmostEqual(result["loads_w"]["wall"], 550.0)
        direct = next(step for step in result["steps"] if step["id"] == "wall.uninsulated.heat")
        self.assertAlmostEqual(direct["value"], 100.0)
        self.assertGreater(result["loads_w"]["radiation"], 0.0)

    def test_skin_connected_source_and_receiver_fit_within_the_regular_wall(self) -> None:
        """Reject a double allocation of opaque area while allowing rounded exact fits."""
        cabin = zone()
        radiation = {"source_area_m2": 4.0, "receiver_area_m2": 7.0, "emissivity": 0.7}
        cabin["inner_radiation"] = radiation
        with self.assertRaisesRegex(ThermalError, "source.*receiver"):
            calculate_case(aircraft(cabin), scenario())
        radiation["source_c"] = 30.0
        result = calculate_case(aircraft(cabin), scenario())["zones"][0]
        self.assertAlmostEqual(result["loads_w"]["wall"], 500.0)
        del radiation["source_c"]
        cabin["wall"]["area_m2"] = 0.3
        radiation.update(source_area_m2=0.1, receiver_area_m2=0.2)
        result = calculate_case(aircraft(cabin), scenario())["zones"][0]
        self.assertAlmostEqual(result["loads_w"]["wall"], 20.0)

    def test_skin_balance_includes_all_paths_from_its_connected_radiation_source(self) -> None:
        """At steady state, external convection closes against the wall and receiving air."""
        cabin = zone()
        cabin["inner_radiation"] = {"source_area_m2": 1.0, "receiver_area_m2": 2.0, "emissivity": 0.7}
        result = calculate_case(aircraft(cabin), scenario(
            skin_c=None, h_outside_w_m2_k=10.0, skin_emissivity=0.0,
        ))["zones"][0]
        self.assertLess(result["skin_c"], 100.0 / 3.0)
        trace = next(step for step in result["steps"] if step["id"] == "environment.skin")
        last = trace["iterations"][-1]
        self.assertAlmostEqual(last["convection_w"], 100 * (40 - result["skin_c"]))
        self.assertAlmostEqual(last["convection_w"], result["total_w"], delta=2e-4)


if __name__ == "__main__":
    unittest.main()
