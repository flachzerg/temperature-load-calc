"""Execution, auditing, comparison, and export for parametric cabin models."""

from __future__ import annotations

import csv
import io
import json
import zipfile
from dataclasses import asdict, dataclass, replace
from functools import cached_property, lru_cache
from math import fsum, isfinite
from pathlib import Path
from typing import Any, Iterable, Mapping

from ...handoff import air_h, fin_efficiency, flight_skin, ground_skin, radiative_h, solar_flux, solar_vector
from ...workflow_parameters import ConvectionEmissivityParams
from ...project_io import InputError
from ...workbench.contracts import Row
from . import ch3_physics as physics, ch3_transient as transient
from .atmosphere import resolve_operating_point
from .entities import ParametricCabinModel
from .physics_options import normalize_physics_options
from .floor import solve_floor
from .gap_solver import solve_gap_stack
from .geometry import (
    net_area, owned_frame_ids_by_segment, resolve_model_geometry,
    resolve_stack_fin_height_m, segment_structural_band_areas,
)
from .layers import LayerStack
from .partitions import solve_partitions
from .vnext import CompiledAircraft
from .vnext.resolver import _section
from .vnext.schema import Checks, finite


def _value(scenario: Any, name: str, default: Any) -> Any:
    """Read a scenario attribute or mapping key."""
    if isinstance(scenario, Mapping):
        return scenario.get(name, default)
    return getattr(scenario, name, default)


_UNIFIED_OP_KEYS = (
    "ambient_mode", "isa_delta_c", "speed_mode", "speed_value",
    "recovery_factor_mode", "skin_mode", "solar_mode",
)


def _merged_zone_overrides(scenario: Mapping[str, Any]) -> dict[str, Any]:
    """Merge legacy ``cabin_temp_overrides_c`` and ``zone_temperatures`` (higher priority)."""
    merged: dict[str, Any] = {}
    for key in ("cabin_temp_overrides_c", "zone_temperatures"):
        raw = scenario.get(key)
        if raw is None:
            continue
        if not isinstance(raw, Mapping):
            raise InputError(f"{key} 必须为按温区填写的映射对象")
        merged.update(raw)
    return merged


def _uses_unified_operating_point(scenario: Any) -> bool:
    """Return True when a scenario explicitly opts into the unified atmosphere operating-point fields."""
    if isinstance(scenario, Mapping):
        return any(scenario.get(key) is not None for key in _UNIFIED_OP_KEYS)
    return any(getattr(scenario, key, None) is not None for key in _UNIFIED_OP_KEYS)


def _outer_boundary_temperature_c(scenario: Any) -> tuple[float, str]:
    """Resolve outer wall boundary temperature, accounting for aerodynamic recovery."""
    if _value(scenario, "domain_id", "thermal_cabin") != "thermal_cabin" or _value(scenario, "target_c", None) is not None:
        raise InputError("工况与座舱热载荷域不兼容，请使用座舱工况")
    if isinstance(scenario, Mapping) and _uses_unified_operating_point(scenario):
        point = resolve_operating_point(scenario)
        return point["skin_c"], point["skin_source"]
    explicit_skin = _value(scenario, "skin_c", _value(scenario, "skin_temperature_c", None))
    ambient_c = _value(scenario, "ambient_temperature_c", _value(scenario, "ambient_c", None))
    boundary = explicit_skin if explicit_skin is not None else ambient_c
    if type(boundary) not in (float, int) or not isfinite(boundary) or boundary < -273.15:
        raise InputError(f"座舱工况需要有效的环境温度（ambient_c）或蒙皮外温（skin_c），收到 {boundary!r}")
    if explicit_skin is not None:
        return float(explicit_skin), "explicit_skin_c"
    mach = float(_value(scenario, "mach", 0.0) or 0.0)
    if mach > 0.0 and not bool(_value(scenario, "ambient_is_skin", False)):
        recovery = float(_value(scenario, "recovery_factor", 0.89) or 0.89)
        t_rec_k = (ambient_c + 273.15) * (1.0 + recovery * 0.2 * mach * mach)
        return t_rec_k - 273.15, "adiabatic_recovery"
    return float(ambient_c), "ambient_c"


CH3_CHANNELS = {
    "internal_radiation": ("internal_radiations_by_id", "舱内长波辐射", r"Q_R = \sum_i h_{r,i} A_i F_i (T_{1,i}-T_{2,i})"),
    "anti_icing": ("anti_icing_by_id", "防冰向舱放热", r"Q_D = \sum_i f_i (Q_{j,i}+P_i)"),
    "leakage": ("leakage_by_id", "空气泄漏", r"Q_L = \sum_i s_i q_{m,i} c_p (T_c-T_{L,i})"),
    "bulkhead_edge": ("bulkhead_edge_by_id", "隔板边缘肋片", r"Q_b = \sum_i h_i A_i \eta_i (T_s-T_i)"),
}


def interior_h(scenario: Row, defaults: Row, cabin: float, direct: float, method: str) -> float:
    """Resolve a film coefficient, converting supply mass flow to velocity only for the flow method."""
    if method == "direct":
        return direct
    speed = defaults.get("cabin_velocity_m_s", .3)
    pressure = scenario.get("cabin_pressure_pa", 101325.)
    reference = defaults.get("reference_density_kg_m3", 1.225)
    flow = scenario.get("supply_flow_kg_h")
    density = physics.air_properties(cabin, pressure).rho_kg_m3
    if method == "cabin_flow_3_73" and flow is not None:
        speed = flow / (3600. * density * defaults.get("flow_area_m2", 1.))
    result = physics.solve_interior_h(speed, cabin, pressure, mode=method, mass_flow_kg_h=flow,
                                      reference_density_kg_m3=density if method == "velocity_linear_3_75" else reference)
    return result.h_c_w_m2_k


def skin_boundary(scenario: Row, methods: Row, surface: Row, cabin: float, irradiance: float, u: float,
                  *, operating_point: Row | None = None) -> Row:
    """Solve the selected recovery or radiating surface boundary and retain its diagnostics."""
    unified_op: Row | None = operating_point
    if unified_op is None and _uses_unified_operating_point(scenario):
        unified_op = resolve_operating_point({**scenario, "skin_mode": "recovery"})
    if unified_op is not None:
        ambient = unified_op["ambient_c"]
        mach, altitude = unified_op["mach"], unified_op["altitude_m"]
        recovery = (ambient + 273.15) * (1. + unified_op["recovery_factor_effective"] * mach**2) - 273.15
    else:
        ambient = scenario.get("ambient_temperature_c")
        if ambient is None:
            ambient = scenario.get("ambient_c")
        if ambient is None:
            ambient = scenario.get("skin_c", scenario.get("skin_temperature_c"))
        if not finite(ambient):
            raise InputError("蒙皮边界需要有效的环境温度或蒙皮温度")
        mach, altitude = scenario.get("mach") or 0., scenario.get("altitude_m") or 0.
        recovery = (ambient + 273.15) * (1. + .2 * scenario.get("recovery_factor", .89) * mach**2) - 273.15
    method = methods["skin_boundary"]
    if method == "adiabatic_recovery":
        if unified_op is not None and unified_op.get("skin_source") in ("explicit_skin_c", "ambient_c"):
            eff_skin = float(unified_op["skin_c"])
            formula = (
                "T_skin = T_input"
                if unified_op["skin_source"] == "explicit_skin_c"
                else "T_skin = T_a"
            )
            return dict(
                skin_temperature_c=eff_skin,
                recovery_c=recovery,
                skin_source=unified_op["skin_source"],
                recovery_factor_effective=unified_op["recovery_factor_effective"],
                r_equiv=unified_op["r_equiv"],
                recovery_formula=formula,
            )
        diag: Row = dict(skin_temperature_c=recovery, recovery_c=recovery)
        if unified_op is not None:
            diag.update(
                recovery_factor_effective=unified_op["recovery_factor_effective"],
                r_equiv=unified_op["r_equiv"],
                recovery_formula="T_skin = (T_a + 273.15) * (1 + f * Ma^2) - 273.15",
            )
        return diag
    x = surface.get("characteristic_length_x_m", surface.get("x_m", 1.))
    wind = scenario.get("ground_wind_speed_m_s") or 0.
    sky = scenario.get("sky_effective_temp_k")
    ground = scenario.get("ground_temp_k")
    if ground is not None:
        sky = ((ground**4 + (sky if sky is not None else 228.)**4) / 2.)**.25
    emissivity = surface.get("emissivity_ir", .8)
    absorbed = surface.get("solar_absorptivity", .2) * surface.get("projected_area_ratio", 1.) * irradiance
    coupled = method == "coupled_balance_3_67"
    mode = scenario.get("mode", "flight" if mach else "ground")
    solution = physics.solve_skin_balance(ambient, cabin, recovery, mach, altitude, x, u,
        outer_emissivity=emissivity, solar_absorptivity=1., solar_w_m2=absorbed, sky_effective_temp_k=sky,
        mode=mode, wind_speed_m_s=wind, include_wall_term=coupled)
    if not solution.converged:
        raise InputError(f"{scenario['id']} 蒙皮平衡未收敛，残差 {solution.residual_w_m2} W/m²")
    result = solution.to_dict()
    regime = methods["exterior_h"]
    temperature = solution.skin_temperature_c
    if regime == "none":
        regime = "turbulent_plate_3_76p"
    # The kernel's internal film is turbulent. Rebalance with the requested laminar film.
    if regime.startswith("laminar") and (mach or wind > .05):
        low, high = min(ambient, cabin, recovery, -100.), max(recovery, cabin) + 200.
        sky_k = sky if sky is not None else (0. if mode == "flight" and altitude > 0 else 228.)
        for step in range(80):
            temperature = (low + high) / 2.
            ext = physics.solve_exterior_h(ambient, temperature, recovery, mach, altitude, x,
                                           regime=regime, wind_speed_m_s=wind)
            conv = ext.h_o_w_m2_k * (recovery - temperature)
            rad = emissivity * physics.SIGMA_W_M2_K4 * (sky_k**4 - (temperature + 273.15)**4)
            wall = u * (temperature - cabin) if coupled else 0.
            residual = conv + rad + absorbed - wall
            if abs(residual) < 1e-4 and high - low < 1e-6:
                break
            if residual > 0:
                low = temperature
            else:
                high = temperature
        else:
            raise InputError(f"{scenario['id']} 层流蒙皮热平衡未收敛")
        result.update(skin_temperature_c=temperature, convection_w_m2=conv, radiation_w_m2=rad,
                      wall_w_m2=wall, heat_flux_w_m2=conv + rad, residual_w_m2=residual, iterations=step + 1)
    exterior = physics.solve_exterior_h(ambient, temperature, recovery, mach, altitude, x,
                                        regime=regime, wind_speed_m_s=wind)
    diag = dict(**result, exterior_h=exterior.to_dict(), recovery_c=recovery, absorbed_solar_w_m2=absorbed)
    if unified_op is not None:
        diag.update(
            recovery_factor_effective=unified_op["recovery_factor_effective"],
            r_equiv=unified_op["r_equiv"],
            recovery_formula="T_skin = (T_a + 273.15) * (1 + f * Ma^2) - 273.15",
        )
    return diag


def cavity_transfer(d: float, hot: float, cold: float, epsilon: float, fixed_h: float = 0.,
                    *, layer: Mapping[str, Any] | None = None) -> tuple[float, float, float, float]:
    """Adapt the textbook cavity kernel to either historical gap callback signature."""
    spec = layer or {}
    result = physics.solve_still_air_gap(d, hot, cold, emissivity_eff=epsilon,
        cavity_height_m=spec.get("cavity_height_m", .5), orientation=spec.get("orientation", "vertical"),
        tilt_deg=spec.get("tilt_deg", 90.))
    return result.h_conv_w_m2_k, result.grashof, result.nusselt, result.h_rad_w_m2_k


def ventilated_path(vent: Mapping[str, Any], scenario: Row, outer: float, cabin: float, d: float) -> Row:
    """Resolve the signed cavity flux using the installed duct and the current operating point."""
    return physics.solve_ventilated_gap(vent.get("thickness_m", d), outer, cabin,
        scenario.get("vent_gap_flow_kg_s", vent.get("mass_flow_kg_s", 0.)),
        inlet_temperature_c=scenario.get("vent_gap_inlet_temp_c", vent.get("inlet_temperature_c")),
        direction=vent.get("flow_direction", vent.get("direction", "exhaust")),
        cavity_height_m=vent.get("cavity_height_m", .5), channel_width_m=vent.get("channel_width_m"),
        flow_length_m=vent.get("flow_length_m", 1.), emissivity_eff=vent.get("emissivity_eff", .84)).to_dict()


def internal_load(item: Row, scenario: Row, switches: Row, temperature: float) -> Row:
    """Route sensible personnel and net equipment heat while retaining moisture and exhaust details."""
    unit = item.get("sensible_w_per_person")
    if unit is None:
        unit = item.get("per_person_w")
    if unit == 0. and "activity_level" in item and item.get("sensible_w_per_person") is None:
        unit = None
    slope = 0. if item.get("temperature_slope_w_k") is None else float(item["temperature_slope_w_k"])
    if unit is not None:
        unit = float(unit) + slope * (24. - temperature)
    raw_count = item.get("people_count")
    count = (0. if raw_count is None else float(raw_count)) if switches["personnel"] else 0.
    people = physics.solve_personnel_ch3(count, sensible_w_per_person=unit,
        latent_w_per_person=item.get("latent_w_per_person"), moisture_g_h_per_person=item.get("moisture_g_h_per_person"),
        activity_level=item.get("activity_level") or "resting", occupancy_fraction=scenario.get("occupancy_fraction", 1.))
    cold_factor = 1. if item.get("cold_factor") is None else float(item["cold_factor"])
    sensible = people.sensible_w * (cold_factor if scenario.get("cold") else 1.)
    power = item.get("rated_power_w")
    if power is None:
        power = item.get("equipment_w")
    if power is None:
        power = 0.
    eff = 0. if item.get("efficiency") is None else float(item["efficiency"])
    duty = 1. if item.get("duty_cycle") is None else float(item["duty_cycle"])
    equipment = physics.solve_equipment_ch3(power,
        efficiency=eff, duty_cycle=duty,
        cooling_routing=item.get("cooling_routing") or "to_cabin",
        avionics_fraction=scenario.get("avionics_load_fraction", 1.) if switches["equipment"] else 0.)
    return {**people.to_dict(), **equipment.to_dict(), "people_w": sensible, "sensible_w": sensible,
            "equipment_w": equipment.to_cabin_w, "heat_w": sensible + equipment.to_cabin_w}


def auxiliary_loads(inputs: Row, scenario: Row, temperatures: dict[str, float], outer: float,
                    switches: Row, physical: Row) -> None:
    """Populate independent per-entity channels, preserving each kernel's signed inward load."""
    segments = physical.get("segments", {})
    for channel, collection in (("internal_radiation", "internal_radiations"), ("anti_icing", "deicing_systems"),
                                ("leakage", "leakage_paths")):
        if not switches[channel]:
            continue
        rows = physical[CH3_CHANNELS[channel][0]] = {}
        for index, spec in enumerate(inputs.get(collection, ())):
            uid = spec.get("id", f"{channel}:{index}")
            zone = spec.get("zone_id") or next(iter(temperatures))
            if zone not in temperatures or uid in rows:
                raise InputError(f"{collection}[{index}] 温区无效或标识重复 {zone!r} {uid!r}")
            cabin = temperatures[zone]
            if channel == "internal_radiation":
                source = segments.get(spec.get("source_segment_id"), {})
                target = segments.get(spec.get("target_segment_id"), {})
                hot = spec.get("t_source_c", spec.get("source_temp_c", spec.get("source_temperature_c",
                               source.get("inner_wall_temp_c", outer))))
                cold = spec.get("t_target_c", spec.get("target_temp_c", spec.get("target_temperature_c",
                                target.get("inner_wall_temp_c", cabin))))
                result = physics.solve_internal_radiation(hot, cold, spec.get("area_m2", 0.),
                    emissivity_eff=spec.get("emissivity_eff", .5), view_factor=spec.get("view_factor", 1.))
                detail = dict(**result.to_dict(), t_source_c=hot, t_target_c=cold, area_m2=spec.get("area_m2", 0.))
            elif channel == "anti_icing":
                kind = spec.get("type", spec.get("kind", "hot_air_jet"))
                if kind not in ("electric_film", "electric_wire", "hot_air_jet"):
                    raise InputError(f"{collection}[{index}].type 无效 {kind!r}")
                active = scenario.get("deicing_active", True)
                jet = kind == "hot_air_jet"
                power = scenario.get("electric_heat_power_w", spec.get("electric_heat_power_w", spec.get("power_w", 0.)))
                flow = scenario.get("jet_mass_flow_kg_s", spec.get("jet_mass_flow_kg_s", 0.))
                result = physics.solve_anti_icing(
                    surface_area_m2=spec.get("heat_area_m2", spec.get("surface_area_m2", spec.get("area_m2", 0.))),
                    jet_mass_flow_kg_s=flow if active and jet else 0.,
                    jet_inlet_temp_c=scenario.get("jet_inlet_temp_c", spec.get("jet_inlet_temp_c", 80.)),
                    surface_temp_c=spec.get("surface_temp_c", outer), cabin_temp_c=cabin,
                    slot_width_m=spec.get("slot_width_b_m", spec.get("slot_width_m", .01)),
                    jet_length_m=spec.get("jet_length_x_m", spec.get("jet_length_m", 1.)),
                    electric_heat_power_w=power if active and not jet else 0., inward_fraction=spec.get("inward_fraction", .5))
                detail = dict(**result.to_dict(), type=kind, heat_w=result.inward_heat_w,
                              inward_fraction=spec.get("inward_fraction", .5))
            else:
                boundary = scenario.get("leak_boundary_temp_c", spec.get("boundary_c", scenario.get("ambient_c", outer)))
                result = physics.solve_air_leakage(
                    scenario.get("leak_mass_flow_kg_s", spec.get("mass_flow_kg_s", 0.)), cabin, boundary,
                    direction=spec.get("direction", "outflow"), cp=spec.get("cp", 1005.),
                    cabin_volume_m3=spec.get("cabin_volume_m3", inputs.get("cabin_volume_m3")))
                detail = dict(**result.to_dict(), cabin_c=cabin, boundary_c=boundary, cp=spec.get("cp", 1005.),
                              direction_sign=1. if result.direction == "outflow" else -1.)
            rows[uid] = dict(id=uid, zone_id=zone, **detail)


def _additional_sources(model: ParametricCabinModel, scenario: Row, temperatures: dict[str, float],
                        physical: Row, switches: Row) -> Iterable[tuple[str, Row]]:
    """Collect independent edge and hardware contributions exactly once per receiving zone."""
    radiation = list(model.internal_radiations)
    for segment in model.segments:
        radiation.extend({"zone_id": segment.zone_id, **row} for row in segment.internal_radiations)
    hardware = dict(internal_radiations=radiation, deicing_systems=model.deicing_systems,
                    leakage_paths=model.leakage_paths, cabin_volume_m3=model.metadata.get("cabin_volume_m3"))
    if isinstance(model, CompiledAircraft):
        hardware["cabin_volume_m3"] = model.aircraft.get("cabin_volume_m3")
    auxiliary_loads(hardware, scenario, temperatures, physical["outer_temperature_c"], switches, physical)
    for uid, partition in physical["partitions_by_id"].items():
        for zone, heat in partition.get("edge_contributions", {}).items():
            key = f"{uid}:{zone}"
            physical.setdefault("bulkhead_edge_by_id", {})[key] = dict(id=key, zone_id=zone, heat_w=heat,
                eta_b=partition["edge_fin"]["eta_b"], skin_c=partition["ambient_temperature_c"],
                cabin_c=temperatures[zone])
    for key, (table, _, _) in CH3_CHANNELS.items():
        for row in physical.get(table, {}).values():
            yield key, row


def transient_series(options: Row, scenario: Row, outer: float, cabin: float, h: float, area: float,
                     total: float, wall_w: float, defaults: Row, materials: Iterable[Row] = ()) -> Row:
    """Map a representative wall and cabin energy balance to a chart-ready SI time history."""
    solver = options["methods"]["transient_solver"]
    config = options["transient_config"]
    duration, dt = config["duration_s"], config["dt_s"]
    excitation = scenario.get("transient_excitation")
    excitation = excitation if isinstance(excitation, Mapping) else {}
    initial = scenario.get("ambient_c", outer) if config["initial_temp_mode"] == "ambient" else cabin
    if config["initial_temp_mode"] == "steady_start":
        initial = excitation.get("initial_cabin_temperature_c", cabin)
    capacity = excitation.get("cabin_heat_capacity_j_k", defaults.get("cabin_heat_capacity_j_k",
                              max(area, 1.) * 10000.))
    if not finite(capacity) or capacity <= 0.:
        raise InputError("cabin_heat_capacity_j_k 必须是有限正数")
    area = area if options["switches"]["wall"] else 0.
    cooling = scenario.get("cooling_capacity_w", 0.)
    # A steady start superposes the incremental solution on the existing wall heat flux.
    # The cabin and ambient modes start with all wall nodes at the chosen air temperature.
    steady = config["initial_temp_mode"] == "steady_start" and area > 0.
    initial_wall_w = wall_w if steady else 0.
    inner_start = initial + initial_wall_w / (h * area) if area else initial
    outer_start = outer if steady else initial
    internal = total - wall_w + initial_wall_w - cooling
    material = next((m for m in materials if m.get("id") == "insulation" or m.get("kind") == "insulation"), {})
    layer = dict(thickness_m=defaults.get("insulation_thickness_m", .0508),
                 conductivity_w_m_k=defaults.get("insulation_conductivity_w_m_k", material.get("conductivity_w_m_k", .038)),
                 density_kg_m3=material.get("density_kg_m3") or 30., specific_heat_j_kg_k=material.get("specific_heat_j_kg_k") or 840.)
    profile = []
    raw_profile = scenario.get("profile_points") or excitation.get("profile_points") or []
    if not isinstance(raw_profile, (list, tuple)) or not all(isinstance(point, Mapping) for point in raw_profile):
        raise InputError("profile_points 必须是工况点数组")
    for point in raw_profile:
        time = point.get("time_s")
        if not finite(time) or time < 0 or (profile and time <= profile[-1]["time_s"]):
            raise InputError("profile_points.time_s 必须非负且严格递增")
        temp = point.get("outer_temp_c", point.get("skin_c", point.get("ambient_temp_c", point.get("ambient_c", outer))))
        power = point.get("internal_heat_w", total - wall_w) + initial_wall_w - point.get("cooling_capacity_w", cooling)
        if not finite(temp) or not finite(power):
            raise InputError("profile_points 温度与热流须为有限数值")
        profile.append(dict(time_s=time, ambient_temp_c=temp, internal_heat_w=power))
    if not profile:
        profile.append(dict(time_s=0., ambient_temp_c=outer, internal_heat_w=internal))
    if profile[0]["time_s"] > 0:
        profile.insert(0, dict(profile[0], time_s=0.))
    if profile[-1]["time_s"] < duration:
        profile.append(dict(profile[-1], time_s=duration))

    def interpolate(time: float, key: str) -> float:
        """Interpolate boundary values on the solver's exact grid, including a short final step."""
        for left, right in zip(profile, profile[1:]):
            if time <= right["time_s"]:
                fraction = (time - left["time_s"]) / (right["time_s"] - left["time_s"])
                return left[key] + fraction * (right[key] - left[key])
        return profile[-1][key]

    if profile[-1]["time_s"] > duration:
        end = dict(time_s=duration, ambient_temp_c=interpolate(duration, "ambient_temp_c"),
                   internal_heat_w=interpolate(duration, "internal_heat_w"))
        profile = [point for point in profile if point["time_s"] < duration] + [end]
    points = []
    if not area:
        # Without a wall, only the time integral of the net cabin heat remains.
        times = [i * dt for i in range(int(duration // dt) + 1)]
        if times[-1] < duration:
            times.append(duration)
        air = [initial]
        for start, end in zip(times, times[1:]):
            power = (interpolate(start, "internal_heat_w") + interpolate(end, "internal_heat_w")) / 2.
            air.append(air[-1] + (end - start) * power / capacity)
        inner = air
    elif solver == "implicit_fdm_profile":
        # Use temperature increments so a uniform initial state gives exactly zero driving force.
        relative = [dict(row, ambient_temp_c=row["ambient_temp_c"] - outer_start) for row in profile]
        result = transient.solve_transient_implicit_fdm(excitation.get("layers", [layer]), relative, capacity,
            spatial_nodes=config["spatial_nodes"], dt_s=dt, initial_cabin_temperature_c=0.,
            inside_h_w_m2_k=h, area_m2=area)
        times = result.time_s
        inner = [inner_start + wall[-1] for wall in result.wall_temperature_c]
        air = [initial + value for value in result.cabin_temperature_c]
    else:
        delta = excitation.get("delta_temperature_k", outer - outer_start)
        if solver == "insulated_series_bi_gt_01":
            result = transient.solve_transient_insulated_series(delta, duration, dt_s=dt, **layer,
                h_w_m2_k=h, cooling_capacity_w=cooling, equipment_heat_capacity_j_k=defaults.get("equipment_heat_capacity_j_k", 0.))
        else:
            tau = defaults.get("skin_thickness_m", .0015) * 2700. * 900. / h
            result = transient.solve_transient_lumped(delta, duration, excitation.get("time_constant_s", tau), dt_s=dt)
        times = result.time_s
        inner = [inner_start + value for value in result.temperature_rise_series_k]
        air = [initial]
        for index in range(1, len(times)):
            step = times[index] - times[index-1]
            power = interpolate(times[index], "internal_heat_w") - initial_wall_w
            air.append((capacity * air[-1] + step * (power + h * area * inner[index])) / (capacity + step * h * area))
    for i, time in enumerate(times):
        heat = (capacity * (air[i] - air[i-1]) / (time - times[i-1]) if i else
                interpolate(time, "internal_heat_w"))
        if not all(isfinite(v) for v in (heat, inner[i], air[i])):
            raise InputError(f"{scenario['id']} 瞬态解在 {time:g} s 超出有限范围")
        points.append(dict(time_s=time, outer_temp_c=interpolate(time, "ambient_temp_c"),
                           inner_wall_temp_c=inner[i], cabin_temp_c=air[i], total_heat_w=heat))
    return dict(solver=solver, points=points, summary=dict(peak_heat_w=max(p["total_heat_w"] for p in points),
                final_cabin_c=air[-1], max_skin_c=max(p["outer_temp_c"] for p in points), delta_t_cabin_k=air[-1]-air[0]))


def _history(options: Row, model: ParametricCabinModel, scenario: Row, physical: Row,
             temperatures: dict[str, float], h: float, total: float) -> Row:
    """Add a history only for a transient request, using area-weighted cabin conditions."""
    if not options["switches"]["transient"]:
        return {}
    segments = physical["segments"].values()
    area = fsum(row["area_m2"] for row in segments)
    cabin = (fsum(row["area_m2"] * temperatures[row["zone_id"]] for row in segments) / area
             if area else next(iter(temperatures.values())))
    wall = fsum(row["heat_w"] for row in segments)
    defaults = model.aircraft["thermal_defaults"] if isinstance(model, CompiledAircraft) else model.metadata
    return {"transient_series": transient_series(options, scenario, physical["outer_temperature_c"], cabin, h,
            area, total, wall, defaults, (asdict(material) for material in model.materials))}


def _sankey(model: ParametricCabinModel, physical: Row, totals: dict[str, float], excluded: list[Row]) -> Row:
    """Group signed external loads by zone and represent each internal transfer once."""
    targets = [{"id": z.id, "key": z.id, "label": z.name or z.id, "total_w": totals[z.id]} for z in model.zones]
    zones = [{**target, "order": i} for i, target in enumerate(targets)]
    channels = [
        ("net_skin", "wall", "wall_w", "外壁净蒙皮"),
        ("rib", "wall", "wall_w", "框桁肋片"),
        ("floor", "floor_bulkhead", "floor_bulkhead_w", "气密地板"),
        ("bulkhead_ext", "floor_bulkhead", "floor_bulkhead_w", "外端隔板"),
        ("glazing", "glazing_solar", "glazing_solar_w", "透明面导热"),
        ("solar", "glazing_solar", "glazing_solar_w", "太阳辐射透射"),
    ]
    if physical["internal_loads_by_id"]:
        channels.append(("internal", "balance", "total_w", "内部热源"))
    for key, (table, label, _) in CH3_CHANNELS.items():
        if physical.get(table):
            node = "floor_bulkhead" if key == "bulkhead_edge" else "internal"
            channels.append((key, node, node + "_w", label))
    values = {key: dict.fromkeys(totals, 0.0) for key, *_ in channels}
    for key, (table, _, _) in CH3_CHANNELS.items():
        for row in physical.get(table, {}).values():
            values[key][row["zone_id"]] += row["heat_w"]
    for row in physical["segments"].values():
        values["net_skin"][row["zone_id"]] += row["skin_heat_w"]
        values["rib"][row["zone_id"]] += row["rib_heat_w"]
    for row in physical["windows_by_id"].values():
        values["glazing"][row["zone_id"]] += row["conduction_w"]
        values["solar"][row["zone_id"]] += row["solar_w"]
    for row in physical["internal_loads_by_id"].values():
        values["internal"][row["zone_id"]] += row["heat_w"]
    transfers = []
    for floor in model.floors:
        row = physical["floors_by_id"][floor.id]
        if row["status"] == "solved":
            zone = physical["segments"][floor.segment_id]["zone_id"]
            if row.get("adjacent_zone_id"):
                source, target = row["adjacent_zone_id"], zone
                if row["heat_w"] < 0:
                    source, target = target, source
                transfers.append(dict(id=floor.id, kind="interzone", label=floor.name, from_zone=source,
                                      to_zone=target, heat_w=abs(row["heat_w"]), conservation_group=floor.id))
            else:
                values["floor"][zone] += row["heat_w"]

    for bulkhead in model.bulkheads:
        if bulkhead.id not in physical["partitions_by_id"]:
            continue
        row = physical["partitions_by_id"][bulkhead.id]
        if row["kind"] != "interzone":
            for zone, credit in row["contributions"].items():
                values["bulkhead_ext"][zone] += credit
            continue
        source, target = row["left_zone_id"], row["right_zone_id"]
        if row["heat_w"] < 0:
            source, target = target, source
        transfers.append({"id": bulkhead.id, "kind": "interzone", "label": bulkhead.name or "舱间隔板",
                          "from_zone": source, "to_zone": target, "heat_w": abs(row["heat_w"]),
                          "conservation_group": bulkhead.id})
    sources = [{"id": key, "node_id": node, "port": port, "label": label, "category": key,
                "by_zone": values[key], "total_w": fsum(values[key].values()), "status": "passed"}
               for key, node, port, label in channels]
    reasons = {"floor_gate_closed": "地板开关关闭", "zero_floor_area": "地板面积为零"}
    floor_names = {f"floor:{floor.id}": floor.name or "气密地板" for floor in model.floors}
    reasons.update(wall_switch_off="外壁开关关闭", floor_switch_off="地板开关关闭",
                   partitions_switch_off="隔板开关关闭")
    skipped = [{"id": item["id"], "label": floor_names.get(item["id"], item.get("label", item["id"])), "reason_code": item["reason"],
                "reason": reasons[item["reason"]], "total_w": 0.0} for item in excluded]
    incoming = fsum(source["total_w"] for source in sources)
    outgoing = fsum(zone["total_w"] for zone in zones)
    residual = incoming - outgoing
    credits = {zone: fsum(source["by_zone"][zone] for source in sources) for zone in totals}
    for transfer in transfers:
        credits[transfer["from_zone"]] -= transfer["heat_w"]
        credits[transfer["to_zone"]] += transfer["heat_w"]
    zone_residuals = {zone: credits[zone] - total for zone, total in totals.items()}
    passed = abs(residual) <= 1e-4 and all(abs(value) <= 1e-4 for value in zone_residuals.values())
    return {"schema_version": 1, "zones": zones, "targets": targets, "sources": sources,
            "transfers": transfers, "excluded": skipped,
            "balance": {"input_w": incoming, "output_w": outgoing, "residual_w": residual,
                        "tolerance_w": 1e-4, "passed": passed, "zone_residuals_w": zone_residuals}}


def _aircraft_temperatures(model: CompiledAircraft, scenario: Row) -> dict[str, float]:
    """Apply explicit zone (zone_temperatures / cabin_temp_overrides_c), uniform case and design temperatures."""
    overrides = _merged_zone_overrides(scenario)
    valid_ids = {z.id for z in model.zones}
    valid_groups = {getattr(z, "group", None) for z in model.zones if getattr(z, "group", None)}
    unknown = overrides.keys() - valid_ids - valid_groups
    if unknown:
        raise InputError("zone_temperatures 必须按已有温区填写")
    result = {}
    for z in model.zones:
        group = getattr(z, "group", None)
        values = (
            overrides.get(z.id),
            overrides.get(group) if group else None,
            scenario.get(z.id + "_temperature_c"),
            scenario.get("cabin_c"),
            scenario.get("cabin_temperature_c"),
            z.cabin_temperature_c,
        )
        value = next((v for v in values if v is not None), None)
        if not finite(value) or value < -273.15:
            raise InputError(f"温区 {z.id} 缺少有效舱温")
        result[z.id] = value
    return result


@dataclass(frozen=True)
class _WallPath:
    """Keep immutable-by-convention layer inputs separate from each solve's evolving state."""

    section: Row
    closed: Row
    resistances: dict[str, float]
    gaps: dict[str, tuple[float, float]]


@dataclass(frozen=True)
class _WallBand:
    """Hold the closed paths and developed fin areas in their original summation order."""

    uid: str
    share: float
    skin: _WallPath
    ribs: dict[float, _WallPath]
    fins: tuple[tuple[str, float, float, float, float], ...]


def _prepare_path(seg: Row, band: Row, region: str, closed: Row) -> _WallPath:
    """Resolve band clearance, fixed resistances and emissivities once per aircraft."""
    section = seg["wall"][region]
    if "clearance_m" in band or "clearance_offset_m" in band:
        clearance = band.get("clearance_m", section["clearance_m"] + band.get("clearance_offset_m", 0.))
        section = {**section, "clearance_m": clearance}
        closed = _section(section, region, closed["fin_height_m"], Checks(), rib=region == "rib")
        if closed["conflict"]:
            raise InputError(f"{seg['id']} 分带净空不足")
    resistances = {}
    gaps = {}
    for key in ("skin", "outer_gap", "insulation", "inner_gap", "liner"):
        layer = section.get(key)
        if not layer or not layer.get("enabled", True):
            continue
        if not key.endswith("_gap"):
            d = closed["effective_insulation_m"] if key == "insulation" else layer["thickness_m"]
            resistances[key] = d / layer["conductivity_w_m_k"]
        elif layer["thickness_mode"] == "equivalent_r":
            resistances[key] = layer["equivalent_r_m2_k_w"]
        elif closed[key + "_m"] > 0:
            epsilon = 1. / (1. / layer["emissivity_hot"] + 1. / layer["emissivity_cold"] - 1.)
            gaps[key] = (closed[key + "_m"], epsilon)
            resistances[key] = 0.
    return _WallPath(section, closed, resistances, gaps)


def _prepare_bands(seg: Row, geo: Row, frames: dict[str, Row], materials: dict[str, float]) -> list[_WallBand]:
    """Group fins by height within each band while retaining individual member properties."""
    bands = seg["wall"]["bands"] or [{"fraction": 1.}]
    scale = fsum(b["fraction"] for b in bands)
    strings = {row["id"]: row for row in seg["stringers"]}
    prepared = []
    for band in bands:
        share = band["fraction"] / scale
        skin = _prepare_path(seg, band, "net_skin", geo["wall_net_skin"])
        ribs = {}
        fins = []
        for fin in geo["wall_rib_frames"] + geo["wall_rib_stringers"]:
            if "frame_id" in fin:
                member = frames[fin["frame_id"]]
                k = materials[member["material_id"]]
            else:
                member = strings[fin["stringer_id"]]
                k = member["conductivity_w_m_k"]
            height = fin["fin_height_m"]
            if height not in ribs:
                ribs[height] = _prepare_path(seg, band, "rib", fin)
            fins.append((member["id"], height, member["thickness_m"], k, 2. * height * fin["length_m"] * share))
        prepared.append(_WallBand(band.get("id", "whole"), share, skin, ribs, tuple(fins)))
    return prepared


def _wall_path(path: _WallPath, outer: float, cabin: float, h: float, method: str) -> Row:
    """Iterate both gap surface temperatures synchronously from a fresh zero-gap state."""
    section, gaps = path.section, path.gaps
    resistances = path.resistances.copy()
    resistances["film"] = 1. / h
    iterations = []
    for step in range(1, 101):
        total = fsum(resistances.values())
        flux = (outer - cabin) / total
        hot = outer
        updates = {}
        converged = True
        for key, r in resistances.items():
            cold = hot - flux * r
            if key in gaps:
                d, epsilon = gaps[key]
                if method == "handoff_legacy":
                    conv, _, _ = air_h(d, hot - cold)
                    rad = radiative_h(hot, cold, epsilon)
                else:
                    conv, _, _, rad = cavity_transfer(d, hot, cold, epsilon, layer=section[key])
                updates[key] = 1. / (conv + rad)
                delta = updates[key] - r
                converged = converged and abs(delta) < 1e-8
                iterations.append(dict(iteration=step, gap_id=key, thickness_m=d, emissivity_hot=section[key]["emissivity_hot"],
                    emissivity_cold=section[key]["emissivity_cold"], effective_emissivity=epsilon,
                    hot_temperature_c=hot, cold_temperature_c=cold, h_conv_w_m2_k=conv, h_rad_w_m2_k=rad,
                    r_gap_m2_k_w=updates[key], delta_r_m2_k_w=delta))
            hot = cold
        if converged:
            return dict(heat_flux_w_m2=flux, total_resistance_m2_k_w=total, iterations=iterations,
                        gap_resistances_m2_k_w={k: resistances[k] for k in gaps}, converged=True,
                        layer_resistances_m2_k_w=resistances)
        resistances.update(updates)
    raise InputError(f"壁面空气夹层未收敛，外温 {outer:g} ℃，舱温 {cabin:g} ℃")


def _aircraft_wall(seg: Row, geo: Row, bands: list[_WallBand], outer: float, cabin: float,
                   h: float, options: Row, scenario: Row) -> Row:
    """Solve each distinct path once per band and operating point, preserving every trace."""
    frame_rows, string_rows = geo["wall_rib_frames"], geo["wall_rib_stringers"]
    method = options["methods"]["air_gap"]
    vent = seg["wall"].get("ventilation")
    skin_heat, rib_heat = 0., 0.
    traces = []
    for band in bands:
        skin = _wall_path(band.skin, outer, cabin, h, method)
        if vent and options["switches"]["ventilated_gap"]:
            closed = band.skin.closed
            gap = closed.get("inner_gap_m") or closed.get("outer_gap_m") or vent.get("rib_fin_height_m")
            if not gap and not vent.get("thickness_m"):
                raise InputError(f"{seg['id']} 通风夹层需要正厚度")
            flow = ventilated_path(vent, scenario, outer, cabin, gap)
            skin["ventilation"] = flow
            if flow["flow_mass_kg_s"] > 1e-9:
                skin["heat_flux_w_m2"] = flow["heat_flux_w_m2"]
        skin_w = skin["heat_flux_w_m2"] * band.share * geo["area_net_m2"]
        skin_heat += skin_w
        paths = {height: _wall_path(path, outer, cabin, h, method) for height, path in band.ribs.items()}
        fins = []
        for uid, height, thickness, k, developed in band.fins:
            surface = 1. / paths[height]["total_resistance_m2_k_w"]
            parameter, eta = fin_efficiency(surface, thickness, height, k)
            q = surface * developed * eta * (outer - cabin)
            rib_heat += q
            fins.append(dict(id=uid, fin_height_m=height, area_m2=developed, m=parameter, efficiency=eta, heat_w=q))
        traces.append(dict(id=band.uid, fraction=band.share, skin_w=skin_w, fins=fins, gap_solver=skin,
                           rib_paths=[dict(fin_height_m=height, **value) for height, value in paths.items()]))
    heat = skin_heat + rib_heat
    delta = outer - cabin
    area = geo["area_opaque_m2"]
    return dict(segment_id=seg["id"], zone_id=seg["zone_id"], area_m2=area, net_skin_area_m2=geo["area_net_m2"],
                rib_area_m2=geo["area_root_m2"], frame_area_m2=fsum(f["root_m2"] for f in frame_rows),
                stringer_area_m2=fsum(s["root_m2"] for s in string_rows), skin_heat_w=skin_heat, rib_heat_w=rib_heat,
                heat_w=heat, u_w_m2_k=heat / (area * delta) if area * delta else None,
                gap_solver=traces[0]["gap_solver"], bands=traces, status="solved")


@lru_cache(maxsize=64)
def _solar_projection(optics: tuple[tuple[float, float, float, bool, float], ...], mode: str,
                      azimuth: float, elevation: float) -> tuple[float, ...]:
    """Project mirrored pane groups, caching the one-degree scan independently of weather."""
    def project(az: float, el: float) -> tuple[float, ...]:
        """Return each group's illuminated fraction in the selected solar direction."""
        x, y, z = solar_vector(az, el)
        fractions = []
        for nx, ny, nz, mirrored, _ in optics:
            normal = nx * x + nz * z
            left = min(1., max(0., normal + ny * y))
            right = min(1., max(0., normal - ny * y))
            fractions.append((left + right) * .5 if mirrored else left)
        return tuple(fractions)

    if mode == "direct" or not any(o[-1] for o in optics):
        return project(azimuth, elevation)
    if mode == "side_independent":
        top, side = project(0., 90.), project(90., 0.)
        return tuple(side[i] if abs(o[1]) > .995 else top[i] for i, o in enumerate(optics))
    return max((project(az, el) for az in range(360) for el in range(91)),
               key=lambda factors: fsum(w[-1] * v for w, v in zip(optics, factors)))


def _effective_scenario_copy(scenario: Row, op: Row) -> Row:
    """Return a non-mutated scenario copy reflecting the resolved unified operating point."""
    return {
        **scenario,
        "ambient_c": op["ambient_c"],
        "ambient_temperature_c": op["ambient_c"],
        "mach": op["mach"],
        "altitude_m": op["altitude_m"],
        "skin_c": op["skin_c"],
        "solar_irradiance_w_m2": op["solar_irradiance_w_m2"],
    }


def _resolve_case_operating_point(boundary: Row) -> Row:
    """Resolve unified operating point without converting untyped ambient-only legacy dicts into ground soak."""
    raw = boundary
    if (raw.get("mode") is None
            and raw.get("skin_mode") is None
            and raw.get("skin_c") is None
            and raw.get("skin_temperature_c") is None
            and raw.get("ambient_mode") is None
            and raw.get("isa_delta_c") is None
            and raw.get("speed_mode") is None
            and not (raw.get("speed_value") or raw.get("mach"))):
        raw = {**raw, "ambient_is_skin": True}
    return resolve_operating_point(raw)


@dataclass(frozen=True)
class _AircraftLayout:
    """Index the geometry shared by all scenarios of a single compiled run."""

    segments: dict[str, Row]
    windows: dict[str, Row]
    bands: dict[str, list[_WallBand]]


def _aircraft_case(model: CompiledAircraft, layout: _AircraftLayout, scenario: Row, audit: bool, options: Row) -> Row:
    """Solve a checked aircraft with independent structural, solar and internal-load ledgers."""
    inputs, geometry = model.aircraft, model.resolution
    switches, methods = options["switches"], options["methods"]
    temperatures = _aircraft_temperatures(model, scenario)
    defaults = inputs["thermal_defaults"]
    h = (ConvectionEmissivityParams.from_velocity(defaults["cabin_velocity_m_s"])
         if defaults["cabin_convection_mode"] == "velocity" else defaults["cabin_h_w_m2_k"])
    boundary = scenario
    if scenario.get("skin_mode") in ("ambient", "recovery"):
        boundary = {**scenario, "skin_c": None, "ambient_is_skin": scenario["skin_mode"] == "ambient"}
    unified_op: Row | None = None
    eff_scenario: Row = scenario
    if _uses_unified_operating_point(boundary):
        if boundary.get("domain_id", "thermal_cabin") != "thermal_cabin" or boundary.get("target_c") is not None:
            raise InputError("工况与座舱热载荷域不兼容，请使用座舱工况")
        unified_op = _resolve_case_operating_point(boundary)
        raw_has_solar_irrad = scenario.get("solar_irradiance_w_m2") is not None
        raw_has_solar_mode = scenario.get("solar_mode") is not None
        model_meta_solar = model.metadata.get("solar_irradiance_w_m2") if isinstance(model.metadata, Mapping) else None
        if not raw_has_solar_irrad and not raw_has_solar_mode and model_meta_solar is not None:
            irradiance = float(model_meta_solar)
            unified_op = {**unified_op, "solar_irradiance_w_m2": irradiance, "solar_source": "model_metadata"}
        else:
            irradiance = float(unified_op["solar_irradiance_w_m2"])
        eff_scenario = _effective_scenario_copy(scenario, unified_op)
        outer, source = unified_op["skin_c"], unified_op["skin_source"]
        if source == "flight_recovery" and (
                boundary.get("mach") is None or unified_op["recovery_factor_mode"] != "handoff_table"):
            source = f"flight_recovery_{unified_op['recovery_factor_mode']}"
        ambient = unified_op["ambient_c"]
        altitude = unified_op["altitude_m"]
        cold = unified_op["cold"]
    else:
        outer, source = _outer_boundary_temperature_c(boundary)
        ambient = scenario.get("ambient_temperature_c")
        if ambient is None:
            ambient = scenario.get("ambient_c")
        if ambient is None:
            ambient = outer
        altitude = scenario.get("altitude_m") or 0.
        cold = scenario.get("cold", False)
        if source != "explicit_skin_c" and not boundary.get("ambient_is_skin") and scenario.get("mode") in ("ground", "flight"):
            if scenario["mode"] == "ground":
                outer, source = ground_skin(ambient, altitude, cold), "ground_envelope"
            else:
                if not finite(scenario.get("mach")):
                    raise InputError("飞行工况需要马赫数")
                outer, source = flight_skin(ambient, altitude, scenario["mach"], cold), "flight_recovery"
        irradiance = scenario.get("solar_irradiance_w_m2")
        if irradiance is None:
            irradiance = solar_flux(altitude, cold) if "mode" in scenario else 0.
        if not finite(irradiance) or irradiance < 0:
            raise InputError("太阳辐照度必须为非负数")
    scenario = eff_scenario
    cabin = fsum(temperatures.values()) / len(temperatures)
    h = interior_h(scenario, defaults, cabin, h, methods["interior_h"])
    segments = layout.segments
    boundaries, coupled_walls = {}, {}
    if methods["skin_boundary"] != "handoff_table":
        source = methods["skin_boundary"]
        for geo in geometry["segments"]:
            sid = geo["id"]
            segment = segments[sid]
            section = segment["wall"]["net_skin"]
            resistance = 1. / h + fsum(section[key]["thickness_m"] / section[key]["conductivity_w_m_k"]
                for key in ("skin", "insulation", "liner") if section[key].get("enabled", True))
            u = 1. / resistance if switches["wall"] else 0.
            zone_c = temperatures[segment["zone_id"]]
            surface = segment["wall"].get("outer_surface", {})
            # Iterate the actual developed fin and gap paths into the exterior energy balance.
            # A supplied ventilation stream is an independent source, not a passive U-value.
            vent = segment["wall"].get("ventilation") or {}
            ventilated = (vent and switches["ventilated_gap"]
                          and scenario.get("vent_gap_flow_kg_s", vent.get("mass_flow_kg_s", 0.)) > 1e-9)
            for iteration in range(1, 31):
                balance = skin_boundary(scenario, methods, surface, zone_c, irradiance, u,
                                        operating_point=unified_op)
                boundaries[sid] = balance
                if source != "coupled_balance_3_67" or not switches["wall"] or ventilated:
                    break
                wall = _aircraft_wall(segment, geo, layout.bands[sid], balance["skin_temperature_c"], zone_c,
                                      h, options, scenario)
                balance["coupling_iterations"] = iteration
                mismatch = wall["heat_w"] / wall["area_m2"] - balance["wall_w_m2"]
                if abs(mismatch) < 1e-5:
                    coupled_walls[sid] = wall
                    break
                u = wall["u_w_m2_k"]
            else:
                raise InputError(f"{sid} 蒙皮与框桁耦合未收敛，残差 {mismatch:g} W/m²")
        areas = geometry["segments"]
        outer = fsum(boundaries[s["id"]]["skin_temperature_c"] * s["area_opaque_m2"] for s in areas) / fsum(
            s["area_opaque_m2"] for s in areas)
    physical = dict(outer_temperature_c=outer, outer_temperature_source=source, zone_temperatures=temperatures,
                    solar_irradiance_w_m2=irradiance, segments={}, windows_by_id={}, floors_by_id={},
                    partitions_by_id={}, internal_loads_by_id={})
    if unified_op is not None:
        physical["operating_point"] = unified_op
    if boundaries:
        physical["skin_balances_by_id"] = boundaries
    if methods["interior_h"] != "direct":
        physical["inside_h_w_m2_k"] = h
    applied, excluded = [], []
    totals = dict.fromkeys(temperatures, 0.)
    breakdown = {sid: dict(wall_w=0., glazing_w=0., floor_w=0., partition_w=0., solar_w=0., internal_w=0.)
                 for sid in segments}

    def credit(uid: str, kind: str, zone: str, heat: float, sid: str | None = None, frame: str | None = None) -> None:
        """Assign a signed contribution once, splitting shared zone loads by opaque wall area."""
        totals[zone] += heat
        applied.append(dict(id=uid, kind=kind, zone_id=zone, heat_w=heat))
        owners = [s for s in geometry["segments"] if s["zone_id"] == zone and (sid is None or s["id"] == sid)]
        if frame:
            owners = [s for s in owners if frame in (s["start_frame_id"], s["end_frame_id"])] or owners
        area = fsum(s["area_opaque_m2"] for s in owners)
        for owner in owners:
            weight = owner["area_opaque_m2"] / area if area else 1. / len(owners)
            allocation = breakdown[owner["id"]]
            allocation[kind + "_w"] = allocation.get(kind + "_w", 0.) + heat * weight

    for geo in geometry["segments"]:
        sid, zone = geo["id"], geo["zone_id"]
        skin_c = boundaries.get(sid, {}).get("skin_temperature_c", outer)
        if not switches["wall"]:
            physical["segments"][sid] = dict(segment_id=sid, zone_id=zone, area_m2=geo["area_opaque_m2"],
                net_skin_area_m2=geo["area_net_m2"], rib_area_m2=geo["area_root_m2"], bands=[],
                skin_heat_w=0., rib_heat_w=0., heat_w=0., status="skipped")
            excluded.append(dict(id="segment:" + sid, reason="wall_switch_off", heat_w=0.))
            continue
        wall = coupled_walls.get(sid) or _aircraft_wall(
            segments[sid], geo, layout.bands[sid], skin_c, temperatures[zone], h, options, scenario)
        if switches["internal_radiation"]:
            wall["inner_wall_temp_c"] = temperatures[zone] + wall["gap_solver"]["heat_flux_w_m2"] / h
        physical["segments"][sid] = wall
        credit("segment:" + sid, "wall", zone, wall["heat_w"], sid)
    windows = layout.windows
    policy = inputs["solar_policy"]
    if switches["solar_radiation"]:
        optics = tuple((*w.normal, windows[w.id]["symmetric"], w.effective_optical_area_m2 * w.effective_optical_count * w.transmittance)
                       for w in model.windows)
        fractions = _solar_projection(optics, policy["mode"], policy.get("azimuth_deg") or 0., policy.get("elevation_deg") or 0.)
    else:
        fractions = tuple(0.0 for _ in model.windows)
    for w, fraction in zip(model.windows, fractions, strict=True):
        zone = segments[w.segment_id]["zone_id"]
        u = float(windows[w.id].get("u_w_m2_k") or 0.0)
        area = w.count * w.area_m2
        optical = w.effective_optical_count * w.effective_optical_area_m2
        skin_c = boundaries.get(w.segment_id, {}).get("skin_temperature_c", outer)
        conduction = u * area * (skin_c - temperatures[zone]) if switches["glazing_conduction"] else 0.
        solar = irradiance * optical * fraction * w.transmittance if switches["solar_radiation"] else 0.
        optics_result = {}
        if switches["solar_radiation"] and methods["glazing_optics"] == "multilayer_reflection_3_41":
            layers = w.optical_layers or [{"tau": w.transmittance}]
            result = physics.solve_multilayer_glazing(layers, irradiance, optical * fraction,
                secondary_inward_fraction=windows[w.id].get("secondary_inward_fraction", w.inner_secondary_heat_fraction))
            optics_result = result.to_dict()
            solar = result.inward_heat_w
        physical["windows_by_id"][w.id] = dict(window_id=w.id, segment_id=w.segment_id, zone_id=zone,
            count=w.count, area_m2=area, optical_area_m2=optical, projected_area_m2=optical * fraction, u_w_m2_k=u,
            transmittance=w.transmittance, conduction_w=conduction, solar_w=solar, heat_w=conduction + solar, **optics_result)
        credit("window:" + w.id, "glazing", zone, conduction, w.segment_id)
        credit("solar:" + w.id, "solar", zone, solar, w.segment_id)
    for floor in model.floors:
        seg = segments[floor.segment_id]
        zone = seg["zone_id"]
        spec = seg["floor"]
        if not switches["floor"]:
            floor = replace(floor, branch_enabled=False)
        active = model.project_floor_enabled and floor.segment_floor_enabled and switches["floor"]
        adj = spec["adjacent"] if active else {}
        other = adj.get("zone_id") if adj.get("kind") == "zone" else None
        wingbox = scenario.get("wingbox_c")
        lower = temperatures[other] if other else {"fixed": adj.get("fixed_temp_c"),
                "wingbox": wingbox if wingbox is not None else ambient}.get(adj.get("temp_mode"), ambient)
        result = solve_floor(floor, outer, temperatures[zone], inside_h_w_m2_k=h, lower_bay_temperature_c=lower,
                             aircraft_floor=spec)
        if not result.converged:
            raise InputError(f"{floor.id} 地板夹层热平衡未收敛")
        physical["floors_by_id"][floor.id] = {**result.to_dict(), "adjacent_zone_id": other,
                                               "adjacent_temp_c": lower, "zone_id": zone, "segment_id": floor.segment_id}
        if result.status == "skipped":
            reason = result.diagnostics[0] if switches["floor"] else "floor_switch_off"
            excluded.append(dict(id="floor:" + floor.id, reason=reason, heat_w=0.))
            continue
        credit("floor:" + floor.id, "floor", zone, result.heat_w, floor.segment_id)
        if other:
            credit("adjacent:" + floor.id, "floor", other, -result.heat_w)
    partitions = solve_partitions(model.bulkheads if switches["partitions"] else (), model.zones,
        ambient_temperature_c=outer, inside_h_w_m2_k=h, zone_temperatures=temperatures, method=methods["partition"])
    for b in model.bulkheads:
        if not switches["partitions"]:
            excluded.append(dict(id="partition:" + b.id, label=b.name, reason="partitions_switch_off", heat_w=0.))
            continue
        result = partitions[b.id]
        physical["partitions_by_id"][b.id] = result.to_dict()
        for zone, q in result.contributions.items():
            credit(f"partition:{b.id}:{zone}", "partition", zone, q, frame=b.frame_id)
    for i, item in enumerate(inputs["internal_loads"]):
        zone = item["zone_id"]
        uid = f"internal:{i}"
        if options["profile"] == "handoff_compat":
            per_person = 0. if item.get("per_person_w") is None else float(item["per_person_w"])
            slope = 0. if item.get("temperature_slope_w_k") is None else float(item["temperature_slope_w_k"])
            count = 0. if item.get("people_count") is None else float(item["people_count"])
            cold_factor = 1. if item.get("cold_factor") is None else float(item["cold_factor"])
            equip = 0. if item.get("equipment_w") is None else float(item["equipment_w"])
            unit = per_person + slope * (24. - temperatures[zone])
            people = count * unit * (cold_factor if cold else 1.)
            q = people + equip
            load = dict(heat_w=q, people_w=people, equipment_w=equip)
        else:
            load = internal_load(item, scenario, switches, temperatures[zone])
        physical["internal_loads_by_id"][uid] = dict(id=uid, zone_id=zone, **load)
        credit(uid, "internal", zone, load["heat_w"])
    for kind, entry in _additional_sources(model, scenario, temperatures, physical, switches):
        credit(kind + ":" + entry["id"], kind, entry["zone_id"], entry["heat_w"])
    for sid, row in breakdown.items():
        structural = fsum(row[k] for k in ("wall_w", "glazing_w", "floor_w", "partition_w"))
        structural += row.get("bulkhead_edge_w", 0.)
        auxiliary = fsum(row.get(key + "_w", 0.) for key in CH3_CHANNELS if key != "bulkhead_edge")
        delta = boundaries.get(sid, {}).get("skin_temperature_c", outer) - temperatures[segments[sid]["zone_id"]]
        row.update(structural_w=structural, total_w=structural + row["solar_w"] + row["internal_w"] + auxiliary,
                   ua_w_k=structural / delta if delta else None)
    if not all(isfinite(value) for value in totals.values()):
        raise InputError("温区热载荷超出有效数值范围")
    final = dict(total_w=fsum(totals.values()), by_zone=totals, by_segment={k: v["structural_w"] for k, v in breakdown.items()},
                 segment_breakdown=breakdown, partition_conservation_w=fsum(q for p in partitions.values()
                 if p.kind == "interzone" for q in p.contributions.values()))
    return dict(scenario_id=scenario["id"], outer_temp_c=outer, scenario=scenario, physical_outputs=physical,
                applied_contributions=applied, excluded=excluded, final_totals=final, node_traces=[],
                sankey=_sankey(model, physical, totals, excluded), audit=audit,
                **_history(options, model, scenario, physical, temperatures, h, final["total_w"]))


@dataclass(frozen=True)
class ParametricCabinRun:
    """Reusable runner for arbitrary parametric cabin entity graphs."""

    model: ParametricCabinModel
    default_wall_u_w_m2_k: float = 0.8
    default_window_u_w_m2_k: float = 3.0
    default_inside_h_w_m2_k: float = 12.354
    project_floor_enabled: bool | None = None
    physics_options: Mapping[str, Any] | None = None

    def __post_init__(self) -> None:
        """Resolve profile-only options once per run and isolate them from the caller's mutable mapping."""
        raw = self.physics_options
        profile = raw.get("profile", "handoff_compat") if isinstance(raw, Mapping) else "handoff_compat"
        object.__setattr__(self, "physics_options", normalize_physics_options(raw, base_profile=profile))

    def plan(self) -> dict[str, Any]:
        """Return a deterministic execution plan and geometry counts."""
        geometry = self._geometry
        return {
            "model_id": geometry.id,
            "profile": "parametric_cabin_v1",
            "zones": [zone.id for zone in geometry.zones],
            "frames": [{"id": frame.id, "label": frame.label, "order": frame.order, "x_m": frame.x_m} for frame in geometry.frames],
            "segments": [segment.id for segment in geometry.segments],
            "floors": [floor.id for floor in geometry.floors],
            "bulkheads": [bulkhead.id for bulkhead in geometry.bulkheads],
            "counts": {"zones": len(geometry.zones), "frames": len(geometry.frames), "segments": len(geometry.segments),
                       "floors": len(geometry.floors), "bulkheads": len(geometry.bulkheads)},
        }

    @cached_property
    def _geometry(self) -> ParametricCabinModel:
        """Resolve immutable frame stations once, on first use of this run."""
        return resolve_model_geometry(self.model)

    def resolve_geometry(self) -> ParametricCabinModel:
        """Return the resolved model for the current run."""
        return self._geometry

    @cached_property
    def _layout(self) -> _AircraftLayout:
        """Prepare native wall geometry only when the wall branch is active."""
        model = self._geometry
        assert isinstance(model, CompiledAircraft)
        segments = {s["id"]: s for s in model.aircraft["segments"]}
        windows = {w["id"]: w for s in segments.values() for w in s["windows"]}
        bands = {}
        if self.physics_options["switches"]["wall"]:
            frames = {f["id"]: f for f in model.resolution["frames"]}
            materials = {m["id"]: m["conductivity_w_m_k"] for m in model.aircraft["materials"]}
            for geo in model.resolution["segments"]:
                sid = geo["id"]
                bands[sid] = _prepare_bands(segments[sid], geo, frames, materials)
        return _AircraftLayout(segments, windows, bands)

    def execute_case(self, scenario: Any, audit: bool = True) -> dict[str, Any]:
        """Execute one weather case and maintain physical and applied ledgers."""
        model = self.resolve_geometry()
        options = self.physics_options
        switches, methods = options["switches"], options["methods"]
        if isinstance(scenario, Mapping):
            data = scenario
        else:
            values = asdict(scenario) if hasattr(scenario, "__dataclass_fields__") else vars(scenario)
            data = {k: v for k, v in values.items() if v is not None}
        if isinstance(model, CompiledAircraft):
            return _aircraft_case(model, self._layout, data, audit, options)
        unified_op: Row | None = None
        if _uses_unified_operating_point(data):
            if data.get("domain_id", "thermal_cabin") != "thermal_cabin" or data.get("target_c") is not None:
                raise InputError("工况与座舱热载荷域不兼容，请使用座舱工况")
            boundary = (
                {**data, "skin_c": None, "ambient_is_skin": data["skin_mode"] == "ambient"}
                if data.get("skin_mode") in ("ambient", "recovery")
                else data
            )
            unified_op = _resolve_case_operating_point(boundary)
            outer_temp, outer_source = unified_op["skin_c"], unified_op["skin_source"]
            if outer_source == "flight_recovery" and (
                    data.get("mach") is None or unified_op["recovery_factor_mode"] != "handoff_table"):
                outer_source = f"flight_recovery_{unified_op['recovery_factor_mode']}"
            raw_has_solar_irrad = data.get("solar_irradiance_w_m2") is not None
            raw_has_solar_mode = data.get("solar_mode") is not None
            model_meta_solar = model.metadata.get("solar_irradiance_w_m2") if isinstance(model.metadata, Mapping) else None
            if raw_has_solar_irrad or raw_has_solar_mode or model_meta_solar is None:
                solar_irradiance = float(unified_op["solar_irradiance_w_m2"])
            else:
                solar_irradiance = float(model_meta_solar)
                unified_op = {**unified_op, "solar_irradiance_w_m2": solar_irradiance, "solar_source": "model_metadata"}
            data = _effective_scenario_copy(data, unified_op)
        else:
            outer_temp, outer_source = _outer_boundary_temperature_c(scenario)
            solar_irradiance = float(data.get("solar_irradiance_w_m2", model.metadata.get("solar_irradiance_w_m2", 0.)) or 0.)
        cabin_default = float(_value(data, "cabin_temperature_c", _value(data, "cabin_c", 24.0)))
        inside_h = float(model.metadata.get("inside_h_w_m2_k", self.default_inside_h_w_m2_k)) if isinstance(model.metadata, Mapping) else self.default_inside_h_w_m2_k
        window_u_default = float(model.metadata.get("window_u_w_m2_k", self.default_window_u_w_m2_k)) if isinstance(model.metadata, Mapping) else self.default_window_u_w_m2_k
        zone_temperature_map = _merged_zone_overrides(data)
        temperatures: dict[str, float] = {}
        for zone in model.zones:
            z_group = getattr(zone, "group", None)
            override = zone_temperature_map.get(
                zone.id,
                zone_temperature_map.get(z_group) if z_group else None,
            )
            if override is None:
                override = _value(data, f"{zone.id}_temperature_c", None)
            if override is not None:
                temperatures[zone.id] = float(override)
            elif zone.cabin_temperature_c is not None:
                temperatures[zone.id] = float(zone.cabin_temperature_c)
            else:
                temperatures[zone.id] = cabin_default

        inside_h = interior_h(data, model.metadata, cabin_default, inside_h, methods["interior_h"])
        boundaries = {}
        if methods["skin_boundary"] != "handoff_table":
            outer_source = methods["skin_boundary"]
            for segment in model.segments:
                boundaries[segment.id] = skin_boundary(data, methods, segment.outer_surface, temperatures[segment.zone_id],
                    solar_irradiance, self.default_wall_u_w_m2_k if switches["wall"] else 0.,
                    operating_point=unified_op)
            if boundaries:
                outer_temp = fsum(row["skin_temperature_c"] for row in boundaries.values()) / len(boundaries)
        gap_transfer = None if methods["air_gap"] == "handoff_legacy" else cavity_transfer
        stack_lookup: dict[str, LayerStack] = {}
        for item in model.layer_stacks:
            stack_obj = LayerStack.from_mapping(item) if isinstance(item, Mapping) else item
            stack_lookup[stack_obj.id] = stack_obj
        rib_stack_map = model.metadata.get("rib_stacks", {}) if isinstance(model.metadata, Mapping) else {}
        ownership = owned_frame_ids_by_segment(model)
        segment_lookup = {segment.id: segment for segment in model.segments}

        physical_outputs: dict[str, Any] = {
            "outer_temperature_c": outer_temp,
            "outer_temperature_source": outer_source,
            "solar_irradiance_w_m2": solar_irradiance,
            "zone_temperatures": dict(temperatures),
            "segments": {},
            "windows_by_id": {},
            "floors_by_id": {},
            "partitions_by_id": {},
            "internal_loads_by_id": {},
        }
        if unified_op is not None:
            physical_outputs["operating_point"] = unified_op
        if boundaries:
            physical_outputs["skin_balances_by_id"] = boundaries
        if methods["interior_h"] != "direct":
            physical_outputs["inside_h_w_m2_k"] = inside_h
        applied: list[dict[str, Any]] = []
        excluded: list[dict[str, Any]] = []
        node_traces: list[dict[str, Any]] = []
        segment_totals: dict[str, float] = {}
        zone_totals: dict[str, float] = {zone.id: 0.0 for zone in model.zones}

        # 1. Segments: partition opaque area into net-skin band + structural frame/stringer rib band.
        for segment in model.segments:
            zone_temp = temperatures.get(segment.zone_id, cabin_default)
            skin_c = boundaries.get(segment.id, {}).get("skin_temperature_c", outer_temp)
            delta = skin_c - zone_temp
            area = net_area(segment, model, rounding="exact")
            bands = segment_structural_band_areas(segment, model, opaque_area_m2=area, owned_frames=ownership)
            skin_area = bands["net_skin_area_m2"]
            rib_area = bands["rib_area_m2"]
            if not switches["wall"]:
                physical_outputs["segments"][segment.id] = dict(segment_id=segment.id, zone_id=segment.zone_id,
                    area_m2=area, net_skin_area_m2=skin_area, rib_area_m2=rib_area, skin_heat_w=0., rib_heat_w=0.,
                    heat_w=0., status="skipped")
                segment_totals[segment.id] = 0.
                excluded.append(dict(id="segment:" + segment.id, label=segment.name, reason="wall_switch_off", heat_w=0.))
                continue
            solver_trace: dict[str, Any] | None = None
            rib_trace: dict[str, Any] | None = None

            skin_stack = stack_lookup.get(segment.layer_stack_id) if segment.layer_stack_id else None
            if skin_stack is not None:
                fin_h = resolve_stack_fin_height_m(skin_stack.metadata, model, segment)
                solved = solve_gap_stack(skin_stack, skin_c, zone_temp, fin_height_m=fin_h,
                                          surface_h_w_m2_k=inside_h, gap_transfer=gap_transfer)
                if not solved.converged or not isfinite(solved.heat_flux_w_m2):
                    raise ValueError(f"segment {segment.id} layer stack did not converge: {solved.diagnostics}")
                skin_heat = skin_area * solved.heat_flux_w_m2
                solver_trace = solved.to_dict()
            else:
                skin_heat = skin_area * self.default_wall_u_w_m2_k * delta

            rib_heat = 0.0
            if rib_area > 0.0:
                rib_stack_id = rib_stack_map.get(segment.id) if isinstance(rib_stack_map, Mapping) else None
                rib_stack = stack_lookup.get(rib_stack_id) if rib_stack_id else None
                if rib_stack is not None:
                    rib_fin_h = resolve_stack_fin_height_m(rib_stack.metadata, model, segment)
                    rib_solved = solve_gap_stack(rib_stack, skin_c, zone_temp, fin_height_m=rib_fin_h,
                                                  surface_h_w_m2_k=inside_h, gap_transfer=gap_transfer)
                    if not rib_solved.converged or not isfinite(rib_solved.heat_flux_w_m2):
                        raise ValueError(f"segment {segment.id} rib stack did not converge: {rib_solved.diagnostics}")
                    rib_heat = rib_area * rib_solved.heat_flux_w_m2
                    rib_trace = rib_solved.to_dict()
                else:
                    fin_h = resolve_stack_fin_height_m(None, model, segment) or 0.05
                    _, eff = fin_efficiency(inside_h, 0.0015, fin_h, 120.8)
                    rib_u = inside_h * eff
                    rib_heat = rib_area * rib_u * delta

            if segment.ventilation and switches["ventilated_gap"]:
                thickness = next((layer.thickness_m for layer in skin_stack.layers if layer.kind == "air_gap"
                                  and layer.thickness_m > 0), None) if skin_stack else None
                thickness = segment.ventilation.get("thickness_m", thickness or segment.ventilation.get("rib_fin_height_m"))
                if not thickness:
                    raise InputError(f"{segment.id} 通风夹层需要正厚度")
                flow = ventilated_path(segment.ventilation, data, skin_c, zone_temp, thickness)
                solver_trace = {**(solver_trace or {}), "ventilation": flow}
                if flow["flow_mass_kg_s"] > 1e-9 or skin_stack is None:
                    skin_heat = skin_area * flow["heat_flux_w_m2"]
                    solver_trace["heat_flux_w_m2"] = flow["heat_flux_w_m2"]
            heat = skin_heat + rib_heat
            row = {
                "segment_id": segment.id, "zone_id": segment.zone_id, "area_m2": area,
                "net_skin_area_m2": skin_area, "rib_area_m2": rib_area,
                "frame_area_m2": bands["frame_area_m2"], "stringer_area_m2": bands["stringer_area_m2"],
                "skin_heat_w": skin_heat, "rib_heat_w": rib_heat, "heat_w": heat,
                "u_w_m2_k": (heat / area / delta if area and delta else self.default_wall_u_w_m2_k),
                "status": "solved",
            }
            if switches["internal_radiation"] and skin_area:
                row["inner_wall_temp_c"] = zone_temp + skin_heat / (skin_area * inside_h)
            if solver_trace is not None:
                row["gap_solver"] = solver_trace
            if rib_trace is not None:
                row["rib_solver"] = rib_trace
            physical_outputs["segments"][segment.id] = row
            segment_totals[segment.id] = heat
            zone_totals[segment.zone_id] = zone_totals.get(segment.zone_id, 0.0) + heat
            applied.append({"id": f"segment:{segment.id}", "kind": "segment_wall", "zone_id": segment.zone_id, "heat_w": heat})
            node_traces.append({"node_id": f"segment:{segment.id}", "formula": "Q = Q_skin + Q_rib", "inputs": row, "output_w": heat})

        # 2. Windows: explicit glazing conduction and solar transmission paths.
        for window in model.windows:
            segment = segment_lookup.get(window.segment_id)
            zone_id = segment.zone_id if segment else (model.zones[0].id if model.zones else None)
            zone_temp = temperatures.get(zone_id, cabin_default) if zone_id else cabin_default
            conduction_area = max(0.0, float(window.count) * float(window.area_m2))
            skin_c = boundaries.get(window.segment_id, {}).get("skin_temperature_c", outer_temp)
            conduction_w = window_u_default * conduction_area * (skin_c - zone_temp) if switches["glazing_conduction"] else 0.
            optical_area = max(0.0, float(window.effective_optical_count) * float(window.effective_optical_area_m2))
            solar_w = solar_irradiance * optical_area * max(0.0, float(window.transmittance))
            optics_result = {}
            if not switches["solar_radiation"]:
                solar_w = 0.
            elif methods["glazing_optics"] == "multilayer_reflection_3_41":
                optics = physics.solve_multilayer_glazing(window.optical_layers or [{"tau": window.transmittance}],
                    solar_irradiance, optical_area, secondary_inward_fraction=window.metadata.get(
                        "secondary_inward_fraction", window.inner_secondary_heat_fraction))
                solar_w, optics_result = optics.inward_heat_w, optics.to_dict()
            total_win_w = conduction_w + solar_w
            w_row = {
                "window_id": window.id, "segment_id": window.segment_id, "zone_id": zone_id,
                "count": window.count, "area_m2": conduction_area, "optical_area_m2": optical_area,
                "u_w_m2_k": window_u_default, "conduction_w": conduction_w, "solar_w": solar_w, "heat_w": total_win_w,
            }
            physical_outputs["windows_by_id"][window.id] = {**w_row, **optics_result}
            if zone_id:
                zone_totals[zone_id] = zone_totals.get(zone_id, 0.0) + total_win_w
            applied.append({"id": f"window:{window.id}", "kind": "window", "zone_id": zone_id, "heat_w": total_win_w})
            node_traces.append({"node_id": f"window:{window.id}", "formula": "Q = U A ΔT + q_s A_opt τ", "inputs": w_row, "output_w": total_win_w})

        # 3. Floors: enforce project + SegmentEntity.floor_enabled + floor instance + branch gates, with per-zone temperature.
        project_floor_enabled = model.project_floor_enabled if self.project_floor_enabled is None else self.project_floor_enabled
        for floor in model.floors:
            segment = segment_lookup.get(floor.segment_id)
            zone_id = segment.zone_id if segment else None
            zone_temp = temperatures.get(zone_id, cabin_default) if zone_id else cabin_default
            seg_gate = True if segment is None else bool(segment.floor_enabled)
            gated_floor = floor.__class__(**{
                **asdict(floor),
                "project_floor_enabled": switches["floor"] and project_floor_enabled and floor.project_floor_enabled,
                "segment_floor_enabled": seg_gate and floor.segment_floor_enabled,
            })
            result = solve_floor(gated_floor, outer_temp, zone_temp, inside_h_w_m2_k=inside_h)
            physical_outputs["floors_by_id"][floor.id] = result.to_dict()
            if result.status == "skipped":
                reason = result.diagnostics[0] if switches["floor"] else "floor_switch_off"
                excluded.append({"id": f"floor:{floor.id}", "reason": reason, "heat_w": 0.0})
            elif result.status != "solved" or not result.converged:
                raise ValueError(f"floor {floor.id} failed to converge: {result.diagnostics}")
            else:
                if zone_id:
                    zone_totals[zone_id] = zone_totals.get(zone_id, 0.0) + result.heat_w
                applied.append({"id": f"floor:{floor.id}", "kind": "floor", "zone_id": zone_id, "heat_w": result.heat_w})
                node_traces.append({"node_id": f"floor:{floor.id}", "formula": "Q = U A ΔT", "inputs": result.to_dict(), "output_w": result.heat_w})

        # 4. Bulkheads: use authoritative zone_temperatures and outer_temp.
        partition_results = solve_partitions(
            model.bulkheads if switches["partitions"] else (), model.zones,
            ambient_temperature_c=outer_temp, method=methods["partition"],
            inside_h_w_m2_k=inside_h,
            zone_temperatures=temperatures,
        )
        if not switches["partitions"]:
            excluded.extend(dict(id="partition:" + p.id, label=p.name, reason="partitions_switch_off", heat_w=0.)
                            for p in model.bulkheads)
        physical_outputs["partitions_by_id"] = {key: value.to_dict() for key, value in partition_results.items()}
        for partition_id, result in partition_results.items():
            for zone_id, heat in result.contributions.items():
                zone_totals[zone_id] = zone_totals.get(zone_id, 0.0) + heat
                applied.append({"id": f"partition:{partition_id}:{zone_id}", "kind": "bulkhead", "zone_id": zone_id, "heat_w": heat})
            node_traces.append({"node_id": f"partition:{partition_id}", "formula": "Q = U A (T_l - T_r)", "inputs": result.to_dict(), "output_w": result.heat_w})

        # 5. Optional internal & auxiliary loads declared on scenario or model metadata.
        internal_map = _value(scenario, "internal_loads_w", None)
        if internal_map is None and isinstance(model.metadata, Mapping):
            internal_map = model.metadata.get("internal_loads_w")
        if isinstance(internal_map, Mapping):
            default_zone_id = model.zones[0].id if model.zones else None
            for load_id, spec in internal_map.items():
                if isinstance(spec, Mapping):
                    load_w = float(spec.get("heat_w", 0.0))
                    z_id = str(spec.get("zone_id") or default_zone_id or "")
                else:
                    load_w = float(spec)
                    z_id = default_zone_id or ""
                if not isfinite(load_w):
                    raise ValueError(f"non-finite internal load {load_id!r}")
                if z_id not in zone_totals:
                    raise InputError(f"内部热源 {load_id!r} 引用了不存在的温区 {z_id!r}")
                load = {"heat_w": load_w}
                if options["profile"] != "handoff_compat":
                    entry = dict(spec) if isinstance(spec, Mapping) else {}
                    category = entry.get("kind", load_id)
                    if category in ("people", "personnel") and "people_count" not in entry:
                        entry.update(people_count=1, per_person_w=load_w)
                    if category == "equipment":
                        entry.setdefault("equipment_w", load_w)
                    if any(key in entry for key in ("people_count", "equipment_w", "rated_power_w")):
                        load = internal_load(entry, data, switches, temperatures[z_id])
                    load_w = load["heat_w"]
                physical_outputs["internal_loads_by_id"][str(load_id)] = {"id": str(load_id), "zone_id": z_id, **load}
                if z_id:
                    zone_totals[z_id] = zone_totals.get(z_id, 0.0) + load_w
                applied.append({"id": f"internal:{load_id}", "kind": "internal_load", "zone_id": z_id, "heat_w": load_w})
                node_traces.append({"node_id": f"internal:{load_id}", "formula": "Q = Q_internal", "inputs": {"heat_w": load_w}, "output_w": load_w})

        for kind, entry in _additional_sources(model, data, temperatures, physical_outputs, switches):
            zone_totals[entry["zone_id"]] += entry["heat_w"]
            applied.append(dict(id=kind + ":" + entry["id"], kind=kind, zone_id=entry["zone_id"], heat_w=entry["heat_w"]))
        final_total = sum(zone_totals.values())
        if not isfinite(final_total):
            raise ValueError("parametric cabin calculation produced non-finite total heat load")
        interzone_credits = [credit for result in partition_results.values() if result.kind == "interzone"
                             for credit in result.contributions.values()]
        final_totals = {"total_w": final_total, "by_zone": zone_totals, "by_segment": segment_totals,
                        "partition_conservation_w": sum(interzone_credits)}
        sankey = _sankey(model, physical_outputs, zone_totals, excluded)
        return {
            "scenario_id": str(_value(data, "id", _value(data, "scenario_id", "case"))),
            "outer_temp_c": outer_temp,
            "scenario": data if unified_op is not None else (scenario if isinstance(scenario, Mapping) else asdict(scenario) if hasattr(scenario, "__dataclass_fields__") else repr(scenario)),
            "physical_outputs": physical_outputs, "applied_contributions": applied, "excluded": excluded,
            "final_totals": final_totals, "node_traces": node_traces, "sankey": sankey,
            "mathml": {"segment": "Q = Q_skin + Q_rib", "bulkhead": "Q = U A (T_l - T_r)"},
            "audit": audit,
            **_history(options, model, data, physical_outputs, temperatures, inside_h, final_total),
        }

    def run_batch(self, scenarios: Iterable[Any]) -> list[dict[str, Any]]:
        """Execute cases in input order."""
        return [self.execute_case(scenario) for scenario in scenarios]

    def compare_case(self, left: Any, right: Any) -> dict[str, Any]:
        """Compare two cases by total, zone, and segment heat loads."""
        left_result = left if isinstance(left, Mapping) and "final_totals" in left else self.execute_case(left)
        right_result = right if isinstance(right, Mapping) and "final_totals" in right else self.execute_case(right)
        left_totals = left_result["final_totals"]
        right_totals = right_result["final_totals"]
        return {"left_scenario_id": left_result["scenario_id"], "right_scenario_id": right_result["scenario_id"],
                "delta_total_w": right_totals["total_w"] - left_totals["total_w"],
                "delta_by_zone": {zone: right_totals["by_zone"].get(zone, 0.0) - left_totals["by_zone"].get(zone, 0.0)
                                  for zone in set(left_totals["by_zone"]) | set(right_totals["by_zone"])}}

    def summarize(self, cases: Iterable[Mapping[str, Any]]) -> dict[str, Any]:
        """Summarize a sequence of case results."""
        rows = tuple(cases)
        return {"case_count": len(rows), "totals_w": [row["final_totals"]["total_w"] for row in rows],
                "min_total_w": min((row["final_totals"]["total_w"] for row in rows), default=0.0),
                "max_total_w": max((row["final_totals"]["total_w"] for row in rows), default=0.0),
                "case_ids": [row.get("scenario_id", "case") for row in rows]}

    def build_snapshot(self, cases: Iterable[Mapping[str, Any]] | Mapping[str, Any]) -> dict[str, Any]:
        """Build a serializable run snapshot containing plan and result traces."""
        rows = [cases] if isinstance(cases, Mapping) else list(cases)
        return {"profile": "parametric_cabin_v1", "plan": self.plan(), "cases": rows, "summary": self.summarize(rows)}

    @staticmethod
    def export_json(value: Any, path: str | Path | None = None) -> str:
        """Export a value to JSON and optionally write it to a file."""
        text = json.dumps(value, ensure_ascii=False, indent=2, default=str)
        if path is not None:
            Path(path).write_text(text, encoding="utf-8")
        return text

    @staticmethod
    def export_csv(cases: Iterable[Mapping[str, Any]], path: str | Path | None = None) -> str:
        """Export case totals as CSV."""
        output = io.StringIO()
        writer = csv.writer(output)
        writer.writerow(("scenario_id", "total_w"))
        for case in cases:
            writer.writerow((case.get("scenario_id", "case"), case.get("final_totals", {}).get("total_w", 0.0)))
        text = output.getvalue()
        if path is not None:
            Path(path).write_text(text, encoding="utf-8", newline="")
        return text

    @staticmethod
    def export_html(value: Any, path: str | Path | None = None) -> str:
        """Export an embedded JSON audit snapshot as standalone HTML."""
        payload = json.dumps(value, ensure_ascii=False, indent=2, default=str).replace("<", "&lt;")
        text = f"<!doctype html><meta charset='utf-8'><title>Parametric cabin audit</title><pre>{payload}</pre>"
        if path is not None:
            Path(path).write_text(text, encoding="utf-8")
        return text

    @staticmethod
    def export_docx(value: Any, path: str | Path) -> Path:
        """Write a minimal standards-compliant DOCX audit document."""
        target = Path(path)
        document_xml = "<?xml version='1.0' encoding='UTF-8' standalone='yes'?><w:document xmlns:w='http://schemas.openxmlformats.org/wordprocessingml/2006/main'><w:body><w:p><w:r><w:t>Parametric cabin audit</w:t></w:r></w:p></w:body></w:document>"
        content_types = "<?xml version='1.0' encoding='UTF-8' standalone='yes'?><Types xmlns='http://schemas.openxmlformats.org/package/2006/content-types'><Default Extension='rels' ContentType='application/vnd.openxmlformats-package.relationships+xml'/><Default Extension='xml' ContentType='application/xml'/><Override PartName='/word/document.xml' ContentType='application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml'/></Types>"
        rels = "<?xml version='1.0' encoding='UTF-8' standalone='yes'?><Relationships xmlns='http://schemas.openxmlformats.org/package/2006/relationships'><Relationship Id='rId1' Type='http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument' Target='word/document.xml'/></Relationships>"
        with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as archive:
            archive.writestr("[Content_Types].xml", content_types)
            archive.writestr("_rels/.rels", rels)
            archive.writestr("word/document.xml", document_xml)
        return target
