"""蒙皮外壁结构传热：分区面积、气隙判据、肋片与迭代（需求 1205 口径）。

区域按长桁分带给出蒙皮面积与隔热层厚度；隔框按实际高度、厚度、周长逐道输入，
每道框的周长按所在舱段的分带面积比例拆成若干段；长桁按总长与分带比例拆分。
计算顺序与教材一致：先式 (3-5)/(3-6) 求净蒙皮传热，再式 (3-7)～(3-11) 求肋片，
气隙用式 (3-13)～(3-25) 的对流与辐射迭代。
"""

from __future__ import annotations

import math
from dataclasses import dataclass

SIGMA = 5.67e-8
G = 9.81
AIR_LAMBDA = 0.0268
AIR_NU = 1.62e-5
FILM_K = 307.0


@dataclass(frozen=True)
class Settings:
    """Solver tolerances shared with the rest of the load model."""
    resistance_tolerance: float = 1e-7
    max_iterations: int = 60


def _air_coefficient(delta: float, d_temp: float) -> float:
    """Vertical still-air gap h′ by textbook (3-15)–(3-17)."""
    if delta <= 0:
        return 0.0
    gr = G * (1.0 / FILM_K) * delta ** 3 * abs(d_temp) / AIR_NU ** 2
    if gr <= 2000:
        nu = 1.0
    elif gr < 2e5:
        nu = 0.18 * gr ** 0.25 * (delta / 1.0) ** (1 / 9)
    else:
        nu = 0.065 * gr ** (1 / 3) * (delta / 1.0) ** (1 / 9)
    return nu * AIR_LAMBDA / delta


def _radiation_coefficient(t_hot: float, t_cold: float, emissivity_hot: float, emissivity_cold: float) -> float:
    """Textbook (3-14) with the effective emissivity of two parallel grey surfaces."""
    eps = 1.0 / (1.0 / emissivity_hot + 1.0 / emissivity_cold - 1.0)
    hot = t_hot + 273.15
    cold = t_cold + 273.15
    return eps * SIGMA * (hot + cold) * (hot ** 2 + cold ** 2)


def _path(structure: dict, insulation_m: float, gap_m: float, t_skin: float, t_cabin: float,
          h_cabin: float, settings: Settings) -> dict:
    """Series path with an optional air gap; returns resistances and heat flux."""
    skin = structure["skin"]
    liner = structure["liner"]
    ins_lambda = structure["insulation"]["conductivity_w_m_k"]
    gap_spec = structure.get("gap", {})
    r_skin = skin["thickness_m"] / skin["conductivity_w_m_k"]
    r_ins = insulation_m / ins_lambda
    r_liner = liner["thickness_m"] / liner["conductivity_w_m_k"]
    r_film = 1.0 / h_cabin
    r_gap = 0.0
    h_prime = h_rad = 0.0
    iterations = []
    for index in range(settings.max_iterations):
        total = r_skin + r_ins + r_gap + r_liner + r_film
        q = (t_skin - t_cabin) / total
        if gap_m <= 0:
            break
        hot = t_skin - q * (r_skin + r_ins)
        cold = t_cabin + q * (r_liner + r_film)
        h_prime = _air_coefficient(gap_m, hot - cold)
        h_rad = _radiation_coefficient(hot, cold, gap_spec.get("emissivity_hot", 0.55),
                                       gap_spec.get("emissivity_cold", 0.75))
        new_gap = 1.0 / (h_prime + h_rad)
        iterations.append({"iteration": index + 1, "h_air_w_m2_k": h_prime, "h_r_w_m2_k": h_rad,
                           "resistance": new_gap, "hot_c": hot, "cold_c": cold})
        converged = abs(new_gap - r_gap) < settings.resistance_tolerance
        r_gap = new_gap
        if converged:
            break
    total = r_skin + r_ins + r_gap + r_liner + r_film
    return {"r_skin": r_skin, "r_ins": r_ins, "r_gap": r_gap, "r_liner": r_liner, "r_film": r_film,
            "resistance": total, "conductance": 1.0 / total,
            "h_prime": h_prime, "h_rad": h_rad, "iterations": iterations}


def _fin(structure: dict, insulation_m: float, gap_m: float, t_skin: float, t_cabin: float, h_cabin: float,
         thickness_m: float, height_m: float, settings: Settings) -> dict:
    """Fin surface conductance, parameter and efficiency for a frame or stringer."""
    path = _path(structure, insulation_m, gap_m, t_skin, t_cabin, h_cabin, settings)
    # 肋片表面传热系数不含蒙皮与空气膜（根部为蒙皮温度，端部向舱内散热）
    skin = structure["skin"]
    liner = structure["liner"]
    r_surface = path["r_ins"] + path["r_gap"] + path["r_liner"] + path["r_film"]
    conductance = 1.0 / r_surface
    parameter = math.sqrt(2.0 * conductance / (thickness_m * skin["conductivity_w_m_k"]))
    ml = parameter * height_m
    efficiency = 1.0 if ml < 1e-9 else math.tanh(ml) / ml
    return {"conductance": conductance, "parameter": parameter, "ml": ml, "efficiency": efficiency,
            "surface_resistance": r_surface, "h_prime": path["h_prime"], "h_rad": path["h_rad"],
            "r_gap": path["r_gap"], "r_ins": path["r_ins"], "iterations": path["iterations"]}


def _band_fractions(bands: list[dict]) -> list[float]:
    total = sum(band["area_m2"] for band in bands)
    return [band["area_m2"] / total if total else 0.0 for band in bands]


def _gap(structure: dict, height_m: float, insulation_m: float) -> tuple[float, float]:
    """(gap, effective insulation) by the 68 mm depth rule."""
    depth = structure["depth_m"]
    available = depth - height_m
    if available <= 0:
        return 0.0, max(insulation_m, 0.0)
    return max(0.0, available - insulation_m), min(insulation_m, available)


def _surface_conductance(structure: dict, insulation_m: float, gap_m: float, t_hot: float,
                         t_surface: float, settings: Settings) -> float:
    """Conductance from the skin to the lining surface, without the interior air film."""
    skin = structure["skin"]
    liner = structure["liner"]
    ins_lambda = structure["insulation"]["conductivity_w_m_k"]
    gap_spec = structure.get("gap", {})
    r_skin = skin["thickness_m"] / skin["conductivity_w_m_k"]
    r_ins = insulation_m / ins_lambda
    r_liner = liner["thickness_m"] / liner["conductivity_w_m_k"]
    r_fixed = r_skin + r_ins + r_liner
    r_gap = 0.0
    for _ in range(settings.max_iterations):
        q = (t_hot - t_surface) / (r_fixed + r_gap)
        if gap_m <= 0:
            break
        hot = t_hot - q * (r_skin + r_ins)
        cold = t_surface + q * r_liner
        h_prime = _air_coefficient(gap_m, hot - cold)
        h_rad = _radiation_coefficient(hot, cold, gap_spec.get("emissivity_hot", 0.55),
                                       gap_spec.get("emissivity_cold", 0.75))
        new_gap = 1.0 / (h_prime + h_rad)
        converged = abs(new_gap - r_gap) < settings.resistance_tolerance
        r_gap = new_gap
        if converged:
            break
    return 1.0 / (r_fixed + r_gap)


def surface_heat(structure: dict, t_skin: float, t_surface: float, area: float,
                 settings: Settings | None = None) -> float:
    """Heat through the wall to an inner surface at ``t_surface`` over ``area``.

    Used by the long-wave receiving-wall balance, where the node is the lining
    surface rather than the cabin air.
    """
    settings = settings or Settings()
    total = sum(band["area_m2"] for band in structure["bands"])
    if total <= 0 or area <= 0:
        return 0.0
    heat = 0.0
    for band in structure["bands"]:
        gap, ins = _gap(structure, 0.0, band["skin_insulation_m"])
        conductance = _surface_conductance(structure, ins, gap, t_skin, t_surface, settings)
        heat += conductance * band["area_m2"] * (t_skin - t_surface) * (area / total)
    return heat


def total_heat(structure: dict, t_skin: float, t_cabin: float, h_cabin: float,
               settings: Settings | None = None) -> float:
    """Wall heat for a trial skin temperature, used by the exterior skin balance."""
    return compute(structure, t_skin, t_cabin, h_cabin, settings, steps=False)["total_w"]


def compute(structure: dict, t_skin: float, t_cabin: float, h_cabin: float,
            settings: Settings | None = None, *, steps: bool = True) -> dict:
    """Return band, frame and stringer contributions with the textbook substitution chain."""
    settings = settings or Settings()
    bands = structure["bands"]
    fractions = _band_fractions(bands)
    depth = structure["depth_m"]
    delta_t = t_skin - t_cabin
    records = []
    trace = []

    # ① 净蒙皮区
    band_results = []
    for band, fraction in zip(bands, fractions):
        gap, ins_eff = _gap(structure, 0.0, band["skin_insulation_m"])
        path = _path(structure, ins_eff, gap, t_skin, t_cabin, h_cabin, settings)
        heat = path["conductance"] * band["area_m2"] * delta_t
        band_results.append({"band": band, "gap_m": gap, "insulation_m": ins_eff, "path": path, "heat_w": heat})
        records.append({
            "id": f"wall.band.{band['id']}", "section": "wall",
            "title": f"净蒙皮区 {band.get('name') or band['id']}",
            "reference": "教材 (3-5)、(3-6)、(3-13)～(3-25)，印刷页 65–67",
            "formula": "K_I = [δ_s/λ_s + δ_i/λ_i + 1/(h′+h_r) + δ_d/λ_d + 1/h_c]^(−1)",
            "substitution": (
                f"{structure['skin']['thickness_m']:.12g}/{structure['skin']['conductivity_w_m_k']:.12g}"
                f" + {ins_eff:.12g}/{structure['insulation']['conductivity_w_m_k']:.12g}"
                f" + 1/({path['h_prime']:.6g} + {path['h_rad']:.6g})"
                f" + {structure['liner']['thickness_m']:.12g}/{structure['liner']['conductivity_w_m_k']:.12g}"
                f" + 1/{h_cabin:.12g} = {path['resistance']:.6g} m²·K/W；"
                f"K_I = {path['conductance']:.6g} W/(m²·K)，"
                f"Φ = {path['conductance']:.6g} × {band['area_m2']:.6g} × {delta_t:.6g} = {heat:.6g} W"
            ),
            "value": heat, "unit": "W", "iterations": path["iterations"],
        })

    # ② 隔框：按分带面积比例拆分每道框的周长
    frame_results = []
    for frame in structure["frames"]:
        segments = []
        for band, fraction in zip(bands, fractions):
            length = frame["perimeter_m"] * frame["count"] * fraction
            gap, ins_eff = _gap(structure, frame["height_m"], band["frame_insulation_m"])
            fin = _fin(structure, ins_eff, gap, t_skin, t_cabin, h_cabin,
                       frame["thickness_m"], frame["height_m"], settings)
            area = 2.0 * length * frame["height_m"]
            heat = fin["conductance"] * area * fin["efficiency"] * delta_t
            segments.append({"band": band, "length_m": length, "gap_m": gap, "insulation_m": ins_eff,
                             "fin": fin, "area_m2": area, "heat_w": heat})
        total = sum(segment["heat_w"] for segment in segments)
        frame_results.append({"frame": frame, "segments": segments, "heat_w": total})
        first = segments[0]
        gap_text = ", ".join(f"{segment['gap_m'] * 1000:.2f} mm" for segment in segments)
        coefficient_text = ", ".join(f"{segment['fin']['conductance']:.4g}" for segment in segments)
        records.append({
            "id": f"wall.frame.{frame['id']}", "section": "wall",
            "title": f"隔框 {frame['id']}（{frame['count']} 道）",
            "reference": "教材 (3-7)～(3-11)、(3-13)～(3-25)，印刷页 66–67",
            "formula": "K_f = [δ_i/λ_i + 1/(h′+h_r) + δ_d/λ_d + 1/h_c]^(−1)；m_f = [2K_f/(δλ)]^(1/2)；"
                       "η_f = tanh(m_f L)/(m_f L)；Φ_f = K_f A_f η_f (t_s − t_c)",
            "substitution": (
                f"框高 {frame['height_m']:.6g} m、厚 {frame['thickness_m']:.6g} m、周长 {frame['perimeter_m']:.6g} m；"
                f"各分带气隙 {gap_text}，"
                f"等效肋片系数 {coefficient_text} W/(m²·K)；"
                f"首段 m_f = {first['fin']['parameter']:.4g} m⁻¹、m_fL = {first['fin']['ml']:.4g}、"
                f"η_f = {first['fin']['efficiency']:.4g}；Φ = {total:.6g} W"
            ),
            "value": total, "unit": "W", "iterations": first["fin"]["iterations"],
        })

    # ③ 长桁：总长按分带面积比例拆分
    stringer = structure["stringers"]
    stringer_results = []
    for band, fraction in zip(bands, fractions):
        length = stringer["length_m"] * stringer["count"] * fraction
        gap, ins_eff = _gap(structure, stringer["height_m"], band["frame_insulation_m"])
        fin = _fin(structure, ins_eff, gap, t_skin, t_cabin, h_cabin,
                   stringer["thickness_m"], stringer["height_m"], settings)
        area = 2.0 * length * stringer["height_m"]
        heat = fin["conductance"] * area * fin["efficiency"] * delta_t
        stringer_results.append({"band": band, "length_m": length, "gap_m": gap, "insulation_m": ins_eff,
                                 "fin": fin, "area_m2": area, "heat_w": heat})
        records.append({
            "id": f"wall.stringer.{band['id']}", "section": "wall",
            "title": f"长桁 {band.get('name') or band['id']}（{stringer['count']} 根）",
            "reference": "教材 (3-7)～(3-11)，印刷页 66",
            "formula": "Φ_s = K_s A_s η_s (t_s − t_c)",
            "substitution": (
                f"隔热层 {ins_eff:.6g} m、气隙 {gap:.6g} m；K_s = {fin['conductance']:.6g} W/(m²·K)，"
                f"m_s = {fin['parameter']:.6g} m⁻¹，η_s = {fin['efficiency']:.6g}；"
                f"A_s = 2 × {length:.6g} × {stringer['height_m']:.6g} = {area:.6g} m²；"
                f"Φ = {heat:.6g} W"
            ),
            "value": heat, "unit": "W", "iterations": fin["iterations"],
        })

    net = sum(item["heat_w"] for item in band_results)
    frames = sum(item["heat_w"] for item in frame_results)
    stringers = sum(item["heat_w"] for item in stringer_results)
    total = net + frames + stringers
    if steps:
        records.append({
            "id": "wall.total", "section": "wall",
            "title": "舱外壁传热合计", "reference": "教材 (3-11)–(3-12)，印刷页 66",
            "formula": "Φ_W = Φ_净蒙皮 + ΣΦ_隔框 + ΣΦ_长桁",
            "substitution": f"{net:.6g} + {frames:.6g} + {stringers:.6g} = {total:.6g} W",
            "value": total, "unit": "W",
        })
    return {"total_w": total, "net_w": net, "frame_w": frames, "stringer_w": stringers,
            "bands": band_results, "frames": frame_results, "stringers": stringer_results,
            "steps": records, "depth_m": depth}
