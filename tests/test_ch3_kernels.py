"""Unit coverage for the Chapter 3 steady and transient physics kernels."""

from __future__ import annotations

import math
import unittest

from temperature_load.domains.thermal_cabin.ch3_physics import (
    air_properties,
    estimate_steady_regression_3_78,
    solve_air_leakage,
    solve_equipment_ch3,
    solve_exterior_h,
    solve_interior_h,
    solve_internal_radiation,
    solve_multilayer_glazing,
    solve_partition_edge_fin,
    solve_personnel_ch3,
    solve_skin_balance,
    solve_still_air_gap,
    solve_ventilated_gap,
)
from temperature_load.domains.thermal_cabin.ch3_transient import (
    solve_transient_implicit_fdm,
    solve_transient_insulated_series,
    solve_transient_lumped,
)
from temperature_load.domains.thermal_cabin.physics_options import (
    DEFAULT_METHODS,
    DEFAULT_SWITCHES,
    normalize_physics_options,
    validate_handoff_options_consistency,
)
from temperature_load.project_io import InputError


class ChapterThreeKernelTests(unittest.TestCase):
    """Protect signs, limiting cases, and the textbook reference magnitudes."""

    def test_air_properties_are_finite_and_physical(self) -> None:
        """Return standard dry-air properties at a normal cabin condition."""
        properties = air_properties(21.0)
        self.assertGreater(properties.rho_kg_m3, 1.0)
        self.assertGreater(properties.cp_j_kg_k, 900.0)
        self.assertGreater(properties.prandtl, 0.6)
        self.assertTrue(math.isfinite(properties.alpha_m2_s))

    def test_still_air_gap_degeneracy_and_transition_diagnostic(self) -> None:
        """Skip zero thickness and retain a transition-regime diagnostic."""
        self.assertEqual(solve_still_air_gap(0.0, 40.0, 20.0).heat_flux_w_m2, 0.0)
        result = solve_still_air_gap(0.01, 40.0, 20.0, cavity_height_m=0.5)
        self.assertGreater(result.h_total_w_m2_k, 0.0)
        self.assertLess(result.resistance_m2_k_w, math.inf)

    def test_ventilated_gap_zero_flow_falls_back_to_still_air(self) -> None:
        """Use the static model at the prescribed zero-flow threshold."""
        result = solve_ventilated_gap(0.01, 40.0, 20.0, mass_flow_kg_s=0.0)
        self.assertTrue(any("still_air" in item for item in result.diagnostics))
        self.assertGreater(result.heat_flux_w_m2, 0.0)

    def test_multilayer_glazing_conserves_optical_energy(self) -> None:
        """Keep effective transmission, reflection, and absorption in balance."""
        result = solve_multilayer_glazing(
            [{"transmittance_tau": 0.8, "reflectance_rho": 0.1},
             {"transmittance_tau": 0.7, "reflectance_rho": 0.2}],
            1000.0,
            2.0,
            secondary_inward_fraction=0.5,
        )
        self.assertAlmostEqual(result.tau_eff + result.rho_eff + result.alpha_eff, 1.0)
        self.assertGreater(result.secondary_inward_w, 0.0)

    def test_partition_edge_fin_separates_direct_and_external_sources(self) -> None:
        """Expose direct inter-zone transfer separately from skin-fed edge heat."""
        result = solve_partition_edge_fin(
            area_m2=4.56,
            t_left_c=21.0,
            t_right_c=5.0,
            t_skin_c=40.0,
            metal_thickness_m=0.003,
            metal_conductivity_w_m_k=120.8,
            insulation_thickness_m=0.013,
            insulation_conductivity_w_m_k=0.036,
            perimeter_m=1.1,
            fin_length_m=0.20,
        )
        self.assertGreater(result.direct_heat_w, 0.0)
        self.assertGreater(result.edge_left_w, 0.0)
        self.assertGreater(result.edge_right_w, 0.0)
        self.assertLess(result.direct_heat_w + result.edge_left_w, math.inf)

    def test_internal_radiation_uses_no_cancellation_form(self) -> None:
        """Compute a positive long-wave transfer for a warmer source surface."""
        result = solve_internal_radiation(51.15, 21.0, 2.3, emissivity_eff=0.5)
        self.assertGreater(result.heat_w, 0.0)
        self.assertFalse(result.replaces_convection)
        self.assertAlmostEqual(result.heat_w, 233.0, delta=1.0)

    def test_personnel_and_equipment_outputs(self) -> None:
        """Return sensible, latent, moisture, and routed equipment heat channels."""
        person = solve_personnel_ch3(2, activity_level="resting")
        equipment = solve_equipment_ch3(4200.0, efficiency=0.0, duty_cycle=1.0)
        self.assertAlmostEqual(person.sensible_w, 232.0, places=6)
        self.assertGreaterEqual(person.latent_w, 0.0)
        self.assertAlmostEqual(equipment.to_cabin_w, 4200.0)
        self.assertAlmostEqual(equipment.exhausted_w, 0.0)

    def test_leakage_sign_matches_cabin_positive_convention(self) -> None:
        """Cold air leaving the cabin is a positive equivalent cabin load."""
        outflow = solve_air_leakage(60.0 / 3600.0, 21.0, 14.5, cp=1004.0)
        inflow = solve_air_leakage(60.0 / 3600.0, 21.0, 14.5, direction="inflow")
        self.assertAlmostEqual(outflow.heat_w, 108.8, places=1)
        self.assertLess(inflow.heat_w, 0.0)

    def test_h_coefficients_include_density_correction(self) -> None:
        """Keep separate kg per hour and kg per second flow channels."""
        interior = solve_interior_h(velocity_m_s=1.0, cabin_temperature_c=21.0)
        exterior = solve_exterior_h(ambient_c=-10.0, skin_c=35.0, recovery_c=50.0,
                                    mach=0.0, altitude_m=0.0, x_m=1.0, wind_speed_m_s=0.0)
        self.assertGreater(interior.h_c_w_m2_k, 0.0)
        self.assertAlmostEqual(interior.mass_flow_kg_s * 3600.0, interior.mass_flow_kg_h, places=9)
        self.assertGreater(exterior.h_o_w_m2_k, 0.0)
        self.assertGreater(exterior.t_star_k, 0.0)

    def test_skin_balance_and_regression_are_bounded(self) -> None:
        """Return a converged skin temperature and a range-labelled regression estimate."""
        balance = solve_skin_balance(ambient_c=35.0, cabin_c=21.0, recovery_c=45.0, mach=0.2,
                                     altitude_m=0.0, x_m=1.0, wall_conductance_w_m2_k=3.0)
        regression = estimate_steady_regression_3_78(area_m2=20.0, delta_t_k=20.0)
        self.assertTrue(balance.converged)
        self.assertTrue(math.isfinite(balance.skin_temperature_c))
        self.assertIsInstance(regression.applicable, bool)

    def test_physics_options_are_non_mutating_and_detect_conflicts(self) -> None:
        """Normalize defaults without changing input and reject handoff conflicts."""
        raw = {"switches": {"internal_radiation": True}}
        normalized = normalize_physics_options(raw)
        self.assertFalse("profile" in raw)
        self.assertTrue(normalized["switches"]["internal_radiation"])
        self.assertEqual(set(DEFAULT_SWITCHES), set(normalized["switches"]))
        self.assertEqual(set(DEFAULT_METHODS), set(normalized["methods"]))
        with self.assertRaises(InputError):
            validate_handoff_options_consistency(
                normalized, {"wall": "disabled"},
                [{"id": "solar", "enabled": True}],
            )

    def test_transient_lumped_limit_and_insulated_series(self) -> None:
        """Cover the zeta equals C limit and a finite insulated-wall response."""
        lumped = solve_transient_lumped(delta_temperature_k=50.0, time_s=720.0,
                                        time_constant_s=900.0, zeta_s=1.0, C=1.0)
        series = solve_transient_insulated_series(delta_temperature_k=50.0, time_s=720.0,
                                                  thickness_m=0.05, conductivity_w_m_k=0.04,
                                                  density_kg_m3=120.0, specific_heat_j_kg_k=900.0,
                                                  h_w_m2_k=12.0)
        self.assertGreater(lumped.temperature_rise_k, 0.0)
        self.assertGreater(series.temperature_rise_k, 0.0)
        self.assertGreaterEqual(len(series.characteristic_roots), 1)
        textbook = solve_transient_insulated_series(delta_temperature_k=43.8, time_s=720.0,
                                                    thickness_m=0.05, conductivity_w_m_k=0.04,
                                                    density_kg_m3=120.0, specific_heat_j_kg_k=900.0,
                                                    h_w_m2_k=12.0)
        self.assertAlmostEqual(textbook.temperature_rise_k, 41.5, delta=0.2)

    def test_transient_fdm_refines_without_diverging(self) -> None:
        """Keep a two-node implicit profile finite when the grid and step are refined."""
        layers = [{"thickness_m": 0.02, "conductivity_w_m_k": 0.2,
                   "density_kg_m3": 1000.0, "specific_heat_j_kg_k": 1000.0}]
        profile = [{"time_s": 0.0, "ambient_temp_c": 40.0, "internal_heat_w": 0.0},
                   {"time_s": 60.0, "ambient_temp_c": 40.0, "internal_heat_w": 100.0}]
        coarse = solve_transient_implicit_fdm(layers, profile, cabin_heat_capacity_j_k=10000.0,
                                              spatial_nodes=4, dt_s=10.0)
        fine = solve_transient_implicit_fdm(layers, profile, cabin_heat_capacity_j_k=10000.0,
                                            spatial_nodes=8, dt_s=5.0)
        self.assertEqual(coarse.time_s[-1], 60.0)
        self.assertTrue(all(math.isfinite(value) for value in fine.cabin_temperature_c))
        self.assertLess(abs(fine.peak_temperature_c - coarse.peak_temperature_c), 5.0)


if __name__ == "__main__":
    unittest.main()
