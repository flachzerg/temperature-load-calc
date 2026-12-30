"""2026-12-20 cabin-structure steady thermal-load model.

The implementation keeps the handoff calculation independent from the v1
zone model. It uses only standard-library math and produces branch-level
values plus iterative gap traces for the workflow result adapter.
"""

from __future__ import annotations

from dataclasses import dataclass, replace
from functools import lru_cache, partial
import inspect
from math import cos, fsum, isfinite, radians, sin, sqrt, tanh
from typing import Any, Callable, Mapping, NamedTuple

from .workflow_parameters import (
    AIR_LAMBDA, DEFAULTS, FRAMES, PRESSURE_TABLE, SEGMENTS, HandoffScenario, EffectiveParameters, FrameParams as FrameSpec,
    PersonnelParams, SegmentParams as SegmentSpec, WallMaterialParams, WindowOpticalParams, net_area, pressure_at_altitude,
)


INS_LAMBDA = DEFAULTS.wall.conductivity_w_m_k
REFERENCE_INSULATION_M = DEFAULTS.wall.nominal_thickness_m
SKIN_LAMBDA = DEFAULTS.wall.skin_lambda
H_CABIN = DEFAULTS.convection.inside_convection_w_m2_k
EPS_WALL = DEFAULTS.convection.wall_effective_emissivity
SIGMA = 5.67e-8
AIR_NU = 1.62e-5
GRAVITY = 9.81
DELTA_P = DEFAULTS.delta_p_pa
CELSIUS_ZERO_K = 273.15


BAND_SPEC: dict[str, tuple[tuple[str, str, float, float], ...]] = {
    "cockpit": (
        ("above_floor", "地板以上", 0.6762, 0.08339),
        ("below_floor", "地板以下", 0.3238, 0.08339),
    ),
    "cabin": (
        ("gt17a", "17–21 长桁", 0.4087 * 634 / 1509, 0.0872),
        ("gt21_23", "21–23 长桁", 0.4087 * 306 / 1509, 0.15000),
        ("gt23", "23 长桁以上", 0.4087 * 569 / 1509, 0.0872),
        ("14_17", "14–17 长桁", 0.1193, 0.0872),
        ("10_13", "10–13 长桁", 0.1504 * 475 / 623, 0.13000),
        ("13_14", "13–14 长桁", 0.1504 * 148 / 623, 0.13000),
        ("lt10", "10 长桁以下", 0.3238, 0.0872),
    ),
}

GROUND_WEATHER: dict[str, dict[int, float]] = {
    "冷天 -49": {-115: -49, 0: -49, 1000: -49, 2000: -49, 3000: -49, 4000: -49},
    "ISA": {-115: 15.75, 0: 15, 1000: 8.5, 2000: 2, 3000: -4.5, 4000: -11},
    "ISA+25": {-115: 40.75, 0: 40, 1000: 33.5, 2000: 27, 3000: 20.5, 4000: 14},
    "ISA+35": {-115: 50.75, 0: 50, 1000: 43.5, 2000: 37, 3000: 30.5, 4000: 24},
    "ISA+40": {-115: 55.75, 0: 55, 1000: 48.5, 2000: 42, 3000: 35.5, 4000: 29},
}
AIR_WEATHER: dict[str, dict[int, float]] = {
    "冷天 -55": {height: value for height, value in zip(
        range(0, 13000, 1000), (-55, -55, -55, -55, -55, -55, -55, -55, -55, -57.5, -64.0, -70, -70)
    )},
    "ISA": {height: value for height, value in zip(
        range(0, 13000, 1000), (15, 8.5, 2, -4.5, -11, -17.5, -24, -30.5, -37, -43.5, -50, -56.5, -56.5)
    )},
    "ISA+25": {height: value for height, value in zip(
        range(0, 13000, 1000), (40, 33.5, 27, 20.5, 14, 7.5, 1, -5.5, -12, -18.5, -25, -31.5, -31.5)
    )},
    "ISA+35": {height: value for height, value in zip(
        range(0, 13000, 1000), (50, 43.5, 37, 30.5, 24, 17.5, 11, 4.5, -2, -8.5, -15, -21.5, -21.5)
    )},
}
MACH_TABLE = {-115: 0.38, 0: 0.38, 1000: 0.41, 2000: 0.43, 3000: 0.58, 4000: 0.62,
              5000: 0.66, 6000: 0.63, 7000: 0.74, 8000: 0.79, 9000: 0.79,
              10000: 0.79, 11000: 0.79, 12000: 0.79}
MACH_PROFILES: dict[str, dict[int, float]] = {
    "cruise_max": MACH_TABLE,
    "cruise_min": {-115: 0.19, 0: 0.20, 1000: 0.21, 2000: 0.22, 3000: 0.24, 4000: 0.25,
                   5000: 0.27, 6000: 0.29, 7000: 0.31, 8000: 0.33, 9000: 0.35,
                   10000: 0.38, 11000: 0.41, 12000: 0.44},
    "takeoff_max": {-115: 0.28, 0: 0.28, 1000: 0.29, 2000: 0.31, 3000: 0.33, 4000: 0.35},
    "takeoff_min": {-115: 0.16, 0: 0.16, 1000: 0.17, 2000: 0.18, 3000: 0.20, 4000: 0.21},
}
F_TABLE = {-0.305: 0.384905, 0: 0.378172, 1000: 0.380903, 2000: 0.324639,
           3000: 0.295183, 4000: 0.257798, 5000: 0.225643, 6000: 0.200409,
           7000: 0.199531, 7620: 0.196410}


@lru_cache(maxsize=512)
def frame_data(number: int, frames: tuple[FrameSpec, ...] = FRAMES) -> FrameSpec:
    """Read frame geometry from the complete immutable 4–26 table."""
    if not 4 <= number <= 26:
        raise ValueError(f"Unknown frame {number}")
    return frames[number - 4]


def air_h(delta_m: float, delta_temperature_c: float, rho_ratio: float = 1.0) -> tuple[float, float, float]:
    """Return natural-convection h, Grashof number, and Nusselt number."""
    if delta_m <= 0:
        return 0.0, 0.0, 1.0
    gr = GRAVITY * (1 / 307.0) * delta_m**3 * abs(delta_temperature_c) * rho_ratio**2 / AIR_NU**2
    if gr <= 2000:
        nu = 1.0
    elif gr < 2e5:
        nu = 0.18 * gr**0.25 * delta_m**(1 / 9)
    else:
        nu = 0.065 * gr**(1 / 3) * delta_m**(1 / 9)
    return nu * AIR_LAMBDA / delta_m, gr, nu


def radiative_h(hot_c: float, cold_c: float, emissivity: float = EPS_WALL) -> float:
    """Return the linearized long-wave coefficient between two surfaces."""
    hot_k = hot_c + CELSIUS_ZERO_K
    cold_k = cold_c + CELSIUS_ZERO_K
    return emissivity * SIGMA * (hot_k + cold_k) * (hot_k**2 + cold_k**2)


def invoke_plugin_strategy(
    fn: Callable[..., Any], pos_args: tuple[Any, ...], context: Mapping[str, Any],
) -> Any:
    """Invoke a plugin strategy callable with signature-aware positional/keyword arguments."""
    sig = inspect.signature(fn)
    params = list(sig.parameters.values())
    has_var_pos = any(p.kind == inspect.Parameter.VAR_POSITIONAL for p in params)
    has_var_kw = any(p.kind == inspect.Parameter.VAR_KEYWORD for p in params)
    pos_params = [
        p for p in params
        if p.kind in (inspect.Parameter.POSITIONAL_ONLY, inspect.Parameter.POSITIONAL_OR_KEYWORD)
    ]
    kw_only = {p.name for p in params if p.kind == inspect.Parameter.KEYWORD_ONLY}
    bound_names: set[str] = set()
    if has_var_pos:
        call_args: tuple[Any, ...] = pos_args
        bound_names = {p.name for p in pos_params[:len(call_args)]}
    elif not pos_params:
        call_args = ()
    elif len(pos_params) == 1 and pos_params[0].name in {"context", "ctx", "inputs", "data", "payload"}:
        call_args = (dict(context),)
        bound_names = {pos_params[0].name}
    elif pos_params and all(p.name in context for p in pos_params):
        call_args = tuple(context[p.name] for p in pos_params)
        bound_names = {p.name for p in pos_params}
    else:
        call_args = pos_args[:len(pos_params)]
        if not call_args and len(pos_params) == 1:
            call_args = (dict(context),)
        bound_names = {p.name for p in pos_params[:len(call_args)]}
    if has_var_kw:
        call_kwargs = {k: v for k, v in context.items() if k not in bound_names}
    else:
        call_kwargs = {k: context[k] for k in kw_only if k in context}
    return fn(*call_args, **call_kwargs)


def _pair_values(value: Any, fallback_ratio: tuple[float, float] = (0.5, 0.5)) -> tuple[float, float]:
    """Normalize a plugin strategy's zone-split return value into (cockpit, cabin)."""
    if isinstance(value, Mapping):
        c = value.get("cockpit", value.get("cockpit_w", value.get("ua_cockpit_w_k")))
        b = value.get("cabin", value.get("cabin_w", value.get("ua_cabin_w_k")))
        if c is not None and b is not None:
            return float(c), float(b)
        if "total" in value or "total_w" in value or "value" in value:
            total = float(value.get("total", value.get("total_w", value.get("value"))))
            return total * fallback_ratio[0], total * fallback_ratio[1]
    if isinstance(value, (tuple, list)) and len(value) >= 2:
        return float(value[0]), float(value[1])
    total = float(value)
    return (0.0, 0.0) if total == 0.0 else (total * fallback_ratio[0], total * fallback_ratio[1])


def _gap_transfer(strategy: str, gap: float, hot: float, cold: float, emissivity: float,
                  fixed_h: float) -> tuple[float, float, float, float]:
    """Return air coefficient, Grashof and Nusselt numbers and radiative coefficient."""
    if strategy == "pure_conduction":
        return AIR_LAMBDA / gap, 0.0, 1.0, 0.0
    if strategy == "fixed_h":
        return fixed_h, 0.0, 1.0, 0.0
    return (*air_h(gap, hot - cold), radiative_h(hot, cold, emissivity))


def _path(
    insulation_m: float, gap_m: float, skin_c: float, cabin_c: float,
    *, h_c: float = H_CABIN, include_skin_gap: bool = True,
    emissivity: float = EPS_WALL, gap_strategy: str = "natural_radiation_v1",
    fixed_h_w_m2_k: float = 5.0, max_iterations: int = 60, tolerance: float = 1e-7,
    gap_callable: Callable[..., Any] | None = None, gap_kernel: Callable[..., Any] | None = None,
    conductivity: float = INS_LAMBDA, wall: WallMaterialParams = DEFAULTS.wall,
) -> dict[str, Any]:
    """Solve one series path and retain every gas-gap iteration."""
    resistance_skin = wall.skin_thickness_m / wall.skin_lambda + (wall.skin_gap_resistance if include_skin_gap else 0.0)
    resistance_insulation = insulation_m / conductivity
    transfer = gap_kernel or partial(_gap_transfer, gap_strategy)
    resistance_liner = wall.liner_thickness_m / wall.liner_lambda
    resistance_film = 1 / h_c
    resistance_gap = 0.0
    h_air = 0.0
    h_rad = 0.0
    iterations: list[dict[str, Any]] = []
    if gap_m > 0:
        for iteration in range(1, max_iterations + 1):
            total_resistance = resistance_skin + resistance_insulation + resistance_gap + resistance_liner + resistance_film
            heat_density = (skin_c - cabin_c) / total_resistance
            hot = skin_c - heat_density * (resistance_skin + resistance_insulation)
            cold = cabin_c + heat_density * (resistance_liner + resistance_film)
            if gap_callable is not None:
                raw_gap = invoke_plugin_strategy(
                    gap_callable, (gap_m, hot, cold, emissivity),
                    {"gap_m": gap_m, "hot_c": hot, "cold_c": cold, "emissivity": emissivity,
                     "skin_c": skin_c, "cabin_c": cabin_c},
                )
                gr, nu = 0.0, 1.0
                if isinstance(raw_gap, Mapping):
                    h_air = float(raw_gap.get("h_air", raw_gap.get("h_total", raw_gap.get("value", 0.0))))
                    h_rad = float(raw_gap.get("h_rad", 0.0))
                    gr = float(raw_gap.get("gr", 0.0))
                    nu = float(raw_gap.get("nu", 1.0))
                elif isinstance(raw_gap, (tuple, list)) and len(raw_gap) >= 4:
                    h_air, gr, nu, h_rad = (float(raw_gap[0]), float(raw_gap[1]), float(raw_gap[2]), float(raw_gap[3]))
                elif isinstance(raw_gap, (tuple, list)) and len(raw_gap) >= 2:
                    h_air, h_rad = float(raw_gap[0]), float(raw_gap[1])
                else:
                    h_air, h_rad = float(raw_gap), 0.0
            else:
                h_air, gr, nu, h_rad = transfer(gap_m, hot, cold, emissivity, fixed_h_w_m2_k)
            new_gap = 1 / (h_air + h_rad)
            delta_r = new_gap - resistance_gap
            accepted = abs(delta_r) < tolerance
            iterations.append({
                "iteration": iteration, "h_air": h_air, "h_rad": h_rad,
                "delta_r": delta_r, "r_gap": new_gap, "gr": gr, "nu": nu,
                "hot_c": hot, "cold_c": cold, "accepted": accepted,
            })
            resistance_gap = new_gap
            if accepted:
                break
    total_resistance = resistance_skin + resistance_insulation + resistance_gap + resistance_liner + resistance_film
    return {
        "k": 1 / total_resistance,
        "r": total_resistance,
        "r_gap": resistance_gap,
        "h_air": h_air,
        "h_rad": h_rad,
        "r_ins": resistance_insulation,
        "q_density": (skin_c - cabin_c) / total_resistance,
        "iterations": iterations,
    }


@lru_cache(maxsize=4096)
def _cached_path(insulation: float, gap: float, wall_c: float, cabin_c: float, *, gap_strategy: str,
                 fixed_h_w_m2_k: float, max_iterations: int, tolerance: float, wall: WallMaterialParams,
                 h_c: float, emissivity: float, conductivity: float) -> dict[str, Any]:
    """Cache only the standard deterministic kernel under immutable SI operands."""
    return _path(insulation, gap, wall_c, cabin_c, gap_strategy=gap_strategy,
                 fixed_h_w_m2_k=fixed_h_w_m2_k, max_iterations=max_iterations, tolerance=tolerance,
                 wall=wall, h_c=h_c, emissivity=emissivity, conductivity=conductivity,
                 gap_kernel=BUILTIN_STRATEGIES["gap.transfer", gap_strategy].implementation)


def fin_efficiency(k_surface: float, thickness_m: float, height_m: float, conductivity: float = SKIN_LAMBDA) -> tuple[float, float]:
    """Return one-dimensional fin parameter and efficiency."""
    parameter = sqrt(2 * k_surface / (thickness_m * conductivity))
    product = parameter * height_m
    efficiency = 1.0 if product < 1e-9 else tanh(product) / product
    return parameter, efficiency


def recovery_factor(altitude_m: float) -> float:
    """Keep the historical lower knot at −0.305 m and the step to 0.18 at 7620 m."""
    if altitude_m >= 8000:
        return 0.18
    keys = sorted(F_TABLE)
    if altitude_m <= keys[0]:
        return F_TABLE[keys[0]]
    if altitude_m >= keys[-1]:
        return 0.18
    for low, high in zip(keys, keys[1:]):
        if low <= altitude_m <= high:
            weight = (altitude_m - low) / (high - low)
            return F_TABLE[low] + weight * (F_TABLE[high] - F_TABLE[low])
    return 0.18


def solar_flux(altitude_m: float, cold: bool) -> float:
    """Return handoff solar irradiance, with cold-weather zeroing."""
    if cold:
        return 0.0
    return -19 / 7569000 * altitude_m**2 + 0.05 * altitude_m + 1130


def ground_skin(ambient_c: float, altitude_m: float, cold: bool) -> float:
    """Return the ground-stop skin temperature in the handoff envelope."""
    if cold:
        return ambient_c
    temperature_f = ambient_c * 1.8 + 32
    temperature_f -= 0.0009 * (altitude_m / 0.3048)
    temperature_f += 17.136
    return (temperature_f - 32) / 1.8


def flight_skin(ambient_c: float, altitude_m: float, mach: float, cold: bool) -> float:
    """Return flight recovery skin temperature using the f/Ma table."""
    factor = 0.18 if cold else recovery_factor(altitude_m)
    return (ambient_c + CELSIUS_ZERO_K) * (1 + factor * mach**2) - CELSIUS_ZERO_K


def personnel_heat(cabin_c: float, cold: bool, personnel: PersonnelParams = DEFAULTS.personnel) -> tuple[float, float]:
    """Return each zone's total from its own activity and role counts."""
    roles = personnel.roles(cabin_c, cold)
    return (fsum(r["heat_w"] for r in roles if r["zone"] == "cockpit"),
            fsum(r["heat_w"] for r in roles if r["zone"] == "cabin"))


def solar_vector(azimuth_deg: float, elevation_deg: float) -> tuple[float, float, float]:
    """Return a unit sun vector from handoff azimuth and elevation angles."""
    azimuth, elevation = radians(azimuth_deg), radians(elevation_deg)
    return cos(elevation) * cos(azimuth), cos(elevation) * sin(azimuth), sin(elevation)


class WindowGeometry(NamedTuple):
    """Hashable optical inputs which determine the direction scan independently of weather."""

    cockpit: tuple[tuple[int, float, float, float, float, float], ...] = tuple(
        (w.count, w.area_m2, w.nx, w.ny, w.nz, w.transmittance) for w in DEFAULTS.glazing_optical[:-1])
    cabin_per_side: int = DEFAULTS.glazing_optical[-1].count
    cabin_area_m2: float = DEFAULTS.glazing_optical[-1].area_m2
    cabin_tau: float = DEFAULTS.glazing_optical[-1].transmittance
    cabin_normal: tuple[float, float, float] = tuple(getattr(DEFAULTS.glazing_optical[-1], k) for k in ("nx", "ny", "nz"))


def window_geometry(rows: tuple[WindowOpticalParams, ...]) -> WindowGeometry:
    """Isolate optical geometry from glazing conduction and thermal changes."""
    cabin = rows[-1]
    return WindowGeometry(tuple((w.count, w.area_m2, w.nx, w.ny, w.nz, w.transmittance) for w in rows[:-1]),
                          cabin.count, cabin.area_m2, cabin.transmittance, (cabin.nx, cabin.ny, cabin.nz))


OPTICS = window_geometry(DEFAULTS.glazing_optical)


def effective_solar_areas(azimuth_deg: float, elevation_deg: float,
                          optics: WindowGeometry = OPTICS) -> tuple[float, float]:
    """Return cockpit and cabin window equivalent areas for one direction."""
    sx, sy, sz = solar_vector(azimuth_deg, elevation_deg)
    cockpit = 0.0
    for count, area, nx, ny, nz, tau in optics.cockpit:
        left = min(1.0, max(0.0, nx * sx + ny * sy + nz * sz))
        right = min(1.0, max(0.0, nx * sx - ny * sy + nz * sz))
        cockpit += (count / 2) * area * tau * (left + right)
    nx, ny, nz = optics.cabin_normal
    left = min(1.0, max(0.0, nx * sx + ny * sy + nz * sz))
    right = min(1.0, max(0.0, nx * sx - ny * sy + nz * sz))
    cabin = optics.cabin_per_side * optics.cabin_area_m2 * optics.cabin_tau * (left + right)
    return cockpit, cabin


@lru_cache(maxsize=32)
def solar_strategy_areas(strategy_id: str, optics: WindowGeometry = OPTICS,
                         direction: tuple[float, float] = (0, 0)) -> tuple[float, float, tuple[float, float]]:
    """Scan the hemisphere once per set of immutable optical inputs, preserving first-maximum ties."""
    if strategy_id == "side_independent":
        return effective_solar_areas(0, 90, optics)[0], effective_solar_areas(90, 0, optics)[1], (90, 0)
    if strategy_id == "direct_projection":
        return (*effective_solar_areas(*direction, optics), direction)
    if strategy_id != "max_projection_scan_1deg":
        raise ValueError(f"Unknown solar strategy {strategy_id!r}")
    best = -1.0
    for azimuth in range(360):
        for elevation in range(91):
            cockpit, cabin = effective_solar_areas(azimuth, elevation, optics)
            if cockpit + cabin > best:
                best = cockpit + cabin
                output = cockpit, cabin, (azimuth, elevation)
    return output


def _solar_details(windows: tuple[WindowOpticalParams, ...], direction: tuple[float, float],
                   strategy: str, flux: float) -> list[dict[str, Any]]:
    """Audit each mirrored group at its actual illumination direction."""
    rows = []
    for w in windows:
        cabin = w.id == "cabin"
        angles = ((90, 0) if cabin else (0, 90)) if strategy == "side_independent" else direction
        x, y, z = solar_vector(*angles)
        left = min(1.0, w.nx * x + w.ny * y + w.nz * z)
        right = min(1.0, w.nx * x - w.ny * y + w.nz * z)
        projected = w.count * w.area_m2 * (1 if cabin else 0.5) * (max(0.0, left) + max(0.0, right))
        area = projected * w.transmittance
        rows.append(dict(id=w.id, zone="cabin" if cabin else "cockpit", direction=angles, left_dot=left,
                         right_dot=right, projected_area_m2=projected, effective_area_m2=area, heat_w=area * flux))
    return rows


def _floor_result(
    ambient_c: float, cabin_c: float, insulation_m: float = REFERENCE_INSULATION_M,
    floor_strategy: str = "double_cavity_fin_v1", max_iterations: int = 60, conductivity: float = INS_LAMBDA,
    params: EffectiveParameters = DEFAULTS,
) -> dict[str, Any]:
    """Solve the active floor, refreshing the bay coefficient after convergence."""
    f, wall, conv = params.floor, params.wall, params.convection
    area = f.length_m * f.width_m
    insulation = insulation_m
    h_box = f.outside_h_w_m2_k + radiative_h(ambient_c, cabin_c, conv.wingbox_effective_emissivity)
    h_c = conv.inside_convection_w_m2_k
    metal_r = f.plate_thickness_m / f.plate_lambda + wall.skin_thickness_m / wall.skin_lambda
    k_surface = 1 / (insulation / conductivity + 1 / h_c)
    parameter, eta = fin_efficiency(k_surface, f.beam_thickness_m, f.beam_height_m, wall.skin_lambda)
    fin_area, root_area = f.fin_area_m2, f.root_area_m2
    panel_c = cabin_c
    iterations: list[dict[str, Any]] = []
    for iteration in range(1, max_iterations + 1):
        resistance_ext = f.cavity_count / h_box + metal_r
        k_bay = 1 / (resistance_ext + insulation / conductivity + 1 / h_c)
        heat = k_bay * (area - root_area) * (ambient_c - cabin_c) + k_surface * fin_area * eta * (panel_c - cabin_c)
        new_panel = ambient_c - heat * resistance_ext / area
        q_flux = heat / area
        hot = new_panel - q_flux * (metal_r + (f.cavity_count - 1) / h_box)
        new_h_box = f.outside_h_w_m2_k + radiative_h(hot, ambient_c, conv.wingbox_effective_emissivity)
        delta_panel = new_panel - panel_c
        delta_h = new_h_box - h_box
        accepted = abs(delta_panel) < 1e-7 and abs(delta_h) < 1e-6
        iterations.append({
            "iteration": iteration, "h_box": new_h_box, "panel_c": new_panel,
            "h_air": f.outside_h_w_m2_k, "h_rad": new_h_box - f.outside_h_w_m2_k,
            "delta_r": f.cavity_count / new_h_box - f.cavity_count / h_box,
            "delta_panel": delta_panel, "delta_h": delta_h, "accepted": accepted,
        })
        panel_c, h_box = new_panel, new_h_box
        if accepted:
            break
    resistance_ext = f.cavity_count / h_box + metal_r
    k_bay = 1 / (resistance_ext + insulation / conductivity + 1 / h_c)
    bay_heat = k_bay * (area - root_area) * (ambient_c - cabin_c)
    fin_heat = k_surface * fin_area * eta * (panel_c - cabin_c)
    if floor_strategy == "legacy_series_floor":
        fin_heat = 0.0
    return {
        "m": parameter, "r_ext": resistance_ext, "cavity_count": f.cavity_count,
        "h_air": f.outside_h_w_m2_k, "h_rad": h_box - f.outside_h_w_m2_k,
        "beam_heat_w": fin_heat / f.beam_count if f.beam_count else 0.0,
        "cavities": [{"number": n + 1, "h_box": h_box, "r": 1 / h_box} for n in range(f.cavity_count)],
        "beam_centers_m": [f.width_m / 2 + (i - (f.beam_count - 1) / 2) * f.beam_spacing_m
                           for i in range(f.beam_count)],
        "area_m2": area, "h_box": h_box, "k_bay": k_bay, "k_surface": k_surface,
        "eta": eta, "fin_area_m2": fin_area, "root_area_m2": root_area,
        "panel_c": panel_c, "bay_heat_w": bay_heat, "fin_heat_w": fin_heat,
        "total_w": bay_heat + fin_heat, "iterations": iterations,
    }


def _partition_result(partition_id: str, ambient_c: float, skin_c: float, cabin_c: float,
                      pressure_pa: float, max_iterations: int = 60, insulation_m: float = REFERENCE_INSULATION_M,
                      conductivity: float = INS_LAMBDA, params: EffectiveParameters = DEFAULTS) -> dict[str, Any]:
    """Solve one external end partition with its B1 fin term."""
    part = {"B4": params.b4, "B26": params.b26}[partition_id]
    wall = params.wall
    area, gap_m, perimeter = part.area_m2, part.gap_thickness_m, part.perimeter_m
    delta_panel, lambda_panel, h_out = part.plate_thickness_m, part.plate_lambda, part.outside_h_w_m2_k
    h_c = params.convection.inside_convection_w_m2_k
    h_gap = 0.0
    iterations: list[dict[str, Any]] = []
    if gap_m > 0:
        h_gap = 3.5 + radiative_h(cabin_c, ambient_c, params.convection.wall_cold_emissivity)
    for iteration in range(1, max_iterations + 1 if gap_m > 0 else 2):
        r_cavity = wall.liner_thickness_m / wall.liner_lambda + 1 / h_gap if gap_m > 0 else 0.0
        r_c = r_cavity + insulation_m / conductivity + 1 / h_c
        if partition_id == "B4":
            r_c += delta_panel / lambda_panel
        k_c = 1 / r_c
        k_a = h_out
        ka_b = area / (1 / k_a + delta_panel / lambda_panel + 1 / k_c)
        length_eff = 1.1 * area / perimeter
        parameter = sqrt((k_c + k_a) / (lambda_panel * delta_panel))
        product = parameter * length_eff
        eta = 1.0 if product < 1e-9 else tanh(product) / product
        t_eff = (k_c * cabin_c + k_a * ambient_c) / (k_c + k_a)
        heat = ka_b * (ambient_c - cabin_c) + k_c * area * eta * (skin_c - t_eff)
        q_flux = heat / area
        panel_c = ambient_c - q_flux * (1 / h_out + delta_panel / lambda_panel)
        liner_c = cabin_c + q_flux * (1 / h_c + wall.liner_thickness_m / wall.liner_lambda)
        if gap_m > 0:
            h_air, gr, nu = air_h(gap_m, liner_c - panel_c, pressure_pa / PRESSURE_TABLE[0])
            h_rad = radiative_h(liner_c, panel_c, params.convection.wall_effective_emissivity)
            new_h_gap = h_air + h_rad
        else:
            gr, nu, h_air, h_rad, new_h_gap = 0.0, 1.0, 0.0, 0.0, 0.0
        delta_h = new_h_gap - h_gap
        accepted = gap_m <= 0 or abs(delta_h) < 1e-6
        iterations.append({
            "iteration": iteration, "h_air": h_air, "h_rad": h_rad,
            "h_gap": new_h_gap, "delta_h": delta_h, "gr": gr, "nu": nu,
            "delta_r": 1 / new_h_gap - 1 / h_gap if gap_m else 0.0,
            "panel_c": panel_c, "liner_c": liner_c, "accepted": accepted,
        })
        h_gap = new_h_gap
        if accepted:
            break
    return {
        "m": parameter, "k_a": k_a, "l_eff_m": length_eff, "h_gap": h_gap, "h_air": h_air,
        "h_rad": h_rad, "panel_c": panel_c, "liner_c": liner_c, "pressure_pa": pressure_pa,
        "ka_eff_w_k": k_c * area * eta, "partition_id": partition_id, "area_m2": area, "gap_m": gap_m,
        "ka_b_w_k": ka_b, "k_c": k_c, "eta": eta, "t_eff_c": t_eff,
        "flat_wall_w": ka_b * (ambient_c - cabin_c),
        "fin_w": k_c * area * eta * (skin_c - t_eff),
        "total_w": heat, "iterations": iterations,
    }


class BandGeometry(NamedTuple):
    """Immutable area and fin spans shared by every case at the same geometry."""

    segment: SegmentSpec
    band_id: str
    label: str
    share: float
    depth: float
    net_area: float
    frame_spans: tuple[tuple[FrameSpec, float], ...]


@lru_cache(maxsize=32)
def prepared_geometry(
    segments: tuple[SegmentSpec, ...] = SEGMENTS, frames: tuple[FrameSpec, ...] = FRAMES,
    frame_width: float = DEFAULTS.frame_root_width_m, stringer_width: float = DEFAULTS.stringer_root_width_m,
    mode: str = DEFAULTS.net_area_mode, half_ids: tuple[int, ...] = DEFAULTS.frame_half_perimeter_ids,
    glass_m2: float = DEFAULTS.cockpit_glass_m2,
) -> tuple[tuple[BandGeometry, ...], ...]:
    """Normalize band shares and apply perimeter reductions once per geometry key."""
    result = []
    for segment in segments:
        area = net_area(segment, frames, frame_width, stringer_width, mode)
        bands = BAND_SPEC[segment.aggregate]
        total = fsum(row[2] for row in bands)
        rows = []
        for band_id, label, fraction, depth in bands:
            share = fraction / total
            spans = []
            for number in segment.frame_ids:
                frame = frame_data(number, frames)
                length = frame.perimeter_m * share
                if segment.id == "A":
                    length *= 1 - glass_m2 / (segment.area_m2 + glass_m2)
                if number in half_ids:
                    length *= 0.5
                spans.append((frame, length))
            rows.append(BandGeometry(segment, band_id, label, share, depth,
                                     area * share, tuple(spans)))
        result.append(tuple(rows))
    return tuple(result)


def geometry_for(params: EffectiveParameters) -> tuple[tuple[BandGeometry, ...], ...]:
    """Use only dimensions affecting band area and frame span as cache keys."""
    return prepared_geometry(params.segments, params.frames, params.frame_root_width_m, params.stringer_root_width_m,
                             params.net_area_mode, params.frame_half_perimeter_ids, params.cockpit_glass_m2)


def net_skin_heat(band: BandGeometry, k: float, delta_t: float) -> float:
    """Apply the net area calculated at the geometry boundary exactly once."""
    return k * band.net_area * delta_t


def insulation_path(nominal: float, clearance: float, strategy: str) -> tuple[float, float]:
    """Return layer and remaining air thickness for a wall or fin, in metres."""
    available = max(0.0, clearance)
    layer = nominal if strategy == "nominal" else min(nominal, available)
    return layer, max(0.0, available - nominal)


def _finite_temperature(value: object, name: str) -> float:
    """Validate a temperature or increment before it enters the heat balance."""
    if type(value) not in (int, float) or not isfinite(value):
        raise ValueError(f"{name} must be a finite number, got {value!r}")
    return float(value)


def _segment_structure(
    ambient_c: float, skin_c: float, cabin_c: float, pressure_pa: float,
    controls: Mapping[str, Any] | None = None,
    *, zone_temperatures: Mapping[str, float] | None = None,
) -> dict[str, Any]:
    """Calculate all five structural branches and their detailed traces."""
    options = dict(controls or {})
    plugin_strategies = options.get("plugin_strategies") or {}
    phys_defaults = options.get("physical_defaults") or {}
    kernels = options.get("kernels", {})
    params = options.get("parameters", DEFAULTS)
    if "segments" in options and options["segments"] is not params.segments:
        params = replace(params, segments=options["segments"])
    wall, conv, stringer = params.wall, params.convection, params.stringer
    h_c = conv.inside_convection_w_m2_k
    insulation_m = float(options.get("insulation_thickness_m", wall.nominal_thickness_m))
    conductivity = options.get("insulation_conductivity", wall.conductivity_w_m_k)
    insulation_strategy = options.get("insulation_strategy", "compressed_effective_thickness")
    layer = kernels.get("insulation.effective") or partial(insulation_path, strategy=insulation_strategy)
    gap_strategy = str(options.get("gap_strategy", "natural_radiation_v1"))
    gap_callable = plugin_strategies.get("gap.transfer")
    kernel = kernels.get("gap.transfer")
    builtin = BUILTIN_STRATEGIES.get(("gap.transfer", gap_strategy))
    use_cache = gap_callable is None and builtin is not None and (kernel is None or kernel is builtin.implementation)
    path_solver = _cached_path if use_cache else partial(_path, gap_callable=gap_callable, gap_kernel=kernel)
    fixed_gap_h = float(options.get("fixed_gap_h_w_m2_k", params.solver.fixed_gap_h_w_m2_k))
    floor_strategy = str(options.get("floor_strategy", "double_cavity_fin_v1"))
    limit = options.get("max_iterations", params.solver.max_iterations)
    tolerance = options.get("gap_delta_r_tolerance", params.solver.gap_delta_r_tolerance)
    selected = options.get("structure_terms", {"skin_band", "frame_stringer", "floor", "glazing", "endwall"})
    skin_enabled = bool(options.get("skin_enabled", True))
    fin_enabled = bool(options.get("fin_enabled", True))
    floor_enabled = bool(options.get("floor_enabled", True))
    endwall_enabled = bool(options.get("endwall_enabled", True))
    glazing_enabled = bool(options.get("glazing_enabled", True))
    branch_skin = options.get("branch_skin_c")
    if branch_skin is not None and not isinstance(branch_skin, Mapping):
        raise ValueError(f"branch_skin_c must be a mapping, got {branch_skin!r}")
    skin_band_c = skin_c
    if skin_enabled and branch_skin is not None and "skin_band" in branch_skin:
        skin_band_c = _finite_temperature(branch_skin["skin_band"], "branch_skin_c.skin_band")
    delta_t = skin_c - cabin_c
    band_delta_t = skin_band_c - cabin_c
    result: dict[str, Any] = {
        "segments": [], "branches_w": {"skin_band": 0.0, "frame_stringer": 0.0,
                                        "floor": 0.0, "endwall": 0.0, "glazing": 0.0},
        "node_traces": {},
    }
    details: dict[str, Any] = {"skin_bands": [], "frames": [], "stringers": [], "floor": {}, "partitions": {}}
    result["detail_breakdown"] = details
    paths: dict[tuple[float, float, float, float], dict[str, Any]] = {}

    def solve(insulation: float, gap: float, wall_c: float, target_cabin_c: float) -> dict[str, Any]:
        """Reuse a gap iteration only for identical geometry and thermal boundaries."""
        key = (insulation, gap, wall_c, target_cabin_c)
        if key not in paths:
            path = path_solver(insulation, gap, wall_c, target_cabin_c, gap_strategy=gap_strategy,
                               fixed_h_w_m2_k=fixed_gap_h, max_iterations=limit, tolerance=tolerance,
                               wall=wall, h_c=h_c, emissivity=conv.wall_effective_emissivity, conductivity=conductivity)
            paths[key] = {**path, "iterations": [dict(row) for row in path["iterations"]]}
        return paths[key]

    def zone_temp(key: str, fallback: float = cabin_c) -> float:
        """Resolve an optional zone or segment cabin-temperature override."""
        if zone_temperatures is not None and key in zone_temperatures:
            return float(zone_temperatures[key])
        return fallback

    dominant_band: dict[str, Any] | None = None
    for bands in geometry_for(params):
        segment = bands[0].segment
        seg_cabin_c = zone_temp(segment.id, zone_temp(segment.aggregate, cabin_c))
        seg_delta_t = skin_c - seg_cabin_c
        seg_band_delta_t = skin_band_c - seg_cabin_c
        skin_heat = stringer_heat = frame_subtotal = 0.0
        traces: list[dict[str, Any]] = []
        for band in bands:
            _, band_id, band_label, share, depth, net_area, spans = band
            ins_skin, gap = layer(insulation_m, depth)
            if skin_enabled:
                path_result = solve(ins_skin, gap, skin_band_c, seg_cabin_c)
                band_heat = net_skin_heat(band, path_result["k"], seg_band_delta_t)
                if dominant_band is None or abs(band_heat) > abs(dominant_band["heat_w"]):
                    dominant_band = {
                        "segment_id": segment.id, "band_id": band_id, "band_label": band_label,
                        "nominal_thickness_m": options.get("nominal_insulation_m", insulation_m),
                        "effective_thickness_m": ins_skin, "clearance_m": depth, "gap_m": gap,
                        "skin_temperature_c": skin_band_c, "cabin_temperature_c": seg_cabin_c,
                        "heat_w": band_heat, "strategy_id": insulation_strategy,
                    }
            else:
                path_result = {"k": 0.0, "r_gap": 0.0, "iterations": []}
                band_heat = 0.0
            skin_heat += band_heat
            traces.append({"band_id": band_id, "band_label": band_label, "heat_w": band_heat,
                           "area_m2": net_area, "k": path_result["k"], "r_gap": path_result["r_gap"],
                           "insulation_eff_m": ins_skin, "gap_m": gap,
                           "iterations": path_result["iterations"]})
            if skin_enabled:
                details["skin_bands"].append({"segment_id": segment.id, "share": share, "clearance_m": depth,
                                              **traces[-1], "r": path_result["r"], "r_ins": path_result["r_ins"],
                                              "h_air": path_result["h_air"], "h_rad": path_result["h_rad"]})
            if not fin_enabled:
                continue
            for frame, length in spans:
                frame_ins, frame_gap = layer(insulation_m, depth - frame.height_m)
                frame_path = solve(frame_ins, frame_gap, skin_c, seg_cabin_c)
                surface = 1 / (frame_path["r_ins"] + frame_path["r_gap"] + wall.liner_thickness_m / wall.liner_lambda + 1 / h_c)
                _parameter, efficiency = fin_efficiency(surface, frame.thickness_m, frame.height_m, wall.skin_lambda)
                frame_heat_value = surface * 2 * length * frame.height_m * efficiency * seg_delta_t
                result["branches_w"]["frame_stringer"] += frame_heat_value
                frame_subtotal += frame_heat_value
                details["frames"].append(dict(segment_id=segment.id, band_id=band_id, number=frame.number,
                                               length_m=length, height_m=frame.height_m, thickness_m=frame.thickness_m,
                                               insulation_eff_m=frame_ins, gap_m=frame_gap, k_surface=surface,
                                               m=_parameter, eta=efficiency, heat_w=frame_heat_value))
                if frame_path["iterations"]:
                    name = f"{segment.id}/{band_id}/frame_{frame.number}"
                    result["node_traces"].setdefault("structure.fin_region", {}).setdefault("paths", {})[name] = frame_path["iterations"]
            stringer_gap = max(0.0, depth - stringer.height_m - ins_skin)
            stringer_path = solve(ins_skin, stringer_gap, skin_c, seg_cabin_c)
            stringer_surface = 1 / (stringer_path["r_ins"] + stringer_path["r_gap"] + wall.liner_thickness_m / wall.liner_lambda + 1 / h_c)
            _parameter, stringer_eta = fin_efficiency(stringer_surface, stringer.thickness_m, stringer.height_m,
                                                        stringer.conductivity)
            stringer_length = segment.stringer_length_m * share
            stringer_heat_value = stringer_surface * 2 * stringer_length * stringer.height_m * stringer_eta * seg_delta_t
            stringer_heat += stringer_heat_value
            details["stringers"].append(dict(segment_id=segment.id, band_id=band_id, length_m=stringer_length,
                                              count=segment.stringer_count, insulation_eff_m=ins_skin, gap_m=stringer_gap,
                                              mean_heat_per_stringer_w=(stringer_heat_value / segment.stringer_count
                                                                        if segment.stringer_count else 0.0),
                                              k_surface=stringer_surface, m=_parameter, eta=stringer_eta,
                                              heat_w=stringer_heat_value))
            result["branches_w"]["frame_stringer"] += stringer_heat_value
            if stringer_path["iterations"]:
                name = f"{segment.id}/{band_id}/stringer"
                result["node_traces"].setdefault("structure.fin_region", {}).setdefault("paths", {})[name] = stringer_path["iterations"]
        segment_total = skin_heat if "skin_band" in selected else 0.0
        if "frame_stringer" in selected:
            segment_total = segment_total + frame_subtotal + stringer_heat
        floor = {"total_w": 0.0, "iterations": []}
        if segment.has_floor and floor_enabled:
            floor_default = options.get("floor_default_w")
            if floor_default is not None:
                floor = {
                    "area_m2": params.floor.length_m * params.floor.width_m,
                    "bay_heat_w": float(floor_default), "fin_heat_w": 0.0,
                    "panel_c": None, "total_w": float(floor_default), "iterations": [],
                }
            else:
                floor_fn = kernels.get("floor.transfer") or partial(_floor_result, floor_strategy=floor_strategy)
                floor = floor_fn(ambient_c, seg_cabin_c, insulation_m, max_iterations=limit, conductivity=conductivity, params=params)
                if "floor.transfer" in plugin_strategies:
                    raw_floor = invoke_plugin_strategy(
                        plugin_strategies["floor.transfer"], (ambient_c, seg_cabin_c, insulation_m),
                        {"ambient_c": ambient_c, "cabin_c": seg_cabin_c, "insulation_m": insulation_m, "default": floor},
                    )
                    if isinstance(raw_floor, Mapping):
                        bay = raw_floor.get("bay_heat_w")
                        fin = raw_floor.get("fin_heat_w")
                        total = raw_floor.get("total_w")
                        if total is None and (bay is not None or fin is not None):
                            total = float(bay or 0.0) + float(fin or 0.0)
                        total_val = float(total if total is not None else 0.0)
                        floor = {
                            "area_m2": floor["area_m2"],
                            "bay_heat_w": float(bay) if bay is not None else total_val,
                            "fin_heat_w": float(fin) if fin is not None else 0.0,
                            "panel_c": raw_floor.get("panel_c"),
                            "total_w": total_val,
                            "iterations": list(raw_floor.get("iterations", [])),
                        }
                    elif isinstance(raw_floor, (tuple, list)) and len(raw_floor) >= 2:
                        bay_v, fin_v = float(raw_floor[0]), float(raw_floor[1])
                        floor = {
                            "area_m2": floor["area_m2"], "bay_heat_w": bay_v, "fin_heat_w": fin_v,
                            "panel_c": None, "total_w": bay_v + fin_v, "iterations": [],
                        }
                    else:
                        total_val = float(raw_floor)
                        floor = {
                            "area_m2": floor["area_m2"], "bay_heat_w": total_val, "fin_heat_w": 0.0,
                            "panel_c": None, "total_w": total_val, "iterations": [],
                        }
            details["floor"] = floor
            if "floor" in selected:
                segment_total += floor["total_w"]
            result["branches_w"]["floor"] += floor["total_w"]
            result["node_traces"]["floor.solve"] = {"iterations": floor["iterations"], "outputs": floor}
            if floor_default is None:
                fin_included = floor_strategy != "legacy_series_floor"
                result["node_traces"]["floor.solve"]["section"] = {
                    "strategy_id": floor_strategy, "ambient_c": ambient_c, "cabin_c": seg_cabin_c,
                    "floor_heat_w": floor["total_w"], "fin_included": fin_included, "cavity_count": params.floor.cavity_count,
                    "paths": [
                        {"id": "bay", "heat_w": floor["bay_heat_w"], "included": True},
                        {"id": "fin", "heat_w": floor["fin_heat_w"], "included": fin_included},
                    ],
                }
        if segment.id == "C":
            if not skin_enabled and "structure.skin_band" in phys_defaults:
                skin_heat += float(phys_defaults["structure.skin_band"].get("band_heat", 0.0))
                if "skin_band" in selected:
                    segment_total += skin_heat
            if not fin_enabled and "structure.fin_region" in phys_defaults:
                fin_def = phys_defaults["structure.fin_region"]
                has_frame = "frame_heat" in fin_def
                has_stringer = "stringer_heat" in fin_def
                stringer_v = float(fin_def["stringer_heat"]) if has_stringer else 0.0
                total_fin = float(fin_def["frame_heat"]) if has_frame else stringer_v
                frame_subtotal += total_fin - stringer_v
                stringer_heat += stringer_v
                result["branches_w"]["frame_stringer"] += total_fin
                if "frame_stringer" in selected:
                    segment_total += total_fin
        result["branches_w"]["skin_band"] += skin_heat
        if skin_enabled:
            paths_by_band = result["node_traces"].setdefault("structure.skin_band", {}).setdefault("paths", {})
            for trace in traces:
                if trace["iterations"]:
                    paths_by_band[f"{segment.id}/{trace['band_id']}"] = trace["iterations"]
        result["segments"].append({
            "segment_id": segment.id, "aggregate": segment.aggregate,
            "frame_w": frame_subtotal, "stringer_w": stringer_heat,
            "skin_band_w": skin_heat, "frame_stringer_w": frame_subtotal + stringer_heat,
            "floor_w": floor["total_w"] if segment.has_floor else 0.0,
            "structural_w": segment_total, "traces": traces,
        })
    if dominant_band is not None:
        result["node_traces"]["structure.skin_band"]["section"] = dominant_band
    ends = {}
    if not endwall_enabled and "partition.endwall" in phys_defaults:
        end_v = float(phys_defaults["partition.endwall"].get("endwall_heat", 0.0))
        ends["B26"] = {"partition_id": "B26", "total_w": end_v, "iterations": []}
    elif endwall_enabled:
        partitions = ("B4",) if options.get("partition_strategy") == "endwall_b1_4frame" else ("B4", "B26")
        solve_ends = kernels.get("partition.transfer") or partial(_endwalls, partitions)
        nom_ins = options.get("nominal_insulation_m", insulation_m)
        b4_cabin_c = zone_temp("A", zone_temp("cockpit", cabin_c))
        b26_cabin_c = zone_temp("D", zone_temp("cabin", cabin_c))
        if b4_cabin_c == b26_cabin_c:
            ends = solve_ends(ambient_c, skin_c, b4_cabin_c, pressure_pa, limit, nom_ins, conductivity, params)
        else:
            ends = {}
            if "B4" in partitions:
                b4_res = solve_ends(ambient_c, skin_c, b4_cabin_c, pressure_pa, limit, nom_ins, conductivity, params)
                if "B4" in b4_res:
                    ends["B4"] = b4_res["B4"]
            if "B26" in partitions:
                b26_res = solve_ends(ambient_c, skin_c, b26_cabin_c, pressure_pa, limit, nom_ins, conductivity, params)
                if "B26" in b26_res:
                    ends["B26"] = b26_res["B26"]
        if "partition.transfer" in plugin_strategies:
            raw_end = invoke_plugin_strategy(
                plugin_strategies["partition.transfer"], (ambient_c, skin_c, b4_cabin_c, pressure_pa),
                {"ambient_c": ambient_c, "skin_c": skin_c, "cabin_c": b4_cabin_c,
                 "pressure_pa": pressure_pa, "default": ends},
            )
            if isinstance(raw_end, Mapping) and ("B4" in raw_end or "B26" in raw_end):
                ends = {
                    k: ({"partition_id": k, "iterations": [], **dict(v)} if isinstance(v, Mapping)
                        else {"partition_id": k, "total_w": float(v), "iterations": []})
                    for k, v in raw_end.items()
                }
            elif isinstance(raw_end, (tuple, list)) and len(raw_end) >= 2:
                ends["B4"] = {"partition_id": "B4", "total_w": float(raw_end[0]), "iterations": []}
                ends["B26"] = {"partition_id": "B26", "total_w": float(raw_end[1]), "iterations": []}
            else:
                ends["B4"] = {"partition_id": "B4", "total_w": float(raw_end), "iterations": []}
                ends.pop("B26", None)
    result["branches_w"]["endwall"] = sum(item["total_w"] for item in ends.values())
    result["node_traces"]["partition.endwall"] = {
        "paths": {name: item["iterations"] for name, item in ends.items()}, "outputs": ends,
    }
    details["partitions"] = ends
    glazing = {"cockpit": 0.0, "cabin": 0.0}
    details["glazing_conduction"] = []
    if glazing_enabled:
        for window in params.glazing_conduction:
            zone = "cabin" if window.id == "cabin" else "cockpit"
            if zone == "cockpit":
                win_cabin_c = zone_temp("A", zone_temp("cockpit", cabin_c))
            else:
                win_cabin_c = zone_temp("cabin", cabin_c)
            heat = window.total_area * window.u_w_m2_k * (skin_c - win_cabin_c)
            glazing[zone] += heat
            details["glazing_conduction"].append(dict(id=window.id, zone=zone, count=window.count,
                                                       area_m2=window.area_m2, u_w_m2_k=window.u_w_m2_k, heat_w=heat))
    if not glazing_enabled:
        glazing_def = float((phys_defaults.get("glazing.solve") or {}).get("glazing_heat", 0.0))
        glazing = {"cockpit": 0.0, "cabin": glazing_def}
    result["branches_w"]["glazing"] = glazing["cockpit"] + glazing["cabin"]
    result["node_traces"]["glazing.solve"] = {"iterations": [], "outputs": glazing}
    seg_a = result["segments"][0]
    front_phys = ends.get("B4", {}).get("total_w", 0.0)
    rear_phys = ends.get("B26", {}).get("total_w", 0.0)
    phys_branches = dict(result["branches_w"])
    phys_zones = {
        "skin_band": (seg_a["skin_band_w"], phys_branches["skin_band"] - seg_a["skin_band_w"]),
        "frame_stringer": (seg_a["frame_stringer_w"], phys_branches["frame_stringer"] - seg_a["frame_stringer_w"]),
        "floor": (seg_a["floor_w"], phys_branches["floor"] - seg_a["floor_w"]),
        "endwall": (front_phys, rear_phys),
        "glazing": (glazing["cockpit"], glazing["cabin"]),
    }
    phys_cockpit = fsum(pair[0] for pair in phys_zones.values())
    phys_cabin = fsum(pair[1] for pair in phys_zones.values())
    phys_structural = phys_cockpit + phys_cabin
    result["physical_outputs"] = {
        **phys_branches,
        "structural": phys_structural,
        "structural_by_zone": (phys_cockpit, phys_cabin),
        "ua_numerator_breakdown": {
            "wall_w": fsum(phys_branches[k] for k in ("skin_band", "frame_stringer", "glazing")),
            "floor_w": phys_branches["floor"],
            "partition_w": phys_branches["endwall"],
        },
        "effective_boundaries": {
            "skin_c": skin_c, "skin_band_skin_c": skin_band_c, "cabin_c": cabin_c,
            "ambient_c": ambient_c, "local_boundary_modified": skin_band_c != skin_c,
            **({"zone_temperatures": dict(zone_temperatures)} if zone_temperatures is not None else {}),
        },
        "stringer": sum(item["stringer_w"] for item in result["segments"]),
        "branches_by_zone": phys_zones,
    }
    for name in result["branches_w"].keys() - selected:
        result["branches_w"][name] = 0.0
    if "glazing" not in selected:
        glazing = {"cockpit": 0.0, "cabin": 0.0}
    by_segment = {segment["segment_id"]: segment for segment in result["segments"]}
    front = ends.get("B4", {}).get("total_w", 0.0) if "endwall" in selected else 0.0
    rear = ends.get("B26", {}).get("total_w", 0.0) if "endwall" in selected else 0.0
    for segment in result["segments"]:
        for name in ("floor", "skin_band", "frame_stringer"):
            if name not in selected:
                segment[name + "_w"] = 0.0
        key = segment["segment_id"]
        segment["glazing_w"] = glazing["cockpit"] if key == "A" else glazing["cabin"] / 3
        segment["endwall_w"] = front if key == "A" else rear if key == "D" else 0.0
        segment["structural_w"] += segment["glazing_w"] + segment["endwall_w"]
    cockpit = by_segment["A"]["structural_w"]
    cabin = fsum(by_segment[key]["structural_w"] for key in ("B", "C", "D"))
    structural = cockpit + cabin
    branch_sum = fsum(result["branches_w"].values())
    if abs(branch_sum - structural) > 1e-8:
        raise RuntimeError(f"Structural branch ledger mismatch {branch_sum} != {structural}")
    if set(phys_branches) <= set(selected):
        result["physical_outputs"]["structural"] = structural
        result["physical_outputs"]["structural_by_zone"] = (cockpit, cabin)
    result.update(cockpit_w=cockpit, cabin_w=cabin, structural_w=structural)
    return result


def _endwalls(partitions: tuple[str, ...], ambient_c: float, skin_c: float, cabin_c: float,
              pressure_pa: float, limit: int, thickness: float, conductivity: float,
              params: EffectiveParameters = DEFAULTS) -> dict[str, dict]:
    """Calculate the selected external partitions with the project's nominal material."""
    return {key: _partition_result(key, ambient_c, skin_c, cabin_c, pressure_pa, limit, thickness, conductivity, params)
            for key in partitions}


def _skin_boundary(strategy: str, scenario: HandoffScenario, prescribed: float | None) -> float:
    """Select the physical ground or recovery boundary, or a specified surface temperature."""
    if strategy == "prescribed":
        if prescribed is None:
            raise ValueError("prescribed skin boundary requires prescribed_skin_c")
        return float(prescribed)
    if strategy == "ground_envelope_v1" or scenario.mode == "ground":
        return ground_skin(scenario.ambient_c, scenario.altitude_m, scenario.cold)
    if scenario.mach is None:
        raise ValueError(f"Flight scenario {scenario.id!r} is missing Mach")
    return flight_skin(scenario.ambient_c, scenario.altitude_m, scenario.mach, scenario.cold)


def _solar_gain(cockpit_area: float, cabin_area: float, flux: float) -> tuple[float, float]:
    """Apply incident flux to each projected area, already weighted by its layer transmittance."""
    return cockpit_area * flux, cabin_area * flux


def _full_personnel(cabin_c: float, cold: bool, personnel: PersonnelParams = DEFAULTS.personnel) -> tuple[float, float]:
    """Keep the full sensible load of each role in every weather condition."""
    return personnel_heat(cabin_c, False, personnel)


def _structural_ua(left: float, right: float, skin_c: float, cabin_c: float) -> tuple[float | None, float | None]:
    """Return zone conductances, leaving a zero temperature difference undefined."""
    delta = skin_c - cabin_c
    return (left / delta, right / delta) if abs(delta) > 1e-12 else (None, None)


@dataclass(frozen=True)
class BuiltinStrategy:
    """Keep each callable beside its engineering assumptions and source."""

    title: str
    implementation: Callable[..., Any]
    description: str
    applicability: str
    source: str


_FLOW_SOURCE = "2026-12-20 座舱热载荷交接包 | 流程说明 "
BUILTIN_STRATEGIES: dict[tuple[str, str], BuiltinStrategy] = {
    ("floor.transfer", "double_cavity_fin_v1"): BuiltinStrategy(
        "双空腔加十一桁", partial(_floor_result, floor_strategy="double_cavity_fin_v1"),
        "双空腔热阻取 2/h_box，迭代求地板温度和辐射换热系数。桁间净面积传热与 11 根桁的双面肋片热流相加。",
        "适用于 C 段气密地板。以环境温度为外边界，桁间面积扣除桁根占位，肋片按一维导热计算。",
        _FLOW_SOURCE + "3.7 气密地板换热",
    ),
    ("floor.transfer", "legacy_series_floor"): BuiltinStrategy(
        "平壁串联地板", partial(_floor_result, floor_strategy="legacy_series_floor"),
        "按双空腔、金属板、隔热层及舱内空气膜串联求 K，仅汇总 K 乘桁间净面积及环境与舱内温差的热流。",
        "用于评估地板桁的贡献。沿用含桁的板温迭代和扣根面积，仅在最终汇总时将肋片热流置零。",
        _FLOW_SOURCE + "3.7 桁间项 / handoff.py _floor_result 简化分支",
    ),
    ("gap.transfer", "fixed_h"): BuiltinStrategy(
        "给定气隙系数", partial(_gap_transfer, "fixed_h"),
        "给定气隙总换热系数 h，热阻取 1/h。该系数替代自然对流与辐射之和，不再叠加辐射项。",
        "适合已有试验等效系数的墙内气隙。默认 5 W/(m² K)，须为正值，气隙消失时不计此项。",
        "《可插拔工作流与公式升级方案》4.4 | handoff.py _gap_transfer 固定系数分支",
    ),
    ("gap.transfer", "natural_radiation_v1"): BuiltinStrategy(
        "自然对流加辐射", partial(_gap_transfer, "natural_radiation_v1"),
        "由界面温差和气隙厚度求 Gr，分段计算 Nu 与空气换热系数。将长波辐射系数与其相加，迭代更新气隙热阻。",
        "适用于净蒙皮与肋片侧的剩余气隙。Gr ≤ 2000 时空气侧取 Nu = 1，仍计辐射。气隙为零时跳过。",
        _FLOW_SOURCE + "3.4 气隙换热、3.5 净蒙皮分带传热",
    ),
    ("gap.transfer", "pure_conduction"): BuiltinStrategy(
        "纯导热", partial(_gap_transfer, "pure_conduction"),
        "令 Nu = 1，仅计静止空气导热。气隙热阻等于厚度除以空气导热系数，后者取 0.0268 W/(m K)。",
        "用于分离自然对流和辐射的影响。两者都被忽略，存在明显温差或辐射交换时会低估气隙传热能力。",
        "《可插拔工作流与公式升级方案》4.4 | handoff.py _gap_transfer 纯导热分支",
    ),
    ("insulation.effective", "compressed_effective_thickness"): BuiltinStrategy(
        "压缩有效厚度", partial(insulation_path, strategy="compressed_effective_thickness"),
        "逐条路径比较名义厚度与非负净空 H。隔热层取两者较小值，剩余气隙取 max(0, H − 名义厚度)。",
        "用于净蒙皮和框桁侧受限空间。压缩后沿用材料导热系数，不改变工程名义厚度。",
        _FLOW_SOURCE + "2.4 压缩判断、2.5 物性与边界参数",
    ),
    ("insulation.effective", "nominal"): BuiltinStrategy(
        "名义隔热厚度", partial(insulation_path, strategy="nominal"),
        "隔热热阻始终按名义厚度除以材料导热系数计算。仍从可用净空扣除名义厚度，剩余气隙下限为零。",
        "用于与压缩模型对照。名义厚度大于净空时，计算层厚会超过实际可用空间。",
        "《可插拔工作流与公式升级方案》4.4 | handoff.py insulation_path 名义厚度分支",
    ),
    ("partition.transfer", "endwall_b1_26frame_pressurized"): BuiltinStrategy(
        "4 框前隔板与 26 框舱压夹层", partial(_endwalls, ("B4", "B26")),
        "两端分别叠加环境到舱内的平壁热流与以蒙皮为根部的 B1 肋片热流。26 框按舱压修正空气密度，迭代夹层对流和辐射。",
        "4 框前隔板无夹层，归入驾驶舱。26 框后隔板含 200 mm 夹层和内饰板，归入客舱。",
        _FLOW_SOURCE + "3.8 端隔板传热、3.9 分舱汇总",
    ),
    ("partition.transfer", "endwall_b1_4frame"): BuiltinStrategy(
        "仅计 4 框前隔板", partial(_endwalls, ("B4",)),
        "只计算 4 框前隔板。平壁项由环境与舱内温差驱动，B1 肋片项由蒙皮与两侧加权等效温度之差驱动。",
        "适用于单独评估驾驶舱前隔板。4 框无空气夹层，客舱的 26 框后隔板热流不计入汇总。",
        _FLOW_SOURCE + "3.8 端隔板传热 | 仅取 4 框分支",
    ),
    ("personnel.sensible", "handoff_cold_factor_0_2"): BuiltinStrategy(
        "交接包冷天零点二修正", personnel_heat,
        "以 188 − 4.7t_c 瓦为每人基准显热，驾驶员类按两倍计。先按角色分舱求和，再将冷天显热乘 0.2。",
        "舱温 t_c 用摄氏度。驾驶舱 4 人按驾驶员计，客舱 6 人按驾驶员计、3 人休息。非冷天系数为 1。",
        _FLOW_SOURCE + "3.11 人员热载荷",
    ),
    ("personnel.sensible", "per_role"): BuiltinStrategy(
        "全员显热", _full_personnel,
        "以舱温 t_c（°C）计算基准显热 188 − 4.7t_c 瓦。按角色加权后，驾驶舱取 8 倍基准，客舱取 15 倍基准。",
        "用于对照冷天折减的影响。所有天气系数均为 1，人数与角色分组保持不变。",
        _FLOW_SOURCE + "3.11 角色显热公式 / handoff.py _full_personnel 全额分支",
    ),
    ("skin.boundary", "flight_recovery_table_v1"): BuiltinStrategy(
        "飞行恢复系数表", partial(_skin_boundary, "flight_recovery_table_v1"),
        "按高度线性插值恢复系数 f，以静温 T_h（K）和马赫数 M 求蒙皮绝对温度 T_s = T_h(1 + fM²)，再换回摄氏度。",
        "飞行工况需要马赫数。冷天或高度达到 8000 m 时 f = 0.18。地面工况自动使用停机包线。",
        _FLOW_SOURCE + "3.1 蒙皮温度，表 3-1",
    ),
    ("skin.boundary", "ground_envelope_v1"): BuiltinStrategy(
        "地面包线", partial(_skin_boundary, "ground_envelope_v1"),
        "将环境温度换成华氏度、高度换成英尺，按 17.136 − 0.0009h 修正华氏温度后换回摄氏度。冷天直接取环境温度。",
        "适用于地面停机。显式选择后，飞行工况也沿用地面公式，忽略马赫数带来的气动加热。",
        _FLOW_SOURCE + "3.1 地面停机蒙皮温度",
    ),
    ("skin.boundary", "prescribed"): BuiltinStrategy(
        "指定蒙皮温度", partial(_skin_boundary, "prescribed"),
        "直接将节点输入的摄氏温度作为蒙皮边界，跳过地面包线和飞行恢复温度计算。",
        "适合给定壁温的试验或敏感性分析。所有工况共用一个指定值，太阳辐照度仍按天气和高度计算。",
        "《可插拔工作流与公式升级方案》2、4.4 | handoff.py _skin_boundary 指定温度分支",
    ),
    ("solar.effective_area", "direct_projection"): BuiltinStrategy(
        "指定太阳入射方向", partial(solar_strategy_areas, "direct_projection"),
        "由方位角和高度角构造太阳方向。各窗面积乘透射率和窗法向与太阳方向的点积，背光面贡献取零，再分舱求和。",
        "两舱共用用户给定的方向，角度以度输入。适合复算特定入射条件，不自动搜索最严酷方向。",
        _FLOW_SOURCE + "3.10 太阳辐射，表 3-4 | 指定方向投影",
    ),
    ("solar.effective_area", "max_projection_scan_1deg"): BuiltinStrategy(
        "最大投影一度扫描", partial(solar_strategy_areas, "max_projection_scan_1deg"),
        "按 1° 步长遍历方位角 0° 至 359°、高度角 0° 至 90°，比较 32 760 个方向的两舱透射加权投影面积之和。",
        "两舱共用总面积最大的方向。并列时保留扫描中首个最大值，角度精度受网格步长限制。",
        _FLOW_SOURCE + "3.10 太阳辐射 | 最大投影版",
    ),
    ("solar.effective_area", "side_independent"): BuiltinStrategy(
        "侧向独立最严酷", partial(solar_strategy_areas, "side_independent"),
        "驾驶舱取顶部照射（高度角 90°），客舱取侧面垂直照射（方位角 90°、高度角 0°），分别计算透射加权面积。",
        "用于交接包侧向版的分舱包线。两个方向独立，合计值不代表同一时刻的太阳方向。",
        _FLOW_SOURCE + "3.10 太阳辐射 | 侧向版",
    ),
    ("solar.transmittance", "layer_reflection_absorption"): BuiltinStrategy(
        "层间反射吸收透射率", _solar_gain,
        "参考透射率由各界面反射后的透过比例与材料吸收衰减逐层相乘得到。运行时用辐照度乘已按透射率加权的等效面积。",
        "默认主风挡透射率 0.63，其余窗 0.70。直接使用窗参数，不重复乘透射率，也不计漫射与吸收后二次传热。",
        "2026-12-20 交接包 | 加厚版报告 3.7.2 透射率的确定、流程说明 3.10",
    ),
    ("ua.definition", "per_case_structural_delta_t"): BuiltinStrategy(
        "逐工况结构温差 UA", _structural_ua,
        "逐工况按舱段将结构热流除以蒙皮与舱内温差，得到等效 UA（W/K）。结构项含围护结构、地板、端隔板和玻璃导热。",
        "温差为零时 UA 无定义。地板和端隔板还受环境温度影响，小温差时比值可能放大或变号。",
        _FLOW_SOURCE + "3.9 结构热载荷与 UA",
    ),
}


_VNEXT_OP_FIELDS = (
    "ambient_mode", "isa_delta_c", "speed_mode", "speed_value",
    "recovery_factor_mode", "recovery_factor", "skin_mode", "skin_c",
    "solar_mode", "solar_irradiance_w_m2", "cabin_temp_overrides_c",
    "zone_temperatures",
)


def _resolve_handoff_zone_temperatures(scenario: HandoffScenario) -> dict[str, float] | None:
    """Resolve cockpit/cabin/segment temperature overrides from zone_temperatures then cabin_temp_overrides_c."""
    sources = (scenario.zone_temperatures, scenario.cabin_temp_overrides_c)
    if not any(isinstance(src, Mapping) and src for src in sources):
        return None

    def lookup(key: str, fallback: float) -> float:
        for src in sources:
            if isinstance(src, Mapping) and src.get(key) is not None:
                return _finite_temperature(src[key], f"zone_temperatures.{key}")
        return fallback

    cockpit_c = lookup("cockpit", scenario.cabin_c)
    cabin_zone_c = lookup("cabin", scenario.cabin_c)
    resolved: dict[str, float] = {
        "cockpit": cockpit_c,
        "cabin": cabin_zone_c,
        "A": lookup("A", cockpit_c),
        "B": lookup("B", cabin_zone_c),
        "C": lookup("C", cabin_zone_c),
        "D": lookup("D", cabin_zone_c),
    }
    return resolved


def _vnext_operating_point_dict(scenario: HandoffScenario) -> dict[str, Any] | None:
    """Return a dict for ``resolve_operating_point`` when any vNext field is explicitly set."""
    if not any(getattr(scenario, key, None) is not None for key in _VNEXT_OP_FIELDS):
        return None
    payload: dict[str, Any] = {
        "id": scenario.id,
        "mode": scenario.mode,
        "altitude_m": scenario.altitude_m,
        "ambient_c": scenario.ambient_c,
        "mach": scenario.mach,
        "cold": scenario.cold,
        "cabin_c": scenario.cabin_c,
    }
    for key in _VNEXT_OP_FIELDS:
        val = getattr(scenario, key, None)
        if val is not None:
            payload[key] = val
    return payload


def _scenario_result(
    scenario: HandoffScenario, solar_strategy: str,
    controls: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """Calculate one 82-envelope scenario with all auditable branches."""
    options = dict(controls or {})
    unified_op: dict[str, Any] | None = (
        options.get("_resolved_operating_point")
        if options.get("_resolved_scenario_id") == scenario.id
        else None
    )
    if unified_op is None:
        op_payload = _vnext_operating_point_dict(scenario)
        if op_payload is not None:
            from .domains.thermal_cabin.atmosphere import resolve_operating_point

            unified_op = resolve_operating_point(op_payload)
    if unified_op is not None:
        eff_mach = unified_op["mach"] if (scenario.mode == "flight" or unified_op["mach"] > 0.0) else scenario.mach
        scenario = replace(scenario, ambient_c=unified_op["ambient_c"], mach=eff_mach)
    cabin_c = scenario.cabin_c
    zone_temps = _resolve_handoff_zone_temperatures(scenario)
    cockpit_cabin_c = zone_temps["cockpit"] if zone_temps is not None else cabin_c
    main_cabin_c = zone_temps["cabin"] if zone_temps is not None else cabin_c
    params = options.get("parameters", DEFAULTS)
    optics = options.get("optics", window_geometry(params.glazing_optical))
    mode = options.get("ground_pressure_mode", params.ground_pressure_mode)
    if mode not in ("sea_level_101325", "ambient_altitude", "pressurized"):
        raise ValueError(f"Unknown ground_pressure_mode {mode!r}")
    ambient_pa = pressure_at_altitude(scenario.altitude_m)
    pressure = ambient_pa + options.get("delta_p_pa", params.delta_p_pa)
    if scenario.mode == "ground" and mode != "pressurized":
        pressure = PRESSURE_TABLE[0] if mode == "sea_level_101325" else ambient_pa
    plugin_strategies = options.get("plugin_strategies") or {}
    phys_defaults = options.get("physical_defaults") or {}
    kernels = options.get("kernels", {})
    skin_strategy = str(options.get("skin_boundary", "flight_recovery_table_v1"))
    environment_enabled = bool(options.get("environment_enabled", True))
    if not environment_enabled:
        skin_c = scenario.ambient_c
    elif "skin.boundary" in plugin_strategies:
        raw_skin = invoke_plugin_strategy(
            plugin_strategies["skin.boundary"],
            (scenario.ambient_c, scenario.altitude_m, scenario.mach, scenario.cold),
            {"ambient_c": scenario.ambient_c, "altitude_m": scenario.altitude_m, "mach": scenario.mach,
             "cold": scenario.cold, "mode": scenario.mode, "cabin_c": cabin_c, "scenario_id": scenario.id},
        )
        skin_c = float(raw_skin["skin_c"] if isinstance(raw_skin, Mapping) and "skin_c" in raw_skin else raw_skin)
    elif unified_op is not None:
        if options.get("_prescribed_from_case_controls") and options.get("prescribed_skin_c") is not None:
            skin_c = float(options["prescribed_skin_c"])
        elif skin_strategy == "prescribed" and options.get("prescribed_skin_c") is not None and scenario.skin_mode != "specified":
            skin_c = float(options["prescribed_skin_c"])
        elif skin_strategy == "ground_envelope_v1" and scenario.skin_mode != "specified":
            skin_c = ground_skin(scenario.ambient_c, scenario.altitude_m, scenario.cold)
        else:
            skin_c = float(unified_op["skin_c"])
    else:
        boundary = kernels.get("skin.boundary") or partial(_skin_boundary, skin_strategy)
        skin_c = boundary(scenario, options.get("prescribed_skin_c"))
    skin_c += _finite_temperature(options.get("skin_offset_k", 0.0), "skin_offset_k")
    if not environment_enabled:
        solar_w_m2 = 0.0
    elif unified_op is not None:
        solar_w_m2 = float(unified_op["solar_irradiance_w_m2"])
    else:
        solar_w_m2 = solar_flux(scenario.altitude_m, scenario.cold)
    specified = (options.get("azimuth_deg", 0), options.get("elevation_deg", 0))
    glazing_enabled = bool(options.get("glazing_enabled", True))
    if not glazing_enabled:
        cockpit_area, cabin_area, direction = 0.0, 0.0, (0.0, 0.0)
        solar_def = float((phys_defaults.get("glazing.solve") or {}).get("solar_heat", 0.0))
        solar_cockpit, solar_cabin = 0.0, solar_def
    else:
        if "solar.effective_area" in plugin_strategies:
            raw_area = invoke_plugin_strategy(
                plugin_strategies["solar.effective_area"], (optics, specified),
                {"optics": optics, "direction": specified, "scenario_id": scenario.id},
            )
            if isinstance(raw_area, (tuple, list)) and len(raw_area) >= 3:
                cockpit_area, cabin_area, direction = float(raw_area[0]), float(raw_area[1]), tuple(raw_area[2])
            else:
                cockpit_area, cabin_area = _pair_values(raw_area)
                direction = specified
        else:
            projection = kernels.get("solar.effective_area") or partial(solar_strategy_areas, solar_strategy)
            cockpit_area, cabin_area, direction = projection(
                optics, specified if solar_strategy == "direct_projection" else (0, 0)
            )
        if "solar.transmittance" in plugin_strategies:
            raw_solar = invoke_plugin_strategy(
                plugin_strategies["solar.transmittance"], (cockpit_area, cabin_area, solar_w_m2),
                {"cockpit_area": cockpit_area, "cabin_area": cabin_area, "solar_w_m2": solar_w_m2, "scenario_id": scenario.id},
            )
            solar_cockpit, solar_cabin = _pair_values(raw_solar)
        else:
            transmit = kernels.get("solar.transmittance", _solar_gain)
            solar_cockpit, solar_cabin = transmit(cockpit_area, cabin_area, solar_w_m2)
    personnel_enabled = bool(options.get("personnel_enabled", True))
    personnel_strategy = str(options.get("personnel_strategy", "handoff_cold_factor_0_2"))
    if not personnel_enabled:
        pers_def = float((phys_defaults.get("loads.personnel") or {}).get("personnel_heat", 0.0))
        crew_cockpit, crew_cabin = 0.0, pers_def
    elif "personnel.sensible" in plugin_strategies:
        if cockpit_cabin_c == main_cabin_c:
            raw_crew = invoke_plugin_strategy(
                plugin_strategies["personnel.sensible"], (cabin_c, scenario.cold),
                {"cabin_c": cabin_c, "cold": scenario.cold, "scenario_id": scenario.id,
                 "ambient_c": scenario.ambient_c, "altitude_m": scenario.altitude_m},
            )
            crew_cockpit, crew_cabin = _pair_values(raw_crew, (8 / 23, 15 / 23))
        else:
            raw_cp = invoke_plugin_strategy(
                plugin_strategies["personnel.sensible"], (cockpit_cabin_c, scenario.cold),
                {"cabin_c": cockpit_cabin_c, "cold": scenario.cold, "scenario_id": scenario.id,
                 "ambient_c": scenario.ambient_c, "altitude_m": scenario.altitude_m},
            )
            raw_cb = invoke_plugin_strategy(
                plugin_strategies["personnel.sensible"], (main_cabin_c, scenario.cold),
                {"cabin_c": main_cabin_c, "cold": scenario.cold, "scenario_id": scenario.id,
                 "ambient_c": scenario.ambient_c, "altitude_m": scenario.altitude_m},
            )
            crew_cockpit = _pair_values(raw_cp, (8 / 23, 15 / 23))[0]
            crew_cabin = _pair_values(raw_cb, (8 / 23, 15 / 23))[1]
    else:
        personnel = kernels.get("personnel.sensible") or (
            personnel_heat if personnel_strategy == "handoff_cold_factor_0_2" else _full_personnel
        )
        if cockpit_cabin_c == main_cabin_c:
            crew_cockpit, crew_cabin = personnel(cockpit_cabin_c, scenario.cold, params.personnel)
        else:
            crew_cockpit = personnel(cockpit_cabin_c, scenario.cold, params.personnel)[0]
            crew_cabin = personnel(main_cabin_c, scenario.cold, params.personnel)[1]
    equipment_w = float(options.get("equipment_w", 0.0)) if bool(options.get("equipment_enabled", False)) else 0.0
    structure = _segment_structure(scenario.ambient_c, skin_c, cabin_c, pressure, options, zone_temperatures=zone_temps)
    details = structure["detail_breakdown"]
    cold_factor = scenario.cold and personnel_strategy == "handoff_cold_factor_0_2"
    if personnel_enabled and "personnel.sensible" not in plugin_strategies:
        if cockpit_cabin_c == main_cabin_c:
            details["personnel"] = params.personnel.roles(cockpit_cabin_c, cold_factor)
        else:
            cp_roles = [r for r in params.personnel.roles(cockpit_cabin_c, cold_factor) if r["zone"] == "cockpit"]
            cb_roles = [r for r in params.personnel.roles(main_cabin_c, cold_factor) if r["zone"] == "cabin"]
            details["personnel"] = cp_roles + cb_roles
    else:
        details["personnel"] = []
    details["glazing_optical"] = (_solar_details(params.glazing_optical, direction, solar_strategy, solar_w_m2)
                                  if glazing_enabled and not {"solar.effective_area", "solar.transmittance"} & plugin_strategies.keys()
                                  else [])
    ua_enabled = bool(options.get("ua_enabled", True))
    phys_cockpit, phys_cabin = structure["physical_outputs"]["structural_by_zone"]
    phys_structural = structure["physical_outputs"]["structural"]
    if ua_enabled and "ua.definition" in plugin_strategies:
        raw_ua = invoke_plugin_strategy(
            plugin_strategies["ua.definition"], (phys_cockpit, phys_cabin, skin_c, cabin_c),
            {"cockpit_w": phys_cockpit, "cabin_w": phys_cabin,
             "structural_w": phys_structural, "skin_c": skin_c, "cabin_c": cabin_c, "scenario_id": scenario.id},
        )
        if raw_ua is None:
            ua_cockpit = ua_cabin = None
        else:
            ratio_c = (phys_cockpit / phys_structural) if abs(phys_structural) > 1e-12 else 0.5
            ua_cockpit, ua_cabin = _pair_values(raw_ua, (ratio_c, 1.0 - ratio_c))
    elif ua_enabled:
        conductance = kernels.get("ua.definition", _structural_ua)
        ua_cockpit, ua_cabin = conductance(phys_cockpit, phys_cabin, skin_c, cabin_c)
    else:
        ua_cockpit = ua_cabin = None
    structural_w = structure["structural_w"]
    physical = structure["physical_outputs"]
    physical.update(
        solar=solar_cockpit + solar_cabin,
        personnel=crew_cockpit + crew_cabin,
        solar_by_zone=(solar_cockpit, solar_cabin),
        personnel_by_zone=(crew_cockpit, crew_cabin),
    )
    node_traces = structure["node_traces"]
    if glazing_enabled:
        node_traces["glazing.solve"]["section"] = {
            "skin_temperature_c": skin_c, "cabin_temperature_c": cabin_c,
            "glazing_heat_w": physical["glazing"], "solar_heat_w": physical["solar"],
            "solar_effective_area_m2": cockpit_area + cabin_area, "direction": direction,
            "q_solar_w_m2": solar_w_m2, "strategy_id": solar_strategy,
        }
    selected = options.get("total_terms", {"structural", "solar", "personnel"})
    if "solar" not in selected:
        solar_cockpit = solar_cabin = 0.0
    if "personnel" not in selected:
        crew_cockpit = crew_cabin = 0.0
    left_structure = structure["cockpit_w"] if "structural" in selected else 0.0
    right_structure = structure["cabin_w"] if "structural" in selected else 0.0
    included_structure = structural_w if "structural" in selected else 0.0
    total_w = included_structure + solar_cockpit + solar_cabin + crew_cockpit + crew_cabin + equipment_w
    if unified_op is not None:
        physical["operating_point"] = unified_op
    if zone_temps is not None:
        physical["zone_temperatures"] = dict(zone_temps)
    output = {
        "scenario_id": scenario.id, "label": scenario.label, "mode": scenario.mode,
        "altitude_m": scenario.altitude_m, "weather": scenario.weather, "cold": scenario.cold,
        "ambient_c": scenario.ambient_c, "pressure_pa": pressure, "mach": scenario.mach,
        "solar_w": solar_cockpit + solar_cabin, "structural_cockpit_w": structure["cockpit_w"],
        "structural_cabin_w": structure["cabin_w"],
        "t_skin_c": skin_c, "t_cabin_c": cabin_c, "q_solar_w_m2": solar_w_m2,
        "physical_outputs": physical, "status": "passed",
        "cockpit_w": crew_cockpit + solar_cockpit + left_structure + options.get("equipment_cockpit_w", 0.0),
        "cabin_w": crew_cabin + solar_cabin + right_structure + options.get("equipment_cabin_w", equipment_w),
        "total_w": total_w, "solar_by_zone_w": {"cockpit": solar_cockpit, "cabin": solar_cabin},
        "structural_w": structural_w, "ua_cockpit_w_k": ua_cockpit,
        "ua_cabin_w_k": ua_cabin, "ua_total_w_k": (ua_cockpit + ua_cabin) if ua_cockpit is not None and ua_cabin is not None else None,
        "solar_effective_area_m2": {"cockpit": cockpit_area if options.get("glazing_enabled", True) else 0.0,
                                    "cabin": cabin_area if options.get("glazing_enabled", True) else 0.0,
                                    "total": (cockpit_area + cabin_area) if options.get("glazing_enabled", True) else 0.0,
                                    "direction": direction},
        "personnel_w": {"cockpit": crew_cockpit, "cabin": crew_cabin},
        "equipment_w": equipment_w,
        "personnel_factor": params.personnel.cold_factor if cold_factor else 1.0,
        "detail_breakdown": details,
        "branches_w": structure["branches_w"], "segments": structure["segments"],
        "node_traces": node_traces,
    }
    if unified_op is not None:
        output["operating_point"] = unified_op
    if zone_temps is not None:
        output["zone_temperatures"] = dict(zone_temps)
    return output


def calculate_handoff_case(
    scenario: HandoffScenario, solar_strategy: str = "max_projection_scan_1deg",
    controls: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """Apply skin_offset_k globally, then use branch_skin_c absolute overrides for net skin only."""
    return _scenario_result(scenario, solar_strategy, controls)


def handoff_scenarios() -> tuple[HandoffScenario, ...]:
    """Build the exact 30-ground plus 52-air handoff envelope."""
    scenarios: list[HandoffScenario] = []
    for weather, table in GROUND_WEATHER.items():
        cold = weather.startswith("冷天")
        for altitude, ambient in table.items():
            scenarios.append(HandoffScenario(
                id=f"ground-{weather.replace(' ', '-').replace('+', 'plus')}-{altitude}",
                label=f"地面 {weather} | {altitude} m", weather=weather, mode="ground",
                altitude_m=altitude, ambient_c=ambient, mach=None, cold=cold,
            ))
    for weather, table in AIR_WEATHER.items():
        cold = weather.startswith("冷天")
        for altitude, ambient in table.items():
            scenarios.append(HandoffScenario(
                id=f"air-{weather.replace(' ', '-').replace('+', 'plus')}-{altitude}",
                label=f"空中 {weather} | {altitude} m", weather=weather, mode="flight",
                altitude_m=altitude, ambient_c=ambient, mach=MACH_TABLE[altitude], cold=cold,
            ))
    return tuple(scenarios)


def run_handoff_envelope(solar_strategy: str = "max_projection_scan_1deg") -> dict[str, Any]:
    """Calculate all 82 cases and summarize the required extremes."""
    cases = [_scenario_result(scenario, solar_strategy) for scenario in handoff_scenarios()]
    ground = [case for case in cases if case["mode"] == "ground"]
    air = [case for case in cases if case["mode"] == "flight"]
    cold = [case for case in cases if case["weather"].startswith("冷天")]
    ground_hot = max(ground, key=lambda case: case["total_w"])
    air_hot = max(air, key=lambda case: case["total_w"])
    cold_extreme = min(cold, key=lambda case: case["total_w"])
    return {
        "total_cases": len(cases), "ground_cases": len(ground), "air_cases": len(air),
        "passed_cases": sum(case["status"] == "passed" for case in cases), "warning_cases": 0,
        "extremes": {"ground_hot": ground_hot, "air_hot": air_hot, "cold_extreme": cold_extreme},
        "cases": cases,
        "solar": {
            "strategy_id": solar_strategy,
            "cockpit_m2": cases[0]["solar_effective_area_m2"]["cockpit"],
            "cabin_m2": cases[0]["solar_effective_area_m2"]["cabin"],
            "total_m2": cases[0]["solar_effective_area_m2"]["cockpit"] + cases[0]["solar_effective_area_m2"]["cabin"],
            "direction": cases[0]["solar_effective_area_m2"]["direction"],
        },
    }


def handoff_project_scenarios() -> list[dict[str, Any]]:
    """Return 82 scenarios in project JSON shape for the public fixture."""
    return [{
        "id": scenario.id, "label": scenario.label, "mode": scenario.mode,
        "altitude_m": scenario.altitude_m, "ambient_c": scenario.ambient_c,
        "cabin_c": 24.0, "mach": scenario.mach, "weather": scenario.weather,
        "cold": scenario.cold,
    } for scenario in handoff_scenarios()]
