/**
 * Pure operating-point physics engine aligned bit-for-bit with
 * `temperature_load/domains/thermal_cabin/atmosphere.py`, `handoff.py`,
 * and `workflow_parameters.py`.
 *
 * All aerodynamic recovery calculations use the handoff lumped factor `f`
 * directly:
 *   T_s = (T_env + 273.15) * (1 + f_eff * Ma^2) - 273.15
 * Never multiply `f` by 0.2. Classical recovery equivalence is reported as
 * `r_equiv = f_eff / 0.2`.
 */

export const GAMMA_AIR = 1.4;
export const R_AIR_J_KG_K = 287.05287;
export const G0_M_S2 = 9.80665;
export const CELSIUS_ZERO_K = 273.15;
export const KT_TO_MS = 1852.0 / 3600.0;
export const DEFAULT_LUMPED_RECOVERY_F = 0.18;

/**
 * Exact 6th-degree polynomial coefficients from handoff doc Eq. (9),
 * valid for 1000 <= h < 7620 m (evaluated with h in km).
 */
export const F_POLY_COEFFS = Object.freeze([
  -2.87e-7,
  -1.55e-4,
  3.66e-3,
  -3.12e-2,
  0.122,
  -0.254,
  0.541,
]);

/**
 * Exact historical recovery factor lookup knots (-0.305 m to 7620 m).
 * At or above 7620 m the handoff rule steps directly to 0.18.
 */
export const F_TABLE = Object.freeze([
  Object.freeze([-0.305, 0.384905]),
  Object.freeze([0, 0.378172]),
  Object.freeze([1000, 0.380903]),
  Object.freeze([2000, 0.324639]),
  Object.freeze([3000, 0.295183]),
  Object.freeze([4000, 0.257798]),
  Object.freeze([5000, 0.225643]),
  Object.freeze([6000, 0.200409]),
  Object.freeze([7000, 0.199531]),
  Object.freeze([7620, 0.19641]),
]);

/**
 * Exact static pressure lookup knots (Pa) used for log-linear interpolation
 * within [-500, 15000] m.
 */
export const PRESSURE_TABLE = Object.freeze({
  "-115": 102710,
  "0": 101325,
  "1000": 89870,
  "2000": 79490,
  "3000": 70110,
  "4000": 61640,
  "5000": 54020,
  "6000": 47180,
  "7000": 41060,
  "8000": 35600,
  "9000": 30740,
  "10000": 26440,
  "11000": 22630,
  "12000": 19330,
});

const PRESSURE_HEIGHTS = Object.freeze(
  Object.keys(PRESSURE_TABLE)
    .map(Number)
    .sort((a, b) => a - b),
);

export const AMBIENT_MODES = Object.freeze(["specified", "isa_offset"]);
export const SPEED_MODES = Object.freeze(["mach", "tas_ms", "tas_kmh", "tas_kt"]);
export const RECOVERY_FACTOR_MODES = Object.freeze(["handoff_table", "handoff_poly", "fixed"]);

/**
 * Check whether a value is a finite real number (rejecting booleans/strings/NaN).
 * @param {unknown} value
 * @returns {boolean}
 */
function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

/**
 * Format altitude cleanly for diagnostic messages (matching Python `:g`).
 * @param {number} value
 * @returns {string}
 */
function formatCompact(value) {
  if (!Number.isFinite(value)) return String(value);
  return Object.is(value, -0) ? "0" : Number(value.toPrecision(6)).toString();
}

/**
 * Return ISA static temperature (deg C) through the lower stratosphere.
 * Mirrors `atmosphere.isa_temperature_c`.
 * @param {number} altitudeM
 * @returns {number}
 */
export function isaTemperatureC(altitudeM) {
  const h = Number(altitudeM);
  if (!Number.isFinite(h)) {
    throw new RangeError(`高度 altitude_m 必须为有限数值，收到 ${String(altitudeM)}`);
  }
  if (h <= 11000.0) {
    return 15.0 - 0.0065 * h;
  }
  return -56.5;
}

/**
 * Return static pressure (Pa), matching the handoff log-linear pressure table
 * within [-500, 15000] m and falling back to the standard atmosphere formula outside.
 * Mirrors `atmosphere.isa_pressure_pa` and `workflow_parameters.pressure_at_altitude`.
 * @param {number} altitudeM
 * @returns {number}
 */
export function pressureAtAltitudePa(altitudeM) {
  const h = Number(altitudeM);
  if (!Number.isFinite(h)) {
    throw new RangeError(`高度 altitude_m 必须为有限数值，收到 ${String(altitudeM)}`);
  }
  if (h >= -500.0 && h <= 15000.0) {
    const exactKey = String(h);
    if (Number.isInteger(h) && Object.prototype.hasOwnProperty.call(PRESSURE_TABLE, exactKey)) {
      return Number(PRESSURE_TABLE[exactKey]);
    }
    let idx = 0;
    while (idx < PRESSURE_HEIGHTS.length && PRESSURE_HEIGHTS[idx] < h) {
      idx += 1;
    }
    const upper = Math.min(Math.max(idx, 1), PRESSURE_HEIGHTS.length - 1);
    const h0 = PRESSURE_HEIGHTS[upper - 1];
    const h1 = PRESSURE_HEIGHTS[upper];
    const p0 = PRESSURE_TABLE[String(h0)];
    const p1 = PRESSURE_TABLE[String(h1)];
    return p0 * (p1 / p0) ** ((h - h0) / (h1 - h0));
  }
  if (h <= 11000.0) {
    const tK = 288.15 - 0.0065 * h;
    return 101325.0 * (tK / 288.15) ** 5.255877;
  }
  const tK = 216.65;
  return 22632.06 * Math.exp((-G0_M_S2 * (h - 11000.0)) / (R_AIR_J_KG_K * tK));
}

/**
 * Return local speed of sound (m/s) in dry air at static temperature (deg C).
 * Mirrors `atmosphere.speed_of_sound_ms`.
 * @param {number} temperatureC
 * @returns {number}
 */
export function speedOfSoundMs(temperatureC) {
  const t = Number(temperatureC);
  if (!Number.isFinite(t)) {
    throw new RangeError(`环境温度必须为有限数值，收到 ${String(temperatureC)}`);
  }
  const tK = t + CELSIUS_ZERO_K;
  if (tK <= 0.0) {
    throw new RangeError(`环境温度低于绝对零度：${temperatureC}`);
  }
  return Math.sqrt(GAMMA_AIR * R_AIR_J_KG_K * tK);
}

/**
 * Evaluate historical lumped recovery factor `f` lookup table with the step
 * to `0.18` at `7620 m`. Mirrors `handoff.recovery_factor`.
 * @param {number} altitudeM
 * @returns {number}
 */
export function recoveryFactorTable(altitudeM) {
  const h = Number(altitudeM);
  if (!Number.isFinite(h)) {
    throw new RangeError(`高度 altitude_m 必须为有限数值，收到 ${String(altitudeM)}`);
  }
  if (h >= 8000.0) {
    return DEFAULT_LUMPED_RECOVERY_F;
  }
  if (h <= F_TABLE[0][0]) {
    return F_TABLE[0][1];
  }
  if (h >= F_TABLE[F_TABLE.length - 1][0]) {
    return DEFAULT_LUMPED_RECOVERY_F;
  }
  for (let i = 0; i < F_TABLE.length - 1; i += 1) {
    const [low, fLow] = F_TABLE[i];
    const [high, fHigh] = F_TABLE[i + 1];
    if (h >= low && h <= high) {
      const weight = (h - low) / (high - low);
      return fLow + weight * (fHigh - fLow);
    }
  }
  return DEFAULT_LUMPED_RECOVERY_F;
}

/**
 * Evaluate handoff Eq. (9) 6th-degree polynomial on `[1000, 7620) m`.
 * Below 1000 m falls back to `recoveryFactorTable` and emits a warning.
 * At or above 7620 m returns `0.18`.
 * Mirrors `atmosphere.recovery_factor_poly`.
 * @param {number} altitudeM
 * @returns {{ value: number, warnings: string[], source: string }}
 */
export function recoveryFactorPoly(altitudeM) {
  const h = Number(altitudeM);
  if (!Number.isFinite(h)) {
    throw new RangeError(`高度 altitude_m 必须为有限数值，收到 ${String(altitudeM)}`);
  }
  if (h < 1000.0) {
    const value = recoveryFactorTable(h);
    return {
      value,
      source: "handoff_table_fallback",
      warnings: [
        `高度 ${formatCompact(h)} m 低于式(9)适用下限 1000 m，已回退至 F_TABLE 线性插值 (${value.toFixed(6)})`,
      ],
    };
  }
  if (h >= 7620.0) {
    return {
      value: DEFAULT_LUMPED_RECOVERY_F,
      source: "high_altitude_0.18",
      warnings: [],
    };
  }
  const hKm = h / 1000.0;
  let value = 0.0;
  for (const coeff of F_POLY_COEFFS) {
    value = value * hKm + coeff;
  }
  return {
    value,
    source: "handoff_poly",
    warnings: [],
  };
}

/**
 * Convert a speed value from any supported unit mode to `(mach, tas_ms, tas_kmh, tas_kt)`.
 * Mirrors `atmosphere._to_mach_and_speeds`.
 * @param {string} speedMode
 * @param {number} speedValue
 * @param {number} aMs
 * @returns {{ mach: number, tas_ms: number, tas_kmh: number, tas_kt: number }}
 */
function toMachAndSpeeds(speedMode, speedValue, aMs) {
  if (!SPEED_MODES.includes(speedMode)) {
    throw new RangeError(`不支持的速度模式：${String(speedMode)}`);
  }
  const val = Number(speedValue);
  if (!isFiniteNumber(val) || val < 0.0) {
    throw new RangeError(`速度值必须为非负有限数值，收到 ${String(speedValue)}`);
  }
  let mach;
  let tasMs;
  if (speedMode === "mach") {
    mach = val;
    tasMs = val * aMs;
  } else if (speedMode === "tas_ms") {
    tasMs = val;
    mach = val / aMs;
  } else if (speedMode === "tas_kmh") {
    tasMs = val / 3.6;
    mach = tasMs / aMs;
  } else {
    tasMs = val * KT_TO_MS;
    mach = tasMs / aMs;
  }
  return {
    mach,
    tas_ms: tasMs,
    tas_kmh: tasMs * 3.6,
    tas_kt: tasMs / KT_TO_MS,
  };
}

/**
 * Convert a speed value expressed in `speedMode` to Mach number at static ambient temperature.
 * @param {number} speedValue
 * @param {"mach"|"tas_ms"|"tas_kmh"|"tas_kt"} speedMode
 * @param {number} ambientC
 * @returns {number}
 */
export function speedToMach(speedValue, speedMode, ambientC) {
  if (!SPEED_MODES.includes(speedMode)) {
    throw new RangeError(`不支持的速度模式：${String(speedMode)}`);
  }
  const val = Number(speedValue);
  if (!isFiniteNumber(val) || val < 0.0) {
    throw new RangeError(`速度值必须为非负有限数值，收到 ${String(speedValue)}`);
  }
  if (speedMode === "mach") {
    return val;
  }
  const aMs = speedOfSoundMs(ambientC);
  return toMachAndSpeeds(speedMode, val, aMs).mach;
}

/**
 * Convert a Mach number to the requested speed unit at static ambient temperature.
 * @param {number} mach
 * @param {"mach"|"tas_ms"|"tas_kmh"|"tas_kt"} speedMode
 * @param {number} ambientC
 * @returns {number}
 */
export function machToSpeed(mach, speedMode, ambientC) {
  if (!SPEED_MODES.includes(speedMode)) {
    throw new RangeError(`不支持的速度模式：${String(speedMode)}`);
  }
  const val = Number(mach);
  if (!isFiniteNumber(val) || val < 0.0) {
    throw new RangeError(`马赫数 mach 必须为非负有限数值，收到 ${String(mach)}`);
  }
  if (speedMode === "mach") {
    return val;
  }
  const aMs = speedOfSoundMs(ambientC);
  const tasMs = val * aMs;
  if (speedMode === "tas_ms") return tasMs;
  if (speedMode === "tas_kmh") return tasMs * 3.6;
  return tasMs / KT_TO_MS;
}

/**
 * Compute handoff solar irradiance (W/m^2) using Eq. (12), zeroed for cold cases.
 * Mirrors `handoff.solar_flux`.
 * @param {number} altitudeM
 * @param {boolean} [cold=false]
 * @returns {number}
 */
export function solarFluxWM2(altitudeM, cold = false) {
  if (cold) return 0.0;
  const h = Number(altitudeM);
  return (-19.0 / 7569000.0) * h * h + 0.05 * h + 1130.0;
}

/**
 * Compute handoff ground-stop skin temperature (deg C) using Eqs. (5) & (6).
 * Mirrors `handoff.ground_skin`.
 * @param {number} ambientC
 * @param {number} altitudeM
 * @param {boolean} [cold=false]
 * @returns {number}
 */
export function groundSkinC(ambientC, altitudeM, cold = false) {
  if (cold) return Number(ambientC);
  let temperatureF = Number(ambientC) * 1.8 + 32.0;
  temperatureF -= 0.0009 * (Number(altitudeM) / 0.3048);
  temperatureF += 17.136;
  return (temperatureF - 32.0) / 1.8;
}

/**
 * Resolve one scenario's complete physical operating point.
 * Returns both canonical backend `atmosphere.py` keys and concise UI aliases:
 *   `speed_of_sound_m_s`, `T_env_c`, `p_h_pa`, `mach`, `T_skin_c`, `q_solar_w_m2`,
 *   `r_equiv`, and `warnings[]`.
 *
 * @param {Record<string, any>} scenario
 * @returns {Record<string, any>}
 */
export function resolveOperatingPoint(scenario) {
  if (!scenario || typeof scenario !== "object") {
    throw new TypeError("工况输入必须为对象");
  }
  const warnings = [];

  const rawAlt = scenario.altitude_m === null || scenario.altitude_m === undefined
    ? 0.0
    : Number(scenario.altitude_m);
  if (!isFiniteNumber(rawAlt)) {
    throw new RangeError(`高度 altitude_m 必须为有限数值，收到 ${String(scenario.altitude_m)}`);
  }
  const altitudeM = rawAlt;

  const cold = Boolean(scenario.cold);
  let mode = scenario.mode;
  if (mode === null || mode === undefined) {
    const hasFlightSpeed =
      (scenario.speed_value != null && Number(scenario.speed_value) > 0.0) ||
      (scenario.mach != null && Number(scenario.mach) > 0.0);
    mode = hasFlightSpeed ? "flight" : "ground";
  }
  if (mode !== "ground" && mode !== "flight") {
    throw new RangeError(`不支持的工况模式：${String(mode)}`);
  }

  const ambientMode = scenario.ambient_mode ?? "specified";
  if (!AMBIENT_MODES.includes(ambientMode)) {
    throw new RangeError(`不支持的环境温度模式：${String(ambientMode)}`);
  }

  const isaTempC = isaTemperatureC(altitudeM);
  let ambientC;
  let isaDeltaC;
  if (ambientMode === "isa_offset") {
    const rawDelta = scenario.isa_delta_c === null || scenario.isa_delta_c === undefined
      ? 0.0
      : Number(scenario.isa_delta_c);
    if (!isFiniteNumber(rawDelta)) {
      throw new RangeError(`ISA 温差 isa_delta_c 必须为有限数值，收到 ${String(scenario.isa_delta_c)}`);
    }
    isaDeltaC = rawDelta;
    ambientC = isaTempC + isaDeltaC;
  } else {
    const rawAmbCandidate =
      scenario.ambient_c ??
      scenario.ambient_temperature_c ??
      scenario.skin_c ??
      scenario.skin_temperature_c;
    const rawAmb = rawAmbCandidate === null || rawAmbCandidate === undefined
      ? NaN
      : Number(rawAmbCandidate);
    if (!isFiniteNumber(rawAmb) || rawAmb < -CELSIUS_ZERO_K) {
      throw new RangeError(`需要有效的环境温度 ambient_c，收到 ${String(rawAmbCandidate)}`);
    }
    ambientC = rawAmb;
    isaDeltaC = ambientC - isaTempC;
  }

  const pressurePa = pressureAtAltitudePa(altitudeM);
  if (altitudeM < -500.0 || altitudeM > 15000.0) {
    warnings.push(`高度 ${formatCompact(altitudeM)} m 超出标准交接表范围 [-500, 15000] m，已采用标准大气公式外推。`);
  }
  const aMs = speedOfSoundMs(ambientC);

  const rawSpeedMode = scenario.speed_mode;
  const rawSpeedVal = scenario.speed_value;
  let speedMode;
  let speedValue;
  let converted;

  if (rawSpeedMode != null && rawSpeedVal != null && rawSpeedVal !== "") {
    speedMode = rawSpeedMode;
    speedValue = Number(rawSpeedVal);
    converted = toMachAndSpeeds(speedMode, speedValue, aMs);
  } else if (rawSpeedMode != null && rawSpeedMode !== "mach" && scenario.mach == null) {
    speedMode = rawSpeedMode;
    speedValue = 0.0;
    converted = {mach: 0.0, tas_ms: 0.0, tas_kmh: 0.0, tas_kt: 0.0};
  } else {
    speedMode = rawSpeedMode ?? "mach";
    let machVal;
    if (scenario.mach === null || scenario.mach === undefined || scenario.mach === "") {
      machVal = 0.0;
    } else {
      machVal = Number(scenario.mach);
      if (!isFiniteNumber(machVal) || machVal < 0.0) {
        throw new RangeError(`马赫数 mach 必须为非负有限数值，收到 ${String(scenario.mach)}`);
      }
    }
    speedValue = machVal;
    converted = toMachAndSpeeds("mach", machVal, aMs);
  }

  const rfMode = scenario.recovery_factor_mode ?? "handoff_table";
  if (!RECOVERY_FACTOR_MODES.includes(rfMode)) {
    throw new RangeError(`不支持的恢复因子模式：${String(rfMode)}`);
  }

  let fEff;
  let factorSource;
  if (rfMode === "fixed") {
    if (scenario.recovery_factor === null || scenario.recovery_factor === undefined || scenario.recovery_factor === "") {
      fEff = DEFAULT_LUMPED_RECOVERY_F;
    } else {
      const parsedF = Number(scenario.recovery_factor);
      if (!isFiniteNumber(parsedF) || parsedF < 0.0 || parsedF > 2.0) {
        throw new RangeError(`集总恢复因子 recovery_factor 必须在 [0, 2] 内，收到 ${String(scenario.recovery_factor)}`);
      }
      fEff = parsedF;
    }
    factorSource = "fixed";
  } else if (rfMode === "handoff_poly") {
    if (cold) {
      fEff = DEFAULT_LUMPED_RECOVERY_F;
      factorSource = "cold_fixed_0.18";
    } else {
      const poly = recoveryFactorPoly(altitudeM);
      fEff = poly.value;
      factorSource = poly.source;
      warnings.push(...poly.warnings);
    }
  } else {
    fEff = cold ? DEFAULT_LUMPED_RECOVERY_F : recoveryFactorTable(altitudeM);
    factorSource = cold ? "cold_fixed_0.18" : "handoff_table";
  }

  // Classical recovery equivalence only reported for transparency; never multiplied into f_eff.
  const rEquiv = fEff / 0.2;

  const skinMode = scenario.skin_mode;
  const skinGiven = scenario.skin_c ?? scenario.skin_temperature_c;
  let skinC;
  let skinSource;

  if (skinMode === "specified" || (skinGiven != null && skinGiven !== "" && skinMode !== "ambient" && skinMode !== "recovery")) {
    const parsedSkin = Number(skinGiven);
    if (!isFiniteNumber(parsedSkin) || parsedSkin < -CELSIUS_ZERO_K) {
      throw new RangeError(`指定蒙皮温度无效：${String(skinGiven)}`);
    }
    skinC = parsedSkin;
    skinSource = "explicit_skin_c";
  } else if (Boolean(scenario.ambient_is_skin) || skinMode === "ambient") {
    skinC = ambientC;
    skinSource = "ambient_c";
  } else if (mode === "ground") {
    skinC = groundSkinC(ambientC, altitudeM, cold);
    skinSource = "ground_envelope";
  } else {
    // Lumped factor f enters directly as T_s = (T_env + 273.15) * (1 + f_eff * M^2) - 273.15 (NO extra * 0.2).
    skinC = (ambientC + CELSIUS_ZERO_K) * (1.0 + fEff * converted.mach * converted.mach) - CELSIUS_ZERO_K;
    skinSource = "flight_recovery";
  }

  let solarWM2;
  let solarSource;
  if (scenario.solar_irradiance_w_m2 !== null && scenario.solar_irradiance_w_m2 !== undefined && scenario.solar_irradiance_w_m2 !== "") {
    const parsedSolar = Number(scenario.solar_irradiance_w_m2);
    if (!isFiniteNumber(parsedSolar) || parsedSolar < 0.0) {
      throw new RangeError(`太阳辐照度 solar_irradiance_w_m2 必须为非负有限数值，收到 ${String(scenario.solar_irradiance_w_m2)}`);
    }
    solarWM2 = parsedSolar;
    solarSource = "specified";
  } else {
    solarWM2 = solarFluxWM2(altitudeM, cold);
    solarSource = cold ? "handoff_cold_zero" : "handoff_formula_12";
  }

  return {
    mode,
    altitude_m: altitudeM,
    cold,
    ambient_mode: ambientMode,
    ambient_c: ambientC,
    T_env_c: ambientC,
    isa_temp_c: isaTempC,
    isa_delta_c: isaDeltaC,
    pressure_pa: pressurePa,
    p_h_pa: pressurePa,
    speed_of_sound_ms: aMs,
    speed_of_sound_m_s: aMs,
    speed_mode: speedMode,
    speed_value: speedValue,
    mach: converted.mach,
    tas_ms: converted.tas_ms,
    tas_kmh: converted.tas_kmh,
    tas_kt: converted.tas_kt,
    recovery_factor_mode: rfMode,
    recovery_factor_effective: fEff,
    recovery_factor_source: factorSource,
    r_equiv: rEquiv,
    skin_c: skinC,
    T_skin_c: skinC,
    skin_source: skinSource,
    solar_irradiance_w_m2: solarWM2,
    q_solar_w_m2: solarWM2,
    solar_source: solarSource,
    warnings,
  };
}
