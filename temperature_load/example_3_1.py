"""Independently verify the steady thermal loads in textbook example 3-1."""

from math import cos, fsum, radians, sqrt, tanh
from typing import Any


_TOTAL_TERMS = ("wall", "inner_wall", "solar", "radiation", "people", "equipment", "anti_ice", "leakage")
_PRINTED_TOTAL_W = 11_318.0
_PRINTED_LOADS_W = {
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
}
_CANOPY_PROJECTION_M2 = 1.8
_WINDSHIELD_CONDUCTIVITY_W_M_K = 0.1778
_CABIN_AIR_SPEED_M_S = 1.0
_NEIGHBOR_AIR_SPEED_M_S = 0.0
_FLOOR_AREA_M2 = 8.32
_BELLY_SKIN_AREA_M2 = 12.0
_METAL_CONDUCTIVITY_TIMES_THICKNESS = 120.8 * 0.003
_SIGMA_W_M2_K4 = 5.67e-8


def _radiation_coefficient(emissivity: float, source_k: float, receiver_k: float) -> float:
    """Return the textbook linearized longwave coefficient in W/(m²·K)."""
    return emissivity * _SIGMA_W_M2_K4 * (source_k + receiver_k) * (source_k**2 + receiver_k**2)


def _floor_radiation_iterations(
    cabin_c: float,
    skin_k: float,
    kelvin_offset: float,
    inside_conductance: float,
    belly_conductance: float,
    edge_load: float,
) -> list[dict[str, float]]:
    """Solve the example's floor continuity equation with edge and longwave terms."""
    delta_c = skin_k - kelvin_offset - cabin_c
    effective_emissivity = 1 / (1 / 0.5 + 1 / 0.5 - 1)
    radiation_h = 0.0
    iterations: list[dict[str, float]] = []
    for _ in range(100):
        radiation_conductance = radiation_h * _FLOOR_AREA_M2
        series_conductance = 1 / (
            1 / inside_conductance + 1 / (belly_conductance + radiation_conductance)
        )
        area_load = series_conductance * delta_c
        floor_load = area_load + edge_load
        underside_c = cabin_c + floor_load / inside_conductance
        next_h = _radiation_coefficient(effective_emissivity, skin_k, underside_c + kelvin_offset)
        iterations.append({
            "h_r_w_m2_k": radiation_h,
            "floor_conductance_w_k": series_conductance,
            "floor_underside_c": underside_c,
            "area_load_w": area_load,
            "total_load_w": floor_load,
            "continuity_residual_w": floor_load - inside_conductance * (underside_c - cabin_c),
            "next_h_r_w_m2_k": next_h,
        })
        if abs(next_h - radiation_h) < 1e-12:
            return iterations
        radiation_h = next_h
    raise ArithmeticError(f"Textbook example 3-1 floor radiation did not converge: {iterations[-1]}")


def _recalculate(kelvin_offset: float) -> dict[str, Any]:
    """Follow the printed network from the stated inputs at full numerical precision."""
    ambient_pressure_pa = 12_111.0
    cabin_pressure_pa = ambient_pressure_pa + 22_563.0
    skin_k = 216.65 * (1 + 0.89 * (1.4 - 1) / 2 * 1.67**2)
    skin_c = skin_k - kelvin_offset
    neighbor_c = skin_c
    cabin_c = 21.0
    cabin_k = cabin_c + kelvin_offset
    delta_c = skin_c - cabin_c
    cabin_density = cabin_pressure_pa / (287 * cabin_k)
    neighbor_density = ambient_pressure_pa / (287 * skin_k)
    cabin_h = (8.23 + 4.28 * _CABIN_AIR_SPEED_M_S) * sqrt(cabin_density / 1.225)
    neighbor_h = (8.23 + 4.28 * _NEIGHBOR_AIR_SPEED_M_S) * sqrt(neighbor_density / 1.225)

    insulated_area_resistance = 1 / cabin_h + 0.013 / 0.036
    insulated_conductance = 28.0 / insulated_area_resistance
    bare_conductance = 2.3 * cabin_h
    canopy_conductance = 2.8 / (1 / cabin_h + 0.013 / 0.18)
    windshield_conductance = 0.74 / (
        1 / cabin_h + 2 * 0.006 / _WINDSHIELD_CONDUCTIVITY_W_M_K + 0.003 / 0.21
    )
    rib_height_m = 0.068
    rib_area_m2 = 2 * (2.0 + 0.0013) * rib_height_m
    rib_parameter = sqrt(2 * cabin_h / (0.0013 * 120.8))
    rib_efficiency = tanh(rib_parameter * rib_height_m) / (rib_parameter * rib_height_m)
    rib_conductance = 10 * cabin_h * rib_area_m2 * rib_efficiency
    wall_heat_w = delta_c * fsum((
        insulated_conductance, bare_conductance, canopy_conductance,
        windshield_conductance, rib_conductance,
    ))

    bulkhead_area_m2 = 4.56
    bulkhead_kc = 1 / insulated_area_resistance
    bulkhead_conductance = bulkhead_area_m2 / (1 / bulkhead_kc + 1 / neighbor_h)
    bulkhead_length = 1.1 * bulkhead_area_m2 / 7.6
    bulkhead_parameter = sqrt((bulkhead_kc + neighbor_h) / _METAL_CONDUCTIVITY_TIMES_THICKNESS)
    bulkhead_m_l = bulkhead_parameter * bulkhead_length
    bulkhead_efficiency = tanh(bulkhead_m_l) / bulkhead_m_l
    bulkhead_edge_conductance = bulkhead_kc * bulkhead_area_m2 * bulkhead_efficiency
    bulkhead_effective_c = (bulkhead_kc * cabin_c + neighbor_h * neighbor_c) / (bulkhead_kc + neighbor_h)
    bulkhead_area_w = bulkhead_conductance * (neighbor_c - cabin_c)
    bulkhead_edge_w = bulkhead_edge_conductance * (skin_c - bulkhead_effective_c)
    bulkhead_heat_w = bulkhead_area_w + bulkhead_edge_w

    floor_kc = 1 / (1 / cabin_h + 0.006 / 0.043)
    floor_length = 1.1 * _FLOOR_AREA_M2 / (2 * (2.6 + 3.2))
    floor_parameter = sqrt((floor_kc + neighbor_h) / _METAL_CONDUCTIVITY_TIMES_THICKNESS)
    floor_m_l = floor_parameter * floor_length
    floor_efficiency = tanh(floor_m_l) / floor_m_l
    floor_edge_conductance = floor_kc * _FLOOR_AREA_M2 * floor_efficiency
    floor_effective_c = (floor_kc * cabin_c + neighbor_h * neighbor_c) / (floor_kc + neighbor_h)
    floor_edge_w = floor_edge_conductance * (skin_c - floor_effective_c)
    floor_inside_conductance = floor_kc * _FLOOR_AREA_M2
    floor_belly_conductance = 1 / (1 / (neighbor_h * _FLOOR_AREA_M2) + 1 / (neighbor_h * _BELLY_SKIN_AREA_M2))
    floor_iterations = _floor_radiation_iterations(
        cabin_c, skin_k, kelvin_offset, floor_inside_conductance, floor_belly_conductance, floor_edge_w,
    )
    floor_heat_w = floor_iterations[-1]["total_load_w"]

    solar_canopy_w = 1348 * 0.8 * _CANOPY_PROJECTION_M2
    solar_windshield_w = 1348 * (0.9 * 0.81 * 0.9) * 0.74 * cos(radians(30.0))
    cabin_radiation_h = _radiation_coefficient(0.5, skin_k, cabin_k)
    loads_w = {
        "wall": wall_heat_w,
        "bulkhead": bulkhead_heat_w,
        "floor": floor_heat_w,
        "inner_wall": bulkhead_heat_w + floor_heat_w,
        "solar": solar_canopy_w + solar_windshield_w,
        "radiation": cabin_radiation_h * 2.3 * delta_c,
        "people": 2 * 116.0,
        "equipment": 4.2 * 1000 * (1 - 0),
        "anti_ice": 0.0,
        "leakage": (60 / 3600) * 1004 * (cabin_c - 14.5),
    }
    total_w = fsum(loads_w[name] for name in _TOTAL_TERMS)
    deltas_w = {name: load - _PRINTED_LOADS_W[name] for name, load in loads_w.items()}
    deltas_w["total"] = total_w - _PRINTED_TOTAL_W
    return {
        "kelvin_offset": kelvin_offset,
        "loads_w": loads_w,
        "total_w": total_w,
        "delta_from_printed_w": deltas_w,
        "intermediates": {
            "recovery_k": skin_k,
            "skin_c": skin_c,
            "cabin_pressure_pa": cabin_pressure_pa,
            "cabin_density_kg_m3": cabin_density,
            "neighbor_density_kg_m3": neighbor_density,
            "cabin_h_w_m2_k": cabin_h,
            "neighbor_h_w_m2_k": neighbor_h,
            "insulated_wall_w_k": insulated_conductance,
            "bare_wall_w_k": bare_conductance,
            "canopy_w_k": canopy_conductance,
            "windshield_w_k": windshield_conductance,
            "rib_efficiency": rib_efficiency,
            "ribs_w_k": rib_conductance,
            "bulkhead_area_load_w": bulkhead_area_w,
            "bulkhead_edge_load_w": bulkhead_edge_w,
            "floor_inside_w_k": floor_inside_conductance,
            "floor_belly_w_k": floor_belly_conductance,
            "floor_edge_load_w": floor_edge_w,
            "solar_canopy_w": solar_canopy_w,
            "solar_windshield_w": solar_windshield_w,
            "cabin_radiation_h_w_m2_k": cabin_radiation_h,
        },
        "floor_iterations": floor_iterations,
    }


def verify_example() -> dict[str, Any]:
    """Return the printed load sum and two independent recalculations in watts."""
    printed_sum_w = fsum(_PRINTED_LOADS_W[name] for name in _TOTAL_TERMS)
    return {
        "source": {"title": "飞行器环境控制", "example": "3-1", "print_pages": [84, 92]},
        "printed": {
            "loads_w": dict(_PRINTED_LOADS_W),
            "total_w": _PRINTED_TOTAL_W,
            "sum_w": printed_sum_w,
            "sum_residual_w": printed_sum_w - _PRINTED_TOTAL_W,
        },
        "recalculation_inputs": {
            "canopy_projection_m2": _CANOPY_PROJECTION_M2,
            "windshield_conductivity_w_m_k": _WINDSHIELD_CONDUCTIVITY_W_M_K,
            "cabin_air_speed_m_s": _CABIN_AIR_SPEED_M_S,
            "neighbor_air_speed_m_s": _NEIGHBOR_AIR_SPEED_M_S,
        },
        "textbook_recalculation": _recalculate(273.0),
        "si_recalculation": _recalculate(273.15),
    }
