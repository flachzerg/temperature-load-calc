import type {
  Aircraft,
  Defaults,
  Device,
  DynamicFloorInput,
  PhysicsOptions,
  Pane,
  Floor,
  Frame,
  Glazing,
  Input,
  Material,
  Partition,
  Project,
  Section,
  Segment,
  Solid,
  Values,
} from "./types.ts"
import type { Layer } from "./layers.ts"
import { standardMaterials } from "./materials.ts"
import { LEGACY_SIGMA, sum } from "./constants.ts"
import { airH } from "./gapSolver.ts"
import { radiativeH } from "./ch3Physics.ts"

const defaults: Defaults = {
  skin_thickness_m: 0.0015,
  skin_conductivity_w_m_k: 120.8,
  insulation_thickness_m: 0.0508,
  insulation_conductivity_w_m_k: 0.038,
  liner_thickness_m: 0.003,
  liner_conductivity_w_m_k: 0.24,
  cabin_convection_mode: "direct",
  cabin_h_w_m2_k: 12.354,
  cabin_velocity_m_s: 0.3,
  emissivity_hot: 0.93,
  emissivity_cold: 0.9,
  reference_density_kg_m3: 1.225,
}

/** Create a continuous stack with a residual inner gap. */
function wall(d: Defaults, clearance: number): Segment["wall"] {
  const section: Section = {
    clearance_m: clearance,
    skin: { thickness_m: d.skin_thickness_m, conductivity_w_m_k: d.skin_conductivity_w_m_k },
    insulation: {
      thickness_m: d.insulation_thickness_m,
      conductivity_w_m_k: d.insulation_conductivity_w_m_k,
    },
    liner: { thickness_m: d.liner_thickness_m, conductivity_w_m_k: d.liner_conductivity_w_m_k },
    inner_gap: {
      enabled: true,
      thickness_mode: "residual",
      emissivity_hot: d.emissivity_hot,
      emissivity_cold: d.emissivity_cold,
    },
  }
  return {
    net_skin: { ...section, outer_gap: { ...section.inner_gap, enabled: false, thickness_mode: "fixed" } },
    rib: { ...structuredClone(section), fin_height_source: "geometry" },
    bands: [],
  }
}
/** Base data shared by both historic project formats. */
function blank(name: string): Aircraft {
  return {
    id: "derived",
    name,
    model_version: "vnext-1",
    revision: 1,
    reference_datum_m: 0,
    floor_enabled: false,
    materials: standardMaterials(),
    thermal_defaults: { ...defaults },
    solar_policy: { mode: "max_projection" },
    frame_stations: [],
    segments: [],
    partitions: [],
    internal_loads: [],
    zones: [],
  }
}
type Handoff = {
  skin_thickness_m?: number
  skin_lambda?: number
  liner_thickness_m?: number
  liner_lambda?: number
  inside_convection_mode?: "direct" | "velocity"
  inside_convection_w_m2_k?: number
  inside_air_speed_m_s?: number
  wall_hot_emissivity?: number
  wall_cold_emissivity?: number
  frame_root_width_m?: number
  stringer_root_width_m?: number
  skin_gap_thickness_m?: number
  skin_gap_radiation_h?: number
  wingbox_effective_emissivity?: number
  equipment_w?: number
  name: string
  insulation: Values
  segments: {
    id: string
    name: string
    aggregate: string
    has_airtight_floor?: boolean
    length_m?: number
    stringer_count?: number
    opaque_skin_area_m2: number
    stringer_length_m?: number
    crossings?: number
  }[]
  frames?: Values[]
  frame_half_perimeter_ids?: number[]
  stringer?: Values
  floor?: Values
  bulkheads?: Record<string, Values>
  glazing_conduction?: { id: string; count: number; area_m2: number; u_w_m2_k: number }[]
  glazing_optical?: {
    id: string
    count: number
    area_m2: number
    nx: number
    ny: number
    nz: number
    transmittance: number
  }[]
  personnel?: Values
}
type Graph = { nodes?: { id: string; type: string; config?: Values }[]; strategies?: Record<string, string> }
/** Original station table and default web dimensions, before aircraft overrides. */
const frameRows: Record<number, number[]> = {
  4: [0.04819, 0.003, 4.77478],
  5: [0.0636, 0.002, 4.60928],
  6: [0.0635, 0.0016, 4.18344],
  7: [0.0635, 0.0016, 3.7443],
  8: [0.0635, 0.0016, 3.92792],
  9: [0.064, 0.0016, 3.72406],
  10: [0.064, 0.0016, 7.36072],
  24: [0.06, 0.0016, 7.35174],
  25: [0.06, 0.0016, 7.3324],
  26: [0.06, 0.002, 6.94116],
}
const pitches = [310, 310, 425, 425, 699, 530, 530, 530, 530, 381, 530, 530, 530, 530, 330, 0]
const cabinBands: [string, number, number][] = [
  ["gt17a", (0.4087 * 634) / 1509, 0.0872],
  ["gt21_23", (0.4087 * 306) / 1509, 0.15],
  ["gt23", (0.4087 * 569) / 1509, 0.0872],
  ["14_17", 0.1193, 0.0872],
  ["10_13", (0.1504 * 475) / 623, 0.13],
  ["13_14", (0.1504 * 148) / 623, 0.13],
  ["lt10", 0.3238, 0.0872],
]
/** Migrate the four handoff segments using original, unrounded root dimensions. */
function handoff(a: Handoff, g: Graph): Aircraft {
  const m = blank(a.name),
    d = m.thermal_defaults
  Object.assign(d, {
    skin_thickness_m: a.skin_thickness_m ?? 0.0015,
    skin_conductivity_w_m_k: a.skin_lambda ?? 120.8,
    insulation_thickness_m: a.insulation.nominal_thickness_m,
    insulation_conductivity_w_m_k: a.insulation.conductivity_w_m_k ?? 0.038,
    liner_thickness_m: a.liner_thickness_m ?? 0.003,
    liner_conductivity_w_m_k: a.liner_lambda ?? 0.24,
    cabin_convection_mode: a.inside_convection_mode ?? "direct",
    cabin_h_w_m2_k: a.inside_convection_w_m2_k ?? 12.354,
    cabin_velocity_m_s: a.inside_air_speed_m_s ?? 0.3,
    emissivity_hot: a.wall_hot_emissivity ?? 0.93,
    emissivity_cold: a.wall_cold_emissivity ?? 0.9,
  })
  m.materials[0].conductivity_w_m_k = d.skin_conductivity_w_m_k
  m.zones = ["cockpit", "cabin"].map((id) => ({ id, group: id, default_temp_c: 24 }))
  const strategy = g.strategies?.["solar.effective_area"],
    angles = g.nodes?.find((n) => n.type === "glazing.solve")?.config
  m.solar_policy = {
    mode:
      strategy === "direct_projection"
        ? "direct"
        : strategy === "side_independent"
          ? "side_independent"
          : "max_projection",
    azimuth_deg: angles?.azimuth_deg ?? 0,
    elevation_deg: angles?.elevation_deg ?? 0,
  }
  const segments = ["A", "B", "C", "D"].map((id) => {
    const row = a.segments.find((s) => s.id === id)
    if (!row) throw new Error("Missing handoff segment " + id)
    return row
  })
  for (let n = 4; n <= 26; n++) {
    const [height, thickness, perimeter] = frameRows[n] ?? [0.06, 0.00125, 7.42116],
      row = a.frames?.find((f) => f.number === n)
    m.frame_stations.push({
      id: "frame-" + n,
      label: String(n),
      order: n - 4,
      height_m: row?.height_m ?? height,
      thickness_m: row?.thickness_m ?? thickness,
      perimeter_m: row?.perimeter_m ?? perimeter,
      root_width_m: a.frame_root_width_m ?? 0.0208,
      material_id: "aluminium",
      perimeter_factor: (a.frame_half_perimeter_ids ?? [5, 6, 7, 8]).includes(n) ? 0.5 : 1,
      spacing_to_next_m: n < 11 ? null : pitches[n - 11] / 1000,
      ...(n < 11
        ? { spacing_source: "segment_length", interpolated_spacing_m: (segments[0].length_m ?? 2.513) / 7 }
        : {}),
    })
  }
  const bounds = [4, 11, 16, 23, 26]
  segments.forEach((s, i) => {
    const depth = i ? 0.0872 : 0.08339,
      w = wall(d, depth),
      gap = a.skin_gap_thickness_m ?? 0.008
    const bands: [string, number, number][] = i
      ? cabinBands
      : [
          ["above_floor", 0.6762, depth],
          ["below_floor", 0.3238, depth],
        ]
    w.bands = bands.map(([id, fraction, h]) => ({ id, fraction, clearance_offset_m: h - depth }))
    Object.assign(w.net_skin.outer_gap!, {
      enabled: gap > 0,
      thickness_mode: "equivalent_r",
      thickness_m: gap,
      equivalent_r_m2_k_w: gap ? 1 / (0.0268 / gap + (a.skin_gap_radiation_h ?? 5)) : 0,
    })
    const seg: Segment = {
      id: s.id,
      name: s.name,
      zone_id: s.aggregate,
      bounds: {
        start_frame_id: "frame-" + bounds[i],
        end_frame_id: "frame-" + bounds[i + 1],
        coverage: "full",
      },
      skin_area: { basis: "opaque_given", value_m2: s.opaque_skin_area_m2 },
      wall: w,
      glass_span_reduction: !i,
      windows: [],
      floor: { enabled: false },
      stringers: [],
    }
    const count = s.stringer_count ?? (i === 2 ? 36 : 54),
      ratio = count / (i === 2 ? 36 : 54),
      len = [2.513, 3.221, 3.558, 2.303][i]
    if (count)
      seg.stringers.push({
        id: "stringer-" + s.id,
        height_m: a.stringer?.height_m ?? 0.019,
        thickness_m: a.stringer?.thickness_m ?? 0.0012,
        root_width_m: a.stringer_root_width_m ?? 0.01429,
        conductivity_w_m_k: a.stringer?.conductivity ?? 120.8,
        count,
        total_length_m:
          s.stringer_length_m ?? [91.02, 173.93, 124.94, 124.36][i] * ratio * ((s.length_m ?? len) / len),
        crossings: s.crossings ?? Math.round([290, 270, 252, 162][i] * ratio),
      })
    if (s.has_airtight_floor ?? i === 2) {
      const f = {
        width_m: 2.03124,
        length_m: s.length_m ?? len,
        plate_thickness_m: 0.0015,
        plate_lambda: 120.8,
        beam_count: 11,
        beam_height_m: 0.0445,
        beam_thickness_m: 0.002,
        beam_spacing_m: 0.133,
        cavity_count: 2,
        outside_h_w_m2_k: 10.86,
        ...a.floor,
      }
      m.floor_enabled = true
      seg.floor = {
        enabled: true,
        method: "handoff_wingbox",
        area_m2: f.width_m * f.length_m,
        position: { mode: "height" },
        adjacent: { kind: "external", temp_mode: "wingbox" },
        deck: { thickness_m: f.plate_thickness_m, conductivity_w_m_k: f.plate_lambda },
        ceiling: { ...w.net_skin.skin },
        insulation: { ...w.net_skin.insulation },
        wingbox: { ...f, effective_emissivity: a.wingbox_effective_emissivity ?? 0.9 },
      }
    }
    m.segments.push(seg)
  })
  const windows: [string, number, number, number, number, number, number, number, number][] = [
    ["windshield", 2, 0.6, 5.233, 2, 0.6, 0.6, 0.32, 0.733],
    ["vent", 2, 0.35, 5.233, 2, 0.35, 0.171, 0.887, 0.429],
    ["observation", 2, 0.26, 5.233, 2, 0.26, 0.077, 0.935, 0.346],
    ["cabin", 7, 0.07475, 2.645, 5, 0.071, 0, 1, 0],
  ]
  for (const [id, count, area_m2, u_w_m2_k, n, area, nx, ny, nz] of windows) {
    const c = { count, area_m2, u_w_m2_k, ...a.glazing_conduction?.find((w) => w.id === id) }
    const o = {
      count: n,
      area_m2: area,
      nx,
      ny,
      nz,
      transmittance: id === "windshield" ? 0.63 : 0.7,
      ...a.glazing_optical?.find((w) => w.id === id),
    }
    const cabin = id === "cabin"
    m.segments[cabin ? 1 : 0].windows.push({
      ...c,
      id,
      normal: [o.nx, o.ny, o.nz],
      symmetric: true,
      transmittance: o.transmittance,
      optical_override: cabin || c.count !== o.count || c.area_m2 !== o.area_m2,
      optical_count: o.count * (cabin ? 2 : 1),
      optical_area_m2: o.area_m2,
    })
  }
  for (const n of [4, 26]) {
    const b = a.bulkheads?.["B" + n]
    m.partitions.push({
      id: "B" + n,
      frame_id: "frame-" + n,
      side: "full",
      left_zone_id: n === 4 ? "cockpit" : "cabin",
      area_m2: b?.area_m2 ?? (n === 4 ? 0.58 : 4),
      thickness_m: b?.plate_thickness_m ?? 0.002,
      conductivity_w_m_k: b?.plate_lambda ?? 130,
      insulation_m: d.insulation_thickness_m,
      insulation_k: d.insulation_conductivity_w_m_k,
    })
  }
  const p = a.personnel ?? {}
  for (const [i, role] of ["pilot", "observer", "student", "instructor", "resting"].entries()) {
    m.internal_loads.push({
      zone_id: i < 2 ? "cockpit" : "cabin",
      people_count: p[role + "_count"] ?? (i < 2 ? 2 : 3),
      per_person_w: i === 4 ? (p.passenger_sensible_w ?? 75.2) : (p.pilot_sensible_w ?? 150.4),
      equipment_w: 0,
      cold_factor: p.cold_factor ?? 0.2,
      temperature_slope_w_k: i === 4 ? 4.7 : 9.4,
    })
  }
  const config = g.nodes?.find((n) => n.id === "n22" && n.type === "loads.equipment")?.config ?? {}
  for (const zone of ["cockpit", "cabin"]) {
    const power =
      config[zone + "_w"] ??
      (zone === "cabin" && config.cockpit_w == null
        ? (config.power_w ?? config.equipment_w ?? a.equipment_w)
        : 0)
    if (power) m.internal_loads.push({ zone_id: zone, people_count: 0, per_person_w: 0, equipment_w: power })
  }
  return m
}
/** Historical floor using the long or symbolic beam parameters. */
export type OldFloor = DynamicFloorInput & {
  id: string
  segment_id: string
  project_floor_enabled: boolean
  segment_floor_enabled: boolean
  branch_enabled: boolean
  carpet_enabled: boolean
  carpet_thickness_m: number
  carpet_conductivity_w_m_k: number
  area_m2: number
  insulation_m: number
  insulation_conductivity_w_m_k: number
}
/** V3 workbench entities prior to conversion to native aircraft sections. */
export type OldModel = {
  internal_radiations?: Device[]
  deicing_systems?: Device[]
  leakage_paths?: Device[]
  bands?: { segment_id: string; kind: string; area_m2?: number; fraction: number }[]
  name: string
  project_floor_enabled: boolean
  materials: Material[]
  frames: (Frame & { x_m: number })[]
  zones: { id: string; name: string; cabin_temperature_c: number }[]
  segments: {
    id: string
    name: string
    start_frame_id: string
    end_frame_id: string
    zone_id: string
    area_mode: string
    area_m2: number
    layer_stack_id: string
    floor_enabled: boolean
    boundary_left_closed?: boolean
    boundary_right_closed?: boolean
    metadata?: { outer_surface?: Values; ventilation?: Device; internal_radiations?: Device[] }
    width_m?: number
    height_m?: number
  }[]
  layer_stacks: {
    id: string
    layers: Layer[]
    net_clearance_m: number
    metadata?: { reference_frame_id?: string }
    enabled?: boolean
  }[]
  stringer_profiles: (Solid & { id: string; height_m: number })[]
  stringer_runs: {
    id: string
    profile_id: string
    count: number
    start_frame_id: string
    end_frame_id: string
    per_string_overrides: number[]
    area_m2: number
    source: string
  }[]
  windows: (Glazing & {
    segment_id: string
    metadata?: { layers?: Pane[]; optical_layers?: Pane[]; inner_secondary_heat_fraction?: number }
  })[]
  floors: OldFloor[]
  bulkheads: (Partition & { metadata?: Partial<Partition> })[]
  metadata: Partial<Defaults> & {
    inside_h_w_m2_k?: number
    window_u_w_m2_k?: number
    solar_irradiance_w_m2?: number
    rib_stacks?: Record<string, string>
    segment_sides?: Record<string, Segment["bounds"]["coverage"]>
    bulkhead_sides?: Record<string, string>
    internal_loads_w?: Record<
      string,
      | number
      | { zone_id: string; people_count: number; per_person_w?: number; equipment_w?: number; heat_w: number }
    >
  }
}
/** Import enabled layers, translating legacy total clearance to the inner structural clearance. */
function importStack(sec: Section, stack: OldModel["layer_stacks"][number]): void {
  let before = true
  sec.skin.thickness_m = sec.liner.thickness_m = sec.insulation.thickness_m = 0
  sec.inner_gap.enabled = false
  for (const l of stack.layers) {
    if (l.enabled === false) continue
    if (l.kind === "solid") {
      const k = l.thickness_mode === "compressible" ? "insulation" : l.id
      if (l.thickness_mode === "compressible") before = false
      if (k === "skin" || k === "liner" || k === "insulation")
        sec[k] = { thickness_m: l.thickness_m!, conductivity_w_m_k: l.conductivity_w_m_k! }
    } else if ((l.kind === "air_gap" || l.kind === "equivalent_resistance") && l.id !== "film") {
      Object.assign(before && sec.outer_gap ? sec.outer_gap : sec.inner_gap, {
        enabled: true,
        thickness_m: l.thickness_m ?? 0,
        thickness_mode: l.kind === "equivalent_resistance" ? "equivalent_r" : l.thickness_mode,
        equivalent_r_m2_k_w: l.resistance_m2_k_w,
      })
    }
  }
  sec.clearance_m = stack.net_clearance_m - (sec.skin.thickness_m + sec.liner.thickness_m)
}
/** Convert old beam aliases and the parallel-path reference temperature convention. */
function importFloor(f: OldFloor, enabled: boolean, h: number): Floor {
  const blank = { enabled: false, thickness_m: 0, conductivity_w_m_k: 120.8 }
  const floor: Floor = {
    id: f.id,
    enabled:
      enabled &&
      f.project_floor_enabled !== false &&
      f.segment_floor_enabled !== false &&
      f.branch_enabled !== false,
    area_m2: f.area_m2,
    method: "specified_u",
    position: { mode: "height" },
    adjacent: { kind: "external", temp_mode: "ambient" },
    deck: { ...blank },
    ceiling: { ...blank },
    insulation: {
      enabled: f.insulation_m > 0,
      thickness_m: f.insulation_m,
      conductivity_w_m_k: f.insulation_conductivity_w_m_k,
    },
    felt: {
      enabled: f.carpet_enabled,
      thickness_m: f.carpet_thickness_m,
      conductivity_w_m_k: f.carpet_conductivity_w_m_k,
    },
  }
  const u = f.beam_u ?? f.u,
    l = f.beam_length_m ?? f.L,
    k = f.beam_conductivity_w_m_k ?? f.lambda_
  const [top, bottom, side, cross] = [
    f.a1_m2 ?? f.A1 ?? 0,
    f.a2_m2 ?? f.A2 ?? 0,
    f.a3_m2 ?? f.A3 ?? 0,
    f.a4_m2 ?? f.A4 ?? 0,
  ]
  if (f.model === "specified_u_v1") floor.specified_u_w_m2_k = u
  else if (u && l && k && [u, l, k, top, bottom, side, cross].every((x) => x > 0)) {
    floor.method = "layered_beam"
    floor.beam = {
      count: 1,
      perimeter_m: u,
      fin_length_m: l,
      conductivity_w_m_k: k,
      top_area_m2: top,
      bottom_area_m2: bottom,
      side_area_m2: side,
      conduction_area_m2: cross,
    }
  } else {
    const r =
      1 / (airH(0.15, -21) + radiativeH(0, 21, 0.5, LEGACY_SIGMA)) +
      0.2 +
      (f.carpet_enabled ? f.carpet_thickness_m / f.carpet_conductivity_w_m_k : 0) +
      1 / h
    const share =
      f.model === "layered_floor_v1"
        ? Math.min(u ?? 0, 1)
        : l && k
          ? Math.min(1, ((top || 0) + (bottom || 0) + (side || 0) || f.area_m2) / f.area_m2)
          : 0
    const value =
      (1 - share) / (r + f.insulation_m / f.insulation_conductivity_w_m_k) +
      share / (r + (l && k ? l / k : 0))
    floor.specified_u_w_m2_k = Math.round(Math.max(1e-4, value) * 1e6) / 1e6
  }
  return floor
}
/** Convert v3 parametric records using the overlap of each stringer run and frame interval. */
function parametric(a: OldModel): Aircraft {
  const m = blank(a.name),
    meta = a.metadata ?? {},
    frames = a.frames.slice().sort((x, y) => x.order - y.order)
  m.thermal_defaults.cabin_h_w_m2_k = meta.inside_h_w_m2_k ?? 12.354
  m.floor_enabled = a.project_floor_enabled ?? true
  m.zones = a.zones.map((z) => ({
    id: z.id,
    name: z.name,
    group: z.id,
    default_temp_c: z.cabin_temperature_c,
  }))
  for (const mat of a.materials ?? []) {
    const i = m.materials.findIndex((x) => x.id === mat.id)
    m.materials[i < 0 ? m.materials.length : i] = {
      id: mat.id,
      name: mat.name,
      kind: m.materials[i]?.kind ?? "solid",
      conductivity_w_m_k: mat.conductivity_w_m_k,
    }
  }
  const x: Values = Object.create(null)
  let pos = (m.reference_datum_m = frames[0]?.x_m ?? 0)
  for (const f of frames) {
    x[f.id] = pos
    pos += f.spacing_to_next_m ?? 0
    m.frame_stations.push({
      ...f,
      material_id: "aluminium",
      perimeter_factor: 1,
      root_width_m: f.thickness_m,
      perimeter_m: f.perimeter_m || null,
      perimeter_mode: f.perimeter_m ? undefined : "segment_equivalent",
    })
  }
  for (const s of a.segments) {
    const w = wall(m.thermal_defaults, Math.max(0, ...frames.map((f) => f.height_m)) + 0.0508)
    for (const [key, id] of [
      ["net_skin", s.layer_stack_id],
      ["rib", meta.rib_stacks?.[s.id]],
    ] as const) {
      const stack = a.layer_stacks?.find((l) => l.id === id)
      if (stack) importStack(w[key], stack)
    }
    const seg: Segment = {
      id: s.id,
      name: s.name,
      zone_id: s.zone_id,
      bounds: {
        start_frame_id: s.start_frame_id,
        end_frame_id: s.end_frame_id,
        coverage: meta.segment_sides?.[s.id] ?? "full",
      },
      skin_area: {
        basis: s.area_mode === "gross" ? (s.area_m2 == null ? "geometry" : "gross_given") : "opaque_given",
        value_m2: s.area_m2,
      },
      wall: w,
      windows: [],
      stringers: [],
      floor: { enabled: false },
    }
    for (const run of a.stringer_runs ?? []) {
      const len =
        Math.min(x[run.end_frame_id], x[s.end_frame_id]) -
        Math.max(x[run.start_frame_id], x[s.start_frame_id])
      if (len <= 0 || !run.count) continue
      const p = a.stringer_profiles.find((p) => p.id === run.profile_id)
      if (!p) throw new Error("Missing stringer profile " + run.profile_id)
      let width = run.per_string_overrides?.length ? sum(run.per_string_overrides) / run.count : p.thickness_m
      if (run.area_m2 != null && ["measured", "override"].includes(run.source))
        width = run.area_m2 / ((x[run.end_frame_id] - x[run.start_frame_id]) * run.count)
      seg.stringers.push({
        ...p,
        id: run.id,
        count: run.count,
        root_width_m: width,
        total_length_m: len * run.count,
      })
    }
    for (const v of a.windows ?? [])
      if (v.segment_id === s.id)
        seg.windows.push({
          ...v,
          u_w_m2_k: meta.window_u_w_m2_k ?? 3,
          symmetric: false,
          optical_override: v.optical_count != null || v.optical_area_m2 != null,
          optical_count: v.optical_count ?? v.count,
          optical_area_m2: v.optical_area_m2 ?? v.area_m2,
        })
    for (const f of a.floors ?? [])
      if (f.segment_id === s.id) {
        if (seg.floor.id) throw new Error("Multiple floors on " + s.id)
        seg.floor = importFloor(f, s.floor_enabled !== false, m.thermal_defaults.cabin_h_w_m2_k)
      }
    m.segments.push(seg)
  }
  m.partitions = (a.bulkheads ?? []).map((b) => ({
    ...b,
    side: meta.bulkhead_sides?.[b.id] ?? "full",
    insulation_k: b.conductivity_w_m_k,
  }))
  for (const l of Object.values(meta.internal_loads_w ?? {})) {
    if (typeof l === "number")
      m.internal_loads.push({ zone_id: m.zones[0].id, people_count: 0, per_person_w: 0, equipment_w: l })
    else
      m.internal_loads.push({
        zone_id: l.zone_id,
        people_count: l.people_count || 0,
        per_person_w: l.people_count ? (l.per_person_w ?? l.heat_w / l.people_count) : 0,
        equipment_w: l.people_count ? 0 : (l.equipment_w ?? l.heat_w),
      })
  }
  return m
}
/** Adapt historical inputs to editable vnext-1 physics without changing the original project. */
export function projectToVnext(input: Input): Project {
  if ("model_version" in input) return { schema_version: 3, model: structuredClone(input), scenario_sets: [] }
  if (input.schema_version === 3 && input.model?.model_version === "vnext-1")
    return structuredClone(input) as Project
  if (input.schema_version !== 2 && input.schema_version !== 3)
    throw new RangeError("Expected project version 2 or 3")
  const a = input.schema_version === 2 ? input.aircraft : input.model
  if (!a) throw new Error("Missing legacy aircraft")
  const legacy =
    input.schema_version === 2 ||
    ("physics_profile" in input && input.physics_profile === "handoff_20261220_v1")
  const model = legacy ? handoff(a as Handoff, (input.workflow ?? {}) as Graph) : parametric(a as OldModel)
  const scenario_sets = structuredClone(input.scenario_sets ?? [])
  const flux = (a as OldModel).metadata?.solar_irradiance_w_m2
  if (flux != null)
    for (const set of scenario_sets)
      for (const s of set.scenarios) if (!("solar_irradiance_w_m2" in s)) s.solar_irradiance_w_m2 = flux
  const options = input.workflow?.options
  return {
    schema_version: 3,
    model,
    scenario_sets,
    ...(options ? { workflow: { options: structuredClone(options) as PhysicsOptions } } : {}),
  }
}
