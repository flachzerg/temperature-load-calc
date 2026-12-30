/**
 * Deterministic handoff envelope scenario batch generator.
 * Exact parity with `temperature_load/domains/thermal_cabin/atmosphere.py`
 * (`generate_handoff_envelope_scenarios`) and `temperature_load/handoff.py`
 * weather / Mach profile tables.
 */

import {
  DEFAULT_LUMPED_RECOVERY_F,
  RECOVERY_FACTOR_MODES,
  isaTemperatureC,
  resolveOperatingPoint,
} from "./scenarioPhysics.js";

/** Exact ground weather ambient temperature tables (deg C) from `handoff.py`. */
export const GROUND_WEATHER = Object.freeze({
  "冷天 -49": Object.freeze({"-115": -49, "0": -49, "1000": -49, "2000": -49, "3000": -49, "4000": -49}),
  ISA: Object.freeze({"-115": 15.75, "0": 15, "1000": 8.5, "2000": 2, "3000": -4.5, "4000": -11}),
  "ISA+25": Object.freeze({"-115": 40.75, "0": 40, "1000": 33.5, "2000": 27, "3000": 20.5, "4000": 14}),
  "ISA+35": Object.freeze({"-115": 50.75, "0": 50, "1000": 43.5, "2000": 37, "3000": 30.5, "4000": 24}),
  "ISA+40": Object.freeze({"-115": 55.75, "0": 55, "1000": 48.5, "2000": 42, "3000": 35.5, "4000": 29}),
});

/** Exact air weather ambient temperature tables (deg C) from `handoff.py`. */
export const AIR_WEATHER = Object.freeze({
  "冷天 -55": Object.freeze({
    "0": -55, "1000": -55, "2000": -55, "3000": -55, "4000": -55, "5000": -55,
    "6000": -55, "7000": -55, "8000": -55, "9000": -57.5, "10000": -64.0, "11000": -70, "12000": -70,
  }),
  ISA: Object.freeze({
    "0": 15, "1000": 8.5, "2000": 2, "3000": -4.5, "4000": -11, "5000": -17.5,
    "6000": -24, "7000": -30.5, "8000": -37, "9000": -43.5, "10000": -50, "11000": -56.5, "12000": -56.5,
  }),
  "ISA+25": Object.freeze({
    "0": 40, "1000": 33.5, "2000": 27, "3000": 20.5, "4000": 14, "5000": 7.5,
    "6000": 1, "7000": -5.5, "8000": -12, "9000": -18.5, "10000": -25, "11000": -31.5, "12000": -31.5,
  }),
  "ISA+35": Object.freeze({
    "0": 50, "1000": 43.5, "2000": 37, "3000": 30.5, "4000": 24, "5000": 17.5,
    "6000": 11, "7000": 4.5, "8000": -2, "9000": -8.5, "10000": -15, "11000": -21.5, "12000": -21.5,
  }),
});

/** Exact -115 m air ambient temperatures from handoff doc Table 1. */
export const AIR_MINUS_115_AMBIENT_C = Object.freeze({
  "冷天 -55": -55.0,
  ISA: 15.75,
  "ISA+25": 40.75,
  "ISA+35": 50.75,
});

/** Exact 4 Mach envelope profiles from `handoff.py`. */
export const MACH_PROFILES = Object.freeze({
  cruise_max: Object.freeze({
    "-115": 0.38, "0": 0.38, "1000": 0.41, "2000": 0.43, "3000": 0.58, "4000": 0.62,
    "5000": 0.66, "6000": 0.63, "7000": 0.74, "8000": 0.79, "9000": 0.79,
    "10000": 0.79, "11000": 0.79, "12000": 0.79,
  }),
  cruise_min: Object.freeze({
    "-115": 0.19, "0": 0.20, "1000": 0.21, "2000": 0.22, "3000": 0.24, "4000": 0.25,
    "5000": 0.27, "6000": 0.29, "7000": 0.31, "8000": 0.33, "9000": 0.35,
    "10000": 0.38, "11000": 0.41, "12000": 0.44,
  }),
  takeoff_max: Object.freeze({
    "-115": 0.28, "0": 0.28, "1000": 0.29, "2000": 0.31, "3000": 0.33, "4000": 0.35,
  }),
  takeoff_min: Object.freeze({
    "-115": 0.16, "0": 0.16, "1000": 0.17, "2000": 0.18, "3000": 0.20, "4000": 0.21,
  }),
});

export const MACH_PROFILE_LABELS = Object.freeze({
  cruise_max: "巡航最大马赫",
  cruise_min: "巡航最小马赫",
  takeoff_max: "起降最大马赫",
  takeoff_min: "起降最小马赫",
});

export const CABIN_PRESETS = Object.freeze(["case1_24", "case2_21_27"]);
export const MERGE_MODES = Object.freeze(["append", "replace", "new_pack"]);

export const DEFAULT_GROUND_ALTITUDES = Object.freeze([-115, 0, 1000, 2000, 3000, 4000]);
export const DEFAULT_AIR_ALTITUDES = Object.freeze([
  0, 1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000, 9000, 10000, 11000, 12000,
]);

/** Built-in preset templates for quick selection in the batch generator dialog. */
export const HANDOFF_PRESETS = Object.freeze({
  handoff_82: Object.freeze({
    id: "handoff_82",
    label: "交接标准 82 工况",
    description: "地面 5 天气 × 6 高度（30）+ 空中 4 天气 × 13 高度（52），严格对齐 1215 交接包。",
    includeGround: true,
    includeAir: true,
    groundWeathers: Object.keys(GROUND_WEATHER),
    airWeathers: Object.keys(AIR_WEATHER),
    groundAltitudes: DEFAULT_GROUND_ALTITUDES,
    airAltitudes: DEFAULT_AIR_ALTITUDES,
    includeAirMinus115: false,
    machProfile: "cruise_max",
    cabinPreset: "case1_24",
    recoveryFactorMode: "handoff_table",
    recoveryFactor: DEFAULT_LUMPED_RECOVERY_F,
  }),
  high_altitude_cruise: Object.freeze({
    id: "high_altitude_cruise",
    label: "高空巡航梯度",
    description: "覆盖 7000 至 12000 m 巡航高度层，4 套标准天气廓线（24 工况）。",
    includeGround: false,
    includeAir: true,
    groundWeathers: [],
    airWeathers: Object.keys(AIR_WEATHER),
    groundAltitudes: [],
    airAltitudes: Object.freeze([7000, 8000, 9000, 10000, 11000, 12000]),
    includeAirMinus115: false,
    machProfile: "cruise_max",
    cabinPreset: "case1_24",
    recoveryFactorMode: "fixed",
    recoveryFactor: DEFAULT_LUMPED_RECOVERY_F,
  }),
  ground_extremes: Object.freeze({
    id: "ground_extremes",
    label: "地面极值",
    description: "地面冷天 -49、ISA 与 ISA+40 三套极端天气 × 6 高度（18 工况）。",
    includeGround: true,
    includeAir: false,
    groundWeathers: Object.freeze(["冷天 -49", "ISA", "ISA+40"]),
    airWeathers: [],
    groundAltitudes: DEFAULT_GROUND_ALTITUDES,
    airAltitudes: [],
    includeAirMinus115: false,
    machProfile: "cruise_max",
    cabinPreset: "case1_24",
    recoveryFactorMode: "handoff_table",
    recoveryFactor: DEFAULT_LUMPED_RECOVERY_F,
  }),
  custom: Object.freeze({
    id: "custom",
    label: "自定义",
    description: "自由组合天气偏移、高度序列、马赫廓线与统一/分段恢复因子。",
    includeGround: true,
    includeAir: true,
    groundWeathers: Object.keys(GROUND_WEATHER),
    airWeathers: Object.keys(AIR_WEATHER),
    groundAltitudes: DEFAULT_GROUND_ALTITUDES,
    airAltitudes: DEFAULT_AIR_ALTITUDES,
    includeAirMinus115: false,
    machProfile: "cruise_max",
    cabinPreset: "case1_24",
    recoveryFactorMode: "handoff_table",
    recoveryFactor: DEFAULT_LUMPED_RECOVERY_F,
  }),
});

/** Format a weather token identically to backend `atmosphere.py` scenario IDs. */
function weatherSlug(weather) {
  return String(weather).replaceAll(" ", "-").replaceAll("+", "plus");
}

/** Deduplicate string labels while preserving caller order. */
function uniqueLabels(items) {
  const seen = new Set();
  const out = [];
  for (const item of items) {
    const text = String(item);
    if (!seen.has(text)) {
      seen.add(text);
      out.push(text);
    }
  }
  return out;
}

/** Ensure every generated scenario row carries a unique ID inside the batch. */
function allocateUniqueId(baseId, seenIds) {
  let id = baseId;
  let seq = 2;
  while (seenIds.has(id)) {
    id = `${baseId}-${seq}`;
    seq += 1;
  }
  seenIds.add(id);
  return id;
}

/** Select cabin temperature according to handoff preset. */
function cabinTempForCase(preset, cold, skinC) {
  if (preset === "case1_24") return 24.0;
  return cold || skinC < 24.0 ? 21.0 : 27.0;
}

/** Parse and deduplicate a list of finite altitudes in ascending order or caller order. */
function normalizeAltitudes(input, fallback) {
  if (!Array.isArray(input)) return [...fallback];
  const seen = new Set();
  const out = [];
  for (const item of input) {
    const val = Number(item);
    if (!Number.isFinite(val) || seen.has(val)) continue;
    seen.add(val);
    out.push(val);
  }
  return out;
}

/** Linearly interpolate or clamp Mach from a profile table when given a custom altitude. */
function lookupProfileMach(machTable, altitudeM) {
  const exactKey = String(altitudeM);
  if (Object.prototype.hasOwnProperty.call(machTable, exactKey)) {
    return machTable[exactKey];
  }
  return null;
}

/** Interpolate Mach for custom altitudes not present in the standard profile table. */
function interpolateProfileMach(machTable, altitudeM) {
  const knots = Object.keys(machTable)
    .map(Number)
    .sort((a, b) => a - b);
  if (!knots.length) return 0;
  if (altitudeM <= knots[0]) return machTable[String(knots[0])];
  if (altitudeM >= knots[knots.length - 1]) return machTable[String(knots[knots.length - 1])];
  for (let i = 0; i < knots.length - 1; i += 1) {
    const lo = knots[i];
    const hi = knots[i + 1];
    if (altitudeM >= lo && altitudeM <= hi) {
      const w = (altitudeM - lo) / (hi - lo);
      return machTable[String(lo)] + w * (machTable[String(hi)] - machTable[String(lo)]);
    }
  }
  return machTable[String(knots[knots.length - 1])];
}

/** Resolve recovery factor settings for a specific altitude (unified or split mode). */
function recoveryConfigForAltitude(altitudeM, unifiedMode, unifiedValue, splitConfig, attachDefault) {
  if (splitConfig?.enabled) {
    const threshold = Number.isFinite(Number(splitConfig.thresholdM))
      ? Number(splitConfig.thresholdM)
      : 7620;
    const isAbove = altitudeM >= threshold;
    const mode = isAbove
      ? (splitConfig.aboveMode ?? "fixed")
      : (splitConfig.belowMode ?? "handoff_table");
    const value = isAbove
      ? Number(splitConfig.aboveValue ?? DEFAULT_LUMPED_RECOVERY_F)
      : Number(splitConfig.belowValue ?? DEFAULT_LUMPED_RECOVERY_F);
    return {mode, value: Number.isFinite(value) ? value : DEFAULT_LUMPED_RECOVERY_F, attach: true};
  }
  const mode = unifiedMode ?? "handoff_table";
  const value = Number.isFinite(Number(unifiedValue)) ? Number(unifiedValue) : DEFAULT_LUMPED_RECOVERY_F;
  return {mode, value, attach: attachDefault};
}

/** Resolve weather ambient temperature (deg C) and metadata for one altitude. */
function resolveWeatherAmbient(weatherName, altitudeM, table, minus115Map, customOffsetMap) {
  const key = String(altitudeM);
  if (customOffsetMap.has(weatherName)) {
    const spec = customOffsetMap.get(weatherName);
    return {
      ambientC: isaTemperatureC(altitudeM) + spec.deltaC,
      cold: Boolean(spec.cold),
      ambientMode: "isa_offset",
      isaDeltaC: spec.deltaC,
    };
  }
  if (minus115Map && altitudeM === -115 && Object.prototype.hasOwnProperty.call(minus115Map, weatherName)) {
    return {
      ambientC: minus115Map[weatherName],
      cold: String(weatherName).startsWith("冷天"),
      ambientMode: "specified",
      isaDeltaC: null,
    };
  }
  if (table && Object.prototype.hasOwnProperty.call(table, key)) {
    return {
      ambientC: table[key],
      cold: String(weatherName).startsWith("冷天"),
      ambientMode: "specified",
      isaDeltaC: null,
    };
  }
  // Fallback for custom altitude paired with a known ISA+delta weather name.
  if (weatherName === "ISA") {
    return {ambientC: isaTemperatureC(altitudeM), cold: false, ambientMode: "specified", isaDeltaC: null};
  }
  const plusMatch = /^ISA\s*([+-]\s*\d+(?:\.\d+)?)$/i.exec(String(weatherName));
  if (plusMatch) {
    const delta = Number(plusMatch[1].replace(/\s+/g, ""));
    return {ambientC: isaTemperatureC(altitudeM) + delta, cold: false, ambientMode: "specified", isaDeltaC: null};
  }
  if (weatherName === "冷天 -49") {
    return {ambientC: -49, cold: true, ambientMode: "specified", isaDeltaC: null};
  }
  if (weatherName === "冷天 -55") {
    return {ambientC: altitudeM <= 8000 ? -55 : Math.max(-70, -55 - 0.0065 * (altitudeM - 8000) - 2.5), cold: true, ambientMode: "specified", isaDeltaC: null};
  }
  return {ambientC: isaTemperatureC(altitudeM), cold: String(weatherName).startsWith("冷天"), ambientMode: "specified", isaDeltaC: null};
}

/**
 * Generate handoff ground and flight scenarios deterministically.
 * Default call `generateHandoffScenarios()` emits the exact 82-case handoff pack:
 * 30 ground cases (5 weather × 6 altitudes) + 52 flight cases (4 weather × 13 altitudes).
 *
 * @param {object} [options={}]
 * @returns {Array<Record<string, any>>}
 */
export function generateHandoffScenarios(options = {}) {
  const opts = options && typeof options === "object" ? options : {};
  const presetId = opts.preset && HANDOFF_PRESETS[opts.preset] ? opts.preset : "handoff_82";
  const preset = HANDOFF_PRESETS[presetId];

  const machProfile = String(opts.machProfile ?? opts.mach_profile ?? preset.machProfile ?? "cruise_max");
  if (!Object.prototype.hasOwnProperty.call(MACH_PROFILES, machProfile)) {
    throw new RangeError(`不支持的马赫数包线：${machProfile}`);
  }
  const cabinPreset = String(opts.cabinPreset ?? opts.cabin_preset ?? preset.cabinPreset ?? "case1_24");
  if (!CABIN_PRESETS.includes(cabinPreset)) {
    throw new RangeError(`不支持的舱温预设：${cabinPreset}`);
  }

  const rawMerge = String(opts.mergeMode ?? opts.merge_mode ?? "replace");
  const mergeMode = rawMerge === "append_new" ? "append" : rawMerge;
  if (!MERGE_MODES.includes(mergeMode)) {
    throw new RangeError(`不支持的合并模式：${rawMerge}`);
  }

  const explicitRfMode = opts.recoveryFactorMode ?? opts.recovery_factor_mode;
  const rfMode = explicitRfMode ?? preset.recoveryFactorMode ?? "handoff_table";
  if (!RECOVERY_FACTOR_MODES.includes(rfMode)) {
    throw new RangeError(`不支持的恢复因子模式：${String(rfMode)}`);
  }
  const rfValue = opts.recoveryFactor ?? opts.recovery_factor ?? preset.recoveryFactor ?? DEFAULT_LUMPED_RECOVERY_F;
  const splitConfig = opts.recoveryFactorSplit ?? null;
  const attachRf = explicitRfMode !== undefined || rfMode !== "handoff_table" || Boolean(splitConfig?.enabled);

  const includeGround = opts.includeGround ?? preset.includeGround;
  const includeAir = opts.includeAir ?? preset.includeAir;
  const includeAirMinus115 = Boolean(opts.includeAirMinus115 ?? opts.include_air_minus_115 ?? preset.includeAirMinus115);
  const allowInterpolatedMach = Boolean(opts.allowInterpolatedMach);

  const customOffsets = Array.isArray(opts.customIsaOffsets) ? opts.customIsaOffsets : [];
  const customOffsetMap = new Map();
  const customNames = [];
  for (const item of customOffsets) {
    if (!item || typeof item !== "object") continue;
    const rawDelta = Number(item.deltaC);
    if (!Number.isFinite(rawDelta)) continue;
    const deltaC = Object.is(rawDelta, -0) ? 0 : rawDelta;
    const name = String(item.label || (deltaC === 0 ? "ISA" : `ISA${deltaC > 0 ? "+" : ""}${deltaC}`)).trim();
    if (!name) continue;
    customOffsetMap.set(name, {deltaC, cold: Boolean(item.cold)});
    if (!customNames.includes(name)) customNames.push(name);
  }

  const groundWeathers = uniqueLabels(
    Array.isArray(opts.groundWeathers)
      ? opts.groundWeathers
      : [...preset.groundWeathers, ...customNames],
  );
  const airWeathers = uniqueLabels(
    Array.isArray(opts.airWeathers)
      ? opts.airWeathers
      : [...preset.airWeathers, ...customNames],
  );

  const groundAltitudes = normalizeAltitudes(opts.groundAltitudes, preset.groundAltitudes);
  let airAltitudes = normalizeAltitudes(opts.airAltitudes, preset.airAltitudes);
  if (includeAirMinus115 && !airAltitudes.includes(-115)) {
    airAltitudes = [-115, ...airAltitudes];
  }

  const machTable = MACH_PROFILES[machProfile];
  const generated = [];
  const seenGeneratedIds = new Set();

  if (includeGround) {
    for (const weather of groundWeathers) {
      const table = GROUND_WEATHER[weather];
      for (const altitude of groundAltitudes) {
        const info = resolveWeatherAmbient(weather, altitude, table, null, customOffsetMap);
        const rfCfg = recoveryConfigForAltitude(altitude, rfMode, rfValue, splitConfig, attachRf);
        const preview = resolveOperatingPoint({
          mode: "ground",
          altitude_m: altitude,
          ambient_c: info.ambientC,
          cold: info.cold,
          recovery_factor_mode: rfCfg.mode,
          recovery_factor: rfCfg.mode === "fixed" ? rfCfg.value : undefined,
        });
        const cabinC = cabinTempForCase(cabinPreset, info.cold, preview.skin_c);
        const row = {
          id: allocateUniqueId(`ground-${weatherSlug(weather)}-${altitude}`, seenGeneratedIds),
          label: `地面 ${weather} ${altitude} m`,
          weather,
          mode: "ground",
          altitude_m: altitude,
          ambient_c: info.ambientC,
          cabin_c: cabinC,
          mach: null,
          cold: info.cold,
        };
        if (info.ambientMode === "isa_offset") {
          row.ambient_mode = "isa_offset";
          row.isa_delta_c = info.isaDeltaC;
        }
        if (rfCfg.attach) {
          row.recovery_factor_mode = rfCfg.mode;
          if (rfCfg.mode === "fixed") row.recovery_factor = rfCfg.value;
        }
        generated.push(row);
      }
    }
  }

  if (includeAir) {
    for (const weather of airWeathers) {
      const table = AIR_WEATHER[weather];
      for (const altitude of airAltitudes) {
        const exactMach = lookupProfileMach(machTable, altitude);
        const mach = exactMach !== null
          ? exactMach
          : allowInterpolatedMach
            ? interpolateProfileMach(machTable, altitude)
            : null;
        if (mach === null) continue;
        const info = resolveWeatherAmbient(weather, altitude, table, AIR_MINUS_115_AMBIENT_C, customOffsetMap);
        const rfCfg = recoveryConfigForAltitude(altitude, rfMode, rfValue, splitConfig, attachRf);
        const preview = resolveOperatingPoint({
          mode: "flight",
          altitude_m: altitude,
          ambient_c: info.ambientC,
          mach,
          cold: info.cold,
          recovery_factor_mode: rfCfg.mode,
          recovery_factor: rfCfg.mode === "fixed" ? rfCfg.value : undefined,
        });
        const cabinC = cabinTempForCase(cabinPreset, info.cold, preview.skin_c);
        const row = {
          id: allocateUniqueId(`air-${weatherSlug(weather)}-${altitude}`, seenGeneratedIds),
          label: `空中 ${weather} ${altitude} m`,
          weather,
          mode: "flight",
          altitude_m: altitude,
          ambient_c: info.ambientC,
          cabin_c: cabinC,
          mach,
          cold: info.cold,
        };
        if (info.ambientMode === "isa_offset") {
          row.ambient_mode = "isa_offset";
          row.isa_delta_c = info.isaDeltaC;
        }
        if (rfCfg.attach) {
          row.recovery_factor_mode = rfCfg.mode;
          if (rfCfg.mode === "fixed") row.recovery_factor = rfCfg.value;
        }
        generated.push(row);
      }
    }
  }

  if (mergeMode === "append") {
    const existing = opts.existingScenarios ?? opts.existing_scenarios ?? [];
    if (!Array.isArray(existing)) {
      throw new RangeError("existingScenarios 必须为数组");
    }
    const merged = existing
      .filter((item) => item && typeof item === "object")
      .map((item) => ({...item}));
    const existingIds = new Set(merged.map((item) => item.id));
    for (const row of generated) {
      if (!existingIds.has(row.id)) {
        merged.push(row);
        existingIds.add(row.id);
      }
    }
    return merged;
  }

  return generated;
}

/**
 * Summarize a candidate list of scenarios for live batch-generator preview.
 * @param {Array<Record<string, any>>} scenarios
 * @returns {{ count: number, groundCount: number, airCount: number, minSkinC: number|null, maxSkinC: number|null, warningCount: number }}
 */
export function summarizeGeneratedScenarios(scenarios) {
  let groundCount = 0;
  let airCount = 0;
  let minSkinC = Infinity;
  let maxSkinC = -Infinity;
  let warningCount = 0;

  for (const row of scenarios || []) {
    if (row.mode === "ground") groundCount += 1;
    else airCount += 1;
    try {
      const op = resolveOperatingPoint(row);
      if (Number.isFinite(op.T_skin_c)) {
        minSkinC = Math.min(minSkinC, op.T_skin_c);
        maxSkinC = Math.max(maxSkinC, op.T_skin_c);
      }
      warningCount += op.warnings.length;
    } catch {
      warningCount += 1;
    }
  }

  return {
    count: (scenarios || []).length,
    groundCount,
    airCount,
    minSkinC: Number.isFinite(minSkinC) ? minSkinC : null,
    maxSkinC: Number.isFinite(maxSkinC) ? maxSkinC : null,
    warningCount,
  };
}
