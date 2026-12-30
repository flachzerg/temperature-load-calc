import { G, K, KNOT, POLY, PRESSURE, R_AIR, RECOVERY, SOLAR, positive, scalar } from "./constants.ts"
import type { Scenario } from "./types.ts"

/** Dry ISA temperature through the lower stratosphere in Celsius. */
export function isaTemperatureC(h: number): number {
  return 15 - 0.0065 * Math.min(scalar(h, "altitude_m"), 11000)
}
/** Log interpolate the handoff pressure table, with ISA extrapolation. */
export function isaPressurePa(h: number): number {
  scalar(h, "altitude_m")
  if (h < -500) return 101325 * ((288.15 - 0.0065 * h) / 288.15) ** 5.255877
  if (h > 15000) return 22632.06 * Math.exp((-G * (h - 11000)) / (R_AIR * 216.65))
  let i = 1
  while (i < PRESSURE.length - 1 && PRESSURE[i][0] < h) i++
  const [a, p] = PRESSURE[i - 1],
    [b, q] = PRESSURE[i]
  return h === b ? q : p * (q / p) ** ((h - a) / (b - a))
}
/** Dry-air acoustic speed in m/s. */
export function speedOfSound(c: number): number {
  return Math.sqrt(1.4 * R_AIR * positive(c + K, "ambient K"))
}
/** Lumped Mach-squared coefficient including the classical factor 0.2. */
export function recoveryFactor(h: number, polynomial: boolean = false): number {
  scalar(h, "altitude_m")
  if (h >= 7620) return 0.18
  if (polynomial && h >= 1000) return POLY.reduce<number>((v, k) => v * (h / 1000) + k, 0)
  if (h <= RECOVERY[0][0]) return RECOVERY[0][1]
  const i = RECOVERY.findIndex(([x]) => x >= h),
    [a, p] = RECOVERY[i - 1],
    [b, q] = RECOVERY[i]
  return p + ((h - a) / (b - a)) * (q - p)
}
/** Handoff equation 12, including the zero-sun cold branch. */
export function solarFlux(h: number, cold: boolean = false): number {
  return cold ? 0 : SOLAR[0] * h ** 2 + SOLAR[1] * h + SOLAR[2]
}
/** Ground soak correlation with feet and Fahrenheit converted at the boundary. */
export function groundSkin(c: number, h: number, cold: boolean = false): number {
  return cold ? c : (c * 1.8 + 32 - 0.0009 * (h / 0.3048) + 17.136 - 32) / 1.8
}
/** Resolved operating point in SI with recovery provenance. */
export interface OperatingPoint {
  mode: "ground" | "flight"
  cold: boolean
  altitude_m: number
  ambient_c: number
  isa_temp_c: number
  isa_delta_c: number
  pressure_pa: number
  speed_of_sound_ms: number
  mach: number
  tas_ms: number
  tas_kt: number
  tas_kmh: number
  recovery_factor_effective: number
  recovery_factor_source: string
  r_equiv: number
  skin_c: number
  skin_source: string
  solar_irradiance_w_m2: number
  solar_source: string
  warnings: string[]
}
/** Resolve explicit or ISA atmosphere and all four speed conventions without mutating the scenario. */
export function resolveOperatingPoint(s: Partial<Scenario>): OperatingPoint {
  if (s.speed_mode != null && !["mach", "tas_ms", "tas_kmh", "tas_kt"].includes(s.speed_mode))
    throw new RangeError("Invalid speed_mode " + s.speed_mode)
  if (s.skin_mode != null && !["specified", "ambient", "recovery"].includes(s.skin_mode))
    throw new RangeError("Invalid skin_mode " + s.skin_mode)
  for (const key of ["cold", "ambient_is_skin"] as const)
    if (s[key] != null && typeof s[key] !== "boolean") throw new TypeError(key + " must be boolean")
  const h = scalar(s.altitude_m ?? 0, "altitude_m"),
    isa = isaTemperatureC(h),
    warnings: string[] = []
  const mode = s.mode ?? ((s.speed_value ?? 0) > 0 || (s.mach ?? 0) > 0 ? "flight" : "ground")
  if (
    !["flight", "ground"].includes(mode) ||
    !["specified", "isa_offset"].includes(s.ambient_mode ?? "specified")
  )
    throw new RangeError("Invalid mode or ambient_mode for " + s.id)
  const given = s.skin_c ?? s.skin_temperature_c
  const c =
    s.ambient_mode === "isa_offset"
      ? isa + scalar(s.isa_delta_c ?? 0, "isa_delta_c")
      : scalar(s.ambient_c ?? s.ambient_temperature_c ?? given, "ambient_c", -K)
  const a = speedOfSound(c),
    sm = s.speed_value != null && s.speed_mode ? s.speed_mode : "mach"
  const speed = scalar(
    s.speed_mode && s.speed_value != null ? s.speed_value : (s.mach ?? 0),
    "speed_value",
    0,
  )
  const tas = scalar(
    { mach: speed * a, tas_ms: speed, tas_kmh: speed / 3.6, tas_kt: speed * KNOT }[sm],
    "tas_ms",
    0,
  )
  const mach = sm === "mach" ? speed : tas / a,
    rf = s.recovery_factor_mode ?? "handoff_table",
    cold = !!s.cold || rf === "cold"
  if (!["handoff_table", "handoff_poly", "cold", "fixed"].includes(rf))
    throw new RangeError("recovery_factor_mode = " + rf)
  const f =
    rf === "fixed"
      ? scalar(s.recovery_factor ?? 0.18, "recovery_factor", 0, 2)
      : cold
        ? 0.18
        : recoveryFactor(h, rf === "handoff_poly")
  const fallback = rf === "handoff_poly" && !cold && h < 1000
  if (fallback) warnings.push("Polynomial below 1000 m, using recovery table")
  if (h < -500 || h > 15000) warnings.push("Pressure extrapolated outside handoff table")
  const explicit =
    s.skin_mode === "specified" || (given != null && s.skin_mode !== "ambient" && s.skin_mode !== "recovery")
  const ambient = s.ambient_is_skin || s.skin_mode === "ambient"
  return {
    mode,
    cold,
    altitude_m: h,
    ambient_c: c,
    isa_temp_c: isa,
    isa_delta_c: c - isa,
    pressure_pa: isaPressurePa(h),
    speed_of_sound_ms: a,
    mach,
    tas_ms: tas,
    tas_kmh: tas * 3.6,
    tas_kt: tas / KNOT,
    recovery_factor_effective: f,
    r_equiv: f / 0.2,
    recovery_factor_source:
      rf === "fixed"
        ? rf
        : cold
          ? "cold_fixed_0.18"
          : fallback
            ? "handoff_table_fallback"
            : rf === "handoff_poly" && h >= 7620
              ? "high_altitude_0.18"
              : rf,
    skin_c: explicit
      ? scalar(given, "skin_c", -K)
      : ambient
        ? c
        : mode === "ground"
          ? groundSkin(c, h, cold)
          : (c + K) * (1 + f * mach * mach) - K,
    skin_source: explicit
      ? "explicit_skin_c"
      : ambient
        ? "ambient_c"
        : mode === "ground"
          ? "ground_envelope"
          : "flight_recovery",
    solar_irradiance_w_m2:
      s.solar_irradiance_w_m2 == null
        ? solarFlux(h, cold)
        : scalar(s.solar_irradiance_w_m2, "solar_irradiance_w_m2", 0),
    solar_source:
      s.solar_irradiance_w_m2 != null ? "specified" : cold ? "handoff_cold_zero" : "handoff_formula_12",
    warnings,
  }
}
