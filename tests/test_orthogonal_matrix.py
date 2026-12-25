"""Orthogonal M x N x K matrix tests: aircraft models x operating scenarios x calculation workflows."""

from __future__ import annotations

import json
import unittest
from copy import deepcopy
from math import isfinite
from typing import Any

from temperature_load.domains.thermal_cabin.pack import ParametricAdapter, _parametric_default_graph
from temperature_load.domains.thermal_cabin.presets import example_3_1_preset, regional_4zone_preset
from temperature_load.domains.thermal_cabin.vnext.adapter import AIRLINER, HANDOFF, derive_from_baseline, project_to_vnext


def _attach_ch3_hardware(project: dict[str, Any]) -> dict[str, Any]:
    """Attach optional Chapter 3 body hardware (radiation, anti-icing, leakage, ventilation, optics) to any vnext aircraft."""
    out = deepcopy(project)
    model = out["model"]
    zones = model["zones"]
    segments = model["segments"]
    z0 = zones[0]["id"]
    s0 = segments[0]["id"]
    z0_row = zones[0]
    z0_row.setdefault("volume_m3", 14.0)
    z0_row.setdefault("pressure_pa", 75262.0)
    z0_row.setdefault("equipment_thermal_mass_j_k", 45000.0)
    for seg in segments:
        seg["wall"]["outer_surface"] = {
            "emissivity_ir": 0.85,
            "solar_absorptivity": 0.45,
            "characteristic_length_x_m": 3.5,
            "projected_area_ratio": 1.0 / 3.141592653589793,
        }
        seg["wall"]["ventilation"] = {
            "channel_width_m": 0.5,
            "flow_length_m": 1.2,
            "rib_fin_height_m": 0.05,
            "flow_direction": "exhaust",
            "duct_air_h_w_m2_k": 15.0,
        }
        for region in ("rib", "net_skin"):
            gap = seg["wall"][region].get("inner_gap")
            if isinstance(gap, dict):
                gap.setdefault("cavity_height_m", 0.6)
                gap.setdefault("orientation", "vertical")
                gap.setdefault("tilt_deg", 90.0)
        for win in seg.get("windows", []):
            win.setdefault("secondary_inward_fraction", 0.25)
            win.setdefault("optical_layers", [
                {"thickness_m": 0.008, "transmittance": 0.88, "reflectance": 0.07, "absorptance": 0.05},
                {"thickness_m": 0.006, "transmittance": 0.90, "reflectance": 0.06, "absorptance": 0.04},
            ])
        floor = seg.get("floor")
        if isinstance(floor, dict) and floor.get("enabled") and floor.get("method") == "layered_beam":
            beam = floor.setdefault("beam", {})
            for k, default in (
                ("count", 1), ("perimeter_m", 0.8), ("fin_length_m", 0.12),
                ("conductivity_w_m_k", 120.8), ("top_area_m2", 0.45),
                ("bottom_area_m2", 0.35), ("side_area_m2", 0.15), ("conduction_area_m2", 0.05),
            ):
                if beam.get(k) is None:
                    beam[k] = default
    for part in model.get("partitions", []):
        part.setdefault("perimeter_m", 6.2)
        part.setdefault("edge_fin_geometry", "strip")
        part.setdefault("adjacent_h_w_m2_k", 8.0)
        part.setdefault("metal_conductivity_w_m_k", 120.8)
        part.setdefault("insulation_conductivity_w_m_k", 0.038)
    model["internal_radiations"] = [{
        "id": "rad-canopy",
        "name": "座舱前壁内辐射",
        "zone_id": z0,
        "source_segment_id": s0,
        "target_segment_id": segments[-1]["id"],
        "area_m2": 2.4,
        "view_factor": 0.85,
        "emissivity_eff": 0.72,
    }]
    model["deicing_systems"] = [{
        "id": "deice-windshield",
        "name": "主风挡热气防冰",
        "zone_id": z0,
        "type": "hot_air_jet",
        "geometry": "flat",
        "surface_ref_id": s0,
        "slot_width_b_m": 0.008,
        "jet_length_x_m": 0.65,
        "heat_area_m2": 0.8,
        "inward_fraction": 0.5,
    }]
    model["leakage_paths"] = [{
        "id": "leak-door",
        "name": "舱门密封漏气",
        "zone_id": z0,
        "direction": "outflow",
        "location_type": "door_seal",
        "allowable_leak_rate_kg_s": 0.006,
        "equivalent_orifice_area_m2": 1.2e-5,
        "ref_delta_p_pa": 50000.0,
    }]
    return out


def _aircraft_fleet() -> list[tuple[str, dict[str, Any]]]:
    """Construct four distinct vnext aircraft models spanning 1 to 5 zones."""
    regional_src = {
        "schema_version": 3,
        "domain_id": "thermal_cabin",
        "physics_profile": "parametric_cabin_v1",
        "model": regional_4zone_preset().to_dict(),
        "workflow": _parametric_default_graph(),
        "scenario_sets": [{"id": "base", "name": "基准", "scenarios": [{"id": "s1", "ambient_c": 20.0}]}],
    }
    ex31_src = {
        "schema_version": 3,
        "domain_id": "thermal_cabin",
        "physics_profile": "parametric_cabin_v1",
        "model": example_3_1_preset().to_dict(),
        "workflow": _parametric_default_graph(),
        "scenario_sets": [{"id": "base", "name": "基准", "scenarios": [{"id": "s1", "ambient_c": -56.5, "mach": 1.67}]}],
    }
    return [
        ("handoff_2zone", derive_from_baseline(HANDOFF)),
        ("airliner_5zone", derive_from_baseline(AIRLINER)),
        ("regional_4zone_ch3", _attach_ch3_hardware(project_to_vnext(regional_src))),
        ("supersonic_1zone_ch3", _attach_ch3_hardware(project_to_vnext(ex31_src))),
    ]


def _scenario_matrix() -> list[tuple[str, dict[str, Any]]]:
    """Define four distinct operating scenarios covering hot ground, cold cruise, supersonic and transient profile."""
    return [
        ("ground_hot", {
            "id": "ground-hot", "label": "地面热天暴晒", "mode": "ground",
            "altitude_m": 0.0, "ambient_c": 40.0, "cabin_c": 24.0,
            "solar_irradiance_w_m2": 1000.0, "ground_wind_speed_m_s": 1.5,
            "sky_effective_temp_k": 228.0, "ground_temp_k": 313.15,
            "vent_gap_flow_kg_s": 0.025, "vent_gap_inlet_temp_c": 24.0,
        }),
        ("cruise_cold", {
            "id": "cruise-cold", "label": "高空冷天巡航", "mode": "flight",
            "altitude_m": 12000.0, "mach": 0.82, "ambient_c": -56.5, "cold": True,
            "cabin_c": 22.0, "solar_irradiance_w_m2": 0.0, "sky_effective_temp_k": 0.0,
            "deicing_active": True, "jet_mass_flow_kg_s": 0.02, "jet_inlet_temp_c": 140.0,
            "leak_mass_flow_kg_s": 0.005, "leak_boundary_temp_c": -30.0,
            "vent_gap_flow_kg_s": 0.02, "vent_gap_inlet_temp_c": 22.0,
        }),
        ("supersonic_15km", {
            "id": "supersonic-15km", "label": "超声速高空巡航", "mode": "flight",
            "altitude_m": 15000.0, "mach": 1.67, "ambient_c": -56.5,
            "cabin_c": 21.0, "solar_irradiance_w_m2": 1350.0, "sky_effective_temp_k": 0.0,
            "leak_mass_flow_kg_s": 0.004, "leak_boundary_temp_c": 0.0,
        }),
        ("mission_profile", {
            "id": "mission-profile", "label": "爬升巡航瞬态剖面", "mode": "flight",
            "altitude_m": 8000.0, "mach": 0.78, "ambient_c": -35.0,
            "cabin_c": 22.0, "solar_irradiance_w_m2": 600.0,
            "vent_gap_flow_kg_s": 0.03, "vent_gap_inlet_temp_c": 22.0,
            "profile_points": [
                {"time_s": 0.0, "altitude_m": 0.0, "mach": 0.0, "ambient_c": 35.0, "solar_w_m2": 900.0},
                {"time_s": 900.0, "altitude_m": 6000.0, "mach": 0.65, "ambient_c": -20.0, "solar_w_m2": 1100.0},
                {"time_s": 2400.0, "altitude_m": 11000.0, "mach": 0.82, "ambient_c": -55.0, "solar_w_m2": 1200.0},
                {"time_s": 3600.0, "altitude_m": 3000.0, "mach": 0.40, "ambient_c": 5.0, "solar_w_m2": 700.0},
            ],
        }),
    ]


def _workflow_matrix() -> list[tuple[str, dict[str, Any]]]:
    """Define four orthogonal calculation workflows (presets + custom option combination)."""
    return [
        ("handoff_compat", {"profile": "handoff_compat"}),
        ("ch3_steady_full", {"profile": "ch3_steady_full"}),
        ("ch3_transient", {"profile": "ch3_transient"}),
        ("custom_no_floor_rad", {
            "profile": "custom",
            "switches": {
                "wall": True, "floor": False, "partitions": True,
                "glazing_conduction": True, "solar_radiation": True,
                "internal_radiation": True, "personnel": False, "equipment": True,
                "anti_icing": True, "leakage": True, "ventilated_gap": False, "transient": False,
            },
            "methods": {
                "skin_boundary": "adiabatic_radiation_3_68",
                "exterior_h": "turbulent_plate_3_76p",
                "interior_h": "density_corrected_3_71",
                "air_gap": "textbook_cavity_3_15_20",
                "partition": "textbook_edge_fin_3_43",
                "glazing_optics": "multilayer_reflection_3_41",
                "transient_solver": "lumped_bi_lt_01",
            },
        }),
    ]


class OrthogonalMatrixTests(unittest.TestCase):
    """Verify M=4 aircraft x N=4 scenarios x K=4 workflows = 64 orthogonal combinations."""

    def test_4x4x4_orthogonal_combinations(self) -> None:
        """Every aircraft x scenario x workflow cell conserves energy without mutating the aircraft model."""
        fleet = _aircraft_fleet()
        scenarios = _scenario_matrix()
        workflows = _workflow_matrix()
        self.assertEqual(len(fleet) * len(scenarios) * len(workflows), 64)

        totals_by_cell: dict[tuple[str, str, str], float] = {}
        for aircraft_key, base_project in fleet:
            original_model_json = json.dumps(base_project["model"], sort_keys=True, ensure_ascii=False)
            for scenario_key, scenario in scenarios:
                for wf_key, options in workflows:
                    with self.subTest(aircraft=aircraft_key, scenario=scenario_key, workflow=wf_key):
                        project = deepcopy(base_project)
                        project["scenario_sets"] = [{"id": "orth", "name": "正交测试", "scenarios": [deepcopy(scenario)]}]
                        workflow = deepcopy(project["workflow"])
                        workflow["options"] = deepcopy(options)
                        project["workflow"] = workflow

                        runner = ParametricAdapter(project, workflow)
                        case = runner.execute_case(deepcopy(scenario))

                        # 1. Strict immutability of AircraftModel across all scenario & workflow swaps.
                        self.assertEqual(
                            json.dumps(project["model"], sort_keys=True, ensure_ascii=False),
                            original_model_json,
                        )
                        # 2. Finite totals and strict per-zone Sankey energy conservation.
                        self.assertTrue(isfinite(case["total_w"]))
                        self.assertTrue(case["sankey"]["balance"]["passed"], case["sankey"]["balance"])
                        self.assertLessEqual(abs(case["sankey"]["balance"]["residual_w"]), 1e-4)
                        totals_by_cell[(aircraft_key, scenario_key, wf_key)] = case["total_w"]

                        # 3. Workflow-specific invariants.
                        if wf_key == "custom_no_floor_rad":
                            self.assertAlmostEqual(case["floor_w"], 0.0, places=9)
                        if wf_key == "ch3_transient":
                            ts = case.get("transient_series")
                            self.assertIsInstance(ts, dict)
                            self.assertGreaterEqual(len(ts.get("points", [])), 2)
                            self.assertTrue(all(isfinite(p["total_heat_w"]) for p in ts["points"]))
                        else:
                            self.assertIsNone(case.get("transient_series"))

        # 4. Switching workflow profiles on the same aircraft & scenario yields distinct physical responses.
        for aircraft_key, _ in fleet:
            self.assertNotAlmostEqual(
                totals_by_cell[(aircraft_key, "ground_hot", "handoff_compat")],
                totals_by_cell[(aircraft_key, "ground_hot", "ch3_steady_full")],
                places=1,
            )
            self.assertNotAlmostEqual(
                totals_by_cell[(aircraft_key, "supersonic_15km", "handoff_compat")],
                totals_by_cell[(aircraft_key, "supersonic_15km", "ch3_steady_full")],
                places=1,
            )


if __name__ == "__main__":
    unittest.main()
