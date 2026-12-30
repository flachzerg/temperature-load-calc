"""Dynamic floor models with explicit three-factor gating and bounded cavity balance."""

from __future__ import annotations

from dataclasses import dataclass, replace
from math import isfinite, sqrt, tanh
from typing import Any

from ...handoff import _floor_result, air_h, radiative_h
from ...project_io import InputError
from ...workflow_parameters import DEFAULTS
from ...workbench.contracts import Row
from .entities import FloorEntity


@dataclass(frozen=True)
class FloorResult:
    """Auditable result for one floor entity."""

    floor_id: str
    model: str
    floor_active: bool
    status: str
    heat_w: float
    u_w_m2_k: float
    area_m2: float
    active_beam_fields: tuple[str, ...]
    iterations: tuple[dict[str, float], ...] = ()
    diagnostics: tuple[str, ...] = ()
    converged: bool = True
    balance_residual_w: float = 0.0
    panel_w: float | None = None
    beam_w: float = 0.0
    cavity_temp_c: float | None = None

    @property
    def total_w(self) -> float:
        """Return the signed sum of both floor channels."""
        return self.heat_w

    @property
    def effective_u_w_m2_k(self) -> float:
        """Expose the resulting whole-floor coefficient separately from beam perimeter."""
        return self.u_w_m2_k

    def to_dict(self) -> dict[str, Any]:
        """Copy the mutable iteration rows while sharing immutable scalar and tuple fields."""
        return {**vars(self), "iterations": tuple(step.copy() for step in self.iterations),
                "panel_w": self.heat_w - self.beam_w if self.panel_w is None else self.panel_w,
                "total_w": self.total_w, "effective_u_w_m2_k": self.effective_u_w_m2_k}

    def __getitem__(self, key: str) -> Any:
        """Provide mapping-style access for UI and report adapters."""
        return self.to_dict()[key]


def _cavity_conductance(thickness_m: float, t_a: float, t_b: float, emissivity: float) -> float:
    """Evaluate coupled natural-convection and radiation conductance across an air cavity."""
    h_conv, _, _ = air_h(max(thickness_m, 1e-3), t_a - t_b)
    h_rad = radiative_h(t_a, t_b, emissivity)
    return max(h_conv + h_rad, 1e-6)


def _solve_textbook_beam_fin(
    skin_c: float,
    cabin_c: float,
    lower_bay_c: float,
    *,
    h_cabin: float,
    h_lower: float,
    cavity_thickness_m: float,
    emissivity: float,
    u_m: float,
    length_m: float,
    conductivity_w_m_k: float,
    a1_m2: float,
    a2_m2: float,
    a3_m2: float,
    a4_m2: float,
    panel_area_m2: float,
    carpet_r: float,
    insulation_r: float,
    max_iterations: int = 60,
    tolerance_w: float = 1e-6,
    tolerance_c: float = 1e-6,
) -> tuple[float, float, bool, float, tuple[dict[str, float], ...], tuple[str, ...]]:
    """Solve textbook §3.1.1(3)(2) Eq. (3-47)-(3-58) with bounded root-finding.

    Uses Kelvin temperature weights ``T = t + 273.15`` to eliminate 0 °C denominator
    singularities and solves the cavity energy balance ``Phi_as(t_as) = K_c_as * A' * (t_as - t_c)``
    via bounded bisection inside the physical temperature envelope ``[t_min, t_max]``.
    """
    h_gap_panel = _cavity_conductance(cavity_thickness_m, lower_bay_c, cabin_c, emissivity)
    k_ca = 1.0 / (1.0 / max(h_cabin, 1e-12) + carpet_r + insulation_r + 1.0 / h_gap_panel + 1.0 / max(h_lower, 1e-12))
    phi_b1 = k_ca * panel_area_m2 * (lower_bay_c - cabin_c)
    k2 = 1.0 / (1.0 / max(h_lower, 1e-12) + insulation_r)
    fin_area = 2.0 * u_m * length_m
    t_c_k = cabin_c + 273.15
    t_a_k = lower_bay_c + 273.15

    def evaluate(t_as: float) -> tuple[float, float, float, float, float, float, float]:
        """Evaluate the cavity residual and the three fin-area heat fractions."""
        t_as_k = max(1.0, t_as + 273.15)
        h_as = _cavity_conductance(cavity_thickness_m, t_as, cabin_c, emissivity)
        k_c_as = 1.0 / (1.0 / max(h_cabin, 1e-12) + carpet_r + 1.0 / h_as)
        w1 = h_cabin * a1_m2 * t_c_k
        w2 = k2 * a2_m2 * t_a_k
        w3 = h_as * a3_m2 * t_as_k
        w_sum = max(w1 + w2 + w3, 1e-12)
        k_eff = w_sum / max(a1_m2 * t_c_k + a2_m2 * t_a_k + a3_m2 * t_as_k, 1e-12)
        t_eff = (h_cabin * a1_m2 * cabin_c + k2 * a2_m2 * lower_bay_c + h_as * a3_m2 * t_as) / max(
            h_cabin * a1_m2 + k2 * a2_m2 + h_as * a3_m2, 1e-12,
        )
        m_f = sqrt(max(k_eff * u_m / max(conductivity_w_m_k * a4_m2, 1e-12), 0.0))
        ml = m_f * length_m
        eta_f = 1.0 if ml < 1e-9 else tanh(ml) / ml
        phi_t = k_eff * fin_area * eta_f * (skin_c - t_eff)
        phi_as = (w3 / w_sum) * phi_t
        phi_b2 = ((w1 + w3) / w_sum) * phi_t
        residual = phi_as - k_c_as * panel_area_m2 * (t_as - cabin_c)
        return residual, k_eff, t_eff, eta_f, phi_t, phi_as, phi_b2

    t_low = min(skin_c, cabin_c, lower_bay_c)
    t_high = max(skin_c, cabin_c, lower_bay_c)
    if abs(t_high - t_low) <= 1e-12:
        res, k_eff, t_eff, eta_f, phi_t, phi_as, phi_b2 = evaluate(cabin_c)
        row = {"iteration": 1.0, "t_as_c": cabin_c, "k_eff_w_m2_k": k_eff, "t_eff_c": t_eff,
               "eta_f": eta_f, "phi_t_w": phi_t, "phi_as_w": phi_as, "residual_w": res}
        return phi_b1, phi_b2, True, abs(res), (row,), ("textbook_ch3_eq_3_47_to_3_58_kelvin_weighted",)

    f_low = evaluate(t_low)[0]
    f_high = evaluate(t_high)[0]
    if not (isfinite(f_low) and isfinite(f_high)) or (f_low * f_high > 0):
        mid = 0.5 * (t_low + t_high)
        res, k_eff, t_eff, eta_f, phi_t, phi_as, phi_b2 = evaluate(mid)
        row = {"iteration": 1.0, "t_as_c": mid, "k_eff_w_m2_k": k_eff, "t_eff_c": t_eff,
               "eta_f": eta_f, "phi_t_w": phi_t, "phi_as_w": phi_as, "residual_w": res}
        return phi_b1, phi_b2, False, abs(res), (row,), (
            "textbook_ch3_eq_3_47_to_3_58_kelvin_weighted",
            "floor_cavity_energy_balance_out_of_physical_bounds",
        )

    lo, hi = t_low, t_high
    iterations: list[dict[str, float]] = []
    converged = False
    phi_b2 = 0.0
    final_res = float("inf")
    for step in range(1, max_iterations + 1):
        mid = 0.5 * (lo + hi)
        res, k_eff, t_eff, eta_f, phi_t, phi_as, phi_b2 = evaluate(mid)
        if not (isfinite(res) and isfinite(phi_b2)):
            return phi_b1, 0.0, False, float("inf"), tuple(iterations), (
                "textbook_ch3_eq_3_47_to_3_58_kelvin_weighted",
                "floor_cavity_nonfinite",
            )
        iterations.append({
            "iteration": float(step),
            "t_as_c": mid,
            "k_eff_w_m2_k": k_eff,
            "t_eff_c": t_eff,
            "eta_f": eta_f,
            "phi_t_w": phi_t,
            "phi_as_w": phi_as,
            "residual_w": res,
        })
        final_res = abs(res)
        if final_res < tolerance_w or abs(hi - lo) < tolerance_c:
            converged = True
            break
        if (f_low <= 0 and res <= 0) or (f_low >= 0 and res >= 0):
            lo, f_low = mid, res
        else:
            hi = mid

    diagnostics = ["textbook_ch3_eq_3_47_to_3_58_kelvin_weighted"]
    if not converged:
        diagnostics.append("floor_cavity_t_as_did_not_converge")
    return phi_b1, phi_b2, converged, final_res, tuple(iterations), tuple(diagnostics)


def _aircraft_floor(floor: FloorEntity, spec: Row, skin_c: float, cabin_c: float, lower_c: float,
                    h: float, outside_h: float, cavity: float, emissivity: float) -> FloorResult:
    """Solve the selected segment floor with its actual lower-side boundary and layer resistances."""
    from .vnext.schema import BEAM_FIELDS, finite

    area = floor.area_m2
    delta = lower_c - cabin_c
    if floor.model == "specified_u":
        coefficient = spec.get("specified_u_w_m2_k")
        if not finite(coefficient) or coefficient <= 0:
            raise InputError(f"{floor.id}.specified_u_w_m2_k 必须为正数")
        return FloorResult(floor.id, floor.model, True, "solved", area * coefficient * delta,
                           coefficient, area, (), diagnostics=("specified_u",))
    if floor.model == "handoff_wingbox":
        wing = spec["wingbox"]
        deck, ceiling, insulation = spec["deck"], spec["ceiling"], spec["insulation"]
        params = replace(DEFAULTS, floor=replace(DEFAULTS.floor,
            **{k: wing[k] for k in ("length_m", "beam_count", "beam_height_m", "beam_thickness_m",
                                     "beam_spacing_m", "cavity_count", "outside_h_w_m2_k")},
            width_m=area / wing["length_m"], plate_thickness_m=deck["thickness_m"], plate_lambda=deck["conductivity_w_m_k"]),
            wall=replace(DEFAULTS.wall, skin_thickness_m=ceiling["thickness_m"], skin_lambda=ceiling["conductivity_w_m_k"]),
            convection=replace(DEFAULTS.convection, inside_convection_w_m2_k=h,
                               wingbox_effective_emissivity=wing["effective_emissivity"]))
        result = _floor_result(lower_c, cabin_c, insulation["thickness_m"], conductivity=insulation["conductivity_w_m_k"],
                               params=params)
        panel, beam = result["bay_heat_w"], result["fin_heat_w"]
        iterations = tuple(result["iterations"])
        converged = iterations[-1]["accepted"]
        cavity_c = result["panel_c"]
        residual = abs((lower_c - cavity_c) * area / result["r_ext"] - panel - beam)
        used = ("beam_count", "beam_thickness_m", "beam_height_m")
        diagnostics = ("handoff_wingbox",)
    else:
        beam_data = spec.get("beam", {})
        for key in ("count", *BEAM_FIELDS):
            value = beam_data.get(key)
            if not finite(value) or value <= 0 or (key == "count" and type(value) is not int):
                raise InputError(f"{floor.id}.beam.{key} 必须为正数")

        def resistance(key: str) -> float:
            """Use only layers switched on in this floor section."""
            layer = spec[key]
            return layer["thickness_m"] / layer["conductivity_w_m_k"] if layer["enabled"] else 0.

        count = beam_data["count"]
        # Solve one of N identical bays. Its share of panel area and fin are both counted once.
        panel, beam, converged, residual, iterations, diagnostics = _solve_textbook_beam_fin(
            skin_c, cabin_c, lower_c, h_cabin=h, h_lower=outside_h, cavity_thickness_m=cavity,
            emissivity=emissivity, u_m=beam_data["perimeter_m"], length_m=beam_data["fin_length_m"],
            conductivity_w_m_k=beam_data["conductivity_w_m_k"], a1_m2=beam_data["top_area_m2"],
            a2_m2=beam_data["bottom_area_m2"], a3_m2=beam_data["side_area_m2"], a4_m2=beam_data["conduction_area_m2"],
            panel_area_m2=area / count, carpet_r=resistance("deck") + resistance("felt"),
            insulation_r=resistance("ceiling") + resistance("insulation"), tolerance_w=1e-7 / count, tolerance_c=1e-11)
        panel, beam, residual = panel * count, beam * count, residual * count
        cavity_c = iterations[-1]["t_as_c"] if iterations else None
        used = BEAM_FIELDS
    total = panel + beam
    return FloorResult(floor.id, floor.model, True, "solved" if converged else "unconverged", total,
                       total / (area * delta) if delta else 0., area, used, iterations, diagnostics,
                       converged, residual, panel, beam, cavity_c)


def solve_floor(
    floor: FloorEntity,
    ambient_temperature_c: float,
    cabin_temperature_c: float,
    *,
    inside_h_w_m2_k: float = 12.354,
    outside_h_w_m2_k: float = 5.0,
    cavity_thickness_m: float = 0.15,
    lower_bay_temperature_c: float | None = None,
    emissivity: float = 0.5,
    aircraft_floor: Row | None = None,
) -> FloorResult:
    """Solve a gated floor using one of the supported model identifiers."""
    if not floor.floor_active:
        return FloorResult(floor.id, floor.model, False, "skipped", 0.0, 0.0, floor.area_m2, (), diagnostics=("floor_gate_closed",))
    if not (isfinite(floor.area_m2) and isfinite(ambient_temperature_c) and isfinite(cabin_temperature_c)):
        raise ValueError(f"floor {floor.id} requires finite temperatures and area_m2")
    if floor.area_m2 < 0:
        raise ValueError(f"floor {floor.id} area_m2 must be non-negative")
    area = float(floor.area_m2)
    if area <= 0.0:
        return FloorResult(floor.id, floor.model, True, "skipped", 0.0, 0.0, 0.0, (), diagnostics=("zero_floor_area",))
    delta = ambient_temperature_c - cabin_temperature_c
    if floor.model in {"specified_u", "layered_beam", "handoff_wingbox"}:
        lower_c = ambient_temperature_c if lower_bay_temperature_c is None else lower_bay_temperature_c
        return _aircraft_floor(floor, aircraft_floor or {}, ambient_temperature_c, cabin_temperature_c, lower_c,
                               inside_h_w_m2_k, outside_h_w_m2_k, cavity_thickness_m, emissivity)
    if floor.model == "specified_u_v1":
        specified_u = floor.beam_u if floor.beam_u is not None else floor.u
        if specified_u is None or not isfinite(specified_u) or specified_u < 0:
            raise ValueError("specified_u_v1 requires finite non-negative beam_u")
        q = specified_u * area * delta
        return FloorResult(floor.id, floor.model, True, "solved", q, specified_u, area,
                           ("u", "beam_u"), diagnostics=("specified_u",))
    if floor.model not in {"double_cavity_fin_v1", "layered_floor_v1"}:
        raise ValueError(f"unsupported floor model {floor.model!r}")
    if floor.insulation_m < 0 or (floor.insulation_m > 0 and floor.insulation_conductivity_w_m_k <= 0):
        raise ValueError(f"floor {floor.id} has invalid insulation geometry or conductivity")
    if floor.carpet_enabled and (floor.carpet_thickness_m < 0 or (floor.carpet_thickness_m > 0 and floor.carpet_conductivity_w_m_k <= 0)):
        raise ValueError(f"floor {floor.id} has invalid carpet geometry or conductivity")

    h_gap = _cavity_conductance(cavity_thickness_m, ambient_temperature_c, cabin_temperature_c, emissivity)
    cavity_r = 1.0 / h_gap + 1.0 / max(outside_h_w_m2_k, 1e-12)
    insulation_r = floor.insulation_m / floor.insulation_conductivity_w_m_k if floor.insulation_m > 0 else 0.0
    carpet_r = floor.carpet_thickness_m / floor.carpet_conductivity_w_m_k if floor.carpet_enabled and floor.carpet_thickness_m > 0 else 0.0
    base_r = cavity_r + insulation_r + carpet_r + 1.0 / max(inside_h_w_m2_k, 1e-12)
    active_fields: list[str] = []
    beam_area = 0.0
    beam_r = base_r
    beam_u = floor.beam_u if floor.beam_u is not None else floor.u
    beam_length = floor.beam_length_m if floor.beam_length_m is not None else floor.L
    beam_lambda = floor.beam_conductivity_w_m_k if floor.beam_conductivity_w_m_k is not None else floor.lambda_
    beam_areas = tuple(getattr(floor, name) if getattr(floor, name) is not None else getattr(floor, alias)
                       for name, alias in (("a1_m2", "A1"), ("a2_m2", "A2"), ("a3_m2", "A3"), ("a4_m2", "A4")))
    a1, a2, a3, a4 = beam_areas
    if (
        floor.model == "double_cavity_fin_v1"
        and beam_u and beam_length and beam_lambda
        and a1 is not None and a2 is not None and a3 is not None and a4 is not None
        and a4 > 0
    ):
        lower_c = ambient_temperature_c if lower_bay_temperature_c is None else lower_bay_temperature_c
        phi_b1, phi_b2, converged, residual_w, iterations, diagnostics = _solve_textbook_beam_fin(
            ambient_temperature_c,
            cabin_temperature_c,
            lower_c,
            h_cabin=inside_h_w_m2_k,
            h_lower=outside_h_w_m2_k,
            cavity_thickness_m=cavity_thickness_m,
            emissivity=emissivity,
            u_m=float(beam_u),
            length_m=float(beam_length),
            conductivity_w_m_k=float(beam_lambda),
            a1_m2=float(a1),
            a2_m2=float(a2),
            a3_m2=float(a3),
            a4_m2=float(a4),
            panel_area_m2=area,
            carpet_r=carpet_r,
            insulation_r=insulation_r,
        )
        q = phi_b1 + phi_b2
        status = "solved" if converged and isfinite(q) else "unconverged"
        u_eff = 0.0 if not converged or not isfinite(q) or area <= 0 or not delta else q / (area * delta)
        used = ("u", "beam_u", "L", "beam_length_m", "lambda", "beam_conductivity_w_m_k",
                "A1", "a1_m2", "A2", "a2_m2", "A3", "a3_m2", "A4", "a4_m2")
        if floor.carpet_enabled:
            used = (*used, "carpet_enabled")
        return FloorResult(
            floor.id, floor.model, True, status, q if converged and isfinite(q) else 0.0, u_eff, area,
            used, iterations=iterations, diagnostics=diagnostics, converged=converged, balance_residual_w=residual_w,
            panel_w=phi_b1, beam_w=phi_b2, cavity_temp_c=iterations[-1]["t_as_c"] if iterations else None,
        )
    if floor.model == "layered_floor_v1" and beam_u is not None:
        if not isfinite(beam_u) or beam_u < 0:
            raise ValueError(f"floor {floor.id} beam_u must be non-negative")
        active_fields.extend(("u", "beam_u"))
        beam_area = area * min(1.0, float(beam_u))
        # Structural beam bridges across the insulation layer rather than sharing insulation_r.
        bridge_r = (float(beam_length) / float(beam_lambda)) if (beam_length and beam_lambda and beam_lambda > 0) else 0.0
        beam_r = cavity_r + carpet_r + 1.0 / max(inside_h_w_m2_k, 1e-12) + bridge_r
    elif floor.model == "double_cavity_fin_v1" and beam_length and beam_lambda:
        active_fields.extend(name for name, value in zip(("A1", "A2", "A3", "A4"), beam_areas) if value is not None)
        active_fields.extend(("L", "lambda", "beam_length_m", "beam_conductivity_w_m_k"))
        beam_area = sum(max(0.0, float(value or 0.0)) for value in beam_areas[:3])
        beam_area = min(area, beam_area if beam_area > 0 else area)
        beam_r = cavity_r + carpet_r + 1.0 / max(inside_h_w_m2_k, 1e-12) + float(beam_length) / max(float(beam_lambda), 1e-12)
    if floor.model == "layered_floor_v1" and floor.carpet_enabled:
        active_fields.append("carpet_enabled")
    panel_area = max(0.0, area - beam_area)
    q = panel_area * delta / max(base_r, 1e-12) + beam_area * delta / max(beam_r, 1e-12)
    u = 0.0 if area <= 0 else q / (area * delta) if delta else 0.0
    return FloorResult(floor.id, floor.model, True, "solved", q, u, area,
                       tuple(dict.fromkeys(active_fields)), diagnostics=("parallel_beam_and_panel_paths",),
                       beam_w=beam_area * delta / max(beam_r, 1e-12))


def solve_floors(
    floors: tuple[FloorEntity, ...],
    ambient_temperature_c: float,
    cabin_temperature_c: float,
    **kwargs: Any,
) -> dict[str, FloorResult]:
    """Solve multiple floor instances and retain results by stable ID."""
    return {floor.id: solve_floor(floor, ambient_temperature_c, cabin_temperature_c, **kwargs) for floor in floors}
