"""Assemble signed steady-state thermal loads and their calculation records."""

from collections.abc import Callable
from dataclasses import dataclass
from math import fsum, isclose, prod

from .thermal import (
    AIR_CP,
    AIR_GAMMA,
    AIR_GAS_CONSTANT,
    CELSIUS_ZERO_K,
    SIGMA,
    TURBULENT_RECOVERY,
    Iteration,
    PathResult,
    SolverSettings,
    ThermalError,
    active_fins,
    exterior_inputs,
    fin_properties,
    radiative_coefficient,
    recovery_temperature,
    solve_path,
    solve_skin,
    solve_surface,
    speed_to_mach,
)


LOAD_NAMES = (
    "wall", "glazing", "partition", "floor", "solar", "radiation",
    "personnel", "equipment", "leakage", "anti_ice",
)

NU_FORMULAS = {
    "(3-15)": "Nu′ = 1",
    "(3-16)": "Nu′ = 0.18(Gr′)^(1/4)(δ/h)^(1/9)",
    "(3-17)": "Nu′ = 0.065(Gr′)^(1/3)(δ/h)^(1/9)",
    "(3-19)": "Nu′ = 0.195(Gr′)^(1/4)",
    "(3-20)": "Nu′ = 0.068(Gr′)^(1/3)",
}


@dataclass(frozen=True)
class WallAreas:
    """Gross wall area less glass and the union of the frame and stringer bases."""

    gross: float
    glazing: float
    footprints: float
    overlap: float
    ordinary: float

    @property
    def opaque(self) -> float:
        """Return the exterior skin area used in the opaque thermal balance."""
        return self.gross - self.glazing


@dataclass(frozen=True)
class RadiationBalance:
    """Receiving-surface energy exchange relative to its conductive baseline."""

    source_c: float
    baseline_w: float
    iterations: list[Iteration]
    receiving_path: PathResult | None

    @property
    def increment_w(self) -> float:
        """Return the added room-air heat after closing the receiving node."""
        return self.iterations[-1]["air_w"] - self.baseline_w


def calculate_case(aircraft: dict, scenario: dict) -> dict:
    """Calculate signed heat gains and independent heating and cooling per controlled zone.

    The caller supplies a validated aircraft and one scenario with resolved solar
    inputs. Positive loads add heat to zone air. Partition loads cancel across zones.
    """
    settings = SolverSettings(**scenario.get("solver", {}))
    zones = {zone["id"]: zone for zone in aircraft["zones"]}
    overrides = scenario.get("zone_overrides", {})
    results = {}
    for zone_id, zone in zones.items():
        override = overrides.get(zone_id, {})
        results[zone_id] = _calculate_zone(zone, scenario, override, settings)
    for partition in aircraft.get("partitions", []):
        _partition_load(partition, zones, results, settings)
    for result in results.values():
        _finish_zone(result)
    return {
        "scenario_id": scenario["id"], "label": scenario["label"], "mode": scenario["mode"],
        "altitude_m": scenario["altitude_m"], "ambient_c": scenario["ambient_c"],
        "zones": list(results.values()),
        "total_w": fsum(result["total_w"] for result in results.values()),
        "cooling_w": fsum(result["cooling_w"] for result in results.values()),
        "heating_w": fsum(result["heating_w"] for result in results.values()),
    }


def _step(
    step_id: str, section: str, title: str, reference: str, formula: str,
    substitution: str, value: float, unit: str, *, iterations: list[Iteration] | None = None,
) -> dict:
    """Create the shared calculation trace record for reports and the local UI."""
    result = {
        "id": step_id, "section": section, "title": title, "reference": reference,
        "formula": formula, "substitution": substitution, "value": value, "unit": unit,
    }
    if iterations is not None:
        result["iterations"] = iterations
    return result


def _wall_areas(zone: dict) -> WallAreas:
    """Deduct window area and the union of fin footprints from the gross wall."""
    wall = zone["wall"]
    gross = wall["area_m2"]
    glazing = fsum(window["count"] * window["area_m2"] for window in zone.get("glazing", []))
    enabled, overlap = active_fins(wall)
    footprints = fsum(fin["count"] * fin["span_m"] * fin["base_width_m"] for fin in enabled)
    ordinary = fsum((gross, -glazing, -footprints, overlap))
    if ordinary < 0 and isclose(gross, glazing + footprints - overlap, rel_tol=0.0, abs_tol=1e-9):
        ordinary = 0.0
    if overlap > footprints or glazing > gross or ordinary < 0:
        raise ThermalError(
            f"Zone {zone['id']!r}: inconsistent wall areas gross={gross}, glazing={glazing}, "
            f"fin footprints={footprints}, overlap={overlap} m²"
        )
    return WallAreas(gross, glazing, footprints, overlap, ordinary)


def _calculate_zone(zone: dict, scenario: dict, override: dict, settings: SolverSettings) -> dict:
    """Resolve a zone's boundary and compute independent branches before partition assignment."""
    zone_id = zone["id"]
    label = f"Scenario {scenario['id']!r}, zone {zone_id!r}"
    cabin = override.get("cabin_c", scenario["cabin_c"])
    h_inside = zone["h_inside_w_m2_k"]
    wall = zone["wall"]
    areas = _wall_areas(zone)
    enabled, _ = active_fins(wall)
    fins = [(fin, fin_properties(fin, h_inside)) for fin in enabled]
    fin_conductance = fsum(values[-1] for _, values in fins)
    radiation = zone.get("inner_radiation")
    insulated_area, source_wall_area, receiver_area = _surface_areas(areas.ordinary, radiation, label)
    source_conductance = h_inside * source_wall_area

    def skin_heat(skin_c: float) -> float:
        """Evaluate the opaque paths during the exterior skin solve."""
        opaque = solve_path(wall["layers"], insulated_area, skin_c, cabin, settings,
                            h_right=h_inside, label=label, trial=True)
        exchange = _inner_radiation(zone, insulated_area, receiver_area, opaque, skin_c, cabin, settings, label, trial=True)
        exchange_skin_w = 0.0
        if exchange is not None:
            final = exchange.iterations[-1]
            exchange_skin_w = final["skin_flux_w"] - exchange.baseline_w
            if source_wall_area:
                exchange_skin_w += final["radiation_w"]
        return fsum((opaque.heat_w, (fin_conductance + source_conductance) * (skin_c - cabin), exchange_skin_w))

    bounds = [cabin]
    if radiation and radiation.get("source_c") is not None:
        bounds.append(radiation["source_c"])
    skin, steps = _boundary(scenario, areas.opaque, bounds, skin_heat, settings, label)
    loads = dict.fromkeys(LOAD_NAMES, 0.0)
    steps.append(_step(
        "wall.area", "wall", "普通外壁净面积", "公式文档 §3.1，印刷页 64–66",
        "A_普通 = A_毛壁 − A_窗 − (Σ N_f b_f w_f − A_交叠)",
        f"{areas.gross:.12g} m² − {areas.glazing:.12g} m² − ({areas.footprints:.12g} m² − {areas.overlap:.12g} m²)",
        areas.ordinary, "m²",
    ))
    wall_result = _record_path(
        steps, "wall.ordinary", "wall", "普通绝热外壁", wall["layers"], insulated_area,
        skin, cabin, settings, h_right=h_inside, label=label,
    )
    source_heat_w = source_conductance * (skin - cabin)
    if source_wall_area:
        steps.extend([
            _step("wall.insulated.area", "wall", "普通绝热外壁面积", "教材例 3-1，印刷页 85–86",
                  "A_绝热 = A_普通 − A_u", f"{areas.ordinary:.12g} m² − {source_wall_area:.12g} m²", insulated_area, "m²"),
            _step("wall.uninsulated.heat", "wall", "非绝热壁面对流", "教材 (3-6) 与例 3-1，印刷页 65、85–86",
                  "Φ_u = h_c A_u(t_s − t_c)",
                  f"{h_inside:.12g} W/(m²·K) × {source_wall_area:.12g} m² × ({skin:.12g} − {cabin:.12g}) K",
                  source_heat_w, "W"),
        ])
    fin_heats = [_record_fin(steps, index, fin, values, h_inside, skin, cabin)
                 for index, (fin, values) in enumerate(fins, 1)]
    wall_heats = [wall_result.heat_w, source_heat_w, *fin_heats]
    loads["wall"] = fsum(wall_heats)
    steps.append(_step(
        "wall.total", "wall", "舱外壁传热合计", "教材 (3-11)–(3-12)，印刷页 66",
        "Φ_W = Φ_绝热 + Φ_u + Σ Φ_f", _sum_terms(wall_heats), loads["wall"], "W",
    ))
    _record_glazing(steps, loads, zone.get("glazing", []), scenario, skin, cabin, h_inside, settings, label,
                    projection_overrides=override.get("window_projection_m2", {}))
    _record_floor(steps, loads, zone, scenario, override, cabin, settings, label)
    _record_radiation(steps, loads, zone, insulated_area, receiver_area, wall_result, skin, cabin, settings, label)
    _record_internal(steps, loads, zone, override, cabin, label)
    return {
        "zone_id": zone_id, "name": zone["name"], "skin_c": skin, "cabin_c": cabin,
        "loads_w": loads, "steps": steps,
    }


def _surface_areas(ordinary: float, radiation: dict | None, label: str) -> tuple[float, float, float]:
    """Allocate ordinary wall area to insulated and skin-connected source surfaces."""
    if not radiation:
        return ordinary, 0.0, 0.0
    source = radiation["source_area_m2"] if radiation.get("source_c") is None else 0.0
    receiving = radiation["receiver_area_m2"]
    occupied = fsum((source, receiving))
    insulated = max(ordinary - source, 0.0)
    if occupied > ordinary + 1e-9 or (receiving and not insulated):
        raise ThermalError(
            f"{label}: radiation source wall area {source} m² and receiver area {receiving} m² "
            f"must fit within the ordinary wall area {ordinary} m²"
        )
    return insulated, min(source, ordinary), min(receiving, insulated)


def _boundary(
    scenario: dict, opaque_area: float, thermal_bounds: list[float],
    structural_heat: Callable[[float], float], settings: SolverSettings, label: str,
) -> tuple[float, list[dict]]:
    """Choose the prescribed skin, textbook recovery approximation, or full balance."""
    ambient = scenario["ambient_c"]
    steps = []
    steps.append(_step(
        "environment.ambient", "environment", "环境静温", "工况输入",
        "T_h = t_h + 273.15 K", f"{ambient:.12g} °C + 273.15", ambient + CELSIUS_ZERO_K, "K",
    ))
    skin = scenario.get("skin_c")
    if skin is not None:
        steps.append(_step("environment.skin", "environment", "指定蒙皮温度", "工况输入",
                           "t_s = t_输入", f"{skin:.12g} °C", skin, "°C"))
        return skin, steps
    flow = ambient
    if scenario["mode"] == "flight":
        mach = scenario.get("mach")
        mach_formula = "Ma = Ma_输入"
        mach_substitution = f"{mach:.12g}" if mach is not None else ""
        if mach is None:
            speed = scenario.get("true_airspeed_m_s")
            if speed is None:
                raise ThermalError(f"{label}: flight requires mach, true_airspeed_m_s, or skin_c")
            mach, sound_speed = speed_to_mach(ambient, speed)
            mach_formula = "Ma = v / √(κ·R_air·T_h)"
            mach_substitution = (
                f"{speed:.12g} m/s / √({AIR_GAMMA:g} × {AIR_GAS_CONSTANT:g} J/(kg·K) × "
                f"{ambient + CELSIUS_ZERO_K:.12g} K) = {speed:.12g} m/s / {sound_speed:.12g} m/s"
            )
        steps.append(_step("environment.mach", "environment", "飞行马赫数", "印刷页 84，式 (3-69)",
                           mach_formula, mach_substitution, mach, "1"))
        flow = recovery_temperature(ambient, mach)
        steps.append(_step(
            "environment.recovery", "environment", "紊流恢复温度", "教材 (3-69)、例 3-1，印刷页 84–85",
            "T_e = T_h·[1 + r(κ − 1)Ma²/2]",
            f"{ambient + CELSIUS_ZERO_K:.12g} K × [1 + {TURBULENT_RECOVERY:g}({AIR_GAMMA:g} − 1) × {mach:.12g}²/2]",
            flow + CELSIUS_ZERO_K, "K",
        ))
        if mach < 2 and scenario["altitude_m"] < 16000:
            steps.append(_step("environment.skin", "environment", "按恢复温度近似蒙皮", "教材 §3.1.4，印刷页 84",
                               "t_s ≈ T_e − 273.15", f"{flow + CELSIUS_ZERO_K:.12g} K − 273.15", flow, "°C"))
            return flow, steps
    if scenario.get("h_outside_w_m2_k") is None:
        raise ThermalError(f"{label}: the skin heat balance requires h_outside_w_m2_k or prescribed skin_c")
    exterior = exterior_inputs(scenario)
    # Zero opaque area has no structural load; a unit exterior surface defines the representative boundary.
    solve_area = opaque_area if opaque_area else 1.0
    skin, history = solve_skin(flow, solve_area, thermal_bounds, exterior, structural_heat, settings, label)
    final = history[-1]
    assumed = [name for name in exterior if name not in scenario and name != "solar_w_m2"]
    sky_and_ground = (
        f"T_天空 = {exterior['sky_k']:.12g} K，T_地面 = {exterior['ground_k']:.12g} K，"
        f"ε_蒙皮 = {exterior['skin_emissivity']:.12g}，ε_地面 = {exterior['ground_emissivity']:.12g}"
    )
    steps.append(_step(
        "environment.skin_solar", "environment", "蒙皮吸收短波", "教材 (3-67)，印刷页 81–82，计入短波吸收率",
        "Φ_sw = A_s q_s α_sw (A_p/A)",
        f"{solve_area:.12g} m² × {exterior['solar_w_m2']:.12g} W/m² × {exterior['solar_absorptivity']:.12g} × "
        f"{exterior['skin_projection_ratio']:.12g}{_solar_source(scenario)}", final["solar_w"], "W",
    ))
    steps.append(_step(
        "environment.skin", "environment", "蒙皮处外部及结构热平衡", "教材 (3-67)，印刷页 81–82",
        "0 = A_s h_o(t_e − t_s) + Φ_sw − A_s σ ε_s(T_s⁴ − T_sky⁴)/2 "
        "− A_s σ ε_s ε_g(T_s⁴ − T_g⁴)/2 − Φ_结构",
        f"A_s = {solve_area:.12g} m²，h_o = {exterior['h_outside_w_m2_k']:.12g} W/(m²·K)，"
        f"t_e = {flow:.12g} °C，{sky_and_ground}，σ = {SIGMA:.12g} W/(m²·K⁴)；"
        f"{final['convection_w']:.12g} W + {final['solar_w']:.12g} W − {final['sky_w']:.12g} W "
        f"− {final['ground_w']:.12g} W − {final['skin_flux_w']:.12g} W = {final['residual_w']:.12g} W。"
        f"教材边界与工程缺省参数：{'、'.join(assumed) if assumed else '均按输入'}。"
        f"{'无不透明蒙皮时采用 1 m² 环境平衡参考面。' if not opaque_area else ''}"
        "结构项含不透明壁及框桁的蒙皮侧热流，附着蒙皮的源面对流和辐射也计入蒙皮侧。"
        "窗外表面沿用所求代表温度。"
        f"热流绝对容差 {settings.heat_tolerance_w:.12g} W，迭代上限 {settings.max_iterations}。",
        skin, "°C", iterations=history,
    ))
    return skin, steps


def _record_path(
    steps: list[dict], prefix: str, section: str, title: str, layers: list[dict],
    area: float, left_c: float, right_c: float, settings: SolverSettings, *, label: str,
    h_left: float | None = None, h_right: float | None = None,
    solution: PathResult | None = None,
) -> PathResult:
    """Solve one path and record all layer resistances and temperature boundaries."""
    result = solution if solution is not None else solve_path(
        layers, area, left_c, right_c, settings, h_left=h_left, h_right=h_right, label=f"{label}, {title}",
    )
    if area == 0:
        steps.append(_step(f"{prefix}.heat", section, title, "串联热阻法",
                           "Φ = A·q", "0 m²", 0.0, "W"))
        return result
    components = []
    for side, h_film in (("left", h_left), ("right", h_right)):
        if h_film is not None:
            components.append(1 / h_film)
            steps.append(_step(f"{prefix}.film.{side}", section, f"{title} · {'始端' if side == 'left' else '末端'}空气膜",
                               "教材 (3-4)，印刷页 65", "R_film = 1/h",
                               f"1 / ({h_film:.12g} W/(m²·K))", 1 / h_film, "m²·K/W"))
    for index, (layer, state) in enumerate(zip(layers, result.layers), 1):
        components.append(state.resistance)
        layer_title = f"{title} · {layer['name']}"
        if layer["type"] == "solid":
            steps.append(_step(
                f"{prefix}.layer.{index}", section, layer_title, "教材 (3-6)，印刷页 65",
                "R_i = δ_i/λ_i",
                f"{layer['thickness_m']:.12g} m / ({layer['conductivity_w_m_k']:.12g} W/(m·K))；"
                f"两侧 {state.left_c:.12g} °C、{state.right_c:.12g} °C",
                state.resistance, "m²·K/W",
            ))
            continue
        final = state.iterations[-1]
        inputs = (
            f"δ = {layer['thickness_m']:.12g} m，λ = {layer['conductivity_w_m_k']:.12g} W/(m·K)，"
            f"ε₁ = {layer['emissivity_hot']:.12g}，ε₂ = {layer['emissivity_cold']:.12g}"
        )
        for key, symbol, unit in (("height_m", "h", "m"), ("nu_m2_s", "ν", "m²/s")):
            if key in layer:
                inputs += f"，{symbol} = {layer[key]:.12g} {unit}"
        if "gr" in final:
            inputs += f"，Gr′ = {final['gr']:.12g}"
        mode = layer["mode"]
        if mode == "fixed":
            air_formula = "h′ = h′_输入"
        elif mode == "conductive":
            air_formula = "h′ = λ/δ，Nu′ = 1"
        else:
            nu_formula = NU_FORMULAS.get(final["method"], "Nu′ = 1")
            air_formula = f"h′ = Nu′ λ/δ；{nu_formula}；Gr′ = g δ³|t₁ − t₂|/(T_film ν²)"
        steps.append(_step(
            f"{prefix}.layer.{index}", section, layer_title, "教材 (3-13)–(3-25)，印刷页 66–70",
            f"R_gap = 1/(h′ + h_r)；{air_formula}；"
            "h_r = ε_eff σ(T₁ + T₂)(T₁² + T₂²)；ε_eff = ε₁ ε₂/(ε₁ + ε₂ − ε₁ ε₂)",
            f"{inputs}，Nu′ = {final['nu']:.12g}（{final['method']}）；"
            f"T₁ = {state.left_c + CELSIUS_ZERO_K:.12g} K，T₂ = {state.right_c + CELSIUS_ZERO_K:.12g} K；"
            f"1 / ({final['h_used_w_m2_k']:.12g} W/(m²·K))，"
            f"h′ = {final['h_air_w_m2_k']:.12g} W/(m²·K)，h_r = {final['h_r_w_m2_k']:.12g} W/(m²·K)。"
            f"换热系数绝对容差 {settings.h_tolerance:.12g} W/(m²·K)，"
            f"热流绝对容差 {settings.heat_tolerance_w:.12g} W，迭代上限 {settings.max_iterations}。",
            state.resistance, "m²·K/W", iterations=state.iterations,
        ))
    references = {
        "wall": "教材 (3-5)–(3-6)，印刷页 65",
        "glazing": "教材 (3-6)，印刷页 65",
        "partition": "教材 (3-43) 的一维串联项，印刷页 74–75",
        "floor": "教材 (3-47)–(3-48) 的串联路径，印刷页 75–76",
        "radiation": "公式文档 §5，蒙皮至辐射接收面，关联教材 (3-59)–(3-60)",
    }
    steps.append(_step(
        f"{prefix}.heat", section, title, references[section], "Φ = A(t_L − t_R)/R_Σ；R_Σ = Σ R_i + Σ R_film",
        f"{area:.12g} m² × ({left_c:.12g} − {right_c:.12g}) K / ({result.resistance_m2_k_w:.12g} m²·K/W)；"
        f"R_Σ = {' + '.join(f'{part:.12g}' for part in components)} m²·K/W",
        result.heat_w, "W",
    ))
    return result


def _record_fin(
    steps: list[dict], index: int, fin: dict, properties: tuple[float, float, float, float, float],
    h_inside: float, skin_c: float, cabin_c: float,
) -> float:
    """Record one fin family's film, geometry, efficiency, and signed heat."""
    coefficient, parameter, efficiency, area, conductance = properties
    coating = fin.get("insulation_thickness_m", 0.0)
    coating_term = f"{coating:.12g} m / ({fin['insulation_conductivity_w_m_k']:.12g} W/(m·K))" if coating else "0 m²·K/W"
    name = fin["name"]
    base = f"wall.fin.{index}"
    heat = conductance * (skin_c - cabin_c)
    steps.extend([
        _step(f"{base}.footprint", "wall", f"{name} · 占位面积", "公式文档 §3.1 的分区口径",
              "A_base = N_f·b·w", f"{fin['count']} × {fin['span_m']:.12g} m × {fin['base_width_m']:.12g} m",
              fin["count"] * fin["span_m"] * fin["base_width_m"], "m²"),
        _step(f"{base}.film", "wall", f"{name} · 等效换热系数", "教材 (3-8)，印刷页 66",
              "K_f = 1/(1/h_c + δ_i/λ_i)", f"1 / [1 / ({h_inside:.12g} W/(m²·K)) + {coating_term}]",
              coefficient, "W/(m²·K)"),
        _step(f"{base}.parameter", "wall", f"{name} · 肋片参数", "教材 (3-10)，印刷页 66",
              "m_f = √[2K_f/(δ·λ)]",
              f"√[2 × {coefficient:.12g} W/(m²·K) / ({fin['thickness_m']:.12g} m × "
              f"{fin['conductivity_w_m_k']:.12g} W/(m·K))]", parameter, "m⁻¹"),
        _step(f"{base}.efficiency", "wall", f"{name} · 肋片效率", "教材 (3-9)，印刷页 66",
              "η_f = tanh(m_f L)/(m_f L)",
              f"m_f L = {parameter:.12g} m⁻¹ × {fin['height_m']:.12g} m；极限 η_f(0) = 1", efficiency, "1"),
        _step(f"{base}.area", "wall", f"{name} · 单件散热面积", "教材例 3-1，印刷页 86",
              "A_f = 2(b + δ)L",
              f"2 × ({fin['span_m']:.12g} + {fin['thickness_m']:.12g}) m × {fin['height_m']:.12g} m", area, "m²"),
        _step(f"{base}.heat", "wall", f"{name} · 热桥载荷", "教材 (3-7)、(3-11)，印刷页 66",
              "Φ_f = N_f K_f A_f η_f(t_s − t_c)",
              f"{fin['count']} × {coefficient:.12g} W/(m²·K) × {area:.12g} m² × {efficiency:.12g} × "
              f"({skin_c:.12g} − {cabin_c:.12g}) K", heat, "W"),
    ])
    return heat


def _record_glazing(
    steps: list[dict], loads: dict, windows: list[dict], scenario: dict, skin: float, cabin: float,
    h_inside: float, settings: SolverSettings, label: str, *, projection_overrides: dict[str, float],
) -> None:
    """Record thermal glazing paths and independently transmitted short-wave solar."""
    conductive = []
    transmitted = []
    solar = scenario.get("solar_w_m2", 0.0)
    interpolation = scenario.get("solar_interpolation")
    if interpolation is not None:
        steps.append(_solar_interpolation_step(interpolation, solar))
    for index, window in enumerate(windows, 1):
        name = window["name"]
        area = window["count"] * window["area_m2"]
        steps.append(_step(f"glazing.{index}.area", "glazing", f"{name} · 导热面积", "教材 (3-6)，印刷页 65",
                           "A_g = N_g A_单片", f"{window['count']} × {window['area_m2']:.12g} m²", area, "m²"))
        path = _record_path(steps, f"glazing.{index}", "glazing", name, window["layers"],
                            area, skin, cabin, settings, h_right=h_inside, label=label)
        conductive.append(path.heat_w)
        tau = window.get("transmittance")
        if tau is not None:
            formula, substitution, reference = "τ = τ_总", f"{tau:.12g}", "透明面输入"
        else:
            optical = window["optical_layers"]
            tau_product = prod(layer["transmittance"] for layer in optical)
            transmittances = " × ".join(f"{layer['transmittance']:.12g}" for layer in optical)
            if all("reflectance" in layer for layer in optical):
                reflections = " × ".join(f"{layer['reflectance']:.12g}" for layer in optical)
                reflectance = prod(layer["reflectance"] for layer in optical)
                if reflectance >= 1:
                    raise ThermalError(f"{label}: glazing {name!r} has zero denominator in (3-41)")
                tau = tau_product / (1 - reflectance)
                formula, substitution, reference = (
                    "τ = Π τ_i/(1 − Π ρ_i)", f"({transmittances}) / [1 − ({reflections})]", "教材 (3-41)，印刷页 72",
                )
            else:
                tau = tau_product
                formula, substitution, reference = "τ ≈ Π τ_i", transmittances, "教材 (3-42)，印刷页 72"
        steps.append(_step(f"solar.{index}.transmittance", "solar", f"{name} · 短波透射率", reference,
                           formula, substitution, tau, "1"))
        projection = projection_overrides.get(name, window["projected_area_m2"])
        projection_note = "（工况覆盖的单片投影）" if name in projection_overrides else ""
        heat = tau * solar * window["count"] * projection
        transmitted.append(heat)
        steps.append(_step(
            f"solar.{index}.heat", "solar", f"{name} · 透射太阳载荷", "教材 (3-40)，印刷页 71–72",
            "Φ_S = τ q_s N_g A_p", f"{tau:.12g} × {solar:.12g} W/m² × {window['count']} × "
            f"{projection:.12g} m²{projection_note}{_solar_source(scenario)}", heat, "W",
        ))
    loads["glazing"] = fsum(conductive)
    loads["solar"] = fsum(transmitted)


def _solar_interpolation_step(profile: dict, irradiance: float) -> dict:
    """Record which altitude samples and weight produced the resolved irradiance."""
    height = profile["evaluation_altitude_m"]
    lower_h, upper_h = profile["lower_altitude_m"], profile["upper_altitude_m"]
    lower_q, upper_q = profile["lower_solar_w_m2"], profile["upper_solar_w_m2"]
    weight = profile["weight"]
    if lower_h == upper_h:
        formula = "q_s(h_i) = q_{s,i}"
        substitution = f"q_s = {lower_q:.12g} W/m²（命中采样高度）"
    else:
        formula = "q_s(h) = q_{s,L} + (q_{s,U} − q_{s,L})(h − h_L)/(h_U − h_L)"
        substitution = (
            f"{lower_q:.12g} W/m² + ({upper_q:.12g} − {lower_q:.12g}) W/m² × "
            f"({height:.12g} − {lower_h:.12g}) m / ({upper_h:.12g} − {lower_h:.12g}) m"
        )
    return _step(
        "solar.irradiance", "solar", "按高度求太阳辐照度", "公式文档 §5，辐照度廓线",
        formula, f"{substitution}；高度口径 {profile['altitude_basis']}，求值高度 {height:.12g} m；"
        f"下端 {lower_h:.12g} m、{lower_q:.12g} W/m²，上端 {upper_h:.12g} m、{upper_q:.12g} W/m²，"
        f"权重 {weight:.12g}；廓线 {profile['profile_id']}，来源 {profile['source']}", irradiance, "W/m²",
    )


def _solar_source(scenario: dict) -> str:
    """Carry the resolved provenance of irradiance into its substitutions."""
    source = scenario.get("solar_source")
    return f"（辐照来源 {source}）" if source else ""


def _record_floor(
    steps: list[dict], loads: dict, zone: dict, scenario: dict, override: dict,
    cabin: float, settings: SolverSettings, label: str,
) -> None:
    """Record conduction from the below-floor air through the floor and carpet."""
    floor = zone.get("floor")
    if not floor:
        return
    below = override.get("below_c", scenario.get("below_c"))
    if below is None:
        raise ThermalError(f"{label}: the floor requires below_c in the scenario or zone overrides")
    result = _record_path(steps, "floor", "floor", "地板及毛毯", floor["layers"], floor["area_m2"], below, cabin,
                          settings, h_left=floor["h_below_w_m2_k"], h_right=zone["h_inside_w_m2_k"], label=label)
    loads["floor"] = result.heat_w


def _inner_radiation(
    zone: dict, insulated_area: float, receiver_area: float, baseline: PathResult, skin_c: float,
    cabin_c: float, settings: SolverSettings, label: str, *, trial: bool = False,
) -> RadiationBalance | None:
    """Close steady long-wave irradiation at the portion of wall receiving it."""
    spec = zone.get("inner_radiation")
    if not spec or not spec["source_area_m2"] or not receiver_area or not spec["emissivity"]:
        return None
    source_c = spec.get("source_c", skin_c)
    source_k = source_c + CELSIUS_ZERO_K
    inside_conductance = zone["h_inside_w_m2_k"] * receiver_area
    layers = zone["wall"]["layers"]
    baseline_w = baseline.heat_w * (receiver_area / insulated_area)

    def balance(receiver_c: float) -> Iteration:
        """Evaluate receiving-surface conduction, radiation, and convection."""
        wall_heat = solve_path(layers, receiver_area, skin_c, receiver_c, settings,
                               label=f"{label}, radiation receiving wall", trial=True).heat_w
        h_r = radiative_coefficient(source_k, receiver_c + CELSIUS_ZERO_K, spec["emissivity"])
        exchange_w = h_r * spec["source_area_m2"] * (source_c - receiver_c)
        air_w = inside_conductance * (receiver_c - cabin_c)
        return {
            "receiver_c": receiver_c, "h_r_w_m2_k": h_r,
            "skin_flux_w": wall_heat, "radiation_w": exchange_w, "air_w": air_w,
            "residual_w": fsum((wall_heat, exchange_w, -air_w)),
        }

    bounds = [source_c, skin_c, cabin_c]
    temperature, history = solve_surface(balance, min(bounds), max(bounds), settings, f"{label}, cabin radiation")
    receiving_path = None if trial else solve_path(
        layers, receiver_area, skin_c, temperature, settings, label=f"{label}, radiation receiving wall",
    )
    return RadiationBalance(source_c, baseline_w, history, receiving_path)


def _record_radiation(
    steps: list[dict], loads: dict, zone: dict, insulated_area: float, receiver_area: float, baseline: PathResult,
    skin: float, cabin: float, settings: SolverSettings, label: str,
) -> None:
    """Report the receiving-node balance and separate it from baseline wall conduction."""
    result = _inner_radiation(zone, insulated_area, receiver_area, baseline, skin, cabin, settings, label)
    if result is None:
        return
    loads["radiation"] = result.increment_w
    spec = zone["inner_radiation"]
    final = result.iterations[-1]
    _record_path(
        steps, "radiation.wall", "radiation", "蒙皮至辐射接收面", zone["wall"]["layers"],
        receiver_area, skin, final["receiver_c"], settings,
        label=label, solution=result.receiving_path,
    )
    source_note = "独立给定边界，源面热量单独维持" if "source_c" in spec else "舱内非绝热蒙皮，源面与蒙皮热平衡相连"
    steps.append(_step(
        "radiation.receiver", "radiation", "绝热接收壁面温度", "教材 (3-59)–(3-60)，印刷页 76–77，联立接收壁面平衡",
        "0 = Φ_壁 + h_r A_u(t_u − t_w) − h_c A_w(t_w − t_c)；h_r = εσ(T_u + T_w)(T_u² + T_w²)",
        f"t_u = {result.source_c:.12g} °C（{source_note}），"
        f"A_u = {spec['source_area_m2']:.12g} m²，A_w = {receiver_area:.12g} m²，"
        f"ε = {spec['emissivity']:.12g}，h_c = {zone['h_inside_w_m2_k']:.12g} W/(m²·K)，t_c = {cabin:.12g} °C；"
        f"{final['skin_flux_w']:.12g} W + {final['radiation_w']:.12g} W − {final['air_w']:.12g} W = "
        f"{final['residual_w']:.12g} W。热流绝对容差 {settings.heat_tolerance_w:.12g} W，"
        f"迭代上限 {settings.max_iterations}。",
        final["receiver_c"], "°C", iterations=result.iterations,
    ))
    steps.append(_step(
        "radiation.increment", "radiation", "舱内辐射载荷增量", "公式文档 §5，关联教材 (3-59)",
        "ΔΦ_R = Φ_接收面→空气 − Φ_关辐射基线", f"{final['air_w']:.12g} W − ({result.baseline_w:.12g} W)",
        result.increment_w, "W",
    ))


def _record_internal(steps: list[dict], loads: dict, zone: dict, override: dict, cabin: float, label: str) -> None:
    """Record occupant sensible heat, equipment, delivered anti-ice heat, and leakage."""
    rates = [("crew", "crew_w_each", 116.0), ("attendants", "attendant_w_each", 116.0),
             ("passengers", "passenger_w_each", 93.0)]
    personnel = [(override.get(group, zone.get(group, 0)), zone.get(rate, default)) for group, rate, default in rates]
    loads["personnel"] = fsum(count * rate for count, rate in personnel)
    loads["equipment"] = override.get("equipment_w", zone.get("equipment_w", 0.0))
    loads["anti_ice"] = override.get("anti_ice_w", 0.0)
    leakage = override.get("leak_kg_s", 0.0)
    leak_c = override.get("leak_c")
    if leakage and leak_c is None:
        raise ThermalError(f"{label}: nonzero leak_kg_s requires leak_c")
    if leakage:
        loads["leakage"] = leakage * AIR_CP * (cabin - leak_c)
    steps.extend([
        _step("internal.personnel", "internal", "人员按机组、乘务员和乘客汇总", "教材表 3-1，印刷页 77–78",
              "Φ_P = Σ N_i q_i", " + ".join(f"{count} × {rate:.12g} W/人" for count, rate in personnel),
              loads["personnel"], "W"),
        _step("internal.equipment", "internal", "设备放热", "教材 (3-61)，印刷页 78–79",
              "Φ_E = Φ_设备净散热", f"{loads['equipment']:.12g} W", loads["equipment"], "W"),
        _step("internal.anti_ice", "internal", "防冰设备计入舱内的热量", "公式文档 §6，工况直接输入舱内实际功率",
              "Φ_D = Φ_防冰入舱", f"{loads['anti_ice']:.12g} W", loads["anti_ice"], "W"),
        _step("internal.leakage", "internal", "空气泄漏修正", "教材 (3-66)，印刷页 80",
              "Φ_L = q_m,L c_p(t_c − t_L)",
              f"{leakage:.12g} kg/s × {AIR_CP:.12g} J/(kg·K) × ({cabin:.12g} − {leak_c:.12g}) K"
              if leakage else "0 kg/s（关闭）", loads["leakage"], "W"),
    ])


def _partition_load(partition: dict, zones: dict, results: dict, settings: SolverSettings) -> None:
    """Use a single partition solution and apply it to both cabins with opposite signs."""
    left = partition["from_zone"]
    right = partition["to_zone"]
    left_result = results[left]
    right_result = results[right]
    partition_id = partition["id"]
    prefix = f"partition.{partition_id}"
    title = f"隔舱壁 {partition_id}（{zones[left]['name']} → {zones[right]['name']}）"
    calc_steps = []
    path = _record_path(
        calc_steps, prefix, "partition", title, partition["layers"], partition["area_m2"], left_result["cabin_c"],
        right_result["cabin_c"], settings, h_left=zones[left]["h_inside_w_m2_k"],
        h_right=zones[right]["h_inside_w_m2_k"], label=f"Partition {partition_id!r}",
    )
    for zone_id, sign in ((left, -1), (right, 1)):
        result = results[zone_id]
        into_zone = sign * path.heat_w
        result["loads_w"]["partition"] += into_zone
        result["steps"].extend(calc_steps)
        result["steps"].append(_step(
            f"{prefix}.into_zone", "partition", f"{title} · 流入本舱的热量", "分舱控制体，教材 (3-1)",
            "Φ_本舱 = s·Φ_隔舱壁", f"{sign:+d} × ({path.heat_w:.12g} W)", into_zone, "W",
        ))


def _sum_terms(values: list[float]) -> str:
    """Display a signed heat addition with units beside every number."""
    return " + ".join(f"({value:.12g} W)" for value in values)


def _finish_zone(result: dict) -> None:
    """Record the zone's total and required active heating and cooling."""
    loads = result["loads_w"]
    total = fsum(loads.values())
    result.update(total_w=total, cooling_w=max(total, 0.0), heating_w=max(-total, 0.0))
    result["steps"].extend([
        _step("total.net", "total", "流入本舱净热载荷", "教材 (3-1)、(3-78)–(3-79)，印刷页 63、84",
              "Φ_T = Φ_W + Φ_G + Φ_B + Φ_F + Φ_S + Φ_R + Φ_P + Φ_E + Φ_L + Φ_D",
              _sum_terms([loads[name] for name in LOAD_NAMES]), total, "W"),
        _step("total.cooling", "total", "所需制冷量", "分舱控制体，公式文档 §1",
              "Q_C = max(Φ_T, 0)", f"max({total:.12g} W, 0 W)", result["cooling_w"], "W"),
        _step("total.heating", "total", "所需加热量", "分舱控制体，公式文档 §1",
              "Q_H = max(−Φ_T, 0)", f"max({-total:.12g} W, 0 W)", result["heating_w"], "W"),
    ])
