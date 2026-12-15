"""按包线工况计算结构、太阳、人员热载荷。"""

import importlib.util
import json
import math
import pathlib
import sys

HERE = pathlib.Path(__file__).resolve().parent
root = HERE.parents[1]
sys.path.insert(0, str(root))

spec = importlib.util.spec_from_file_location("calc1207", HERE / "calc1207.py")
calc = importlib.util.module_from_spec(spec)
spec.loader.exec_module(calc)

DELTA_P = 22563.0
A_COCKPIT_GLASS = 0.63 * 1.2 + 0.7 * 0.7 + 0.7 * 0.52   # 风挡+通风窗+观察窗，含透射率
A_CABIN_GLASS = 0.7 * (5 * 0.071 * 2)

# 包线温度表：天气 -> {高度: 环境温度 ℃}
GROUND = {
    "冷天 -49": {-115: -49, 0: -49, 1000: -49, 2000: -49, 3000: -49, 4000: -49},
    "ISA": {-115: 15.75, 0: 15, 1000: 8.5, 2000: 2, 3000: -4.5, 4000: -11},
    "ISA+25": {-115: 40.75, 0: 40, 1000: 33.5, 2000: 27, 3000: 20.5, 4000: 14},
    "ISA+35": {-115: 50.75, 0: 50, 1000: 43.5, 2000: 37, 3000: 30.5, 4000: 24},
    "ISA+40": {-115: 55.75, 0: 55, 1000: 48.5, 2000: 42, 3000: 35.5, 4000: 29},
}
AIR = {
    "冷天 -55": {-115: -55, 0: -55, 1000: -55, 2000: -55, 3000: -55, 4000: -55, 5000: -55,
              6000: -55, 7000: -55, 8000: -55, 9000: -57.5, 10000: -64.0, 11000: -70, 12000: -70},
    "ISA": {-115: 15.75, 0: 15, 1000: 8.5, 2000: 2, 3000: -4.5, 4000: -11, 5000: -17.5,
            6000: -24, 7000: -30.5, 8000: -37, 9000: -43.5, 10000: -50, 11000: -56.5, 12000: -56.5},
    "ISA+25": {-115: 40.75, 0: 40, 1000: 33.5, 2000: 27, 3000: 20.5, 4000: 14, 5000: 7.5,
               6000: 1, 7000: -5.5, 8000: -12, 9000: -18.5, 10000: -25, 11000: -31.5, 12000: -31.5},
    "ISA+35": {-115: 50.75, 0: 50, 1000: 43.5, 2000: 37, 3000: 30.5, 4000: 24, 5000: 17.5,
               6000: 11, 7000: 4.5, 8000: -2, 9000: -8.5, 10000: -15, 11000: -21.5, 12000: -21.5},
}
PRESS = {-115: 102710, 0: 101325, 1000: 89870, 2000: 79490, 3000: 70110, 4000: 61640,
         5000: 54020, 6000: 47180, 7000: 41060, 8000: 35600, 9000: 30740,
         10000: 26440, 11000: 22630, 12000: 19330}
MACH = {-115: 0.38, 0: 0.38, 1000: 0.41, 2000: 0.43, 3000: 0.58, 4000: 0.62, 5000: 0.66,
        6000: 0.63, 7000: 0.74, 8000: 0.79, 9000: 0.79, 10000: 0.79, 11000: 0.79, 12000: 0.79}
F_TABLE = {-0.305: 0.384905, 0: 0.378172, 1000: 0.380903, 2000: 0.324639, 3000: 0.295183,
           4000: 0.257798, 5000: 0.225643, 6000: 0.200409, 7000: 0.199531, 7620: 0.19641}


def recovery_factor(altitude_m):
    if altitude_m >= 8000:
        return 0.18
    keys = sorted(F_TABLE)
    if altitude_m <= keys[0]:
        return F_TABLE[keys[0]]
    if altitude_m >= keys[-1]:
        return 0.18
    for low, high in zip(keys, keys[1:]):
        if low <= altitude_m <= high:
            span = high - low
            return F_TABLE[low] + (F_TABLE[high] - F_TABLE[low]) * (altitude_m - low) / span
    return 0.18


def solar_flux(altitude_m):
    return -19 / 7569000 * altitude_m ** 2 + 0.05 * altitude_m + 1130


def personnel(cabin_c, cold):
    factor = 0.2 if cold else 1.0
    cockpit = 2 * 4 * (188 - 4.7 * cabin_c) * factor
    cabin = (2 * 6 * (188 - 4.7 * cabin_c) + 3 * (188 - 4.7 * cabin_c)) * factor
    return cockpit, cabin


NET_FACTOR = {"A": 0.888289, "B": 0.843805, "C": 0.875955, "D": 0.868749}


def structure(t_amb, t_s, t_c, h_c=12.354, p_c=101325.0):
    """返回热流与 UA；UA 按 Σ K·A 计算，与温差无关。"""
    dT = t_s - t_c
    dT_amb = t_amb - t_c
    heat = {"cockpit": 0.0, "cabin": 0.0}
    ua = {"cockpit": 0.0, "cabin": 0.0}
    for section in calc.SECTIONS:
        target = "cockpit" if section["id"] == "A" else "cabin"
        spec_bands = calc.BAND_SPEC[section["zone"]]
        total_fraction = sum(item[2] for item in spec_bands)
        for band_id, label, fraction, ins_skin, ins_frame, depth in spec_bands:
            share = fraction / total_fraction
            gap = max(0.0, depth - ins_skin)
            res = calc.path(min(ins_skin, depth), gap, t_s, t_c, h_c=h_c)
            ka = res["k"] * section["area_m2"] * NET_FACTOR[section["id"]] * share
            heat[target] += ka * dT
            ua[target] += ka
            for number in section["frame_ids"]:
                height, thickness, perimeter = calc.frame_data(number)
                fgap = max(0.0, depth - height - ins_frame)
                fres = calc.path(min(ins_frame, depth - height), fgap, t_s, t_c, h_c=h_c)
                surface = 1 / (fres["r_ins"] + fres["r_gap"] + calc.LINER_T / calc.LINER_LAMBDA + 1 / h_c)
                _, eta = calc.fin(surface, thickness, height)
                ka = surface * 2 * perimeter * share * height * eta * (calc.FRAME_GLASS_FACTOR if section["id"] == "A" else 1.0) * (0.5 if number in (5, 6, 7, 8) else 1.0)
                heat[target] += ka * dT
                ua[target] += ka
            sgap = max(0.0, depth - 0.01998 - ins_skin)
            sres = calc.path(ins_skin, sgap, t_s, t_c, h_c=h_c)
            surface = 1 / (sres["r_ins"] + sres["r_gap"] + calc.LINER_T / calc.LINER_LAMBDA + 1 / h_c)
            _, eta = calc.fin(surface, 0.0012, 0.01998)
            length = section["stringer_len_m"] * share
            ka = surface * 2 * length * 0.01998 * eta
            heat[target] += ka * dT
            ua[target] += ka

    floor = calc.floor_result(next(s for s in calc.SECTIONS if s["id"] == "C"), t_amb, t_c, h_c)
    floor_ua = floor["k_bay"] * (floor["area"] - floor["root_area"]) + \
        floor["k_surface"] * floor["fin_area"] * floor["eta"]
    heat["cabin"] += floor["total"]
    ua["cabin"] += floor_ua

    part_heat = {"cockpit": 0.0, "cabin": 0.0}
    for item in calc.PARTITIONS:
        target = "cockpit" if item["id"] == "B4" else "cabin"
        res_part = calc.partition_result(item, t_amb, t_s, t_c, h_c, p_c)
        part_heat[target] += res_part["heat"]
        ua[target] += res_part["ka_b"] + res_part["ka_eff"]

    glass = calc.glazing_heat(t_s, t_c)
    if abs(dT) > 1e-9:
        ua["cockpit"] += glass["cockpit"] / dT
        ua["cabin"] += glass["cabin"] / dT
    cockpit = heat["cockpit"] + part_heat["cockpit"] + glass["cockpit"]
    cabin = heat["cabin"] + part_heat["cabin"] + glass["cabin"]
    ua_c = cockpit / dT if abs(dT) > 1e-9 else 0.0
    ua_k = cabin / dT if abs(dT) > 1e-9 else 0.0
    return {"cockpit": cockpit, "cabin": cabin, "total": cockpit + cabin,
            "ua_cockpit": ua_c, "ua_cabin": ua_k, "ua": ua_c + ua_k}


def flight_skin(t_env_c, altitude_m, mach, cold):
    t_k = t_env_c + 273.15
    if cold:
        return t_k * (1 + 0.18 * mach ** 2) - 273.15
    return t_k * (1 + recovery_factor(altitude_m) * mach ** 2) - 273.15


def ground_skin(t_env_c, altitude_m, cold):
    if cold:
        return t_env_c
    t_f = t_env_c * 1.8 + 32
    t_f = t_f - 0.0009 * (altitude_m / 0.3048) + 17.136
    return (t_f - 32) / 1.8


rows_air = []
for weather, table in AIR.items():
    cold = weather.startswith("冷天")
    for altitude in range(0, 12001, 1000):
        t_env = table[altitude]
        mach = MACH[altitude]
        t_s = flight_skin(t_env, altitude, mach, cold)
        res = structure(t_env, t_s, 24.0, 12.354, PRESS[altitude] + DELTA_P)
        q_s = 0.0 if cold else solar_flux(altitude)
        solar_cockpit = 0.0 if cold else A_COCKPIT_GLASS * q_s
        solar_cabin = 0.0 if cold else A_CABIN_GLASS * q_s
        crew_cockpit, crew_cabin = personnel(24.0, cold)
        rows_air.append({
            "weather": weather, "altitude_m": altitude, "t_env": t_env, "mach": mach,
            "t_skin": round(t_s, 2), "dT": round(t_s - 24.0, 2), "h_c": 9.5,
            "q_s": round(q_s, 1), "cold": cold,
            "struct_cockpit": round(res["cockpit"], 1), "struct_cabin": round(res["cabin"], 1),
            "struct_total": round(res["total"], 1),
            "solar_cockpit": round(solar_cockpit, 1), "solar_cabin": round(solar_cabin, 1),
            "crew_cockpit": round(crew_cockpit, 1), "crew_cabin": round(crew_cabin, 1),
            "total_cockpit": round(res["cockpit"] + solar_cockpit + crew_cockpit, 1),
            "total_cabin": round(res["cabin"] + solar_cabin + crew_cabin, 1),
            "total_all": round(res["total"] + solar_cockpit + solar_cabin + crew_cockpit + crew_cabin, 1),
            "ua_cockpit": round(res["ua_cockpit"], 1), "ua_cabin": round(res["ua_cabin"], 1),
            "ua": round(res["ua"], 1),
        })

rows_ground = []
for weather, table in GROUND.items():
    cold = weather.startswith("冷天")
    for altitude in sorted(table):
        t_env = table[altitude]
        t_s = ground_skin(t_env, altitude, cold)
        res = structure(t_env, t_s, 24.0)
        q_s = 0.0 if cold else solar_flux(altitude)
        solar_cockpit = 0.0 if cold else A_COCKPIT_GLASS * q_s
        solar_cabin = 0.0 if cold else A_CABIN_GLASS * q_s
        crew_cockpit, crew_cabin = personnel(24.0, cold)
        rows_ground.append({
            "weather": weather, "altitude_m": altitude, "t_env": t_env, "t_skin": round(t_s, 2),
        "dT": round(t_s - 24.0, 2), "q_s": round(q_s, 1),
        "struct_cockpit": round(res["cockpit"], 1), "struct_cabin": round(res["cabin"], 1),
        "struct_total": round(res["total"], 1),
        "solar_cockpit": round(solar_cockpit, 1), "solar_cabin": round(solar_cabin, 1),
        "crew_cockpit": round(crew_cockpit, 1), "crew_cabin": round(crew_cabin, 1),
        "total_cockpit": round(res["cockpit"] + solar_cockpit + crew_cockpit, 1),
        "total_cabin": round(res["cabin"] + solar_cabin + crew_cabin, 1),
        "total_all": round(res["total"] + solar_cockpit + solar_cabin + crew_cockpit + crew_cabin, 1),
        "ua_cockpit": round(res["ua_cockpit"], 1), "ua_cabin": round(res["ua_cabin"], 1),
        "ua": round(res["ua"], 1),
    })

rows_case2_air = []
for row in rows_air:
    t_c = 27.0 if row["total_all"] > 0 else 21.0
    weather = row["weather"]
    altitude = row["altitude_m"]
    t_env = row["t_env"]
    cold = weather.startswith("冷天")
    res = structure(t_env, row["t_skin"], t_c)
    crew_c, crew_k = personnel(t_c, cold)
    rows_case2_air.append({
        "weather": weather, "altitude_m": altitude, "t_env": t_env, "t_skin": row["t_skin"],
        "t_cabin": t_c, "mode": "制冷" if t_c == 27.0 else "加热",
        "struct_cockpit": round(res["cockpit"], 1), "struct_cabin": round(res["cabin"], 1),
        "struct_total": round(res["total"], 1),
        "solar_cockpit": row["solar_cockpit"], "solar_cabin": row["solar_cabin"],
        "crew_cockpit": round(crew_c, 1), "crew_cabin": round(crew_k, 1),
        "total_all": round(res["total"] + row["solar_cockpit"] + row["solar_cabin"] + crew_c + crew_k, 1),
        "ua_cockpit": round(res["ua_cockpit"], 1), "ua_cabin": round(res["ua_cabin"], 1),
        "ua": round(res["ua"], 1),
    })

rows_case2_ground = []
for row in rows_ground:
    t_c = 27.0 if row["total_all"] > 0 else 21.0
    cold = row["weather"].startswith("冷天")
    res = structure(row["t_env"], row["t_skin"], t_c)
    crew_c, crew_k = personnel(t_c, cold)
    rows_case2_ground.append({
        "weather": row["weather"], "altitude_m": row["altitude_m"], "t_env": row["t_env"],
        "t_skin": row["t_skin"], "t_cabin": t_c, "mode": "制冷" if t_c == 27.0 else "加热",
        "struct_cockpit": round(res["cockpit"], 1), "struct_cabin": round(res["cabin"], 1),
        "struct_total": round(res["total"], 1),
        "solar_cockpit": row["solar_cockpit"], "solar_cabin": row["solar_cabin"],
        "crew_cockpit": round(crew_c, 1), "crew_cabin": round(crew_k, 1),
        "total_all": round(res["total"] + row["solar_cockpit"] + row["solar_cabin"] + crew_c + crew_k, 1),
        "ua_cockpit": round(res["ua_cockpit"], 1), "ua_cabin": round(res["ua_cabin"], 1),
        "ua": round(res["ua"], 1),
    })

out = {"air": rows_air, "ground": rows_ground,
       "case2_air": rows_case2_air, "case2_ground": rows_case2_ground,
       "glass": {"cockpit": A_COCKPIT_GLASS, "cabin": A_CABIN_GLASS}}
(HERE / f"envelope{__import__('os').environ.get('DATA_SUFFIX', '')}.json").write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")
print("air rows", len(rows_air), "ground rows", len(rows_ground))
for row in rows_air[:3] + rows_air[-2:]:
    print(row["weather"], row["altitude_m"], "t_s", row["t_skin"], "struct", row["struct_total"], "UA", row["ua"])
for row in rows_ground:
    print(row["weather"], "t_s", row["t_skin"], "struct", row["struct_total"], "total", row["total_all"])
