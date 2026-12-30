import { positive, scalar } from "./constants.ts"
import type { Defaults, Material, Methods, Sample, Scenario, StorageLayer, TimeConfig } from "./types.ts"

/** Construct the exact grid including a shortened final step. */
function grid(duration: number, dt: number): number[] {
  const times = Array.from(
    { length: Math.floor(scalar(duration, "duration_s", 0) / positive(dt, "dt_s")) + 1 },
    (_, i) => i * dt,
  )
  if (times.at(-1)! < duration) times.push(duration)
  return times
}
/** Two-rate response with the coincident-root limit for small Biot number. */
export function transientLumped(
  delta: number,
  times: number[],
  tau: number,
  biot: number = 0.05,
  zeta: number = 1 / tau,
  rate: number = 1 / tau,
): number[] {
  positive(tau, "time constant")
  scalar(biot, "Biot", 0, 0.1)
  return times.map(
    (t) =>
      delta *
      (1 -
        (Math.abs(zeta - rate) < 1e-9 * Math.max(1, Math.abs(rate))
          ? (1 + rate * t) * Math.exp(-rate * t)
          : (rate * Math.exp(-zeta * t) - zeta * Math.exp(-rate * t)) / (rate - zeta))),
  )
}
/** Insulated slab response from the first 60 roots of tan(mu) = -mu/Bi. */
export function insulatedSeries(delta: number, times: number[], l: StorageLayer, h: number): number[] {
  const d = positive(l.thickness_m, "thickness"),
    k = positive(l.conductivity_w_m_k, "conductivity")
  const bi = (positive(h, "film") * d) / k,
    alpha = k / (positive(l.density_kg_m3, "density") * positive(l.specific_heat_j_kg_k, "specific heat"))
  const roots = Array.from({ length: 60 }, (_, i) => {
    let lo = (i + 0.5) * Math.PI + 1e-10,
      hi = (i + 1) * Math.PI - 1e-10
    for (let j = 0; j < 100; j++) {
      const x = (lo + hi) / 2,
        y = Math.tan(x) + x / bi
      if (Math.abs(y) < 1e-13) return x
      if ((Math.tan(lo) + lo / bi) * y <= 0) hi = x
      else lo = x
    }
    return (lo + hi) / 2
  })
  return times.map((t) => {
    const fo = (alpha * t) / (d * d)
    return (
      delta *
      Math.max(
        0,
        1 -
          roots.reduce(
            (s, x) => s + ((4 * Math.sin(x)) / (2 * x + Math.sin(2 * x))) * Math.exp(-x * x * fo),
            0,
          ),
      )
    )
  })
}
/** Input for backward Euler integration on an explicit time grid. */
export interface Forcing {
  time_s: number
  ambient_temp_c: number
  internal_heat_w: number
}
/** Advance the wall and cabin with a tridiagonal Thomas solve at each time step. */
export function implicitFdm(
  layers: StorageLayer[],
  forcing: Forcing[],
  capacity: number,
  n: number,
  h: number,
  area: number,
  initial: number = 0,
): { air: number[]; wall: number[][] } {
  if (!Number.isInteger(n) || n < 2 || !forcing.length)
    throw new RangeError("Invalid spatial_nodes or empty profile")
  positive(capacity, "capacity")
  positive(area, "area")
  positive(h, "inside film")
  let total = 0,
    k = 0,
    cv = 0
  for (const l of layers) {
    const d = positive(l.thickness_m, "thickness")
    total += d
    k += positive(l.conductivity_w_m_k, "conductivity") * d
    cv += positive(l.density_kg_m3, "density") * positive(l.specific_heat_j_kg_k, "specific heat") * d
  }
  const dx = positive(total, "total thickness") / n
  k /= total
  cv /= total
  const air = [initial],
    wall: number[][] = [Array(n).fill(initial)]
  for (let j = 1; j < forcing.length; j++) {
    const f = forcing[j],
      dt = positive(f.time_s - forcing[j - 1].time_s, "time step"),
      cabin = air[j - 1]
    const r = (k * dt) / Math.max(cv * dx * dx, 1e-30),
      den = Math.max(cv * dx * area, 1e-30)
    const rhs = wall[j - 1].slice(),
      c: number[] = []
    rhs[0] += r * f.ambient_temp_c
    rhs[n - 1] += r * cabin
    rhs[0] += (h * area * dt * cabin) / den
    for (let i = 0; i < n; i++) {
      const diag = i ? 1 + 2 * r + r * c[i - 1] : 1 + r + (h * area * dt) / den
      c[i] = -r / diag
      rhs[i] = (rhs[i] + (i ? r * rhs[i - 1] : 0)) / diag
    }
    for (let i = n - 2; i >= 0; i--) rhs[i] -= c[i] * rhs[i + 1]
    wall.push(rhs)
    air.push(cabin + (dt * (f.internal_heat_w + h * area * (rhs[n - 1] - cabin))) / capacity)
  }
  return { air, wall }
}
/** Map the steady aircraft ledger to the reference cabin and wall transient network. */
export function transientSeries(
  s: Scenario,
  config: TimeConfig,
  solver: Methods["transient_solver"],
  d: Defaults,
  materials: Material[],
  outer: number,
  cabin: number,
  h: number,
  area: number,
  total: number,
  wallW: number,
  enabled: boolean = true,
): Sample[] {
  const times = grid(config.duration_s, config.dt_s),
    exc = s.transient_excitation ?? {},
    mode = config.initial_temp_mode
  const initial =
    mode === "ambient"
      ? (s.ambient_c ?? outer)
      : mode === "steady_start"
        ? (exc.initial_cabin_temperature_c ?? cabin)
        : cabin
  const capacity = positive(
    exc.cabin_heat_capacity_j_k ?? d.cabin_heat_capacity_j_k ?? Math.max(area, 1) * 10000,
    "cabin_heat_capacity_j_k",
  )
  if (!enabled) area = 0
  const steady = mode === "steady_start" && area > 0,
    startW = steady ? wallW : 0,
    outer0 = steady ? outer : initial,
    inner0 = area ? initial + startW / (h * area) : initial
  const mat = materials.find((m) => m.id === "insulation" || m.kind === "insulation")
  const layer = {
    thickness_m: d.insulation_thickness_m,
    conductivity_w_m_k: d.insulation_conductivity_w_m_k,
    density_kg_m3: mat?.density_kg_m3 || 30,
    specific_heat_j_kg_k: mat?.specific_heat_j_kg_k || 840,
  }
  const points: Forcing[] = []
  for (const p of s.profile_points ?? exc.profile_points ?? []) {
    if (scalar(p.time_s, "profile time", 0) <= (points.at(-1)?.time_s ?? -1))
      throw new RangeError("Profile times must increase")
    points.push({
      time_s: p.time_s,
      ambient_temp_c: p.outer_temp_c ?? p.skin_c ?? p.ambient_temp_c ?? p.ambient_c ?? outer,
      internal_heat_w:
        (p.internal_heat_w ?? total - wallW) + startW - (p.cooling_capacity_w ?? s.cooling_capacity_w ?? 0),
    })
  }
  if (!points.length)
    points.push({
      time_s: 0,
      ambient_temp_c: outer,
      internal_heat_w: total - wallW + startW - (s.cooling_capacity_w ?? 0),
    })
  if (points[0].time_s > 0) points.unshift({ ...points[0], time_s: 0 })
  if (points.at(-1)!.time_s < config.duration_s) points.push({ ...points.at(-1)!, time_s: config.duration_s })
  const interp = (t: number, k: "ambient_temp_c" | "internal_heat_w", relative: boolean = false): number => {
    const i = points.findIndex((p, i) => i > 0 && p.time_s >= t),
      l = points[i - 1],
      r = points[i],
      f = (t - l.time_s) / (r.time_s - l.time_s)
    const shift = relative && k === "ambient_temp_c" ? outer0 : 0
    return relative ? (l[k] - shift) * (1 - f) + (r[k] - shift) * f : l[k] + f * (r[k] - l[k])
  }
  if (points.at(-1)!.time_s > config.duration_s) {
    const t = config.duration_s,
      end = {
        time_s: t,
        ambient_temp_c: interp(t, "ambient_temp_c"),
        internal_heat_w: interp(t, "internal_heat_w"),
      }
    points.splice(
      points.findIndex((p) => p.time_s >= t),
      points.length,
      end,
    )
  }
  let air = [initial],
    inner: number[] = []
  if (!area) {
    for (let i = 1; i < times.length; i++) {
      const power = (interp(times[i - 1], "internal_heat_w") + interp(times[i], "internal_heat_w")) / 2
      air.push(air[i - 1] + ((times[i] - times[i - 1]) * power) / capacity)
    }
    inner = air
  } else if (solver === "implicit_fdm_profile") {
    const result = implicitFdm(
      exc.layers ?? [layer],
      times.map((t) => ({
        time_s: t,
        ambient_temp_c: interp(t, "ambient_temp_c", true),
        internal_heat_w: interp(t, "internal_heat_w", true),
      })),
      capacity,
      config.spatial_nodes,
      h,
      area,
    )
    air = result.air.map((v) => initial + v)
    inner = result.wall.map((v) => inner0 + v.at(-1)!)
  } else {
    const delta = exc.delta_temperature_k ?? outer - outer0
    const rise =
      solver === "insulated_series_bi_gt_01"
        ? insulatedSeries(delta, times, layer, h)
        : transientLumped(delta, times, exc.time_constant_s ?? (d.skin_thickness_m * 2700 * 900) / h)
    inner = rise.map((v) => inner0 + v)
    for (let i = 1; i < times.length; i++) {
      const dt = times[i] - times[i - 1],
        power = interp(times[i], "internal_heat_w") - startW
      air.push((capacity * air[i - 1] + dt * (power + h * area * inner[i])) / (capacity + dt * h * area))
    }
  }
  return times.map((t, i) => ({
    time_s: t,
    outer_temp_c: interp(t, "ambient_temp_c"),
    inner_wall_temp_c: inner[i],
    cabin_temp_c: air[i],
    total_heat_w: scalar(
      i ? (capacity * (air[i] - air[i - 1])) / (t - times[i - 1]) : interp(t, "internal_heat_w"),
      s.id + " heat at " + t,
    ),
  }))
}
