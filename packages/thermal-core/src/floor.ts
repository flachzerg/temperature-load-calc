import { K, LEGACY_SIGMA, positive, scalar } from "./constants.ts"
import type { DynamicFloorInput, Floor, Values } from "./types.ts"
import { resistance } from "./materials.ts"
import { radiativeH } from "./ch3Physics.ts"
import { airH } from "./gapSolver.ts"
import { finEfficiency } from "./ribFin.ts"

/** Panel and beam contributions in watts. */
export interface FloorResult {
  heat_w: number
  panel_w: number
  beam_w: number
  effective_u_w_m2_k: number
  iterations: number
  cavity_temp_c: number
  balance_residual_w: number
}
/** Legacy double-cavity wingbox iteration with a common plate temperature. */
function wingbox(f: Floor, a: number, c: number, h: number): Values {
  const w = f.wingbox!,
    width = f.area_m2! / w.length_m,
    area = w.length_m * width
  const metal = resistance(f.deck!) + resistance(f.ceiling!),
    r = resistance(f.insulation!),
    u = 1 / (r + 1 / h)
  const eta = finEfficiency(u, w.beam_thickness_m, w.beam_height_m, f.ceiling!.conductivity_w_m_k).efficiency
  const fin = 2 * w.beam_count * w.length_m * w.beam_height_m,
    root = w.beam_count * w.length_m * w.beam_thickness_m
  const film = (x: number, y: number): number =>
    w.outside_h_w_m2_k + radiativeH(x, y, w.effective_emissivity, LEGACY_SIGMA)
  let box = film(a, c),
    panel = c
  const bay = (): number => (1 / (w.cavity_count / box + metal + r + 1 / h)) * (area - root) * (a - c)
  const beam = (): number => u * fin * eta * (panel - c)
  for (let i = 1; i <= 60; i++) {
    const q = bay() + beam(),
      next = a - (q * (w.cavity_count / box + metal)) / area
    const updated = film(next - (q / area) * (metal + (w.cavity_count - 1) / box), a)
    const ok = Math.abs(next - panel) < 1e-7 && Math.abs(updated - box) < 1e-6
    panel = next
    box = updated
    if (ok)
      return {
        panel_w: bay(),
        beam_w: beam(),
        iterations: i,
        cavity_temp_c: panel,
        balance_residual_w: Math.abs(((a - panel) * area) / (w.cavity_count / box + metal) - bay() - beam()),
      }
  }
  throw new Error("Wingbox failed to converge at " + panel + " C for " + f.id)
}
/** Solve the Kelvin-weighted cavity energy balance by bounded bisection. */
function layered(f: Floor, skin: number, c: number, a: number, h: number, legacy: boolean = false): Values {
  const b = f.beam!,
    n = positive(b.count, "beam count"),
    area = f.area_m2! / n
  const r = resistance(f.deck!) + resistance(f.felt!),
    ins = resistance(f.ceiling!) + resistance(f.insulation!)
  const gap = (t: number): number => airH(0.15, t - c) + radiativeH(t, c, 0.5, LEGACY_SIGMA)
  const panel = (1 / (1 / h + r + ins + 1 / gap(a) + 1 / 5)) * area * (a - c)
  const k2 = 1 / (1 / 5 + ins),
    u = b.perimeter_m,
    l = b.fin_length_m,
    a1 = b.top_area_m2,
    a2 = b.bottom_area_m2,
    a3 = b.side_area_m2
  const evalAt = (t: number): [number, number] => {
    const air = gap(t),
      tc = c + K,
      ta = a + K,
      ts = Math.max(1, t + K)
    const w1 = h * a1 * tc,
      w2 = k2 * a2 * ta,
      w3 = air * a3 * ts,
      w = Math.max(w1 + w2 + w3, 1e-12)
    const k = w / Math.max(a1 * tc + a2 * ta + a3 * ts, 1e-12),
      te = (h * a1 * c + k2 * a2 * a + air * a3 * t) / Math.max(h * a1 + k2 * a2 + air * a3, 1e-12)
    const ml = Math.sqrt((k * u) / Math.max(b.conductivity_w_m_k * b.conduction_area_m2, 1e-12)) * l
    const heat = k * (2 * u * l) * (ml < 1e-9 ? 1 : Math.tanh(ml) / ml) * (skin - te)
    return [(w3 / w) * heat - (1 / (1 / h + r + 1 / air)) * area * (t - c), ((w1 + w3) / w) * heat]
  }
  let lo = Math.min(skin, c, a),
    hi = Math.max(skin, c, a),
    left = evalAt(lo)[0]
  if (left * evalAt(hi)[0] > 0 && hi - lo > 1e-12) throw new Error("No physical cavity root for " + f.id)
  for (let i = 1; i <= 60; i++) {
    const t = (lo + hi) / 2,
      [res, beam] = evalAt(t)
    if (Math.abs(res) < (legacy ? 1e-6 : 1e-7 / n) || hi - lo < (legacy ? 1e-6 : 1e-11))
      return {
        panel_w: panel * n,
        beam_w: beam * n,
        iterations: i,
        cavity_temp_c: t,
        balance_residual_w: Math.abs(res) * n,
      }
    if (left * res >= 0) {
      lo = t
      left = res
    } else hi = t
  }
  throw new Error("Floor cavity failed to converge for " + f.id)
}
/** Solve one active floor against the supplied cargo, wingbox or zone temperature. */
export function solveFloor(
  f: Floor,
  skin: number,
  cabin: number,
  adjacent: number = skin,
  h: number = 12.354,
): FloorResult {
  if (!f.enabled)
    return {
      heat_w: 0,
      panel_w: 0,
      beam_w: 0,
      iterations: 0,
      cavity_temp_c: cabin,
      balance_residual_w: 0,
      effective_u_w_m2_k: 0,
    }
  const area = positive(f.area_m2, "floor area"),
    dt = scalar(adjacent, "adjacent") - scalar(cabin, "cabin")
  positive(h, "inside film")
  if (f.method === "specified_u") {
    const u = positive(f.specified_u_w_m2_k, "specified U"),
      q = area * u * dt
    return {
      heat_w: q,
      panel_w: q,
      beam_w: 0,
      effective_u_w_m2_k: u,
      iterations: 0,
      cavity_temp_c: adjacent,
      balance_residual_w: 0,
    }
  }
  if (f.method !== "handoff_wingbox" && f.method !== "layered_beam")
    throw new Error("Unsupported floor method " + f.method)
  const p =
    f.method === "handoff_wingbox" ? wingbox(f, adjacent, cabin, h) : layered(f, skin, cabin, adjacent, h)
  const heat = scalar(p.panel_w + p.beam_w, "floor " + f.id)
  return {
    panel_w: p.panel_w,
    beam_w: p.beam_w,
    iterations: p.iterations,
    cavity_temp_c: p.cavity_temp_c,
    balance_residual_w: p.balance_residual_w,
    heat_w: heat,
    effective_u_w_m2_k: dt ? heat / (area * dt) : 0,
  }
}

/** Dynamic v3 floor with historical convergence thresholds or parallel beam and panel paths. */
export function dynamicFloor(
  f: Floor,
  raw: DynamicFloorInput,
  skin: number,
  c: number,
  h: number,
  lower: number = skin,
): FloorResult {
  const area = f.area_m2 ?? 0,
    dt = skin - c
  if (!f.enabled || !area || raw.model === "specified_u_v1")
    return solveFloor({ ...f, enabled: f.enabled && area > 0 }, skin, c, skin, h)
  if (f.method === "layered_beam" && raw.model === "double_cavity_fin_v1") {
    const p = layered(f, skin, c, lower, h, true),
      heat = p.panel_w + p.beam_w
    return {
      heat_w: heat,
      panel_w: p.panel_w,
      beam_w: p.beam_w,
      balance_residual_w: p.balance_residual_w,
      cavity_temp_c: p.cavity_temp_c,
      iterations: p.iterations,
      effective_u_w_m2_k: dt ? heat / (area * dt) : 0,
    }
  }
  const gap = 1 / (airH(0.15, dt) + radiativeH(skin, c, 0.5, LEGACY_SIGMA)) + 1 / 5
  const carpet = resistance(f.felt!),
    insulation = resistance(f.insulation!),
    base = gap + insulation + carpet + 1 / h
  const u = raw.beam_u ?? raw.u,
    l = raw.beam_length_m ?? raw.L,
    k = raw.beam_conductivity_w_m_k ?? raw.lambda_
  let beamArea = 0,
    bridge = base
  if (raw.model === "layered_floor_v1" && u != null) {
    beamArea = area * Math.min(1, scalar(u, "beam_u", 0))
    bridge = gap + carpet + 1 / h + (l && k ? l / k : 0)
  } else if (raw.model === "double_cavity_fin_v1" && l && k) {
    beamArea = Math.min(
      area,
      [raw.a1_m2 ?? raw.A1 ?? 0, raw.a2_m2 ?? raw.A2 ?? 0, raw.a3_m2 ?? raw.A3 ?? 0].reduce(
        (v, x) => v + Math.max(0, x),
        0,
      ) || area,
    )
    bridge = gap + carpet + 1 / h + l / k
  }
  const panel = ((area - beamArea) * dt) / base,
    beam = (beamArea * dt) / bridge,
    heat = panel + beam
  return {
    heat_w: heat,
    panel_w: panel,
    beam_w: beam,
    effective_u_w_m2_k: dt ? heat / (area * dt) : 0,
    cavity_temp_c: lower,
    iterations: 0,
    balance_residual_w: 0,
  }
}
