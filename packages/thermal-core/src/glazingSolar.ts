import type { Aircraft, Glazing, Pane, Values } from "./types.ts"
import { scalar, sum } from "./constants.ts"

/** Solve Chapter 3 pane reflection, absorption and secondary inward heat. */
export function solveMultilayerGlazing(
  layers: Pane[],
  flux: number,
  area: number,
  inward: number = 0,
): Values {
  const incident = scalar(flux, "irradiance", 0) * scalar(area, "projected area", 0)
  let t = layers.length ? 1 : 0,
    r = 1,
    reflect = 0
  for (const l of layers) {
    const tau = scalar(l.transmittance_tau ?? l.tau ?? l.transmittance ?? 0, "tau", 0, 1)
    const rho = scalar(l.reflectance_rho ?? l.rho ?? l.reflectance ?? 0, "rho", 0, 1)
    scalar(tau + rho, "tau + rho", 0, 1 + 1e-9)
    t *= tau
    r *= rho
    reflect += rho * (1 - reflect) * (1 - t)
  }
  const tau = Math.min(t / Math.max(1 - r, 1e-9), 1),
    rho = Math.min(reflect * (1 - tau), 1 - tau),
    alpha = Math.max(0, 1 - tau - rho)
  const secondary = scalar(inward, "secondary fraction", 0, 1) * (alpha * incident)
  return {
    tau_eff: tau,
    rho_eff: rho,
    alpha_eff: alpha,
    transmitted_w: tau * incident,
    absorbed_w: alpha * incident,
    reflected_w: rho * incident,
    secondary_inward_w: secondary,
    inward_heat_w: tau * incident + secondary,
  }
}
/** Area used for projection, independent of structural cutouts. */
export function opticalArea(w: Glazing): number {
  return w.optical_override ? (w.optical_count ?? 0) * (w.optical_area_m2 ?? 0) : w.count * w.area_m2
}
/** Return a safe 3D normal vector when optical transmission is disabled or zero. */
function safeNormal(n: Glazing["normal"] | undefined): [number, number, number] {
  return Array.isArray(n) && n.length === 3 && n.every(Number.isFinite) ? [n[0], n[1], n[2]] : [1, 0, 0]
}
/** Project mirrored groups or find the first maximum on a one-degree azimuth/elevation grid. */
export function solarProjection(windows: Glazing[], policy: Aircraft["solar_policy"]): number[] {
  const weights = windows.map((w) => opticalArea(w) * (w.transmittance ?? 0)),
    deg = Math.PI / 180
  const project = (a: number, e: number): number[] => {
    const x = Math.cos(e * deg) * Math.cos(a * deg),
      y = Math.cos(e * deg) * Math.sin(a * deg),
      z = Math.sin(e * deg)
    return windows.map((w) => {
      const [nx, ny, nz] = safeNormal(w.normal)
      const d = nx * x + nz * z,
        l = Math.min(1, Math.max(0, d + ny * y))
      return w.symmetric ? (l + Math.min(1, Math.max(0, d - ny * y))) * 0.5 : l
    })
  }
  if (policy.mode === "direct" || !weights.some(Boolean))
    return project(policy.azimuth_deg ?? 0, policy.elevation_deg ?? 0)
  if (policy.mode === "side_independent") {
    const side = project(90, 0),
      top = project(0, 90)
    return windows.map((w, i) => (Math.abs(safeNormal(w.normal)[1]) > 0.995 ? side[i] : top[i]))
  }
  // Reuse the scan buffers. Only contenders within summation error need an expansion sum.
  const cos = Array.from({ length: 360 }, (_, i) => Math.cos(i * deg)),
    sin = Array.from({ length: 360 }, (_, i) => Math.sin(i * deg))
  const projections: number[] = [],
    terms: number[] = []
  let best = -1,
    result: number[] = []
  for (let a = 0; a < 360; a++)
    for (let e = 0; e <= 90; e++) {
      const x = cos[e] * cos[a],
        y = cos[e] * sin[a],
        z = sin[e]
      let score = 0
      for (let i = 0; i < windows.length; i++) {
        const w = windows[i],
          n = safeNormal(w.normal),
          d = n[0] * x + n[2] * z,
          dy = n[1] * y,
          l = Math.min(1, Math.max(0, d + dy))
        projections[i] = w.symmetric ? (l + Math.min(1, Math.max(0, d - dy))) * 0.5 : l
        terms[i] = weights[i] * projections[i]
        score += terms[i]
      }
      if (score < best * (1 - Number.EPSILON * (windows.length + 2))) continue
      const exact = sum(terms)
      if (exact > best) {
        best = exact
        result = projections.slice()
      }
    }
  return result
}
/** Conduction and transmitted solar heat in watts for one pane group. */
export function solveGlazing(
  w: Glazing,
  delta: number,
  flux: number,
  fraction: number,
  multi: boolean = false,
): { conduction_w: number; solar_w: number } {
  const optical = opticalArea(w),
    tau = w.transmittance ?? 0,
    u = w.u_w_m2_k ?? 0
  return {
    conduction_w: u * (w.count * w.area_m2) * delta,
    solar_w:
      flux === 0 || fraction === 0
        ? 0
        : multi
          ? solveMultilayerGlazing(
              w.optical_layers?.length
                ? w.optical_layers
                : w.layers?.length
                  ? w.layers
                  : [{ tau }],
              flux,
              optical * fraction,
              w.secondary_inward_fraction ?? w.inner_secondary_heat_fraction ?? 0,
            ).inward_heat_w
          : flux * optical * fraction * tau,
  }
}
