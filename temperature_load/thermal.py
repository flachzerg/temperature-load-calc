"""Steady one-dimensional thermal paths and nonlinear surface balances."""

from collections.abc import Callable
from dataclasses import dataclass
from math import fsum, pi, sqrt, tanh


CELSIUS_ZERO_K = 273.15
SIGMA = 5.67e-8
AIR_CP = 1004.0
AIR_GAS_CONSTANT = 287.0
AIR_GAMMA = 1.4
TURBULENT_RECOVERY = 0.89
GRAVITY = 9.80665

Iteration = dict[str, float | int | str]


class ThermalError(ValueError):
    """Report a physically unsupported case or a failed thermal convergence."""


@dataclass(frozen=True)
class SolverSettings:
    """Absolute coefficient and node heat tolerances with an iteration cap."""

    h_tolerance: float = 1e-6
    heat_tolerance_w: float = 1e-4
    max_iterations: int = 100

    def __post_init__(self) -> None:
        """Normalize integral JSON numbers for use as Python loop bounds."""
        limit = self.max_iterations
        if isinstance(limit, float) and limit.is_integer():
            object.__setattr__(self, "max_iterations", int(limit))


@dataclass(frozen=True)
class GapTransfer:
    """Gas conduction/convection and parallel long-wave radiation at two walls."""

    h_air: float
    h_r: float
    gr: float | None
    nu: float
    emissivity: float
    method: str
    valid: bool

    @property
    def total(self) -> float:
        """Return the sum of the parallel heat transfer coefficients."""
        return self.h_air + self.h_r


@dataclass(frozen=True)
class LayerState:
    """Operating resistance and both interface temperatures of one layer."""

    resistance: float
    left_c: float
    right_c: float
    iterations: list[Iteration]


@dataclass(frozen=True)
class PathResult:
    """Steady heat, total resistance, and operating layer states of a serial path."""

    heat_w: float
    resistance_m2_k_w: float
    layers: list[LayerState]


def radiative_coefficient(left_k: float, right_k: float, emissivity: float) -> float:
    """Linearize fourth-power exchange without dividing by temperature difference."""
    return emissivity * SIGMA * (left_k + right_k) * (left_k**2 + right_k**2)


def gap_transfer(layer: dict, left_c: float, right_c: float, *, trial: bool = False) -> GapTransfer:
    """Evaluate the selected air-gap law and identify unsupported correlation states.

    A nonlinear solver can use a continuous coefficient in uncovered ranges for
    trial temperatures. A converged state must satisfy a documented correlation.
    """
    first_eps = layer["emissivity_hot"]
    second_eps = layer["emissivity_cold"]
    emissivity = (first_eps * second_eps / (first_eps + second_eps - first_eps * second_eps)
                  if first_eps and second_eps else 0.0)
    left_k = left_c + CELSIUS_ZERO_K
    right_k = right_c + CELSIUS_ZERO_K
    h_r = radiative_coefficient(left_k, right_k, emissivity)
    thickness = layer["thickness_m"]
    conductive_h = layer["conductivity_w_m_k"] / thickness
    mode = layer["mode"]
    gr = None
    if layer.get("nu_m2_s") is not None:
        film_k = (left_k + right_k) / 2
        gr = GRAVITY * thickness**3 * abs(left_c - right_c) / (film_k * layer["nu_m2_s"]**2)
    if mode == "fixed":
        air_h = layer["fixed_h_w_m2_k"]
        return GapTransfer(air_h, h_r, gr, air_h / conductive_h, emissivity, "给定 h′", True)
    if mode == "conductive":
        return GapTransfer(conductive_h, h_r, gr, 1.0, emissivity, "指定静止空气导热", True)
    orientation = layer.get("orientation", "vertical")
    if right_c > left_c:
        orientation = {"horizontal_hot_below": "horizontal_hot_above",
                       "horizontal_hot_above": "horizontal_hot_below"}.get(orientation, orientation)
    if gr is None:
        raise ThermalError(f"Air gap {layer['name']!r} correlation requires nu_m2_s")
    nu, method, valid = _gap_correlation(layer, orientation, gr)
    if not trial and not valid:
        raise ThermalError(
            f"Air gap {layer['name']!r} has no textbook correlation for {orientation}, Gr={gr:.9g}, "
            f"left_c={left_c:.9g}, right_c={right_c:.9g}. Select conductive or fixed mode."
        )
    return GapTransfer(nu * conductive_h, h_r, gr, nu, emissivity, method, valid)


def _gap_correlation(layer: dict, orientation: str, gr: float) -> tuple[float, str, bool]:
    """Evaluate a textbook branch or mark a numerical continuation as trial-only."""
    if orientation == "vertical":
        if gr <= 2000:
            return 1.0, "(3-15)", True
        aspect = (layer["thickness_m"] / layer["height_m"]) ** (1 / 9)
        if gr < 20000:
            at_limit = 0.18 * 20000**0.25 * aspect
            return 1 + (at_limit - 1) * (gr - 2000) / 18000, "试算插值，教材未覆盖", False
        if gr <= 200000:
            return 0.18 * gr**0.25 * aspect, "(3-16)", True
        if gr <= 1.1e7:
            return 0.065 * gr**(1 / 3) * aspect, "(3-17)", True
        return 0.065 * (1.1e7)**(1 / 3) * aspect, "试算端点，超出教材范围", False
    if gr == 0:
        return 1.0, "等温导热极限", True
    if orientation == "horizontal_hot_above":
        return 1.0, "试算导热，教材未覆盖", False
    if gr < 10000:
        return 1 + (0.195 * 10000**0.25 - 1) * gr / 10000, "试算插值，教材未覆盖", False
    if gr <= 400000:
        return 0.195 * gr**0.25, "(3-19)", True
    return 0.068 * gr**(1 / 3), "(3-20)", True


def solve_path(
    layers: list[dict], area_m2: float, left_c: float, right_c: float,
    settings: SolverSettings, *, h_left: float | None = None, h_right: float | None = None,
    label: str, trial: bool = False,
) -> PathResult:
    """Solve series layers, with optional left and right boundary films.

    Temperatures and the signed heat are oriented from the first listed layer
    toward the last. Gap traces include both coefficient and flux residuals.
    """
    if area_m2 == 0:
        return PathResult(0.0, 0.0, [])
    left_film = 1 / h_left if h_left is not None else 0.0
    right_film = 1 / h_right if h_right is not None else 0.0
    resistances = []
    gap_indices = []
    for index, layer in enumerate(layers):
        if layer["type"] == "solid":
            resistances.append(layer["thickness_m"] / layer["conductivity_w_m_k"])
        else:
            gap_indices.append(index)
            center = (left_c + right_c) / 2
            transfer = gap_transfer(layer, center, center)
            resistances.append(1 / transfer.total)
    traces: dict[int, list[Iteration]] = {index: [] for index in gap_indices}
    for iteration in range(1, settings.max_iterations + 1):
        total_resistance = fsum([left_film, *resistances, right_film])
        heat_density = (left_c - right_c) / total_resistance
        heat_w = area_m2 * heat_density
        previous = left_c - heat_density * left_film
        states = []
        transfers = {}
        for index, (layer, resistance) in enumerate(zip(layers, resistances)):
            current = previous - heat_density * resistance
            trace = traces.get(index, [])
            states.append(LayerState(resistance, previous, current, trace))
            if layer["type"] == "gap":
                transfer = gap_transfer(layer, previous, current, trial=True)
                transfers[index] = transfer
                row: Iteration = {
                    "iteration": iteration, "left_c": previous, "right_c": current,
                    "h_air_w_m2_k": transfer.h_air, "h_r_w_m2_k": transfer.h_r,
                    "h_used_w_m2_k": 1 / resistance, "h_new_w_m2_k": transfer.total,
                    "residual_h_w_m2_k": transfer.total - 1 / resistance,
                    "heat_w": heat_w, "residual_w": area_m2 * transfer.total * (previous - current) - heat_w,
                    "nu": transfer.nu, "method": transfer.method,
                }
                if transfer.gr is not None:
                    row["gr"] = transfer.gr
                trace.append(row)
            previous = current
        if all(abs(trace[-1]["residual_h_w_m2_k"]) <= settings.h_tolerance
               and abs(trace[-1]["residual_w"]) <= settings.heat_tolerance_w for trace in traces.values()):
            if not trial:
                for index, transfer in transfers.items():
                    if not transfer.valid:
                        state = states[index]
                        gap_transfer(layers[index], state.left_c, state.right_c)
            return PathResult(heat_w, total_resistance, states)
        for index, transfer in transfers.items():
            resistances[index] = 1 / transfer.total
    latest_rows = {layers[index]["name"]: trace[-1] for index, trace in traces.items()}
    raise ThermalError(
        f"{label}: air-gap heat balance did not converge within {settings.max_iterations} iterations "
        f"at left_c={left_c}, right_c={right_c}, area_m2={area_m2}, settings={settings}. "
        f"Last iteration: {latest_rows}"
    )


def active_fins(wall: dict) -> tuple[list[dict], float]:
    """Return the enabled fin families and the applicable footprint overlap."""
    configured = wall.get("fins", [])
    enabled = [fin for fin in configured if fin.get("enabled", True)]
    overlap = wall.get("fin_overlap_m2", 0.0)
    if len(enabled) < 2 and len(enabled) != len(configured):
        overlap = 0.0
    return enabled, overlap


def fin_properties(fin: dict, h_inside: float) -> tuple[float, float, float, float, float]:
    """Return film coefficient, fin parameter, efficiency, area, and total conductance."""
    coating = fin.get("insulation_thickness_m", 0.0)
    coating_resistance = coating / fin["insulation_conductivity_w_m_k"] if coating else 0.0
    coefficient = 1 / (1 / h_inside + coating_resistance)
    parameter = sqrt(2 * coefficient / (fin["thickness_m"] * fin["conductivity_w_m_k"]))
    product = parameter * fin["height_m"]
    efficiency = tanh(product) / product if product else 1.0
    area = 2 * (fin["span_m"] + fin["thickness_m"]) * fin["height_m"]
    return coefficient, parameter, efficiency, area, fin["count"] * coefficient * area * efficiency


def recovery_temperature(ambient_c: float, mach: float) -> float:
    """Return the turbulent recovery temperature in degrees Celsius, per (3-69)."""
    return ambient_c + (ambient_c + CELSIUS_ZERO_K) * TURBULENT_RECOVERY * (AIR_GAMMA - 1) / 2 * mach**2


def speed_to_mach(ambient_c: float, true_airspeed_m_s: float) -> tuple[float, float]:
    """Return Mach number and local speed of sound for the provided static temperature."""
    speed_of_sound = sqrt(AIR_GAMMA * AIR_GAS_CONSTANT * (ambient_c + CELSIUS_ZERO_K))
    return true_airspeed_m_s / speed_of_sound, speed_of_sound


def exterior_inputs(scenario: dict) -> dict[str, float]:
    """Resolve inputs and the documented default radiation environment for (3-67)."""
    return {
        "h_outside_w_m2_k": scenario["h_outside_w_m2_k"],
        "sky_k": scenario.get("sky_k", 228.0 if scenario["mode"] == "ground" else 0.0),
        "ground_k": scenario.get("ground_k", 284.0),
        "skin_emissivity": scenario.get("skin_emissivity", 0.8),
        "ground_emissivity": scenario.get("ground_emissivity", 1.0),
        "solar_absorptivity": scenario.get("solar_absorptivity", 1.0),
        "skin_projection_ratio": scenario.get("skin_projection_ratio", 1 / pi),
        "solar_w_m2": scenario.get("solar_w_m2", 0.0),
    }


def solve_surface(
    balance: Callable[[float], Iteration], low: float, high: float,
    settings: SolverSettings, label: str,
) -> tuple[float, list[Iteration]]:
    """Find the temperature whose incoming-minus-outgoing heat is zero."""
    history = []
    for number in range(1, settings.max_iterations + 1):
        temperature = low + (high - low) / 2
        row = {"iteration": number, "low_c": low, "high_c": high, **balance(temperature)}
        history.append(row)
        residual = row["residual_w"]
        if abs(residual) <= settings.heat_tolerance_w:
            return temperature, history
        if residual > 0:
            low = temperature
        else:
            high = temperature
    raise ThermalError(
        f"{label}: surface heat balance did not converge within {settings.max_iterations} iterations "
        f"with settings={settings}. Last iteration: {history[-1]}"
    )


def solve_skin(
    flow_c: float, reference_area_m2: float, thermal_boundaries_c: list[float],
    data: dict[str, float], structural_heat: Callable[[float], float],
    settings: SolverSettings, label: str,
) -> tuple[float, list[Iteration]]:
    """Close the external convection, short-wave, long-wave, and structure balance (3-67)."""
    area = reference_area_m2
    h_outside = data["h_outside_w_m2_k"]
    sky_k = data["sky_k"]
    ground_k = data["ground_k"]
    eps_sky = 0.5 * data["skin_emissivity"]
    eps_ground = eps_sky * data["ground_emissivity"]
    solar = area * data["solar_w_m2"] * data["solar_absorptivity"] * data["skin_projection_ratio"]

    def balance(skin_c: float) -> Iteration:
        """Evaluate external heat paths and the signed skin-node residual."""
        skin_k = skin_c + CELSIUS_ZERO_K
        convection = area * h_outside * (flow_c - skin_c)
        sky = area * radiative_coefficient(skin_k, sky_k, eps_sky) * (skin_k - sky_k)
        ground = area * radiative_coefficient(skin_k, ground_k, eps_ground) * (skin_k - ground_k)
        conduction = structural_heat(skin_c)
        return {
            "skin_c": skin_c, "convection_w": convection, "solar_w": solar,
            "sky_w": sky, "ground_w": ground, "skin_flux_w": conduction,
            "residual_w": fsum((convection, solar, -sky, -ground, -conduction)),
        }

    boundaries = [flow_c, *thermal_boundaries_c]
    if eps_sky:
        boundaries.append(sky_k - CELSIUS_ZERO_K)
    if eps_ground:
        boundaries.append(ground_k - CELSIUS_ZERO_K)
    high_c = max(boundaries) + solar / (area * h_outside)
    return solve_surface(balance, min(boundaries), high_c, settings, label)
