import { K, LEGACY_SIGMA, sum } from "./constants.ts"
import { finEfficiency } from "./ribFin.ts"
import type { Values } from "./types.ts"

const printed = {
  wall: 3226,
  bulkhead: 218.5,
  floor: 634.5,
  inner_wall: 853,
  solar: 2464.8,
  radiation: 233.4,
  people: 232,
  equipment: 4200,
  anti_ice: 0,
  leakage: 108.8,
}
/** The inner-wall subtotal includes the floor and bulkhead once. */
function total(q: typeof printed): number {
  return sum([q.wall, q.inner_wall, q.solar, q.radiation, q.people, q.equipment, q.anti_ice, q.leakage])
}
/** Example 3-1 network, including the complete floor convergence history. */
function recalculate(offset: number): {
  kelvin_offset: number
  loads_w: typeof printed
  total_w: number
  delta_from_printed_w: Values
  intermediates: Values
  floor_iterations: Values[]
} {
  const tk = 216.65 * (1 + ((0.89 * (1.4 - 1)) / 2) * 1.67 ** 2),
    skin = tk - offset,
    cabin = 21,
    delta = skin - cabin
  const pressure = 12111 + 22563,
    rho = pressure / (287 * (cabin + offset)),
    adj = 12111 / (287 * tk)
  const h = (8.23 + 4.28) * Math.sqrt(rho / 1.225),
    ha = 8.23 * Math.sqrt(adj / 1.225)
  const r = 1 / h + 0.013 / 0.036,
    insulated = 28 / r,
    bare = 2.3 * h,
    canopy = 2.8 / (1 / h + 0.013 / 0.18),
    wind = 0.74 / (1 / h + (2 * 0.006) / 0.1778 + 0.003 / 0.21)
  const eta = finEfficiency(h, 0.0013, 0.068, 120.8).efficiency,
    ribs = 10 * h * (2 * (2 + 0.0013) * 0.068) * eta
  const wall = delta * sum([insulated, bare, canopy, wind, ribs])
  const edge = (u: number, a: number, p: number): number => {
    const ml = Math.sqrt((u + ha) / (120.8 * 0.003)) * ((1.1 * a) / p)
    return u * a * (Math.tanh(ml) / ml) * (skin - (u * cabin + ha * skin) / (u + ha))
  }
  const base = (4.56 / (1 / (1 / r) + 1 / ha)) * delta,
    be = edge(1 / r, 4.56, 7.6),
    bulkhead = base + be
  const fc = 1 / (1 / h + 0.006 / 0.043),
    fe = edge(fc, 8.32, 2 * (2.6 + 3.2)),
    inside = fc * 8.32,
    belly = 1 / (1 / (ha * 8.32) + 1 / (ha * 12))
  const rad = (e: number, t: number): number => e * LEGACY_SIGMA * (tk + t) * (tk ** 2 + t ** 2)
  const floor_iterations: Values[] = []
  let hr = 0,
    floor = 0
  for (let i = 0; i < 100; i++) {
    const u = 1 / (1 / inside + 1 / (belly + hr * 8.32)),
      area = u * delta
    floor = area + fe
    const underside = cabin + floor / inside,
      next = rad(1 / 3, underside + offset)
    floor_iterations.push({
      h_r_w_m2_k: hr,
      floor_conductance_w_k: u,
      floor_underside_c: underside,
      area_load_w: area,
      total_load_w: floor,
      continuity_residual_w: floor - inside * (underside - cabin),
      next_h_r_w_m2_k: next,
    })
    if (Math.abs(next - hr) < 1e-12) break
    if (i === 99) throw new Error("Example floor failed to converge at " + underside)
    hr = next
  }
  const sc = 1348 * 0.8 * 1.8,
    sw = 1348 * (0.9 * 0.81 * 0.9) * 0.74 * Math.cos(Math.PI / 6),
    cr = rad(0.5, cabin + offset)
  const loads_w = {
    wall,
    bulkhead,
    floor,
    inner_wall: bulkhead + floor,
    solar: sc + sw,
    radiation: cr * 2.3 * delta,
    people: 2 * 116,
    equipment: 4.2 * 1000,
    anti_ice: 0,
    leakage: (60 / 3600) * 1004 * (cabin - 14.5),
  }
  const total_w = total(loads_w),
    differences: Values = { total: total_w - 11318 }
  for (const key of Object.keys(printed) as (keyof typeof printed)[])
    differences[key] = loads_w[key] - printed[key]
  return {
    kelvin_offset: offset,
    loads_w,
    total_w,
    delta_from_printed_w: differences,
    floor_iterations,
    intermediates: {
      recovery_k: tk,
      skin_c: skin,
      cabin_pressure_pa: pressure,
      cabin_density_kg_m3: rho,
      neighbor_density_kg_m3: adj,
      cabin_h_w_m2_k: h,
      neighbor_h_w_m2_k: ha,
      insulated_wall_w_k: insulated,
      bare_wall_w_k: bare,
      canopy_w_k: canopy,
      windshield_w_k: wind,
      rib_efficiency: eta,
      ribs_w_k: ribs,
      bulkhead_area_load_w: base,
      bulkhead_edge_load_w: be,
      floor_inside_w_k: inside,
      floor_belly_w_k: belly,
      floor_edge_load_w: fe,
      solar_canopy_w: sc,
      solar_windshield_w: sw,
      cabin_radiation_h_w_m2_k: cr,
    },
  }
}
/** Recompute both temperature conventions without rounding intermediate quantities. */
export function verifyExample31(): {
  printed: { loads_w: Values; total_w: number; sum_w: number; sum_residual_w: number }
  textbook_recalculation: ReturnType<typeof recalculate>
  si_recalculation: ReturnType<typeof recalculate>
} {
  return {
    printed: {
      loads_w: { ...printed },
      total_w: 11318,
      sum_w: total(printed),
      sum_residual_w: total(printed) - 11318,
    },
    textbook_recalculation: recalculate(273),
    si_recalculation: recalculate(K),
  }
}
