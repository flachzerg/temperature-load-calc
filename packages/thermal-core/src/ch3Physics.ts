import { G, K, R_AIR, SIGMA, positive, scalar, sum } from "./constants.ts"
import type { Defaults, Methods, Scenario, Values, Device, Partition } from "./types.ts"

/** Film properties evaluated at the mean gas temperature. */
export function airProperties(c: number, p: number = 101325): Values {
  const t = positive(c + K, "air K"),
    mu = (1.458e-6 * t ** 1.5) / (t + 110.4),
    k = 0.0241 * (t / K) ** 0.9,
    cp = 1006 + 0.08 * (c - 20)
  const rho = positive(p, "pressure_pa") / (R_AIR * t)
  return {
    rho_kg_m3: rho,
    mu_pa_s: mu,
    nu_m2_s: mu / rho,
    lambda_w_m_k: k,
    cp_j_kg_k: cp,
    prandtl: (cp * mu) / k,
    alpha_m2_s: k / (rho * cp),
  }
}
/** Exact secant of the fourth-power longwave exchange law. */
export function radiativeH(a: number, b: number, eps: number, sigma: number = SIGMA): number {
  const x = positive(a + K, "hot K"),
    y = positive(b + K, "cold K")
  return scalar(eps, "emissivity", 0, 1) * sigma * (x + y) * (x * x + y * y)
}
/** Inward longwave heat between two finite surfaces. */
export function internalRadiation(
  a: number,
  b: number,
  area: number,
  eps: number = 0.5,
  view: number = 1,
): number {
  return radiativeH(a, b, eps) * scalar(area, "area", 0) * (a - b) * scalar(view, "view factor", 0, 1)
}
/** Cabin film coefficient with optional flow and density corrections. */
export function interiorH(s: Scenario, d: Defaults, t: number, method: Methods["interior_h"]): number {
  let v = scalar(d.cabin_velocity_m_s ?? 0.3, "cabin velocity", 0)
  if (method === "direct")
    return d.cabin_convection_mode === "velocity" ? 10.86 + 4.98 * v : positive(d.cabin_h_w_m2_k, "cabin h")
  const rho = airProperties(t, s.cabin_pressure_pa).rho_kg_m3
  if (method === "cabin_flow_3_73" && s.supply_flow_kg_h != null)
    v = s.supply_flow_kg_h / (3600 * rho * positive(d.flow_area_m2 ?? 1, "flow area"))
  const h =
    (10.86 + 4.98 * v) *
    Math.sqrt(
      rho /
        (method === "velocity_linear_3_75"
          ? rho
          : positive(d.reference_density_kg_m3 ?? 1.225, "reference density")),
    )
  return method === "passenger_plate_3_72" ? Math.max(h, 3.7 * Math.max(v, 0.1) ** 0.8) : h
}
/** External natural or forced plate film coefficient. */
export function exteriorH(
  ambient: number,
  skin: number,
  recovery: number,
  mach: number,
  altitude: number,
  x: number,
  wind: number = 0,
  laminar: boolean = false,
): number {
  positive(x, "characteristic length")
  const h = Math.max(altitude, 0),
    t = h <= 11000 ? 288.15 - 0.0065 * h : 216.65
  const p =
    h <= 11000 ? 101325 * (t / 288.15) ** 5.255877 : 22632.06 * Math.exp((-G * (h - 11000)) / (R_AIR * t))
  const props = airProperties(0.28 * t + 0.5 * (skin + K) + 0.22 * (recovery + K) - K, p)
  if (!mach && wind <= 0.05) return Math.max(1.31 * (Math.abs(skin - ambient) / Math.max(1, x)) ** 0.25, 2)
  const v = Math.max(mach, 0) * Math.sqrt(1.4 * R_AIR * t) + Math.max(wind, 0)
  const re = Math.max((props.rho_kg_m3 * v * Math.max(x, 1e-9)) / props.mu_pa_s, 1e-12)
  return Math.max(
    ((laminar ? 0.332 * re ** 0.5 : 0.0296 * re ** 0.8) * props.prandtl ** (1 / 3) * props.lambda_w_m_k) / x,
    1e-9,
  )
}
/** Bracket the radiative skin balance and use safeguarded Newton updates. */
export function solveSkinBalance(
  s: Scenario,
  surface: Values,
  cabin: number,
  recovery: number,
  u: number,
  coupled: boolean = true,
  laminar: boolean = false,
): Values {
  const a = scalar(s.ambient_c, "ambient_c"),
    m = s.mach ?? 0,
    h = s.altitude_m ?? 0,
    x = surface.characteristic_length_x_m ?? surface.x_m ?? 1
  const wind = s.ground_wind_speed_m_s ?? 0,
    eps = surface.emissivity_ir ?? 0.8
  const absorbed =
    (surface.solar_absorptivity ?? 0.2) * (surface.projected_area_ratio ?? 1) * (s.solar_irradiance_w_m2 ?? 0)
  const flight = (s.mode ?? (m ? "flight" : "ground")) === "flight"
  const sky =
    s.ground_temp_k != null
      ? ((s.ground_temp_k ** 4 + (s.sky_effective_temp_k ?? 228) ** 4) / 2) ** 0.25
      : (s.sky_effective_temp_k ?? (flight && h > 0 ? 0 : 228))
  const bisect = laminar && (!!m || wind > 0.05)
  const residual = (t: number): Values => {
    const film = exteriorH(a, t, recovery, m, h, x, wind, laminar),
      conv = film * (recovery - t)
    const rad = eps * SIGMA * ((bisect ? sky : Math.max(sky, 1)) ** 4 - (t + K) ** 4),
      wall = coupled ? u * (t - cabin) : 0
    return {
      skin_temperature_c: t,
      exterior_h: film,
      convection_w_m2: conv,
      radiation_w_m2: rad,
      wall_w_m2: wall,
      absorbed_solar_w_m2: absorbed,
      residual_w_m2: conv + rad + absorbed - wall,
    }
  }
  let low = bisect ? Math.min(a, cabin, recovery, -100) : Math.max(-80, a - 120),
    high = bisect ? Math.max(recovery, cabin) + 200 : Math.max(low + 1, recovery + 160)
  let f = residual(low).residual_w_m2
  if (!bisect && f * residual(high).residual_w_m2 > 0) {
    low = a - 300
    high = recovery + 300
    f = residual(low).residual_w_m2
  }
  let t = bisect ? (low + high) / 2 : Math.min(Math.max((a + recovery) / 2, low), high)
  for (let i = 1; i <= (bisect ? 80 : 100); i++) {
    const row = residual(t),
      v = row.residual_w_m2
    if (Math.abs(v) < 1e-4 && high - low < 1e-6) return { ...row, iterations: i }
    if (bisect ? v <= 0 : f * v <= 0) high = t
    else {
      low = t
      f = v
    }
    const slope = -row.exterior_h - 4 * eps * SIGMA * (t + K) ** 3 - u,
      next = t - v / slope
    t = !bisect && low < next && next < high ? next : (low + high) / 2
  }
  throw new Error(s.id + " skin balance residual " + residual(t).residual_w_m2)
}
/** Conductive partition and two independent skin-to-edge contributions. */
export function partitionHeat(
  p: Partition,
  left: number,
  right: number,
  skin: number,
  h: number,
  edge: boolean,
): Values {
  const d = p.metal_thickness_m ?? p.thickness_m ?? 0,
    k = p.metal_conductivity_w_m_k ?? p.conductivity_w_m_k ?? 0
  const i = p.insulation_thickness_m ?? p.insulation_m ?? 0,
    ki = p.insulation_conductivity_w_m_k ?? p.insulation_k ?? 0
  const r = (d && k ? d / k : 0) + (i && ki ? i / ki : 0),
    ke = r ? (d + i) / r : 0
  const hr = p.adjacent_h_w_m2_k || h,
    km = p.metal_conductivity_w_m_k || p.conductivity_w_m_k || ke || 1
  const resistance = edge
    ? 1 / h + d / km + i / (p.insulation_conductivity_w_m_k || p.insulation_k || ke || 1) + 1 / hr
    : 1 / h + (i ? i / Math.max(ke, 1e-12) : 0) + (d && ke ? d / ke : 0)
  const perimeter = p.perimeter_m ?? 0,
    length = p.fin_length_m ?? (perimeter ? p.area_m2 / perimeter : 0)
  const ml = edge && d && length && perimeter ? Math.sqrt((h + hr) / Math.max(km * d, 1e-30)) * length : 0
  const area = ml ? perimeter * length : 0,
    eta = ml < 1e-6 ? 1 : Math.tanh(ml) / ml
  return {
    direct_heat_w: (1 / resistance) * p.area_m2 * (left - right),
    edge_left_w: h * area * eta * (skin - left),
    edge_right_w: hr * area * eta * (skin - right),
    eta,
    area,
  }
}
/** Signed device heat from a leak or electric/jet deicing assembly. */
export function deviceHeat(
  kind: "anti_icing" | "leakage",
  d: Device,
  s: Scenario,
  cabin: number,
  outer: number,
): number {
  if (kind === "leakage") {
    const t = scalar(s.leak_boundary_temp_c ?? d.boundary_c ?? s.ambient_c ?? outer, "leak boundary")
    if (!["inflow", "outflow"].includes(String(d.direction ?? "outflow")))
      throw new Error("Invalid leakage direction " + d.direction)
    return (
      scalar(s.leak_mass_flow_kg_s ?? d.mass_flow_kg_s ?? 0, "leak flow", 0) *
      positive(d.cp ?? 1005, "cp") *
      (d.direction === "inflow" ? t - cabin : cabin - t)
    )
  }
  if (s.deicing_active === false) return 0
  const fraction = scalar(d.inward_fraction ?? 0.5, "inward fraction", 0, 1),
    type = d.type ?? d.kind ?? "hot_air_jet"
  if (type === "electric_wire" || type === "electric_film")
    return (
      fraction * Math.max(0, Number(s.electric_heat_power_w ?? d.electric_heat_power_w ?? d.power_w ?? 0))
    )
  if (type !== "hot_air_jet") throw new Error("Invalid deicing type " + type)
  const flow = Number(s.jet_mass_flow_kg_s ?? d.jet_mass_flow_kg_s ?? 0),
    a = Number(d.heat_area_m2 ?? d.surface_area_m2 ?? d.area_m2 ?? 0)
  const t = Number(s.jet_inlet_temp_c ?? d.jet_inlet_temp_c ?? 80),
    skin = Number(d.surface_temp_c ?? outer),
    length = positive(d.jet_length_x_m ?? d.jet_length_m ?? 1, "jet length")
  const dx = length / 63,
    heat = sum(
      Array.from({ length: 64 }, (_, i) => {
        const eta = Math.exp((-2.3 * (i * dx)) / length)
        return 20 * (0.35 + 0.65 * eta) * Math.max(skin + (t - skin) * eta - skin, 0) * a
      }),
    )
  return (
    fraction * Math.min(dx * heat, Math.max(flow, 0) * airProperties(t).cp_j_kg_k * Math.max(t - cabin, 0))
  )
}
