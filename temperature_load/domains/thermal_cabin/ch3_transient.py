"""Stateless transient Chapter 3 solvers for lumped, series, and FDM models."""

from __future__ import annotations

from dataclasses import asdict, dataclass
from math import cos, exp, isfinite, pi, sin, tan
from typing import Any, Mapping, Sequence


class _MappingResult:
    """Provide dictionary-style access for transient results."""

    def to_dict(self) -> dict[str, Any]:
        """Return a JSON-compatible representation."""
        return asdict(self)

    def __getitem__(self, key: str) -> Any:
        """Return one named result field."""
        return self.to_dict()[key]

    def get(self, key: str, default: Any = None) -> Any:
        """Return one named result field or a default."""
        return self.to_dict().get(key, default)


@dataclass(frozen=True)
class LumpedTransientResult(_MappingResult):
    """Lumped thermal response and optional component lag channels."""

    time_s: tuple[float, ...]
    temperature_rise_k: float
    temperature_rise_series_k: tuple[float, ...]
    biot: float
    zeta_s: float
    C: float
    phi_stringer: float
    phi_frame: float
    phi_partition: float
    phi_floor: float
    diagnostics: tuple[str, ...] = ()

    @property
    def temperature_c(self) -> float:
        """Return the final relative temperature in Celsius scale."""
        return self.temperature_rise_k


@dataclass(frozen=True)
class InsulatedSeriesResult(_MappingResult):
    """One-dimensional insulated wall series response."""

    time_s: tuple[float, ...]
    temperature_rise_k: float
    temperature_rise_series_k: tuple[float, ...]
    biot: float
    fourier: float
    characteristic_roots: tuple[float, ...]
    xi: tuple[float, ...]
    coefficients: tuple[float, ...]
    A: float
    B: float
    psi: float
    terms_used: int
    diagnostics: tuple[str, ...] = ()

    @property
    def temperature_c(self) -> float:
        """Return the final relative temperature in Celsius scale."""
        return self.temperature_rise_k


@dataclass(frozen=True)
class FdmTransientResult(_MappingResult):
    """Implicit finite-difference time history and peak values."""

    time_s: tuple[float, ...]
    cabin_temperature_c: tuple[float, ...]
    profile_points: tuple[dict[str, float], ...]
    wall_temperature_c: tuple[tuple[float, ...], ...]
    peak_temperature_c: float
    peak_time_s: float
    spatial_nodes: int
    dt_s: float
    diagnostics: tuple[str, ...] = ()

    @property
    def temperature_rise_k(self) -> float:
        """Return the final cabin temperature rise relative to the first point."""
        return self.cabin_temperature_c[-1] - self.cabin_temperature_c[0]


def _times(time_s: float | Sequence[float], dt_s: float | None) -> tuple[float, ...]:
    """Normalize scalar duration or an explicit time vector."""
    if isinstance(time_s, Sequence) and not isinstance(time_s, (str, bytes)):
        values = tuple(float(item) for item in time_s)
        if not values or values[0] < 0 or any(values[i] < values[i - 1] for i in range(1, len(values))):
            raise ValueError("time_s sequence must be sorted and non-negative")
        return values
    duration = float(time_s)
    if duration < 0:
        raise ValueError("time_s must be non-negative")
    step = float(dt_s or duration or 1.0)
    if step <= 0:
        raise ValueError("dt_s must be positive")
    count = int(duration // step)
    values = [i * step for i in range(count + 1)]
    if not values or values[-1] < duration:
        values.append(duration)
    elif values[-1] > duration:
        values[-1] = duration
    return tuple(values)


def solve_transient_lumped(delta_temperature_k: float | None = None, time_s: float | Sequence[float] = 0.0,
                           time_constant_s: float | None = None, *, initial_delta_t_k: float = 0.0,
                           biot: float = 0.05, zeta_s: float | None = None, C: float | None = None,
                           stringer_lag_s: float | None = None, frame_lag_s: float | None = None,
                           partition_lag_s: float | None = None, floor_lag_s: float | None = None,
                           dt_s: float | None = None, **kwargs: Any) -> LumpedTransientResult:
    """Solve a Biot-limited lumped wall response with the zeta equals C limit."""
    delta = float(delta_temperature_k if delta_temperature_k is not None else kwargs.get("delta_T_k", 0.0))
    tau = float(time_constant_s if time_constant_s is not None else kwargs.get("tau_s", kwargs.get("time_constant_C_1_s", 1.0)))
    if tau <= 0:
        raise ValueError("time_constant_s must be positive")
    if biot > 0.1:
        raise ValueError("solve_transient_lumped requires Bi no greater than zero point one")
    times = _times(time_s, dt_s)
    zeta = float(zeta_s if zeta_s is not None else kwargs.get("zeta", 1.0 / tau))
    c_value = float(C if C is not None else kwargs.get("C_1_s", 1.0 / tau))
    values: list[float] = []
    diagnostics: list[str] = []
    for current in times:
        if abs(zeta - c_value) < 1e-9 * max(1.0, abs(c_value)):
            response = delta * (1.0 - (1.0 + c_value * current) * exp(-c_value * current))
            if "zeta_equals_C_limit" not in diagnostics:
                diagnostics.append("zeta_equals_C_limit")
        elif abs(zeta - c_value) < 1e-12:
            response = delta * (1.0 - exp(-current / tau))
        else:
            response = delta * (1.0 - (c_value * exp(-zeta * current) - zeta * exp(-c_value * current)) / (c_value - zeta))
        values.append(initial_delta_t_k + response)
    final = values[-1] if values else initial_delta_t_k

    def lag(lag_s: float | None) -> float:
        """Return the normalized lag factor for one structural component."""
        return 1.0 if lag_s is None or lag_s <= 0 else 1.0 - exp(-max(times[-1], 0.0) / lag_s)

    return LumpedTransientResult(times, final, tuple(values), biot, zeta, c_value, lag(stringer_lag_s),
                                 lag(frame_lag_s), lag(partition_lag_s), lag(floor_lag_s), tuple(diagnostics))


def _root_for_biot(biot: float, lower: float, upper: float) -> float:
    """Solve tan(mu) equals minus mu over Bi within one characteristic interval."""
    if biot <= 1e-10:
        return lower
    left, right = lower + 1e-10, upper - 1e-10
    for _ in range(100):
        middle = (left + right) / 2.0
        f = tan(middle) + middle / biot
        f_left = tan(left) + left / biot
        if abs(f) < 1e-13:
            return middle
        if f_left * f <= 0:
            right = middle
        else:
            left = middle
    return (left + right) / 2.0


def _characteristic_roots(biot: float, max_terms: int = 60) -> tuple[float, ...]:
    """Return adaptive characteristic roots for the insulated series solution."""
    terms: list[float] = []
    for n in range(1, max_terms + 1):
        lower = (n - 0.5) * pi
        upper = n * pi
        terms.append(_root_for_biot(biot, lower, upper))
        if n >= 3 and abs(terms[-1] - (lower + 1e-10)) < 1e-8 and biot < 1e-9:
            continue
    return tuple(terms)


def solve_transient_insulated_series(delta_temperature_k: float | None = None, time_s: float | Sequence[float] = 0.0,
                                     thickness_m: float = 0.05, conductivity_w_m_k: float = 0.04,
                                     density_kg_m3: float = 100.0, specific_heat_j_kg_k: float = 900.0,
                                     h_w_m2_k: float = 12.0, *, dt_s: float | None = None,
                                     initial_delta_t_k: float = 0.0, equipment_heat_capacity_j_k: float = 0.0,
                                     effective_diffusivity_m2_s: float | None = None, cooling_capacity_w: float = 0.0,
                                     **kwargs: Any) -> InsulatedSeriesResult:
    """Solve the insulated-wall eigenfunction response with adaptive root truncation."""
    delta = float(delta_temperature_k if delta_temperature_k is not None else kwargs.get("delta_T_k", 0.0))
    if thickness_m <= 0 or conductivity_w_m_k <= 0 or density_kg_m3 <= 0 or specific_heat_j_kg_k <= 0 or h_w_m2_k <= 0:
        raise ValueError("wall properties must be positive")
    alpha = float(effective_diffusivity_m2_s if effective_diffusivity_m2_s is not None else conductivity_w_m_k / (density_kg_m3 * specific_heat_j_kg_k))
    biot = h_w_m2_k * thickness_m / conductivity_w_m_k
    times = _times(time_s, dt_s)
    roots = _characteristic_roots(biot)
    xi = tuple(root * root for root in roots)
    coefficients = tuple(4.0 * sin(root) / (2.0 * root + sin(2.0 * root)) for root in roots)
    values: list[float] = []
    for current in times:
        fo = alpha * current / max(thickness_m * thickness_m, 1e-30)
        series = sum(coefficient * exp(-root_sq * fo) for coefficient, root_sq in zip(coefficients, xi, strict=True))
        # Centerline temperature rise in a wall exposed on both sides.
        response = delta * max(0.0, 1.0 - series)
        values.append(initial_delta_t_k + response)
    A = equipment_heat_capacity_j_k / max(density_kg_m3 * specific_heat_j_kg_k * thickness_m, 1e-30)
    B = cooling_capacity_w / max(h_w_m2_k * thickness_m * max(abs(delta), 1e-12), 1e-30)
    psi = 0.0913 * A + (0.7829 / xi[0] if xi else 0.0)
    return InsulatedSeriesResult(times, values[-1], tuple(values), biot, alpha * times[-1] / (thickness_m * thickness_m),
                                 roots, xi, coefficients, A, B, psi, len(roots), ())


def _thomas(diagonal: list[float], lower: list[float], upper: list[float], rhs: list[float]) -> list[float]:
    """Solve a tridiagonal linear system using the Thomas algorithm."""
    n = len(diagonal)
    if n == 0:
        return []
    c = [0.0] * n
    d = [0.0] * n
    c[0] = upper[0] / diagonal[0] if n > 1 else 0.0
    d[0] = rhs[0] / diagonal[0]
    for i in range(1, n):
        denominator = diagonal[i] - lower[i] * c[i - 1]
        c[i] = upper[i] / denominator if i < n - 1 else 0.0
        d[i] = (rhs[i] - lower[i] * d[i - 1]) / denominator
    result = [0.0] * n
    result[-1] = d[-1]
    for i in range(n - 2, -1, -1):
        result[i] = d[i] - c[i] * result[i + 1]
    return result


def solve_transient_implicit_fdm(layers: Sequence[Mapping[str, Any]], profile_points: Sequence[Mapping[str, Any]],
                                 cabin_heat_capacity_j_k: float, *, spatial_nodes: int = 12, dt_s: float = 60.0,
                                 initial_cabin_temperature_c: float | None = None,
                                 inside_h_w_m2_k: float = 12.354, area_m2: float = 1.0,
                                 **kwargs: Any) -> FdmTransientResult:
    """Advance a multilayer wall and cabin air with backward Euler and Thomas solves."""
    if spatial_nodes < 2 or dt_s <= 0 or cabin_heat_capacity_j_k <= 0 or inside_h_w_m2_k <= 0 or area_m2 <= 0:
        raise ValueError("spatial_nodes, dt_s, heat capacity, h, and area must be positive")
    if not profile_points:
        raise ValueError("profile_points must not be empty")
    normalized_layers = []
    for layer in layers:
        thickness = float(layer.get("thickness_m", 0.0))
        conductivity = float(layer.get("conductivity_w_m_k", 0.0))
        density = float(layer.get("density_kg_m3", 0.0))
        capacity = float(layer.get("specific_heat_j_kg_k", 0.0))
        if thickness <= 0 or conductivity <= 0 or density <= 0 or capacity <= 0:
            raise ValueError("each FDM layer requires positive thickness, conductivity, density, and specific heat")
        normalized_layers.append((thickness, conductivity, density, capacity))
    total_thickness = sum(item[0] for item in normalized_layers)
    dx = total_thickness / spatial_nodes
    conductivity = sum(item[1] * item[0] for item in normalized_layers) / total_thickness
    volumetric_capacity = sum(item[2] * item[3] * item[0] for item in normalized_layers) / total_thickness
    profile = sorted((dict(point) for point in profile_points), key=lambda point: float(point.get("time_s", 0.0)))
    start_time = float(profile[0].get("time_s", 0.0))
    end_time = float(profile[-1].get("time_s", start_time))
    count = max(1, int(round((end_time - start_time) / dt_s)))
    times = [start_time + i * dt_s for i in range(count + 1)]
    if times[-1] < end_time:
        times.append(end_time)
    elif times[-1] > end_time:
        times[-1] = end_time

    def interpolate(time_value: float, key: str, default: float) -> float:
        """Linearly interpolate one profile scalar."""
        if time_value <= float(profile[0].get("time_s", start_time)):
            return float(profile[0].get(key, default))
        for left, right in zip(profile, profile[1:], strict=True):
            t0, t1 = float(left.get("time_s", 0.0)), float(right.get("time_s", 0.0))
            if t0 <= time_value <= t1:
                weight = 0.0 if t1 == t0 else (time_value - t0) / (t1 - t0)
                return float(left.get(key, default)) * (1.0 - weight) + float(right.get(key, default)) * weight
        return float(profile[-1].get(key, default))

    cabin = initial_cabin_temperature_c
    if cabin is None:
        cabin = interpolate(start_time, "cabin_temp_c", interpolate(start_time, "ambient_temp_c", 20.0))
    wall = [cabin for _ in range(spatial_nodes)]
    cabin_history = [float(cabin)]
    wall_history = [tuple(wall)]
    for current, next_time in zip(times, times[1:]):
        step = next_time - current
        ambient = interpolate(next_time, "ambient_temp_c", cabin)
        internal = interpolate(next_time, "internal_heat_w", 0.0)
        r = conductivity * step / max(volumetric_capacity * dx * dx, 1e-30)
        diagonal = [1.0 + 2.0 * r for _ in range(spatial_nodes)]
        lower = [-r for _ in range(spatial_nodes)]
        upper = [-r for _ in range(spatial_nodes)]
        rhs = list(wall)
        rhs[0] += r * ambient
        rhs[-1] += r * cabin
        diagonal[0] = 1.0 + r + inside_h_w_m2_k * area_m2 * step / max(volumetric_capacity * dx * area_m2, 1e-30)
        rhs[0] += inside_h_w_m2_k * area_m2 * step * cabin / max(volumetric_capacity * dx * area_m2, 1e-30)
        wall = _thomas(diagonal, lower, upper, rhs)
        heat_to_cabin = inside_h_w_m2_k * area_m2 * (wall[-1] - cabin)
        cabin = cabin + step * (internal + heat_to_cabin) / cabin_heat_capacity_j_k
        cabin_history.append(float(cabin))
        wall_history.append(tuple(float(value) for value in wall))
    peak = max(cabin_history)
    peak_index = cabin_history.index(peak)
    return FdmTransientResult(tuple(times), tuple(cabin_history), tuple(dict(point) for point in profile), tuple(wall_history),
                              peak, times[peak_index], spatial_nodes, dt_s, ())

