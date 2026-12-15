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


def structure(area: float = 10.0, insulation: float = 0.02, depth: float = 0.02) -> dict:
    """Return a single-band structure whose series resistance gives U = 5 W/(m²·K)."""
    return {
        "depth_m": depth,
        "skin": {"thickness_m": 0.0, "conductivity_w_m_k": 120.0},
        "insulation": {"conductivity_w_m_k": 0.2},
        "liner": {"thickness_m": 0.0, "conductivity_w_m_k": 1.0},
        "gap": {"emissivity_hot": 0.8, "emissivity_cold": 0.6},
        "bands": [{"id": "all", "name": "全舱", "area_m2": area,
                   "skin_insulation_m": insulation, "frame_insulation_m": insulation}],
        "frames": [],
        "stringers": {"count": 0, "height_m": 0.02, "thickness_m": 0.001, "length_m": 1.0},
    }


def zone(zone_id: str = "cabin") -> dict:
    """Return one cabin with a 10 m² wall of U = 5 W/(m² K)."""
    return {
        "id": zone_id, "name": zone_id, "h_inside_w_m2_k": 10.0,
        "length_m": 3.0, "volume_m3": 10.0,
        "wall": {"structure": structure()},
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

    def test_structure_gap_iterations_close_on_the_band_heat(self) -> None:
        """每个存在气隙的分带都记录收敛的换热系数，热流与分带结果一致。"""
        cabin = zone()
        cabin["wall"]["structure"]["depth_m"] = 0.05
        cabin["wall"]["structure"]["bands"][0]["skin_insulation_m"] = 0.01
        result = calculate_case(aircraft(cabin), scenario(skin_c=50.0))["zones"][0]
        gaps = [step for step in result["steps"] if step["section"] == "wall" and step.get("iterations")]
        self.assertGreaterEqual(len(gaps), 1)
        band = next(step for step in result["steps"] if step["id"].startswith("wall.band."))
        self.assertAlmostEqual(band["value"], result["loads_w"]["wall"])
        for step in gaps:
            final = step["iterations"][-1]
            self.assertGreater(final["h_r_w_m2_k"], 0.0)
            self.assertGreater(final["resistance"], 0.0)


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

    def test_structure_iteration_limit_is_configurable(self) -> None:
        """迭代上限由工况求解设置传入结构模型。"""
        from temperature_load.structure import Settings, compute

        cabin = zone()
        cabin["wall"]["structure"]["depth_m"] = 0.05
        cabin["wall"]["structure"]["bands"][0]["skin_insulation_m"] = 0.01
        band = compute(cabin["wall"]["structure"], 60.0, 20.0, 10.0, Settings(max_iterations=1))["bands"][0]
        self.assertEqual(len(band["path"]["iterations"]), 1)


    def test_gap_correlation_never_accepts_a_result_in_the_uncovered_range(self) -> None:
        """教材未覆盖的 Gr 区间必须报错，而不是悄悄外推。"""
        layer = gap("Unsupported", mode="correlation")
        with self.assertRaisesRegex(ThermalError, "Gr"):
            gap_transfer(layer, 40.0, 20.0)


    def test_band_area_is_opaque_and_glazing_is_counted_once(self) -> None:
        """分带面积按不透明蒙皮输入，窗面积只进入透明面分项。"""
        cabin = zone()
        cabin["glazing"] = [{
            "name": "Window", "count": 2, "area_m2": 1.0, "projected_area_m2": 0.5,
            "transmittance": 0.5, "layers": [solid("Pane", 0.01, 0.2)],
        }]
        result = calculate_case(aircraft(cabin), scenario(solar_w_m2=400.0))["zones"][0]
        self.assertAlmostEqual(result["loads_w"]["wall"], 500.0)
        self.assertAlmostEqual(result["loads_w"]["glazing"], 400.0 / 3.0)
        self.assertAlmostEqual(result["loads_w"]["solar"], 200.0)


    def test_zero_area_band_carries_no_heat(self) -> None:
        """面积为 0 的分带不产生结构热流。"""
        cabin = zone()
        cabin["wall"]["structure"]["bands"][0]["area_m2"] = 0.0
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

    def test_partitions_cancel_and_legacy_floor_entry_is_ignored(self) -> None:
        """Opposite partition loads cancel; the retired floor path no longer contributes."""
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
        self.assertNotIn("floor", front_loads)
        self.assertAlmostEqual(result["total_w"], 500.0)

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

    def test_inner_radiation_records_a_converged_receiver(self) -> None:
        """接收壁温度收敛且辐射增量与换热量一致。"""
        cabin = zone()
        cabin["inner_radiation"] = {
            "source_area_m2": 1.0, "receiver_area_m2": 2.0, "emissivity": 0.7, "source_c": 60.0,
        }
        result = calculate_case(aircraft(cabin), scenario())["zones"][0]
        step = next(item for item in result["steps"] if item["section"] == "radiation" and item.get("iterations"))
        final = step["iterations"][-1]
        self.assertLessEqual(abs(final["residual_w"]), 1e-4)
        self.assertGreater(result["loads_w"]["radiation"], 0.0)


    def test_skin_connected_radiation_source_changes_the_skin_balance(self) -> None:
        """与蒙皮相连的辐射源参与外表面热平衡，没有独立的分层路径。"""
        cabin = zone()
        cabin["inner_radiation"] = {"source_area_m2": 1.0, "receiver_area_m2": 2.0, "emissivity": 0.7}
        result = calculate_case(aircraft(cabin), scenario())["zones"][0]
        self.assertGreater(result["loads_w"]["radiation"], 0.0)
        self.assertAlmostEqual(result["loads_w"]["wall"], 500.0)


    def test_skin_connected_source_and_receiver_fit_within_the_band_area(self) -> None:
        """源面与接收面面积不得超过分带面积。"""
        cabin = zone()
        radiation = {"source_area_m2": 4.0, "receiver_area_m2": 7.0, "emissivity": 0.7}
        cabin["inner_radiation"] = radiation
        with self.assertRaisesRegex(ThermalError, "source.*receiver"):
            calculate_case(aircraft(cabin), scenario())
        radiation["source_c"] = 30.0
        result = calculate_case(aircraft(cabin), scenario())["zones"][0]
        self.assertAlmostEqual(result["loads_w"]["wall"], 500.0)
        del radiation["source_c"]
        cabin["wall"]["structure"]["bands"][0]["area_m2"] = 0.3
        radiation.update(source_area_m2=0.1, receiver_area_m2=0.2)
        result = calculate_case(aircraft(cabin), scenario())["zones"][0]
        self.assertAlmostEqual(result["loads_w"]["wall"], 15.0)



if __name__ == "__main__":
    unittest.main()
