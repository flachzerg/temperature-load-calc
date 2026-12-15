"""结构稳态热载荷（1207 几何 + 1204 隔热层分区）：舱段、长桁分区、气密地板、端隔板。"""

from __future__ import annotations

import json
import math
from pathlib import Path

OUT = Path(__file__).resolve().parent

INS_LAMBDA = 0.038
import os as _os
INS_OVERRIDE_MM = float(_os.environ.get("INS_OVERRIDE_MM", "0") or 0)
DATA_SUFFIX = _os.environ.get("DATA_SUFFIX", "")
SKIN_LAMBDA = 120.8
SKIN_T = 0.0015
LINER_T = 0.003
LINER_LAMBDA = 0.24
H_CABIN = 12.354
EPS_HOT, EPS_COLD = 0.93, 0.90
SIGMA = 5.67e-8
AIR_LAMBDA, AIR_NU, G = 0.0268, 1.62e-5, 9.81

FRAMES = [
    (4, 0.04819, 0.003, 4.77478), (5, 0.0636, 0.002, 4.60928), (6, 0.0635, 0.0016, 4.18344),
    (7, 0.0635, 0.0016, 3.7443), (8, 0.0635, 0.0016, 3.92792), (9, 0.064, 0.0016, 3.72406),
    (10, 0.064, 0.0016, 7.36072), (11, 0.060, 0.00125, 7.42116), (24, 0.060, 0.0016, 7.35174),
    (25, 0.060, 0.0016, 7.3324), (26, 0.060, 0.002, 6.94116),
]
MIDDLE_PERIMETER = 7.42116
FRAME_INS_MM = None
# 驾驶舱玻璃占周向比例：玻璃 2.42 m² /（已扣玻璃的蒙皮 18.272 + 玻璃 2.42）
FRAME_GLASS_FACTOR = 1 - 2.42 / (18.272 + 2.42)

SECTIONS = [
    {"id": "A", "name": "驾驶舱（4–11 框）", "zone": "驾驶舱", "length_m": 2.513,
     "area_m2": 18.272, "frame_ids": list(range(4, 12)), "stringers": 54, "floor": False,
     "stringer_len_m": 91.02, "crossings": 290},
    {"id": "B", "name": "前中机身（11–16 框）", "zone": "客舱", "length_m": 3.221,
     "area_m2": 20.34, "frame_ids": list(range(12, 17)), "stringers": 54, "floor": False,
     "stringer_len_m": 173.93, "crossings": 270},
    {"id": "C", "name": "前中机身（16–23 框，气密地板）", "zone": "客舱", "length_m": 3.558,
     "area_m2": 22.50, "frame_ids": list(range(17, 24)), "stringers": 36, "floor": True,
     "stringer_len_m": 124.94, "crossings": 252},
    {"id": "D", "name": "后机身（23–26 框）", "zone": "客舱", "length_m": 2.303,
     "area_m2": 16.60, "frame_ids": [24, 25, 26], "stringers": 54, "floor": False,
     "stringer_len_m": 124.36, "crossings": 162},
]

# 按 1204 隔热层表与 1208 桁间弧长划分：id, 名称, 面积占比, 蒙皮侧隔热层 m, 框桁侧隔热层 m, 间距 m
BAND_SPEC = {
    "驾驶舱": [("above_floor", "地板以上", 0.6762, 0.0254, 0.0127, 0.08339),
               ("below_floor", "地板以下", 0.3238, 0.0127, 0.0127, 0.08339)],
    "客舱": [("gt17a", "17–21 长桁", 0.4087 * 634 / 1509, 0.0508, 0.0254, 0.0872),
             ("gt21_23", "21–23 长桁", 0.4087 * 306 / 1509, 0.0508, 0.0254, 0.15000),
             ("gt23", "23 长桁以上", 0.4087 * 569 / 1509, 0.0508, 0.0254, 0.0872),
             ("14_17", "14–17 长桁", 0.1193, 0.0254, 0.0127, 0.0872),
             ("10_13", "10–13 长桁", 0.1504 * 475 / 623, 0.0254, 0.0127, 0.13000),
             ("13_14", "13–14 长桁", 0.1504 * 148 / 623, 0.0254, 0.0127, 0.13000),
             ("lt10", "10 长桁以下", 0.3238, 0.0127, 0.0127, 0.0872)],
}

CONDITIONS = [
    {"id": "hot", "label": "热天停机 · 海平面", "t_s": 43.76, "t_c": 24.0, "t_amb": 40.0},
    {"id": "cold", "label": "冷天巡航 · 13 km", "t_s": -41.29, "t_c": 22.0, "t_amb": -65.0},
]

PARTITIONS = [
    {"id": "B4", "name": "4 框前端隔板", "area": 0.58, "gap_m": 0.0, "perimeter": 2.85946, "h_in": 15.84},
    {"id": "B26", "name": "26 框后端隔板", "area": 4.0, "gap_m": 0.200, "perimeter": 0.0, "h_in": 15.84},
]

FLOOR = {"thickness_m": 0.0015, "conductivity": 120.8, "width_m": 2.03124,
         "insulation_bay_m": 0.0953, "insulation_top_m": 0.0508,
         "stringer_height_m": 0.0445, "stringer_thickness_m": 0.002,
         "stringer_count": 11, "h_cv": 10.86, "emissivity": 0.90}


def air_h(delta, d_temp, rho_ratio=1.0):
    """rho_ratio = 实际密度 / 标准密度，Gr 按 rho^2 修正（ν 与 1/rho 成正比）。"""
    if delta <= 0:
        return 0.0
    gr = G * (1 / 307.0) * delta ** 3 * abs(d_temp) * rho_ratio ** 2 / AIR_NU ** 2
    if gr <= 2000:
        nu = 1.0
    elif gr < 2e5:
        nu = 0.18 * gr ** 0.25 * (delta / 1.0) ** (1 / 9)
    else:
        nu = 0.065 * gr ** (1 / 3) * (delta / 1.0) ** (1 / 9)
    return nu * AIR_LAMBDA / delta


def rad_h(hot, cold):
    eps = 1 / (1 / EPS_HOT + 1 / EPS_COLD - 1)
    t2, t3 = hot + 273.15, cold + 273.15
    return eps * SIGMA * (t2 + t3) * (t2 ** 2 + t3 ** 2)


def cavity_rad(t_hot, t_cold, eps=0.9):
    t2, t3 = t_hot + 273.15, t_cold + 273.15
    return eps * SIGMA * (t2 + t3) * (t2 ** 2 + t3 ** 2)


def _apply_insulation_override():
    """把各分带的隔热层厚度统一改为 INS_OVERRIDE_MM。"""
    if INS_OVERRIDE_MM <= 0:
        return
    new_spec = {}
    for zone, items in BAND_SPEC.items():
        new_spec[zone] = []
        for band_id, label, fraction, ins_skin, ins_frame, depth in items:
            new_spec[zone].append((band_id, label, fraction,
                                   INS_OVERRIDE_MM / 1000, INS_OVERRIDE_MM / 1000, depth))
    BAND_SPEC.clear()
    BAND_SPEC.update(new_spec)
    FLOOR["insulation_bay_m"] = INS_OVERRIDE_MM / 1000
    FLOOR["insulation_top_m"] = INS_OVERRIDE_MM / 1000


SKIN_GAP_M = 0.008
R_SKIN_GAP = 1 / (AIR_LAMBDA / SKIN_GAP_M + 5.0)


def path(ins_m, gap_m, t_s, t_c, h_c=H_CABIN):
    r_skin, r_ins = SKIN_T / SKIN_LAMBDA, ins_m / INS_LAMBDA
    r_liner, r_film = LINER_T / LINER_LAMBDA, 1 / h_c
    r_skin += R_SKIN_GAP
    r_gap, h_prime, h_rad = 0.0, 0.0, 0.0
    for _ in range(60):
        q = (t_s - t_c) / (r_skin + r_ins + r_gap + r_liner + r_film)
        if gap_m <= 0:
            break
        hot = t_s - q * (r_skin + r_ins)
        cold = t_c + q * (r_liner + r_film)
        h_prime, h_rad = air_h(gap_m, hot - cold), rad_h(hot, cold)
        new = 1 / (h_prime + h_rad)
        done = abs(new - r_gap) < 1e-7
        r_gap = new
        if done:
            break
    total = r_skin + r_ins + r_gap + r_liner + r_film
    return {"k": 1 / total, "r": total, "r_gap": r_gap, "h_prime": h_prime, "h_rad": h_rad,
            "r_ins": r_ins, "q": (t_s - t_c) / total}


def fin(k_surface, thickness, height, lam=SKIN_LAMBDA):
    m = math.sqrt(2 * k_surface / (thickness * lam))
    ml = m * height
    return m, (1.0 if ml < 1e-9 else math.tanh(ml) / ml)


def frame_data(number: int) -> tuple[float, float, float]:
    for no, height, thickness, perimeter in FRAMES:
        if no == number:
            return height, thickness, perimeter
    return 0.060, 0.00125, MIDDLE_PERIMETER


_apply_insulation_override()


def section_geometry(section):
    perimeters = [frame_data(no)[2] for no in section["frame_ids"]]
    return sum(perimeters) / len(perimeters), section["area_m2"]


def partition_result(part, t_amb, t_s, t_c, h_c=H_CABIN, p_c=101325.0):
    """端隔板 Φ_B1。

    26 框：舱内 → 内饰板 → 200 mm 夹层 → 隔板 → 非气密区；
    4 框：舱内 → 隔板 → 非气密区（无夹层）。
    """
    area = part["area"]
    perimeter = part.get("perimeter") or 6.94
    delta, lam = 0.002, 130.0
    h_out = 10.86
    has_gap = part.get("gap_m", 0.0) > 0

    if has_gap:
        gap = part["gap_m"]
        h_gap = 3.5 + cavity_rad(t_c, t_amb, eps=0.9)
        for _ in range(60):
            k_c = 1 / (LINER_T / LINER_LAMBDA + 1 / h_gap + 0.0508 / INS_LAMBDA + 1 / h_c)
            k_a = h_out
            ka_b = area / (1 / k_a + delta / lam + 1 / k_c)
            l_eff = 1.1 * area / perimeter
            m = math.sqrt((k_c + k_a) / (lam * delta))
            eta = math.tanh(m * l_eff) / (m * l_eff) if m * l_eff > 1e-9 else 1.0
            t_eff = (k_c * t_c + k_a * t_amb) / (k_c + k_a)
            heat = ka_b * (t_amb - t_c) + k_c * area * eta * (t_s - t_eff)
            q_flux = heat / area
            t_panel = t_amb - q_flux * (1 / h_out + delta / lam)
            t_liner = t_c + q_flux * (1 / h_c + LINER_T / LINER_LAMBDA)
            h_prime = air_h(gap, t_liner - t_panel, p_c / 101325.0)
            h_rad = rad_h(t_liner, t_panel)
            new_gap = h_prime + h_rad
            settled = abs(new_gap - h_gap) < 1e-6
            h_gap = new_gap
            if settled:
                break
        return {"ka_b": ka_b, "k_c": k_c, "k_a": k_a, "l_eff": l_eff, "m": m, "eta": eta,
                "ka_eff": k_c * area * eta, "t_eff": t_eff, "heat": heat,
                "h_gap": h_gap, "h_prime": h_prime, "h_rad": h_rad,
                "t_panel": t_panel, "t_liner": t_liner}

    k_c = 1 / (0.0508 / INS_LAMBDA + delta / lam + 1 / h_c)
    k_a = h_out
    ka_b = area / (1 / k_a + delta / lam + 1 / k_c)
    l_eff = 1.1 * area / perimeter
    m = math.sqrt((k_c + k_a) / (lam * delta))
    eta = math.tanh(m * l_eff) / (m * l_eff) if m * l_eff > 1e-9 else 1.0
    t_eff = (k_c * t_c + k_a * t_amb) / (k_c + k_a)
    heat = ka_b * (t_amb - t_c) + k_c * area * eta * (t_s - t_eff)
    return {"ka_b": ka_b, "k_c": k_c, "k_a": k_a, "l_eff": l_eff, "m": m, "eta": eta,
            "ka_eff": k_c * area * eta, "t_eff": t_eff, "heat": heat,
            "h_gap": 0.0, "h_prime": 0.0, "h_rad": 0.0, "t_panel": 0.0, "t_liner": 0.0}


GLAZING = [
    {"zone": "cockpit", "name": "主风挡", "area_m2": 0.60 * 2, "u": 5.233},
    {"zone": "cockpit", "name": "通风窗", "area_m2": 0.35 * 2, "u": 5.233},
    {"zone": "cockpit", "name": "观察窗", "area_m2": 0.26 * 2, "u": 5.233},
    {"zone": "cabin", "name": "客舱舷窗", "area_m2": 0.07475 * 7, "u": 2.645},
]


def glazing_heat(t_s, t_c):
    """透明面导热：按 1207 的 U 值（含 20/9 膜）。"""
    out = {"cockpit": 0.0, "cabin": 0.0}
    for item in GLAZING:
        out[item["zone"]] += item["u"] * item["area_m2"] * (t_s - t_c)
    return out


def floor_result(section, t_amb, t_c, h_c=H_CABIN):
    """气密地板＋桁肋片：桁间隔热层 95.3 mm，桁顶 50.8 mm，末端为地板下空气。"""
    length = section["length_m"]
    area = length * FLOOR["width_m"]  # 7.23 m²
    delta_p, lam_p = FLOOR["thickness_m"], FLOOR["conductivity"]
    h_box = FLOOR["h_cv"] + cavity_rad(t_amb, t_c)
    r_ext = 2 / h_box + (delta_p + SKIN_T) / lam_p

    bay_ins = min(FLOOR["insulation_bay_m"], FLOOR["insulation_bay_m"])
    spare = max(0.0, FLOOR["insulation_bay_m"] - bay_ins)
    r_bay = r_ext + bay_ins / INS_LAMBDA + 1 / h_c
    k_bay = 1 / r_bay

    k_surface = 1 / (FLOOR["insulation_top_m"] / INS_LAMBDA + 1 / h_c)
    m, eta = fin(k_surface, FLOOR["stringer_thickness_m"], FLOOR["stringer_height_m"])
    fin_area = FLOOR["stringer_count"] * 2 * length * FLOOR["stringer_height_m"]
    root_area = FLOOR["stringer_count"] * FLOOR["stringer_thickness_m"] * length

    # 面板温度与翼盒辐射双向迭代：辐射用夹层两侧壁温，壁温又由热流决定
    t_panel = t_c
    for _ in range(60):
        r_ext = 2 / h_box + (delta_p + SKIN_T) / lam_p
        k_bay = 1 / (r_ext + FLOOR["insulation_bay_m"] / INS_LAMBDA + 1 / h_c)
        heat = k_bay * (area - root_area) * (t_amb - t_c) + k_surface * fin_area * eta * (t_panel - t_c)
        new_panel = t_amb - heat * r_ext / area
        q_flux = heat / area
        t_hot = new_panel - q_flux * ((delta_p + SKIN_T) / lam_p + 1 / h_box)
        h_r_box = cavity_rad(t_hot, t_amb, eps=FLOOR["emissivity"])
        new_h = FLOOR["h_cv"] + h_r_box
        settled = abs(new_panel - t_panel) < 1e-7 and abs(new_h - h_box) < 1e-6
        t_panel, h_box = new_panel, new_h
        if settled:
            break
    heat = k_bay * (area - root_area) * (t_amb - t_c) + k_surface * fin_area * eta * (t_panel - t_c)
    return {"area": area, "edge": 2 * (length + FLOOR["width_m"]), "h_box": h_box,
            "k_bay": k_bay, "k_surface": k_surface, "m": m, "eta": eta,
            "fin_area": fin_area, "root_area": root_area, "t_panel": t_panel,
            "bay_heat": k_bay * (area - root_area) * (t_amb - t_c),
            "fin_heat": k_surface * fin_area * eta * (t_panel - t_c),
            "total": heat}


DEPTH_SIDE_CABIN = 0.08689


def build():
    rows = []
    for section in SECTIONS:
        average, area = section_geometry(section)
        spec = BAND_SPEC[section["zone"]]
        total_fraction = sum(item[2] for item in spec)
        for band_id, label, fraction, ins_skin, ins_frame, depth in spec:
            share = fraction / total_fraction
            band_area = area * share
            available = depth
            ins_skin_nom = ins_skin
            gap = max(0.0, available - ins_skin_nom)
            ins_eff = min(ins_skin_nom, available)
            frame_root = 0.0208 * sum(frame_data(no)[2] for no in section["frame_ids"]) * share
            stringer_root = 0.01429 * section["stringer_len_m"] * share
            crossing = 0.0208 * 0.01429 * section["crossings"] * share
            root_area = frame_root + stringer_root - crossing
            net_area = band_area - root_area
            result = path(ins_eff, gap, CONDITIONS[0]["t_s"], CONDITIONS[0]["t_c"])
            row = {"section": section["id"], "name": section["name"], "zone": section["zone"],
                   "length_m": section["length_m"], "perimeter_m": average, "area": area,
                   "band": band_id, "band_label": label, "band_area": band_area,
                   "net_area": net_area, "root_area": root_area, "depth_mm": depth * 1000,
                   "ins_skin_mm": ins_skin_nom * 1000, "ins_frame_mm": ins_frame * 1000,
                   "gap_mm": gap * 1000, "ins_eff_mm": ins_eff * 1000,
                   "k": result["k"], "r_gap": result["r_gap"], "h_prime": result["h_prime"],
                   "h_rad": result["h_rad"]}
            for condition in CONDITIONS:
                res = path(ins_eff, gap, condition["t_s"], condition["t_c"])
                row[f"phi_{condition['id']}"] = res["k"] * net_area * (condition["t_s"] - condition["t_c"])
                row[f"k_{condition['id']}"] = res["k"]
            rows.append(row)

    frame_rows = []
    for section in SECTIONS:
        average, area = section_geometry(section)
        spec = BAND_SPEC[section["zone"]]
        total_fraction = sum(item[2] for item in spec)
        for no in section["frame_ids"]:
            height, thickness, perimeter = frame_data(no)
            for band_id, label, fraction, ins_skin, ins_frame, depth in spec:
                share = fraction / total_fraction
                length = perimeter * share * (FRAME_GLASS_FACTOR if section["id"] == "A" else 1.0) * (0.5 if no in (5, 6, 7, 8) else 1.0)
                gap = max(0.0, depth - height - ins_frame)
                ins_eff = min(FRAME_INS_MM or ins_frame, depth - height)
                fin_area = 2 * length * height
                row = {"section": section["id"], "frame": str(no), "band": band_id,
                       "band_label": label, "length_m": length, "height_mm": height * 1000,
                       "thickness_mm": thickness * 1000, "ins_mm": ins_frame * 1000,
                       "gap_mm": gap * 1000, "area": fin_area}
                for condition in CONDITIONS:
                    res = path(ins_eff, gap, condition["t_s"], condition["t_c"])
                    surface = 1 / (res["r_ins"] + res["r_gap"] + LINER_T / LINER_LAMBDA + 1 / H_CABIN)
                    m, eta = fin(surface, thickness, height)
                    row[f"k_{condition['id']}"] = surface
                    row[f"eta_{condition['id']}"] = eta
                    row[f"phi_{condition['id']}"] = surface * fin_area * eta * (condition["t_s"] - condition["t_c"])
                frame_rows.append(row)

    stringer_rows = []
    for section in SECTIONS:
        _average, area = section_geometry(section)
        spec = BAND_SPEC[section["zone"]]
        total_fraction = sum(item[2] for item in spec)
        for band_id, label, fraction, ins_skin, ins_frame, depth in spec:
            share = fraction / total_fraction
            gap = max(0.0, depth - 0.019 - ins_skin)
            length = section["stringer_len_m"] * share
            fin_area = 2 * length * 0.019
            row = {"section": section["id"], "band": band_id, "band_label": label,
                   "count": section["stringers"], "length_m": length, "gap_mm": gap * 1000,
                   "area": fin_area}
            for condition in CONDITIONS:
                res = path(ins_skin, gap, condition["t_s"], condition["t_c"])
                surface = 1 / (res["r_ins"] + res["r_gap"] + LINER_T / LINER_LAMBDA + 1 / H_CABIN)
                m, eta = fin(surface, 0.0012, 0.019)
                row[f"k_{condition['id']}"] = surface
                row[f"eta_{condition['id']}"] = eta
                row[f"phi_{condition['id']}"] = surface * fin_area * eta * (condition["t_s"] - condition["t_c"])
            stringer_rows.append(row)

    floors = []
    for section in SECTIONS:
        if section["floor"]:
            for condition in CONDITIONS:
                result = floor_result(section, condition["t_amb"], condition["t_c"], H_CABIN)
                floors.append({"section": section["id"], "condition": condition["id"], **result})

    partitions = []
    for item in PARTITIONS:
        for condition in CONDITIONS:
            dt = condition["t_amb"] - condition["t_c"]
            r_gap = 0.0
            h_gap = 0.0
            if item["gap_m"] > 0:
                h_gap = 3.5 + cavity_rad(condition["t_amb"], condition["t_c"])
                r_gap = 1 / h_gap
            k = 1 / (1 / item["h_in"] + 0.002 / 130 + r_gap + 1 / 7)
            res = partition_result(item, condition["t_amb"], condition["t_s"], condition["t_c"], item["h_in"])
            partitions.append({"id": item["id"], "name": item["name"], "area": item["area"],
                               "gap_m": item["gap_m"], "h_gap": h_gap, "k": k, "condition": condition["id"],
                               "ka_b": res["ka_b"], "ka_eff": res["ka_eff"], "eta": res["eta"],
                               "t_eff": res["t_eff"], "heat": res["heat"]})

    totals = {}
    for condition in CONDITIONS:
        key = condition["id"]
        totals[key] = {
            "wall": sum(row[f"phi_{key}"] for row in rows),
            "frames": sum(row[f"phi_{key}"] for row in frame_rows),
            "stringers": sum(row[f"phi_{key}"] for row in stringer_rows),
            "floor": sum(row["total"] for row in floors if row["condition"] == key),
            "partitions": sum(row["heat"] for row in partitions if row["condition"] == key),
        }
        totals[key]["total"] = sum(totals[key].values())

    return {"sections": SECTIONS, "conditions": [{**c, "dT": c["t_s"] - c["t_c"]} for c in CONDITIONS],
            "bands": rows, "frames": frame_rows, "stringers": stringer_rows, "floors": floors,
            "partitions": partitions,
            "totals": totals, "floor_params": FLOOR}


if __name__ == "__main__":
    data = build()
    (OUT / f"calc1207{DATA_SUFFIX}.json").write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
    for condition in data["conditions"]:
        key = condition["id"]
        print(condition["label"], {k: round(v) for k, v in data["totals"][key].items()})
    for row in data["bands"]:
        print(row["section"], row["band_label"], f"area={row['band_area']:.2f}",
              f"ins={row['ins_skin_mm']:.1f}", f"gap={row['gap_mm']:.1f}",
              f"K={row['k_hot']:.3f}", f"phi={row['phi_hot']:.0f}")
