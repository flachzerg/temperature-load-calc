"""Coupled multi-air-gap thermal resistance solver."""

from __future__ import annotations

from dataclasses import asdict, dataclass, replace
from math import isfinite
from typing import Any, Callable, Mapping

from ...handoff import air_h, fin_efficiency, radiative_h
from .layers import LayerSpec, LayerStack, resolve_stack


@dataclass(frozen=True)
class GapIteration:
    """One synchronous update of every air gap."""

    iteration: int
    gap_id: str
    thickness_m: float
    hot_temperature_c: float
    cold_temperature_c: float
    h_conv_w_m2_k: float
    h_rad_w_m2_k: float
    r_gap_m2_k_w: float
    delta_r_m2_k_w: float
    grashof: float
    nusselt: float


@dataclass(frozen=True)
class GapSolveResult:
    """Complete series-stack solution and audit trace."""

    total_resistance_m2_k_w: float
    heat_flux_w_m2: float
    interface_temperatures_c: tuple[float, ...]
    layer_resistances_m2_k_w: tuple[float, ...]
    gap_resistances_m2_k_w: Mapping[str, float]
    iterations: tuple[GapIteration, ...]
    iteration_rounds: tuple[tuple[GapIteration, ...], ...]
    converged: bool
    heat_flux_conservation_residual_w_m2: float
    diagnostics: tuple[str, ...] = ()

    @property
    def q_w_m2(self) -> float:
        """Alias for heat flux."""
        return self.heat_flux_w_m2

    @property
    def interface_temperatures(self) -> tuple[float, ...]:
        """Alias for interface temperatures in degrees Celsius."""
        return self.interface_temperatures_c

    @property
    def heat_flux_residual_w_m2(self) -> float:
        """Alias for the conservation residual."""
        return self.heat_flux_conservation_residual_w_m2

    def to_dict(self) -> dict[str, Any]:
        """Serialize the result and traces."""
        return asdict(self)

    def __getitem__(self, key: str) -> Any:
        """Provide mapping-style access for audit consumers."""
        return self.to_dict()[key]

    def get(self, key: str, default: Any = None) -> Any:
        """Provide ``dict.get`` compatibility."""
        return self.to_dict().get(key, default)


def _solid_resistance(layer: LayerSpec, fin_height_m: float, default_surface_h_w_m2_k: float) -> float:
    """Return a layer's deterministic resistance with explicit physical validation."""
    if layer.kind == "equivalent_resistance":
        r = float(layer.resistance_m2_k_w or 0.0)
        if not isfinite(r) or r < 0:
            raise ValueError(f"layer {layer.id} requires finite non-negative resistance_m2_k_w")
        return r
    thickness = fin_height_m if layer.kind == "fin" and layer.thickness_mode == "derived" else layer.thickness_m
    if thickness <= 0:
        return 0.0
    conductivity = layer.conductivity_w_m_k
    if conductivity is None or not isfinite(conductivity) or conductivity <= 0:
        raise ValueError(f"layer {layer.id} requires positive finite conductivity_w_m_k")
    if layer.kind == "fin":
        surface_h = float(layer.metadata.get("surface_h_w_m2_k", default_surface_h_w_m2_k))
        if not isfinite(surface_h) or surface_h <= 0:
            raise ValueError(f"fin layer {layer.id} requires positive surface_h_w_m2_k")
        web_thickness = max(layer.thickness_m, 1e-6)
        _, efficiency = fin_efficiency(surface_h, web_thickness, thickness, float(conductivity))
        return 1.0 / max(surface_h * efficiency, 1e-12)
    return thickness / float(conductivity)


def _interface_temperatures(
    layers: tuple[LayerSpec, ...], resistances: tuple[float, ...], outer_c: float, inner_c: float,
) -> tuple[float, ...]:
    """Return temperatures at every layer boundary for a series path."""
    total = sum(resistances)
    if total <= 0:
        return (outer_c,) + tuple(inner_c for _ in layers)
    q = (outer_c - inner_c) / total
    result = [outer_c]
    current = outer_c
    for resistance in resistances:
        current -= q * resistance
        result.append(current)
    result[-1] = inner_c
    return tuple(result)


def solve_gap_stack(
    stack: LayerStack,
    outer_temperature_c: float,
    inner_temperature_c: float,
    *,
    emissivity: float = 0.5,
    tolerance_r_m2_k_w: float = 1e-7,
    max_iterations: int = 60,
    fin_height_m: float = 0.0,
    surface_h_w_m2_k: float = 12.354,
    gap_transfer: Callable[[float, float, float, float], tuple[float, float, float, float]] | None = None,
) -> GapSolveResult:
    """Solve any number of air gaps with synchronous resistance iteration."""
    if max_iterations <= 0:
        raise ValueError("max_iterations must be positive")
    if not (isfinite(outer_temperature_c) and isfinite(inner_temperature_c)):
        raise ValueError("boundary temperatures must be finite")
    raw_layers = tuple(layer for layer in stack.layers if layer.enabled and stack.enabled)
    diagnostics: list[str] = []
    needs_geometry = stack.net_clearance_m > 0 or any(
        layer.thickness_mode in {"compressible", "residual", "derived"} for layer in raw_layers
    )
    if needs_geometry and raw_layers:
        resolved = resolve_stack(stack, fin_height_m=fin_height_m)
        if not resolved.valid:
            raise ValueError(f"stack {stack.id}: geometry violates net clearance (C < 0)")
        resolved_by_id = {row["id"]: row for row in resolved.resolved_layers}
        effective_layers: list[LayerSpec] = []
        for layer in raw_layers:
            row = resolved_by_id.get(layer.id)
            if row is None or layer.kind == "fin":
                effective_layers.append(layer)
            else:
                effective_layers.append(replace(layer, thickness_m=float(row["thickness_m"])))
        layers = tuple(effective_layers)
        diagnostics.extend(resolved.diagnostics)
    else:
        layers = raw_layers

    gaps = {layer.id: layer for layer in layers if layer.kind == "air_gap" and layer.thickness_m > 0}
    base_resistances = tuple(
        0.0 if layer.id in gaps else _solid_resistance(layer, fin_height_m, surface_h_w_m2_k)
        for layer in layers
    )
    gap_resistances: dict[str, float] = {gap_id: 0.0 for gap_id in gaps}
    rounds: list[tuple[GapIteration, ...]] = []
    converged = True

    def eval_gap(layer: LayerSpec, hot: float, cold: float) -> tuple[float, float, float, float]:
        if gap_transfer is None:
            h_conv, gr, nu = air_h(layer.thickness_m, hot - cold)
            h_rad = radiative_h(hot, cold, emissivity)
            return h_conv, gr, nu, h_rad
        return gap_transfer(layer.thickness_m, hot, cold, emissivity)

    if gaps:
        for iteration in range(1, max_iterations + 1):
            resistances = tuple(gap_resistances.get(layer.id, base_resistances[i]) for i, layer in enumerate(layers))
            interfaces = _interface_temperatures(layers, resistances, outer_temperature_c, inner_temperature_c)
            updates: dict[str, float] = {}
            round_rows: list[GapIteration] = []
            for index, layer in enumerate(layers):
                if layer.id not in gaps:
                    continue
                hot = interfaces[index]
                cold = interfaces[index + 1]
                h_conv, gr, nu, h_rad = eval_gap(layer, hot, cold)
                conductance = h_conv + h_rad
                if not isfinite(conductance) or conductance <= 0:
                    raise ValueError(f"air gap {layer.id} produced non-positive conductance")
                new_r = 1.0 / conductance
                old_r = gap_resistances[layer.id]
                updates[layer.id] = new_r
                round_rows.append(GapIteration(iteration=iteration, gap_id=layer.id,
                                               thickness_m=layer.thickness_m,
                                               hot_temperature_c=hot, cold_temperature_c=cold,
                                               h_conv_w_m2_k=h_conv, h_rad_w_m2_k=h_rad,
                                               r_gap_m2_k_w=new_r, delta_r_m2_k_w=new_r - old_r,
                                               grashof=gr, nusselt=nu))
            rounds.append(tuple(round_rows))
            gap_resistances = updates
            if max(abs(row.delta_r_m2_k_w) for row in round_rows) < tolerance_r_m2_k_w:
                break
        else:
            converged = False
            diagnostics.append("air-gap iteration did not converge within max_iterations")
    else:
        diagnostics.append("analytic_no_gap_path")

    resistances = tuple(gap_resistances.get(layer.id, base_resistances[i]) for i, layer in enumerate(layers))
    total = sum(resistances)
    if layers and total <= 0:
        raise ValueError(f"stack {stack.id} produced non-positive total thermal resistance")
    q = 0.0 if total <= 0 else (outer_temperature_c - inner_temperature_c) / total
    interfaces = _interface_temperatures(layers, resistances, outer_temperature_c, inner_temperature_c)

    # Independent per-layer flux conservation check using final converged interface temperatures.
    layer_residuals: list[float] = []
    for index, layer in enumerate(layers):
        t_left, t_right = interfaces[index], interfaces[index + 1]
        if layer.id in gaps:
            h_conv, _, _, h_rad = eval_gap(layer, t_left, t_right)
            q_layer = (h_conv + h_rad) * (t_left - t_right)
            layer_residuals.append(abs(q_layer - q))
        elif resistances[index] > 0:
            q_layer = (t_left - t_right) / resistances[index]
            layer_residuals.append(abs(q_layer - q))
    residual = max(layer_residuals, default=0.0)

    return GapSolveResult(total_resistance_m2_k_w=total, heat_flux_w_m2=q,
                          interface_temperatures_c=interfaces,
                          layer_resistances_m2_k_w=resistances,
                          gap_resistances_m2_k_w=dict(gap_resistances),
                          iterations=tuple(row for group in rounds for row in group),
                          iteration_rounds=tuple(rounds), converged=converged,
                          heat_flux_conservation_residual_w_m2=residual, diagnostics=tuple(diagnostics))


def solve_stack(*args: Any, **kwargs: Any) -> GapSolveResult:
    """Compatibility alias for :func:`solve_gap_stack`."""
    return solve_gap_stack(*args, **kwargs)
