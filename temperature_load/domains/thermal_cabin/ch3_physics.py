"""Stateless SI-unit steady Chapter 3 cabin heat-transfer kernels."""

from __future__ import annotations

from dataclasses import asdict, dataclass
from math import cos, exp, expm1, fsum, isfinite, log, pi, radians, sin, sqrt, tanh
from typing import Any, Iterable, Mapping, Sequence

from ...project_io import InputError

SIGMA_W_M2_K4 = 5.670374419e-8
R_AIR_J_KG_K = 287.05287
G_M_S2 = 9.80665


class _MappingResult:
    """Provide stable dictionary-style access for immutable result records."""

    def to_dict(self) -> dict[str, Any]:
        """Return the result as a JSON-compatible dictionary."""
        return asdict(self)

    def __getitem__(self, key: str) -> Any:
        """Return one named result field."""
        return self.to_dict()[key]

    def get(self, key: str, default: Any = None) -> Any:
        """Return one named result field or a default."""
        return self.to_dict().get(key, default)


@dataclass(frozen=True)
class AirProperties(_MappingResult):
    """Standard dry-air properties at a Celsius temperature and pressure."""

    temperature_c: float
    pressure_pa: float
    rho_kg_m3: float
    mu_pa_s: float
    nu_m2_s: float
    lambda_w_m_k: float
    cp_j_kg_k: float
    prandtl: float
    alpha_m2_s: float

    @property
    def conductivity_w_m_k(self) -> float:
        """Return thermal conductivity under the common long name."""
        return self.lambda_w_m_k

    @property
    def cp(self) -> float:
        """Return specific heat under the short name used by legacy callers."""
        return self.cp_j_kg_k


@dataclass(frozen=True)
class StillAirGapResult(_MappingResult):
    """Natural-convection and radiation conductance across a static cavity."""

    heat_flux_w_m2: float
    h_conv_w_m2_k: float
    h_rad_w_m2_k: float
    h_total_w_m2_k: float
    nusselt: float
    grashof: float
    resistance_m2_k_w: float
    diagnostics: tuple[str, ...] = ()


@dataclass(frozen=True)
class VentilatedGapResult(_MappingResult):
    """Forced ventilation gap result with a signed inward heat flux."""

    heat_flux_w_m2: float
    h_total_w_m2_k: float
    eta_d: float
    outlet_temperature_c: float
    flow_mass_kg_s: float
    diagnostics: tuple[str, ...] = ()


@dataclass(frozen=True)
class GlazingResult(_MappingResult):
    """Effective optical properties and heat channels of a transparent stack."""

    tau_eff: float
    rho_eff: float
    alpha_eff: float
    transmitted_w: float
    reflected_w: float
    absorbed_w: float
    secondary_inward_w: float
    inward_heat_w: float


@dataclass(frozen=True)
class PartitionEdgeFinResult(_MappingResult):
    """Separated direct inter-zone transfer and skin-fed edge-fin sources."""

    direct_heat_w: float
    edge_left_w: float
    edge_right_w: float
    total_left_w: float
    total_right_w: float
    eta_b: float
    m_b: float
    effective_u_w_m2_k: float
    diagnostics: tuple[str, ...] = ()


@dataclass(frozen=True)
class InternalRadiationResult(_MappingResult):
    """Independent long-wave exchange between two cabin surfaces."""

    heat_w: float
    h_r_w_m2_k: float
    replaces_convection: bool
    view_factor: float


@dataclass(frozen=True)
class PersonnelResult(_MappingResult):
    """Sensible and latent personnel heat release."""

    sensible_w: float
    latent_w: float
    moisture_g_h: float
    people_count: float
    activity_level: str


@dataclass(frozen=True)
class EquipmentResult(_MappingResult):
    """Equipment heat split between cabin air and an exhaust path."""

    to_cabin_w: float
    exhausted_w: float
    total_generated_w: float
    items: tuple[dict[str, Any], ...] = ()

    @property
    def total_w(self) -> float:
        """Return the generated equipment power before exhaust routing."""
        return self.total_generated_w


@dataclass(frozen=True)
class AntiIcingResult(_MappingResult):
    """Integrated hot-air jet and electric anti-icing heat channels."""

    inward_heat_w: float
    external_heat_w: float
    jet_heat_w: float
    electric_heat_w: float
    samples: tuple[dict[str, float], ...] = ()


@dataclass(frozen=True)
class LeakageResult(_MappingResult):
    """Cabin-positive leakage load and optional allowable-rate diagnostics."""

    heat_w: float
    direction: str
    mass_flow_kg_s: float
    air_changes_per_hour: float | None = None
    allowable_american_kg_s: float | None = None
    allowable_soviet_kg_s: float | None = None
    diagnostics: tuple[str, ...] = ()


@dataclass(frozen=True)
class ExteriorHResult(_MappingResult):
    """External convection coefficient using Eckert reference temperature."""

    h_o_w_m2_k: float
    t_star_k: float
    film_temperature_k: float
    rho_kg_m3: float
    mu_pa_s: float
    reynolds: float
    nusselt: float
    regime: str
    natural_fallback: bool = False


@dataclass(frozen=True)
class SkinBalanceResult(_MappingResult):
    """Bounded solution of the outer skin heat balance."""

    skin_temperature_c: float
    heat_flux_w_m2: float
    convection_w_m2: float
    radiation_w_m2: float
    wall_w_m2: float
    residual_w_m2: float
    converged: bool
    iterations: int
    diagnostics: tuple[str, ...] = ()


@dataclass(frozen=True)
class InteriorHResult(_MappingResult):
    """Cabin and adjacent-bay convection coefficients with both flow units."""

    h_c_w_m2_k: float
    h_a_w_m2_k: float
    mass_flow_kg_s: float
    mass_flow_kg_h: float
    density_kg_m3: float
    diagnostics: tuple[str, ...] = ()


@dataclass(frozen=True)
class RegressionResult(_MappingResult):
    """Empirical steady-load estimate with an explicit applicability range."""

    heat_w: float
    applicable: bool
    range_note: str
    components_w: dict[str, float]


def _kelvin(temp_c: float) -> float:
    """Convert Celsius to Kelvin and reject absolute-zero violations."""
    if not isfinite(temp_c) or temp_c <= -273.15:
        raise ValueError("temperature must be finite and above absolute zero")
    return temp_c + 273.15


def _positive(value: float, name: str, *, allow_zero: bool = False) -> float:
    """Validate a finite positive scalar."""
    if not isfinite(value) or (value < 0 if allow_zero else value <= 0):
        raise ValueError(f"{name} must be finite and {'non-negative' if allow_zero else 'positive'}")
    return float(value)


def _radiative_h(t1_c: float, t2_c: float, emissivity: float) -> float:
    """Return the cancellation-free linearized radiation coefficient."""
    emissivity = min(max(float(emissivity), 0.0), 1.0)
    t1, t2 = _kelvin(t1_c), _kelvin(t2_c)
    return emissivity * SIGMA_W_M2_K4 * (t1 + t2) * (t1 * t1 + t2 * t2)


def air_properties(temp_c: float, pressure_pa: float = 101325.0) -> AirProperties:
    """Return standard dry-air density, viscosity, conductivity, heat capacity, and diffusivity."""
    temperature_k = _kelvin(temp_c)
    _positive(pressure_pa, "pressure_pa")
    # Sutherland viscosity and a smooth engineering conductivity fit.
    mu = 1.458e-6 * temperature_k**1.5 / (temperature_k + 110.4)
    conductivity = 0.0241 * (temperature_k / 273.15) ** 0.9
    cp = 1006.0 + 0.08 * (temp_c - 20.0)
    rho = pressure_pa / (R_AIR_J_KG_K * temperature_k)
    nu = mu / rho
    alpha = conductivity / (rho * cp)
    return AirProperties(temp_c, pressure_pa, rho, mu, nu, conductivity, cp, conductivity * 0 + cp * mu / conductivity,
                         alpha)


def _natural_nusselt(grashof: float, orientation: str, tilt_deg: float, thickness_m: float, height_m: float) -> tuple[float, list[str]]:
    """Evaluate the textbook natural-convection branches and diagnostics."""
    diagnostics: list[str] = []
    gr = max(grashof, 0.0)
    if orientation == "vertical":
        factor = (thickness_m / height_m) ** (1.0 / 9.0)
        if gr <= 2.0e3:
            return 1.0, diagnostics
        if gr < 2.0e4:
            weight = log(gr / 2.0e3) / log(10.0)
            low, high = 1.0, 0.18 * (2.0e4) ** 0.25 * factor
            diagnostics.append("engineering_extension:air_gap_transition_regime")
            return low + weight * (high - low), diagnostics
        if gr <= 2.0e5:
            return 0.18 * gr**0.25 * factor, diagnostics
        if gr <= 1.1e7:
            return 0.065 * gr ** (1.0 / 3.0) * factor, diagnostics
        diagnostics.append("out_of_range:air_gap_grashof")
        return 0.065 * gr ** (1.0 / 3.0) * factor, diagnostics
    if orientation == "horizontal_hot_below":
        if gr < 1.0e4:
            diagnostics.append("low_grashof:conductive_regime")
            return 1.0, diagnostics
        return (0.195 * gr**0.25 if gr <= 4.0e5 else 0.068 * gr ** (1.0 / 3.0)), diagnostics
    if orientation == "horizontal_hot_above":
        return 1.0, diagnostics
    if orientation == "inclined":
        theta = radians(float(tilt_deg))
        n_vertical, _ = _natural_nusselt(gr, "vertical", tilt_deg, thickness_m, height_m)
        n_horizontal, _ = _natural_nusselt(gr, "horizontal_hot_below", tilt_deg, thickness_m, height_m)
        weight = min(max(sin(theta) ** 2, 0.0), 1.0)
        diagnostics.append("engineering_extension:inclined_gap_weighting")
        return weight * n_vertical + (1.0 - weight) * n_horizontal, diagnostics
    raise ValueError("orientation must be vertical, horizontal_hot_below, horizontal_hot_above, or inclined")


def solve_still_air_gap(thickness_m: float, t_hot_c: float, t_cold_c: float, *, cavity_height_m: float = 0.5,
                        orientation: str = "vertical", tilt_deg: float = 90.0,
                        emissivity_eff: float = 0.84) -> StillAirGapResult:
    """Solve a static air gap with natural convection and independent radiation."""
    _positive(cavity_height_m, "cavity_height_m")
    _kelvin(t_hot_c)
    _kelvin(t_cold_c)
    if thickness_m <= 0:
        return StillAirGapResult(0.0, 0.0, _radiative_h(t_hot_c, t_cold_c, emissivity_eff),
                                 _radiative_h(t_hot_c, t_cold_c, emissivity_eff), 0.0, 0.0, 0.0,
                                 ("zero_thickness_skipped",))
    properties = air_properties((t_hot_c + t_cold_c) / 2.0)
    delta_t = abs(t_hot_c - t_cold_c)
    gr = G_M_S2 * delta_t * thickness_m**3 / (_kelvin((t_hot_c + t_cold_c) / 2.0) * properties.nu_m2_s**2)
    nusselt, diagnostics = _natural_nusselt(gr, orientation, tilt_deg, thickness_m, cavity_height_m)
    h_conv = nusselt * properties.lambda_w_m_k / thickness_m
    h_rad = _radiative_h(t_hot_c, t_cold_c, emissivity_eff)
    h_total = h_conv + h_rad
    signed_flux = h_total * (t_hot_c - t_cold_c)
    return StillAirGapResult(signed_flux, h_conv, h_rad, h_total, nusselt, gr, 1.0 / h_total, tuple(diagnostics))


def _discharge_efficiency(x: float) -> float:
    """Evaluate one minus the exponential mean loss without cancellation."""
    if abs(x) < 1.0e-5:
        return x / 2.0 - x * x / 6.0 + x**3 / 24.0
    return 1.0 + expm1(-x) / x


def solve_ventilated_gap(thickness_m: float, t_hot_c: float, t_cold_c: float, mass_flow_kg_s: float = 0.0,
                         *, cavity_height_m: float = 0.5, channel_width_m: float | None = None,
                         flow_length_m: float = 1.0, inlet_temperature_c: float | None = None,
                         direction: str = "exhaust", emissivity_eff: float = 0.84, **kwargs: Any) -> VentilatedGapResult:
    """Solve a forced-flow cavity, using the static model when flow is negligible."""
    if "flow_mass_kg_s" in kwargs:
        mass_flow_kg_s = float(kwargs["flow_mass_kg_s"])
    if "vent_gap_flow_kg_s" in kwargs:
        mass_flow_kg_s = float(kwargs["vent_gap_flow_kg_s"])
    if "vent_gap_inlet_temp_c" in kwargs and inlet_temperature_c is None:
        inlet_temperature_c = float(kwargs["vent_gap_inlet_temp_c"])
    _positive(flow_length_m, "flow_length_m")
    if mass_flow_kg_s <= 1.0e-9:
        static = solve_still_air_gap(thickness_m, t_hot_c, t_cold_c, cavity_height_m=cavity_height_m,
                                     emissivity_eff=emissivity_eff)
        return VentilatedGapResult(static.heat_flux_w_m2, static.h_total_w_m2_k, 0.0, (t_hot_c + t_cold_c) / 2.0,
                                   max(mass_flow_kg_s, 0.0), ("zero_flow:still_air_fallback", *static.diagnostics))
    if mass_flow_kg_s < 0:
        raise ValueError("mass_flow_kg_s must be non-negative")
    if direction not in {"exhaust", "inflow", "supply", "outflow"}:
        raise ValueError("direction must be exhaust or inflow")
    width = channel_width_m if channel_width_m is not None else max(thickness_m, 1.0e-6)
    _positive(width, "channel_width_m")
    area = max(thickness_m * width, 1.0e-12)
    mean_temp = (t_hot_c + t_cold_c) / 2.0
    properties = air_properties(mean_temp)
    velocity = mass_flow_kg_s / (properties.rho_kg_m3 * area)
    phi = max(4.0 * properties.mu_pa_s * flow_length_m / (properties.rho_kg_m3 * max(velocity, 1e-12) * thickness_m**2), 0.0)
    x = phi * max(flow_length_m, thickness_m)
    eta = min(max(_discharge_efficiency(x), 0.0), 1.0)
    inlet = t_cold_c if inlet_temperature_c is None else inlet_temperature_c
    outlet = inlet + eta * (t_hot_c - inlet)
    h_conv = max(3.66 * properties.lambda_w_m_k / thickness_m, 0.0)
    h_rad = _radiative_h(t_hot_c, t_cold_c, emissivity_eff)
    conductance = h_conv + h_rad
    sensible = conductance * (t_hot_c - t_cold_c)
    flow_term = mass_flow_kg_s * properties.cp_j_kg_k * (outlet - t_cold_c) / max(width, 1e-12)
    if direction in {"inflow", "supply"}:
        flow_term += mass_flow_kg_s * properties.cp_j_kg_k * (inlet - t_cold_c) * (1.0 - eta) / max(width, 1e-12)
    return VentilatedGapResult(sensible * eta + flow_term, conductance, eta, outlet, mass_flow_kg_s, ())


def solve_multilayer_glazing(layers: Sequence[Mapping[str, Any]], irradiance_w_m2: float,
                             projected_area_m2: float, *, secondary_inward_fraction: float = 0.0) -> GlazingResult:
    """Solve single or multilayer optical transmission with repeated reflections."""
    _positive(irradiance_w_m2, "irradiance_w_m2", allow_zero=True)
    _positive(projected_area_m2, "projected_area_m2", allow_zero=True)
    if not 0.0 <= secondary_inward_fraction <= 1.0:
        raise ValueError("secondary_inward_fraction must be within zero and one")
    if not layers:
        return GlazingResult(0.0, 0.0, 1.0, 0.0, 0.0, irradiance_w_m2 * projected_area_m2,
                             irradiance_w_m2 * projected_area_m2 * secondary_inward_fraction,
                             irradiance_w_m2 * projected_area_m2 * secondary_inward_fraction)
    tau_product = 1.0
    rho_product = 1.0
    rho_eff = 0.0
    for layer in layers:
        tau = float(layer.get("transmittance_tau", layer.get("tau", layer.get("transmittance", 0.0))))
        rho = float(layer.get("reflectance_rho", layer.get("rho", layer.get("reflectance", 0.0))))
        if not 0.0 <= tau <= 1.0 or not 0.0 <= rho <= 1.0 or tau + rho > 1.0 + 1e-9:
            raise ValueError("each optical layer requires tau and rho in zero to one with tau plus rho no greater than one")
        tau_product *= tau
        rho_product *= rho
        rho_eff += rho * (1.0 - rho_eff) * (1.0 - tau_product)
    denominator = max(1.0 - rho_product, 1e-9)
    tau_eff = min(max(tau_product / denominator, 0.0), 1.0)
    rho_eff = min(max(rho_eff * (1.0 - tau_eff), 0.0), 1.0 - tau_eff)
    alpha_eff = max(0.0, 1.0 - tau_eff - rho_eff)
    incident = irradiance_w_m2 * projected_area_m2
    transmitted = tau_eff * incident
    reflected = rho_eff * incident
    absorbed = alpha_eff * incident
    secondary = secondary_inward_fraction * absorbed
    return GlazingResult(tau_eff, rho_eff, alpha_eff, transmitted, reflected, absorbed, secondary, transmitted + secondary)


def solve_partition_edge_fin(area_m2: float = 0.0, t_left_c: float = 0.0, t_right_c: float = 0.0, t_skin_c: float = 0.0,
                             metal_thickness_m: float = 0.0, metal_conductivity_w_m_k: float = 1.0,
                             insulation_thickness_m: float = 0.0, insulation_conductivity_w_m_k: float = 1.0,
                             *, left_h_w_m2_k: float = 12.354, right_h_w_m2_k: float = 12.354,
                             perimeter_m: float = 0.0, fin_length_m: float = 0.0,
                             **kwargs: Any) -> PartitionEdgeFinResult:
    """Solve direct partition conduction and two independent skin-fed edge fins."""
    t_left_c = float(kwargs.get("t_cabin_c", kwargs.get("left_temperature_c", t_left_c)))
    t_right_c = float(kwargs.get("t_adjacent_c", kwargs.get("right_temperature_c", t_right_c)))
    t_skin_c = float(kwargs.get("skin_temperature_c", t_skin_c))
    area_m2 = float(kwargs.get("partition_area_m2", area_m2))
    perimeter_m = float(kwargs.get("u_m", kwargs.get("perimeter_m", perimeter_m)))
    fin_length_m = float(kwargs.get("L_eff_m", kwargs.get("edge_length_m", fin_length_m)))
    left_h_w_m2_k = float(kwargs.get("h_c_w_m2_k", left_h_w_m2_k))
    right_h_w_m2_k = float(kwargs.get("h_a_w_m2_k", right_h_w_m2_k))
    _positive(area_m2, "area_m2", allow_zero=True)
    _positive(left_h_w_m2_k, "left_h_w_m2_k")
    _positive(right_h_w_m2_k, "right_h_w_m2_k")
    _positive(metal_conductivity_w_m_k, "metal_conductivity_w_m_k")
    _positive(insulation_conductivity_w_m_k, "insulation_conductivity_w_m_k")
    metal_thickness_m = max(float(metal_thickness_m), 0.0)
    insulation_thickness_m = max(float(insulation_thickness_m), 0.0)
    resistance = 1.0 / left_h_w_m2_k + (metal_thickness_m / metal_conductivity_w_m_k) + (insulation_thickness_m / insulation_conductivity_w_m_k)
    resistance += 1.0 / right_h_w_m2_k
    u = 0.0 if resistance <= 0 else 1.0 / resistance
    direct = u * area_m2 * (t_left_c - t_right_c)
    diagnostics: list[str] = []
    if perimeter_m <= 0 or metal_thickness_m <= 0 or fin_length_m <= 0:
        diagnostics.append("edge_fin_disabled")
        return PartitionEdgeFinResult(direct, 0.0, 0.0, -direct, direct, 1.0, 0.0, u, tuple(diagnostics))
    film_sum = left_h_w_m2_k + right_h_w_m2_k
    m_b = sqrt(film_sum / max(metal_conductivity_w_m_k * metal_thickness_m, 1e-30))
    m_l = m_b * fin_length_m
    eta = 1.0 if m_l < 1e-6 else tanh(m_l) / m_l
    edge_area = perimeter_m * fin_length_m
    edge_left = left_h_w_m2_k * edge_area * eta * (t_skin_c - t_left_c)
    edge_right = right_h_w_m2_k * edge_area * eta * (t_skin_c - t_right_c)
    return PartitionEdgeFinResult(direct, edge_left, edge_right, -direct + edge_left, direct + edge_right, eta, m_b, u, tuple(diagnostics))


def solve_internal_radiation(t_source_c: float = 0.0, t_target_c: float = 0.0, area_m2: float = 0.0, *, emissivity_eff: float = 0.5,
                             view_factor: float = 1.0, replaces_convection: bool = False, **kwargs: Any) -> InternalRadiationResult:
    """Solve independent long-wave radiation entering the cabin."""
    t_source_c = float(kwargs.get("t1_c", kwargs.get("source_temperature_c", t_source_c)))
    t_target_c = float(kwargs.get("t2_c", kwargs.get("target_temperature_c", t_target_c)))
    area_m2 = float(kwargs.get("surface_area_m2", area_m2))
    _positive(area_m2, "area_m2", allow_zero=True)
    if not 0.0 <= view_factor <= 1.0:
        raise ValueError("view_factor must be within zero and one")
    h_r = _radiative_h(t_source_c, t_target_c, emissivity_eff)
    return InternalRadiationResult(h_r * area_m2 * (t_source_c - t_target_c) * view_factor, h_r,
                                   replaces_convection, view_factor)


_PERSONNEL_TABLE = {
    "resting": (116.0, 0.0, 0.0),
    "light": (145.0, 60.0, 90.0),
    "moderate": (175.0, 120.0, 180.0),
    "heavy": (245.0, 220.0, 330.0),
}


def solve_personnel_ch3(people_count: float | None = None, *, sensible_w_per_person: float | None = None,
                        latent_w_per_person: float | None = None, moisture_g_h_per_person: float | None = None,
                        activity_level: str = "resting", occupancy_fraction: float = 1.0,
                        **kwargs: Any) -> PersonnelResult:
    """Return Chapter 3 sensible heat, latent reference heat, and moisture release."""
    count = float(people_count if people_count is not None else kwargs.get("count", kwargs.get("people", 0.0)))
    if count < 0 or occupancy_fraction < 0 or occupancy_fraction > 1:
        raise ValueError("people count and occupancy fraction must be non-negative and bounded")
    if activity_level not in _PERSONNEL_TABLE:
        raise ValueError(f"unknown activity_level {activity_level!r}")
    sensible, latent, moisture = _PERSONNEL_TABLE[activity_level]
    sensible = sensible if sensible_w_per_person is None else float(sensible_w_per_person)
    latent = latent if latent_w_per_person is None else float(latent_w_per_person)
    moisture = moisture if moisture_g_h_per_person is None else float(moisture_g_h_per_person)
    effective_count = count * occupancy_fraction
    return PersonnelResult(sensible * effective_count, latent * effective_count, moisture * effective_count, effective_count, activity_level)


def solve_equipment_ch3(rated_power_w: float | Sequence[Mapping[str, Any]] = 0.0, *, efficiency: float = 0.0,
                        duty_cycle: float = 1.0, cooling_routing: str = "to_cabin", avionics_fraction: float = 1.0,
                        equipment: Sequence[Mapping[str, Any]] | None = None, **kwargs: Any) -> EquipmentResult:
    """Compute net equipment heat and split it between cabin and exhaust routing."""
    rows: list[Mapping[str, Any]]
    if equipment is not None:
        rows = list(equipment)
    elif isinstance(rated_power_w, Sequence) and not isinstance(rated_power_w, (str, bytes)):
        rows = list(rated_power_w)
    else:
        rows = [{"rated_power_w": rated_power_w, "efficiency": efficiency, "duty_cycle": duty_cycle,
                 "cooling_routing": cooling_routing, "avionics_fraction": avionics_fraction}]
    total = cabin = 0.0
    details: list[dict[str, Any]] = []
    for row in rows:
        power = float(row.get("rated_power_w", row.get("power_w", row.get("P_i", 0.0))))
        eta = float(row.get("efficiency", row.get("eta", 0.0)))
        duty = float(row.get("duty_cycle", row.get("duty", 1.0)))
        fraction = float(row.get("avionics_fraction", avionics_fraction))
        net = power * (1.0 - eta) * duty * fraction
        route = row.get("cooling_routing", cooling_routing)
        if route not in {"to_cabin", "exhausted"}:
            raise ValueError("cooling_routing must be to_cabin or exhausted")
        total += net
        if route == "to_cabin":
            cabin += net
        details.append({"rated_power_w": power, "net_heat_w": net, "cooling_routing": route})
    return EquipmentResult(cabin, total - cabin, total, tuple(details))


def solve_anti_icing(*, surface_area_m2: float = 0.0, jet_mass_flow_kg_s: float = 0.0,
                     jet_inlet_temp_c: float = 80.0, surface_temp_c: float = 20.0,
                     cabin_temp_c: float = 21.0, slot_width_m: float = 0.01, jet_length_m: float = 1.0,
                     h_base_w_m2_k: float = 20.0, electric_heat_power_w: float = 0.0,
                     inward_fraction: float = 0.5, surface_type: str = "flat", samples: int = 64,
                     **kwargs: Any) -> AntiIcingResult:
    """Integrate a decaying hot-air jet and add the inward electric-film fraction."""
    _positive(surface_area_m2, "surface_area_m2", allow_zero=True)
    _positive(jet_length_m, "jet_length_m")
    if not 0.0 <= inward_fraction <= 1.0:
        raise ValueError("inward_fraction must be within zero and one")
    if samples < 2:
        raise ValueError("samples must be at least two")
    jet_mass_flow_kg_s = max(float(jet_mass_flow_kg_s), 0.0)
    jet_heat = 0.0
    sample_rows: list[dict[str, float]] = []
    if jet_mass_flow_kg_s > 0 and surface_area_m2 > 0:
        cp = air_properties(jet_inlet_temp_c).cp_j_kg_k
        dx = jet_length_m / (samples - 1)
        for i in range(samples):
            x = i * dx
            eta = exp(-2.3 * x / max(jet_length_m, 1e-12))
            local_temp = surface_temp_c + (jet_inlet_temp_c - surface_temp_c) * eta
            h_local = h_base_w_m2_k * (0.35 + 0.65 * eta)
            local_q = h_local * max(local_temp - surface_temp_c, 0.0) * surface_area_m2
            sample_rows.append({"x_m": x, "eta": eta, "temperature_c": local_temp, "h_w_m2_k": h_local, "heat_w": local_q})
        jet_heat = dx * fsum(row["heat_w"] for row in sample_rows)
        jet_heat = min(jet_heat, jet_mass_flow_kg_s * cp * max(jet_inlet_temp_c - cabin_temp_c, 0.0))
    electric = max(float(electric_heat_power_w), 0.0)
    inward = inward_fraction * (jet_heat + electric)
    return AntiIcingResult(inward, jet_heat + electric - inward, jet_heat, electric, tuple(sample_rows))


def solve_air_leakage(mass_flow_kg_s: float, cabin_c: float, boundary_c: float, *, direction: str = "outflow",
                      cp: float = 1005.0, cabin_volume_m3: float | None = None) -> LeakageResult:
    """Return leakage heat using the cabin-positive outflow and inflow conventions."""
    _positive(mass_flow_kg_s, "mass_flow_kg_s", allow_zero=True)
    _positive(cp, "cp")
    if direction not in {"outflow", "inflow"}:
        raise ValueError("direction must be outflow or inflow")
    heat = mass_flow_kg_s * cp * ((cabin_c - boundary_c) if direction == "outflow" else (boundary_c - cabin_c))
    if cabin_volume_m3 is None:
        return LeakageResult(heat, direction, mass_flow_kg_s)
    _positive(cabin_volume_m3, "cabin_volume_m3")
    ach = mass_flow_kg_s / max(air_properties(cabin_c).rho_kg_m3 * cabin_volume_m3, 1e-30) * 3600.0
    american = (0.342 * cabin_volume_m3 ** (2.0 / 3.0) + 0.23) / 60.0
    soviet = 6.0 * cabin_volume_m3 / 3600.0
    diagnostics = ("allowable_rate:american", "allowable_rate:soviet")
    return LeakageResult(heat, direction, mass_flow_kg_s, ach, american, soviet, diagnostics)


def _atmosphere(altitude_m: float) -> tuple[float, float]:
    """Return standard-atmosphere temperature and pressure through the troposphere."""
    altitude_m = max(0.0, float(altitude_m))
    if altitude_m <= 11000.0:
        t = 288.15 - 0.0065 * altitude_m
        p = 101325.0 * (t / 288.15) ** 5.255877
    else:
        t = 216.65
        p = 22632.06 * exp(-G_M_S2 * (altitude_m - 11000.0) / (287.05287 * t))
    return t, p


def solve_exterior_h(ambient_c: float, skin_c: float, recovery_c: float, mach: float, altitude_m: float, x_m: float,
                     *, regime: str = "turbulent", wind_speed_m_s: float = 0.0) -> ExteriorHResult:
    """Compute local external convection with Eckert temperature and natural fallback."""
    _positive(x_m, "x_m")
    if regime not in {"laminar", "turbulent", "laminar_plate_3_76", "turbulent_plate_3_76p"}:
        raise ValueError("regime must be laminar or turbulent")
    atmosphere_k, pressure = _atmosphere(altitude_m)
    t_star = 0.28 * atmosphere_k + 0.5 * _kelvin(skin_c) + 0.22 * _kelvin(recovery_c)
    props = air_properties(t_star - 273.15, pressure)
    velocity = max(float(mach), 0.0) * sqrt(1.4 * 287.05287 * atmosphere_k) + max(float(wind_speed_m_s), 0.0)
    reynolds = props.rho_kg_m3 * velocity * max(x_m, 1e-9) / props.mu_pa_s
    natural = mach == 0 and wind_speed_m_s <= 0.05
    if natural:
        delta = abs(skin_c - ambient_c)
        h = max(1.31 * (delta / max(1.0, x_m)) ** 0.25, 2.0)
        nu = h * x_m / props.lambda_w_m_k
        return ExteriorHResult(h, t_star, (atmosphere_k + _kelvin(skin_c)) / 2.0, props.rho_kg_m3, props.mu_pa_s,
                               reynolds, nu, "natural", True)
    laminar = regime.startswith("laminar")
    nu = 0.332 * max(reynolds, 1e-12) ** 0.5 * props.prandtl ** (1.0 / 3.0) if laminar else 0.0296 * max(reynolds, 1e-12) ** 0.8 * props.prandtl ** (1.0 / 3.0)
    h = max(nu * props.lambda_w_m_k / x_m, 1e-9)
    return ExteriorHResult(h, t_star, (atmosphere_k + _kelvin(skin_c)) / 2.0, props.rho_kg_m3, props.mu_pa_s,
                           reynolds, nu, "laminar" if laminar else "turbulent", False)


def solve_skin_balance(ambient_c: float, cabin_c: float, recovery_c: float, mach: float, altitude_m: float, x_m: float,
                       wall_conductance_w_m2_k: float | None = None, *, outer_emissivity: float = 0.8,
                       solar_absorptivity: float = 0.0, solar_w_m2: float = 0.0, sky_effective_temp_k: float | None = None,
                       mode: str = "ground", wind_speed_m_s: float = 0.0, include_wall_term: bool = True,
                       max_iterations: int = 100, **kwargs: Any) -> SkinBalanceResult:
    """Solve the outer skin balance with a bracketed Newton and bisection fallback."""
    wall_k = float(wall_conductance_w_m2_k if wall_conductance_w_m2_k is not None else kwargs.get("K_w_m2_k", 0.0))
    sky_k = 228.0 if sky_effective_temp_k is None and mode == "ground" else (0.0 if sky_effective_temp_k is None else sky_effective_temp_k)
    if sky_effective_temp_k is None and mode == "flight" and altitude_m <= 0:
        sky_k = 228.0
    low = max(-80.0, ambient_c - 120.0)
    high = max(low + 1.0, recovery_c + 160.0)

    def residual(temp_c: float) -> tuple[float, ExteriorHResult, float, float, float]:
        ext = solve_exterior_h(ambient_c, temp_c, recovery_c, mach, altitude_m, x_m, wind_speed_m_s=wind_speed_m_s)
        q_conv = ext.h_o_w_m2_k * (recovery_c - temp_c)
        q_rad = outer_emissivity * SIGMA_W_M2_K4 * (max(float(sky_k), 1.0) ** 4 - _kelvin(temp_c) ** 4)
        q_solar = solar_absorptivity * solar_w_m2
        q_wall = wall_k * (temp_c - cabin_c) if include_wall_term else 0.0
        return q_conv + q_rad + q_solar - q_wall, ext, q_conv, q_rad, q_wall

    f_low = residual(low)[0]
    f_high = residual(high)[0]
    if f_low * f_high > 0:
        low, high = ambient_c - 300.0, recovery_c + 300.0
        f_low, f_high = residual(low)[0], residual(high)[0]
    guess = min(max((ambient_c + recovery_c) / 2.0, low), high)
    converged = False
    row: tuple[float, ExteriorHResult, float, float, float] | None = None
    for iteration in range(1, max_iterations + 1):
        row = residual(guess)
        value, ext, q_conv, q_rad, q_wall = row
        if abs(value) < 1e-4 and abs(high - low) < 1e-6:
            converged = True
            break
        if f_low * value <= 0:
            high, f_high = guess, value
        else:
            low, f_low = guess, value
        slope = -ext.h_o_w_m2_k - 4.0 * outer_emissivity * SIGMA_W_M2_K4 * _kelvin(guess) ** 3 - wall_k
        newton = guess - value / slope if slope != 0 else (low + high) / 2.0
        guess = newton if low < newton < high else (low + high) / 2.0
    if row is None:
        raise ArithmeticError("skin balance did not execute")
    value, _, q_conv, q_rad, q_wall = row
    return SkinBalanceResult(guess, q_conv + q_rad, q_conv, q_rad, q_wall, value, converged, iteration,
                             () if converged else ("skin_balance_max_iterations",))


def solve_interior_h(velocity_m_s: float | None = None, cabin_temperature_c: float = 21.0, pressure_pa: float = 101325.0,
                     *, adjacent_velocity_m_s: float | None = None, flow_area_m2: float | None = None,
                     mass_flow_kg_h: float | None = None, reference_density_kg_m3: float = 1.225,
                     mode: str = "velocity", **kwargs: Any) -> InteriorHResult:
    """Compute cabin and adjacent convection coefficients with density correction."""
    velocity = float(velocity_m_s if velocity_m_s is not None else kwargs.get("cabin_velocity_m_s", 0.3))
    if velocity < 0:
        raise ValueError("velocity_m_s must be non-negative")
    props = air_properties(cabin_temperature_c, pressure_pa)
    correction = sqrt(props.rho_kg_m3 / reference_density_kg_m3)
    h_c = (10.86 + 4.98 * velocity) * correction
    adjacent_velocity = velocity if adjacent_velocity_m_s is None else float(adjacent_velocity_m_s)
    h_a = (10.86 + 4.98 * adjacent_velocity) * correction
    if mode == "passenger_plate_3_72":
        h_c = max(h_c, 3.7 * max(velocity, 0.1) ** 0.8)
    if mass_flow_kg_h is not None:
        flow_h = float(mass_flow_kg_h)
    elif flow_area_m2 is not None:
        flow_h = props.rho_kg_m3 * velocity * flow_area_m2 * 3600.0
    else:
        flow_h = 0.0
    return InteriorHResult(h_c, h_a, flow_h / 3600.0, flow_h, props.rho_kg_m3, ())


def estimate_steady_regression_3_78(area_m2: float, delta_t_k: float, *, people_count: float = 0.0,
                                    equipment_w: float = 0.0, solar_w: float = 0.0) -> RegressionResult:
    """Evaluate the Chapter 3 ground single-seat regression and label its range."""
    _positive(area_m2, "area_m2", allow_zero=True)
    conductance = 4.8 * area_m2
    wall = conductance * float(delta_t_k)
    components = {"wall_w": wall, "people_w": 116.0 * people_count, "equipment_w": equipment_w, "solar_w": solar_w}
    heat = fsum(components.values())
    applicable = area_m2 <= 35.0 and abs(delta_t_k) <= 80.0 and people_count <= 2.0
    return RegressionResult(heat, applicable, "单座歼击机地面经验范围：面积不超过三十五平方米且温差不超过八十开尔文且人数不超过二", components)

