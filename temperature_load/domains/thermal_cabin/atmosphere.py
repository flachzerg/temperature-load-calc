"""Unified atmosphere, aerodynamic recovery, and handoff scenario envelope generator.

All recovery calculations in this module use the handoff lumped factor ``f`` directly:
    T_s = T_env_K * (1 + f * Ma^2) - 273.15
Never multiply ``f`` by ``0.2``. The equivalent classical recovery factor is reported as
``r_equiv = f / 0.2`` for transparency.
"""

from __future__ import annotations

from math import exp, sqrt
from typing import Any, Mapping

from ...handoff import (
    AIR_WEATHER,
    CELSIUS_ZERO_K,
    GROUND_WEATHER,
    MACH_PROFILES,
    flight_skin,
    ground_skin,
    recovery_factor as handoff_recovery_factor,
    solar_flux,
)
from ...project_io import InputError
from ...workbench.contracts import Row
from ...workflow_parameters import pressure_at_altitude
from .vnext.schema import finite

GAMMA_AIR = 1.4
R_AIR_J_KG_K = 287.05287
G0_M_S2 = 9.80665
KT_TO_MS = 1852.0 / 3600.0
DEFAULT_LUMPED_RECOVERY_F = 0.18

# Exact 6th-degree polynomial from 热载荷计算工况1215.docx Eq. (9), valid for 1 <= h < 7.62 km.
F_POLY_COEFFS: tuple[float, ...] = (
    -2.87e-7,
    -1.55e-4,
    3.66e-3,
    -3.12e-2,
    0.122,
    -0.254,
    0.541,
)

AMBIENT_MODES = ("specified", "isa_offset")
SPEED_MODES = ("mach", "tas_ms", "tas_kmh", "tas_kt")
RECOVERY_FACTOR_MODES = ("handoff_table", "handoff_poly", "fixed")
CABIN_PRESETS = ("case1_24", "case2_21_27")
MERGE_MODES = ("replace", "append_new")

# Exact -115 m ambient temperatures from 热载荷计算工况1215.docx Table 1.
_AIR_MINUS_115_AMBIENT_C: dict[str, float] = {
    "冷天 -55": -55.0,
    "ISA": 15.75,
    "ISA+25": 40.75,
    "ISA+35": 50.75,
}


def isa_temperature_c(altitude_m: float) -> float:
    """Return International Standard Atmosphere temperature (C) through the lower stratosphere."""
    h = float(altitude_m)
    if h <= 11000.0:
        return 15.0 - 0.0065 * h
    return -56.5


def isa_pressure_pa(altitude_m: float) -> float:
    """Return static pressure (Pa), matching the handoff table within [-500, 15000] m."""
    h = float(altitude_m)
    if -500.0 <= h <= 15000.0:
        return pressure_at_altitude(h)
    if h <= 11000.0:
        t_k = 288.15 - 0.0065 * h
        return 101325.0 * (t_k / 288.15) ** 5.255877
    t_k = 216.65
    return 22632.06 * exp(-G0_M_S2 * (h - 11000.0) / (R_AIR_J_KG_K * t_k))


def speed_of_sound_ms(temperature_c: float) -> float:
    """Return local speed of sound (m/s) in dry air at static temperature (C)."""
    t_k = float(temperature_c) + CELSIUS_ZERO_K
    if t_k <= 0.0:
        raise InputError(f"环境温度低于绝对零度：{temperature_c}")
    return sqrt(GAMMA_AIR * R_AIR_J_KG_K * t_k)


def recovery_factor_poly(altitude_m: float) -> tuple[float, list[str]]:
    """Evaluate handoff Eq. (9) 6th-degree polynomial on [1000, 7620) m with boundary handling.

    Below 1000 m, falls back to linear interpolation of ``F_TABLE`` with a warning.
    At or above 7620 m, returns ``0.18``.
    """
    h_m = float(altitude_m)
    if h_m < 1000.0:
        val = handoff_recovery_factor(h_m)
        return val, [f"高度 {h_m:g} m 低于式(9)适用下限 1000 m，已回退至 F_TABLE 线性插值 ({val:.6f})"]
    if h_m >= 7620.0:
        return DEFAULT_LUMPED_RECOVERY_F, []
    h_km = h_m / 1000.0
    value = 0.0
    for coeff in F_POLY_COEFFS:
        value = value * h_km + coeff
    return value, []


def _to_mach_and_speeds(speed_mode: str, speed_value: float, a_ms: float) -> tuple[float, float, float, float]:
    """Convert any supported speed representation to (mach, tas_ms, tas_kmh, tas_kt)."""
    if speed_mode not in SPEED_MODES:
        raise InputError(f"不支持的速度模式：{speed_mode!r}")
    if not finite(speed_value) or speed_value < 0.0:
        raise InputError(f"速度值必须为非负有限数值，收到 {speed_value!r}")
    val = float(speed_value)
    if speed_mode == "mach":
        mach = val
        tas_ms = val * a_ms
    elif speed_mode == "tas_ms":
        tas_ms = val
        mach = val / a_ms
    elif speed_mode == "tas_kmh":
        tas_ms = val / 3.6
        mach = tas_ms / a_ms
    else:  # tas_kt
        tas_ms = val * KT_TO_MS
        mach = tas_ms / a_ms
    return mach, tas_ms, tas_ms * 3.6, tas_ms / KT_TO_MS


def resolve_operating_point(scenario: Mapping[str, Any]) -> Row:
    """Resolve one scenario's ambient state, speed, lumped factor f, skin temperature, and solar flux.

    Args:
        scenario: Mapping containing operating-point fields. Supports both legacy handoff
            fields (``ambient_c``, ``mach``, ``altitude_m``, ``mode``, ``cold``) and vNext
            fields (``ambient_mode``, ``isa_delta_c``, ``speed_mode``, ``speed_value``,
            ``recovery_factor_mode``, ``recovery_factor``).

    Returns:
        Dictionary containing resolved SI operating-point quantities, effective lumped
        recovery factor ``recovery_factor_effective``, equivalent ``r_equiv = f_eff / 0.2``,
        provenance tags, and any non-fatal ``warnings``.
    """
    if not isinstance(scenario, Mapping):
        raise InputError("工况输入必须为对象")
    warnings: list[str] = []

    raw_alt = scenario.get("altitude_m", 0.0)
    if raw_alt is None:
        raw_alt = 0.0
    if not finite(raw_alt):
        raise InputError(f"高度 altitude_m 必须为有限数值，收到 {raw_alt!r}")
    altitude_m = float(raw_alt)

    cold = bool(scenario.get("cold", False))
    mode = scenario.get("mode")
    if mode is None:
        has_flight_speed = (
            (scenario.get("speed_value") is not None and float(scenario.get("speed_value") or 0.0) > 0.0)
            or (scenario.get("mach") is not None and float(scenario.get("mach") or 0.0) > 0.0)
        )
        mode = "flight" if has_flight_speed else "ground"
    if mode not in ("ground", "flight"):
        raise InputError(f"不支持的工况模式：{mode!r}")

    ambient_mode = scenario.get("ambient_mode", "specified")
    if ambient_mode not in AMBIENT_MODES:
        raise InputError(f"不支持的环境温度模式：{ambient_mode!r}")

    isa_temp_c = isa_temperature_c(altitude_m)
    if ambient_mode == "isa_offset":
        raw_delta = scenario.get("isa_delta_c", 0.0)
        if raw_delta is None:
            raw_delta = 0.0
        if not finite(raw_delta):
            raise InputError(f"ISA 温差 isa_delta_c 必须为有限数值，收到 {raw_delta!r}")
        isa_delta_c = float(raw_delta)
        ambient_c = isa_temp_c + isa_delta_c
    else:
        raw_amb = scenario.get("ambient_c", scenario.get("ambient_temperature_c"))
        if raw_amb is None:
            raw_amb = scenario.get("skin_c", scenario.get("skin_temperature_c"))
        if not finite(raw_amb) or raw_amb < -CELSIUS_ZERO_K:
            raise InputError(f"需要有效的环境温度 ambient_c，收到 {raw_amb!r}")
        ambient_c = float(raw_amb)
        isa_delta_c = ambient_c - isa_temp_c

    pressure_pa = isa_pressure_pa(altitude_m)
    if not (-500.0 <= altitude_m <= 15000.0):
        warnings.append(f"高度 {altitude_m:g} m 超出标准交接表范围 [-500, 15000] m，已采用标准大气公式外推。")
    a_ms = speed_of_sound_ms(ambient_c)

    raw_speed_mode = scenario.get("speed_mode")
    raw_speed_val = scenario.get("speed_value")
    if raw_speed_mode is not None and raw_speed_val is not None:
        speed_mode = raw_speed_mode
        speed_value = float(raw_speed_val) if finite(raw_speed_val) else raw_speed_val
        mach, tas_ms, tas_kmh, tas_kt = _to_mach_and_speeds(speed_mode, speed_value, a_ms)
    elif raw_speed_mode is not None and raw_speed_mode != "mach" and scenario.get("mach") is None:
        speed_mode = raw_speed_mode
        speed_value = 0.0
        mach, tas_ms, tas_kmh, tas_kt = 0.0, 0.0, 0.0, 0.0
    else:
        speed_mode = raw_speed_mode or "mach"
        raw_mach = scenario.get("mach")
        if raw_mach is None:
            mach_val = 0.0
        else:
            if not finite(raw_mach) or raw_mach < 0.0:
                raise InputError(f"马赫数 mach 必须为非负有限数值，收到 {raw_mach!r}")
            mach_val = float(raw_mach)
        speed_value = mach_val
        mach, tas_ms, tas_kmh, tas_kt = _to_mach_and_speeds("mach", mach_val, a_ms)

    rf_mode = scenario.get("recovery_factor_mode", "handoff_table")
    if rf_mode not in RECOVERY_FACTOR_MODES:
        raise InputError(f"不支持的恢复因子模式：{rf_mode!r}")

    if rf_mode == "fixed":
        raw_f = scenario.get("recovery_factor")
        if raw_f is None:
            f_eff = DEFAULT_LUMPED_RECOVERY_F
        else:
            if not finite(raw_f) or raw_f < 0.0 or raw_f > 2.0:
                raise InputError(f"集总恢复因子 recovery_factor 必须在 [0, 2] 内，收到 {raw_f!r}")
            f_eff = float(raw_f)
        factor_source = "fixed"
    elif rf_mode == "handoff_poly":
        if cold:
            f_eff = DEFAULT_LUMPED_RECOVERY_F
            factor_source = "cold_fixed_0.18"
        else:
            f_eff, poly_warnings = recovery_factor_poly(altitude_m)
            warnings.extend(poly_warnings)
            if altitude_m < 1000.0:
                factor_source = "handoff_table_fallback"
            elif altitude_m >= 7620.0:
                factor_source = "high_altitude_0.18"
            else:
                factor_source = "handoff_poly"
    else:
        f_eff = DEFAULT_LUMPED_RECOVERY_F if cold else handoff_recovery_factor(altitude_m)
        factor_source = "cold_fixed_0.18" if cold else "handoff_table"

    r_equiv = f_eff / 0.2

    skin_mode = scenario.get("skin_mode")
    skin_given = scenario.get("skin_c", scenario.get("skin_temperature_c"))
    if skin_mode == "specified" or (skin_given is not None and skin_mode not in ("ambient", "recovery")):
        if not finite(skin_given) or skin_given < -CELSIUS_ZERO_K:
            raise InputError(f"指定蒙皮温度无效：{skin_given!r}")
        skin_c = float(skin_given)
        skin_source = "explicit_skin_c"
    elif bool(scenario.get("ambient_is_skin")) or skin_mode == "ambient":
        skin_c = ambient_c
        skin_source = "ambient_c"
    elif mode == "ground":
        skin_c = ground_skin(ambient_c, altitude_m, cold)
        skin_source = "ground_envelope"
    else:
        # Lumped factor f enters directly as T_s = T_env_K * (1 + f * M^2) - 273.15 (NO extra * 0.2).
        skin_c = (ambient_c + CELSIUS_ZERO_K) * (1.0 + f_eff * mach * mach) - CELSIUS_ZERO_K
        skin_source = "flight_recovery"

    raw_solar = scenario.get("solar_irradiance_w_m2")
    if raw_solar is not None:
        if not finite(raw_solar) or raw_solar < 0.0:
            raise InputError(f"太阳辐照度 solar_irradiance_w_m2 必须为非负有限数值，收到 {raw_solar!r}")
        solar_w_m2 = float(raw_solar)
        solar_source = "specified"
    else:
        solar_w_m2 = solar_flux(altitude_m, cold)
        solar_source = "handoff_cold_zero" if cold else "handoff_formula_12"

    return {
        "mode": mode,
        "altitude_m": altitude_m,
        "cold": cold,
        "ambient_mode": ambient_mode,
        "ambient_c": ambient_c,
        "isa_temp_c": isa_temp_c,
        "isa_delta_c": isa_delta_c,
        "pressure_pa": pressure_pa,
        "speed_of_sound_ms": a_ms,
        "speed_mode": speed_mode,
        "speed_value": speed_value,
        "mach": mach,
        "tas_ms": tas_ms,
        "tas_kmh": tas_kmh,
        "tas_kt": tas_kt,
        "recovery_factor_mode": rf_mode,
        "recovery_factor_effective": f_eff,
        "recovery_factor_source": factor_source,
        "r_equiv": r_equiv,
        "skin_c": skin_c,
        "skin_source": skin_source,
        "solar_irradiance_w_m2": solar_w_m2,
        "solar_source": solar_source,
        "warnings": warnings,
    }


def _cabin_temperature_for_case(preset: str, cold: bool, skin_c: float) -> float:
    """Select cabin setpoint according to the handoff cabin temperature preset."""
    if preset == "case1_24":
        return 24.0
    # case2_21_27: heating regime uses 21 C, cooling regime uses 27 C.
    return 21.0 if (cold or skin_c < 24.0) else 27.0


def generate_handoff_envelope_scenarios(
    options: Mapping[str, Any] | None = None,
    *,
    recovery_factor: float | None = None,
) -> list[Row]:
    """Generate the handoff ground + air scenario envelope (default 30 + 52 = 82 cases).

    Args:
        options: Optional mapping supporting:
            - ``mach_profile``: ``"cruise_max"`` (default), ``"cruise_min"``,
              ``"takeoff_max"``, or ``"takeoff_min"``.
            - ``cabin_preset``: ``"case1_24"`` (default) or ``"case2_21_27"``.
            - ``include_air_minus_115``: Include ``-115 m`` air cases when True (default False).
            - ``merge_mode``: ``"replace"`` (default) or ``"append_new"``.
            - ``existing_scenarios``: Existing scenario list used when ``merge_mode="append_new"``.
            - ``recovery_factor_mode``: Optional explicit recovery mode to attach to generated rows.
            - ``recovery_factor``: Optional fixed lumped recovery factor ``f`` in ``[0, 2]``.
        recovery_factor: Optional keyword override for fixed lumped recovery factor ``f``.

    Returns:
        List of scenario dictionaries ready for project ``scenario_sets[].scenarios``.
    """
    opts = dict(options or {})
    mach_profile = str(opts.get("mach_profile", "cruise_max"))
    if mach_profile not in MACH_PROFILES:
        raise InputError(f"不支持的马赫数包线：{mach_profile!r}")
    cabin_preset = str(opts.get("cabin_preset", "case1_24"))
    if cabin_preset not in CABIN_PRESETS:
        raise InputError(f"不支持的舱温预设：{cabin_preset!r}")
    merge_mode = str(opts.get("merge_mode", "replace"))
    if merge_mode not in MERGE_MODES:
        raise InputError(f"不支持的合并模式：{merge_mode!r}")
    include_air_minus_115 = bool(opts.get("include_air_minus_115", False))
    rf_mode = opts.get("recovery_factor_mode")
    if rf_mode is not None and rf_mode not in RECOVERY_FACTOR_MODES:
        raise InputError(f"不支持的恢复因子模式：{rf_mode!r}")
    raw_rf = recovery_factor if recovery_factor is not None else opts.get("recovery_factor")
    rf_value: float | None = None
    if raw_rf is not None:
        if not finite(raw_rf) or float(raw_rf) < 0.0 or float(raw_rf) > 2.0:
            raise InputError(f"集总恢复因子 recovery_factor 必须在 [0, 2] 内，收到 {raw_rf!r}")
        rf_value = float(raw_rf)

    mach_table = MACH_PROFILES[mach_profile]
    generated: list[Row] = []

    for weather, table in GROUND_WEATHER.items():
        cold = weather.startswith("冷天")
        for altitude, ambient in table.items():
            row: Row = {
                "id": f"ground-{weather.replace(' ', '-').replace('+', 'plus')}-{altitude}",
                "label": f"地面 {weather} {altitude} m",
                "weather": weather,
                "mode": "ground",
                "altitude_m": altitude,
                "ambient_c": ambient,
                "cabin_c": 24.0,
                "mach": None,
                "cold": cold,
            }
            if rf_mode is not None:
                row["recovery_factor_mode"] = rf_mode
            if rf_value is not None:
                row["recovery_factor"] = rf_value
            op = resolve_operating_point(row)
            row["cabin_c"] = _cabin_temperature_for_case(cabin_preset, cold, op["skin_c"])
            generated.append(row)

    air_altitudes: list[int] = list(range(0, 13000, 1000))
    if include_air_minus_115:
        air_altitudes.insert(0, -115)

    for weather, table in AIR_WEATHER.items():
        cold = weather.startswith("冷天")
        for altitude in air_altitudes:
            if altitude not in mach_table:
                continue
            ambient = _AIR_MINUS_115_AMBIENT_C[weather] if altitude == -115 else table[altitude]
            mach = mach_table[altitude]
            row = {
                "id": f"air-{weather.replace(' ', '-').replace('+', 'plus')}-{altitude}",
                "label": f"空中 {weather} {altitude} m",
                "weather": weather,
                "mode": "flight",
                "altitude_m": altitude,
                "ambient_c": ambient,
                "cabin_c": 24.0,
                "mach": mach,
                "cold": cold,
            }
            if rf_mode is not None:
                row["recovery_factor_mode"] = rf_mode
            if rf_value is not None:
                row["recovery_factor"] = rf_value
            op = resolve_operating_point(row)
            row["cabin_c"] = _cabin_temperature_for_case(cabin_preset, cold, op["skin_c"])
            generated.append(row)

    if merge_mode == "append_new":
        existing = opts.get("existing_scenarios") or []
        if not isinstance(existing, list):
            raise InputError("existing_scenarios 必须为数组")
        merged = [dict(item) for item in existing if isinstance(item, Mapping)]
        existing_ids = {item.get("id") for item in merged}
        for row in generated:
            if row["id"] not in existing_ids:
                merged.append(row)
                existing_ids.add(row["id"])
        return merged

    return generated
