import { G, K, LEGACY_SIGMA, positive, scalar, sum } from "./constants.ts"
import { airProperties, radiativeH } from "./ch3Physics.ts"
import type { Gap, Values, Device } from "./types.ts"

/** Series resistance or a participating cavity at a fixed index. */
export interface PathLayer {
  id: string
  r: number
  d?: number
  epsilon?: number
  cavity?: Partial<Gap>
}
/** Solution and synchronous cavity updates, in physical order. */
export interface GapResult {
  total_resistance_m2_k_w: number
  heat_flux_w_m2: number
  layer_resistances_m2_k_w: number[]
  interface_temperatures_c: number[]
  iterations: {
    iteration: number
    gap_id: string
    index: number
    hot_temperature_c: number
    cold_temperature_c: number
    h_conv_w_m2_k: number
    h_rad_w_m2_k: number
    r_gap_m2_k_w: number
    delta_r_m2_k_w: number
  }[]
  converged: boolean
  gap_resistances_m2_k_w: Values
}
/** Handoff vertical free convection with a fixed mean-air viscosity. */
export function airH(d: number, dt: number): number {
  if (d <= 0) return 0
  const gr = (9.81 * (1 / 307) * d ** 3 * Math.abs(dt)) / 1.62e-5 ** 2
  const nu = gr <= 2000 ? 1 : (gr < 2e5 ? 0.18 * gr ** 0.25 : 0.065 * gr ** (1 / 3)) * d ** (1 / 9)
  return (nu * 0.0268) / d
}
/** Chapter 3 natural convection with orientation and transition regimes. */
export function stillAirGap(
  d: number,
  hot: number,
  cold: number,
  eps: number = 0.84,
  g: Partial<Gap> = {},
): Values {
  const mean = (hot + cold) / 2,
    p = airProperties(mean),
    height = positive(g.cavity_height_m ?? 0.5, "cavity height")
  const gr = (G * Math.abs(hot - cold) * Math.max(d, 0) ** 3) / ((mean + K) * p.nu_m2_s ** 2),
    factor = (Math.max(d, 0) / height) ** (1 / 9)
  const vertical =
    gr <= 2000
      ? 1
      : gr < 2e4
        ? 1 + (Math.log(gr / 2000) / Math.log(10)) * (0.18 * 2e4 ** 0.25 * factor - 1)
        : gr <= 2e5
          ? 0.18 * gr ** 0.25 * factor
          : 0.065 * gr ** (1 / 3) * factor
  const horizontal = gr < 1e4 ? 1 : gr <= 4e5 ? 0.195 * gr ** 0.25 : 0.068 * gr ** (1 / 3)
  const weight = Math.sin((g.tilt_deg ?? 90) * (Math.PI / 180)) ** 2
  const nu = scalar(
    {
      vertical,
      horizontal_hot_above: 1,
      horizontal_hot_below: horizontal,
      inclined: weight * vertical + (1 - weight) * horizontal,
    }[g.orientation ?? "vertical"],
    "Nusselt",
  )
  const conv = d > 0 ? (nu * p.lambda_w_m_k) / d : 0,
    rad = radiativeH(hot, cold, eps)
  return {
    h_conv_w_m2_k: conv,
    h_rad_w_m2_k: rad,
    h_total_w_m2_k: conv + rad,
    resistance_m2_k_w: d > 0 ? 1 / (conv + rad) : 0,
    grashof: gr,
    nusselt: d > 0 ? nu : 0,
    heat_flux_w_m2: d > 0 ? (conv + rad) * (hot - cold) : 0,
  }
}
/** Ventilated cavity flux with the small-discharge limit. */
export function ventilatedFlux(d: number, a: number, b: number, flow: number, v: Device): number {
  const eps = Number(v.emissivity_eff ?? 0.84)
  scalar(flow, "vent mass flow", 0)
  if (
    !["supply", "exhaust", "inflow", "outflow"].includes(String(v.flow_direction ?? v.direction ?? "exhaust"))
  )
    throw new RangeError("Invalid vent flow direction")
  if (flow <= 1e-9)
    return stillAirGap(d, a, b, eps, { cavity_height_m: Number(v.cavity_height_m ?? 0.5) }).heat_flux_w_m2
  positive(d, "vent gap")
  const props = airProperties((a + b) / 2),
    width = positive(v.channel_width_m ?? d, "width"),
    length = positive(v.flow_length_m ?? 1, "length")
  const velocity = flow / (props.rho_kg_m3 * Math.max(d * width, 1e-12))
  const x =
    ((4 * props.mu_pa_s * length) / (props.rho_kg_m3 * Math.max(velocity, 1e-12) * d ** 2)) *
    Math.max(length, d)
  const eta = Math.abs(x) < 1e-5 ? x / 2 - (x * x) / 6 + x ** 3 / 24 : 1 + Math.expm1(-x) / x
  const inlet = Number(v.inlet_temperature_c ?? b),
    outlet = inlet + eta * (a - inlet)
  let heat = (flow * props.cp_j_kg_k * (outlet - b)) / width
  if (["inflow", "supply"].includes(String(v.flow_direction ?? v.direction)))
    heat += (flow * props.cp_j_kg_k * (inlet - b) * (1 - eta)) / width
  return ((3.66 * props.lambda_w_m_k) / d + radiativeH(a, b, eps)) * (a - b) * eta + heat
}
/** Iterate gaps together. Native walls accept the previous iterate, generic stacks accept the update. */
export function solveGaps(
  path: PathLayer[],
  outer: number,
  cabin: number,
  options: {
    native?: boolean
    ch3?: boolean
    trace?: boolean
    maxIterations?: number
    tolerance?: number
  } = {},
): GapResult {
  scalar(outer, "outer")
  scalar(cabin, "cabin")
  const native = options.native,
    limit = positive(options.maxIterations ?? (native ? 100 : 60), "iteration limit")
  if (!Number.isInteger(limit)) throw new RangeError("Iteration limit must be an integer")
  const r = path.map((l) =>
      l.d != null && scalar(l.d, l.id + " thickness", 0) > 0 ? 0 : scalar(l.r, l.id, 0),
    ),
    updates = r.slice(),
    iterations: GapResult["iterations"] = []
  const interfaces = [outer],
    tol = positive(options.tolerance ?? (native ? 1e-8 : 1e-7), "gap tolerance")
  let converged = false
  for (let step = 1; step <= limit + 1; step++) {
    const total = native ? sum(r) : r.reduce((a, b) => a + b, 0),
      flux = total ? (outer - cabin) / total : 0
    let hot = outer,
      delta = 0
    for (let i = 0; i < path.length; i++) {
      const l = path[i],
        cold = !native && i === path.length - 1 ? cabin : hot - flux * r[i]
      interfaces[i + 1] = cold
      if (l.d && !converged && step <= limit) {
        const eps = l.epsilon ?? 0.5,
          coeff = options.ch3 ? stillAirGap(l.d, hot, cold, eps, l.cavity) : undefined
        const conv = coeff?.h_conv_w_m2_k ?? airH(l.d, hot - cold),
          rad = coeff?.h_rad_w_m2_k ?? radiativeH(hot, cold, eps, LEGACY_SIGMA)
        updates[i] = 1 / positive(conv + rad, l.id + " conductance")
        const change = updates[i] - r[i]
        delta = Math.max(delta, Math.abs(change))
        if (options.trace !== false)
          iterations.push({
            iteration: step,
            gap_id: l.id,
            index: i,
            hot_temperature_c: hot,
            cold_temperature_c: cold,
            h_conv_w_m2_k: conv,
            h_rad_w_m2_k: rad,
            r_gap_m2_k_w: updates[i],
            delta_r_m2_k_w: change,
          })
      }
      hot = cold
    }
    if (converged || step > limit || (native && delta < tol)) {
      if (native && step > limit) throw new Error("Gap convergence failed at " + outer + " / " + cabin)
      if (path.length) positive(total, "total resistance")
      const gap_resistances_m2_k_w: Values = Object.create(null)
      for (let i = 0; i < path.length; i++) if (path[i].d) gap_resistances_m2_k_w[path[i].id] = r[i]
      return {
        gap_resistances_m2_k_w,
        total_resistance_m2_k_w: total,
        heat_flux_w_m2: flux,
        layer_resistances_m2_k_w: r,
        interface_temperatures_c: interfaces,
        iterations,
        converged: converged || !!native,
      }
    }
    converged = delta < tol
    for (let i = 0; i < r.length; i++) r[i] = updates[i]
  }
  throw new Error("Invalid iteration count " + limit)
}
