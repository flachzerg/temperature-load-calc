import { sum } from "./constants.ts"
import { closeSection } from "./layers.ts"
import type { Closure } from "./layers.ts"
import { standardMaterials } from "./materials.ts"
import { normalizePhysicsOptions } from "./physicsOptions.ts"
import type { Aircraft, Project, Diagnostic, Frame, Values, Device, Segment, Section, PhysicsOptions } from "./types.ts"

/** Station after cumulative pitch integration. */
export type Station = Frame & { x_m: number; spacing_to_next_m: number }
/** Fin root and developed length, with its local insulation closure. */
export type Member = Closure & {
  frame_id?: string
  stringer_id?: string
  length_m: number
  root_m2: number
  overlap_m2?: number
}
/** Resolved physical geometry in model segment order. */
export interface Geometry {
  id: string
  zone_id: string
  start_frame_id: string
  end_frame_id: string
  start_x_m: number
  end_x_m: number
  area_gross_m2: number
  area_glass_m2: number
  area_opaque_m2: number
  area_root_m2: number
  area_net_m2: number
  wall_net_skin: Closure
  wall_rib_frames: Member[]
  wall_rib_stringers: Member[]
  floor_active: boolean
  underfloor_feature?: string
  coverage: string
  name: string
  role?: string
  cross_section_override?: Segment["cross_section_override"]
}
/** Model resolution includes partial geometry for diagnostics on invalid drafts. */
export interface Resolution {
  valid: boolean
  diagnostics: Diagnostic[]
  model: Aircraft
  resolved: {
    length_m: number
    frames: Station[]
    segments: Geometry[]
    totals: Values
    envelope_derived: ReturnType<typeof envelope>
  }
}
/** Resolve coverage exactly once, before integrating the perimeter. */
export function coverageFraction(b: Segment["bounds"]): number {
  return b.coverage === "full" ? 1 : b.coverage === "sector" ? b.sector_fraction! : 0.5
}
/** Apply omitted material and layer defaults to an independent model. */
export function normalizeModel(input: Aircraft): Aircraft {
  const m = structuredClone(input)
  m.materials ??= standardMaterials()
  m.frame_stations ??= []
  m.segments ??= []
  m.zones ??= []
  m.partitions ??= []
  m.internal_loads ??= []
  m.stringer_stations ??= []
  const d = m.thermal_defaults
  for (const s of m.segments) {
    if (!s?.wall || !d) continue
    s.wall.bands ??= []
    for (const sec of [s.wall.net_skin, s.wall.rib]) {
      if (!sec) continue
      for (const key of ["skin", "insulation", "liner"] as const) {
        sec[key] = {
          ...{ thickness_m: d[`${key}_thickness_m`], conductivity_w_m_k: d[`${key}_conductivity_w_m_k`] },
          ...sec[key],
        }
      }
      for (const g of [sec.inner_gap, sec.outer_gap])
        if (g) {
          g.emissivity_hot ??= d.emissivity_hot
          g.emissivity_cold ??= d.emissivity_cold
        }
    }
  }
  return m
}
/** Infer envelope extents from pressurized frames and single or multiple floor spans. */
function envelope(
  m: Aircraft,
  frames: Station[],
  segments: Geometry[],
  length: number,
): Record<string, unknown> {
  const e = m.airframe_envelope ?? {},
    x = frames[0]?.x_m ?? 0
  const diameters = frames.map((f) =>
    f.section_width_m && f.section_height_m
      ? (f.section_width_m + f.section_height_m) / 2
      : (f.perimeter_m ?? 0) / Math.PI,
  )
  const d = Math.max(0, ...diameters) || 2,
    floors = segments.filter((s) => s.floor_active)
  const inferred =
    d < 1.9 || (segments.length <= 2 && !floors.length && length < 6)
      ? "canopy"
      : d < 3 || length < 18
        ? "jet"
        : "airliner"
  const layout = e.layout_class && e.layout_class !== "auto" ? e.layout_class : inferred
  const station = (id: unknown): number | undefined => frames.find((f) => f.id === id)?.x_m
  const p = e.pressurized_span ?? {},
    fwd = p.fwd_frame_id || p.start_frame_id || frames[0]?.id,
    aft = p.aft_frame_id || p.end_frame_id || frames.at(-1)?.id
  const a = station(fwd) ?? x,
    b = station(aft) ?? x + length,
    span = Math.max(0, b - a)
  const nose = Number(e.nose_section?.length_m ?? Math.max(0.6, Math.min(d * 0.9, length * 0.25)))
  const tail = Number(e.tail_section?.length_m ?? Math.max(0.8, Math.min(d * 1.6, length * 0.4)))
  const wing =
    segments.find((s) => s.underfloor_feature === "wingbox_carrythrough") ??
    (floors.length === 1 ? floors[0] : undefined)
  const w = e.wing_box_ref ?? {},
    l = w.fwd_frame_id || w.start_frame_id || wing?.start_frame_id,
    r = w.aft_frame_id || w.end_frame_id || wing?.end_frame_id
  const chord = Math.min(span * 0.24, Math.max(1.6, d * 1.15)),
    v = e.vertical_tail_ref ?? {},
    vt = v.frame_id || v.root_frame_id || aft
  return {
    layout_class: layout,
    tail_config:
      e.tail_config && e.tail_config !== "auto"
        ? e.tail_config
        : layout === "jet"
          ? "t-tail"
          : "conventional",
    engine_mount:
      e.engine_mount && e.engine_mount !== "auto"
        ? e.engine_mount
        : layout === "jet"
          ? "aft-fuselage"
          : layout === "airliner"
            ? "underwing"
            : "none",
    cross_section_default: e.cross_section_default ?? "circle",
    max_diameter_m: d,
    fineness_ratio: length / Math.max(d, 1e-6),
    has_floor: !!floors.length,
    pressurized_span: { fwd_frame_id: fwd, aft_frame_id: aft, start_x_m: a, end_x_m: b },
    nose_section: { ...e.nose_section, length_m: nose, start_x_m: a - nose, end_x_m: a },
    tail_section: { ...e.tail_section, length_m: tail, start_x_m: b, end_x_m: b + tail },
    wing_box_ref: {
      ...w,
      fwd_frame_id: l ?? null,
      aft_frame_id: r ?? null,
      active: !!(wing || floors.length > 1 || Object.keys(w).length),
      start_x_m: station(l) ?? (floors.length > 1 ? a + span * 0.46 - chord * 0.5 : x + length * 0.4),
      end_x_m: station(r) ?? (floors.length > 1 ? a + span * 0.46 + chord * 0.5 : x + length * 0.6),
    },
    vertical_tail_ref: { ...v, frame_id: vt, x_m: v.x_m ?? station(vt) ?? b },
  }
}
/** Safely normalize optional physics options with handoff_compat defaults. */
function effectiveOptions(options?: PhysicsOptions) {
  try {
    return normalizePhysicsOptions(options ?? {})
  } catch {
    return normalizePhysicsOptions({})
  }
}

/** Return a zeroed section closure when wall physics are disabled. */
function emptySection(): Closure {
  return {
    clearance_m: 0,
    rigid_clearance_m: 0,
    fin_height_m: 0,
    effective_insulation_m: 0,
    compression_m: 0,
    auto_gap_m: 0,
    outer_gap_m: 0,
    inner_gap_m: 0,
    conflict: false,
    unclosed: false,
  }
}

/** Validate stable references and close skin, frame and stringer areas before any solve. */
export function resolveVnextModel(input: Aircraft, options?: PhysicsOptions): Resolution {
  const { switches, methods } = effectiveOptions(options)
  const wallOn = switches.wall !== false,
    floorSwitch = switches.floor !== false,
    partitionsOn = switches.partitions !== false,
    glazingOn = switches.glazing_conduction !== false,
    solarOn = switches.solar_radiation !== false,
    personnelOn = switches.personnel !== false,
    equipmentOn = switches.equipment !== false,
    needsInteriorH = wallOn || floorSwitch || partitionsOn || switches.internal_radiation === true
  const diagnostics: Diagnostic[] = [],
    segments: Geometry[] = []
  const issue = (path: string, message: string, step: number = 1, warning: boolean = false): void => {
    if (!diagnostics.some((d) => d.path === "model." + path && d.message === message))
      diagnostics.push({ path: "model." + path, message, step, severity: warning ? "warning" : "error" })
  }
  const safe = structuredClone(input)
  for (const key of [
    "frame_stations",
    "segments",
    "zones",
    "partitions",
    "materials",
    "stringer_stations",
    "internal_loads",
  ] as const) {
    const rows = safe[key]
    if (rows == null) continue
    if (!Array.isArray(rows)) {
      issue(key, "Array required")
      safe[key] = []
      continue
    }
    for (let i = rows.length - 1; i >= 0; i--)
      if (!rows[i] || typeof rows[i] !== "object" || Array.isArray(rows[i])) {
        issue(key + "[" + i + "]", "Object required")
        rows.splice(i, 1)
      }
  }
  const m = normalizeModel(safe)
  const num = (
    v: unknown,
    path: string,
    lo: number = 0,
    hi: number = Infinity,
    integer: boolean = false,
    step: number = 2,
  ): number => {
    if (
      typeof v === "number" &&
      Number.isFinite(v) &&
      v >= lo &&
      v <= hi &&
      (!integer || Number.isInteger(v))
    )
      return v
    issue(path, "Invalid numeric value " + String(v), step)
    return 0
  }
  const ids = (rows: { id: string }[], path: string): Set<string> => {
    const seen = new Set<string>()
    rows.forEach((row, i) => {
      if (typeof row?.id !== "string" || !row.id.trim() || seen.has(row.id))
        issue(path + "[" + i + "].id", "Missing or duplicate id " + row?.id)
      seen.add(row?.id)
    })
    return seen
  }
  const choice = (v: unknown, choices: string, path: string): void => {
    if (!choices.split(" ").includes(String(v))) issue(path, "Unsupported value " + v)
  }
  const pos = Number.MIN_VALUE,
    d = m.thermal_defaults
  if (m.model_version !== "vnext-1") issue("model_version", "Expected vnext-1")
  if (typeof m.id !== "string" || !m.id.trim()) issue("id", "Missing aircraft id")
  if (typeof m.name !== "string" || !m.name.trim()) issue("name", "Missing aircraft name")
  num(m.revision, "revision", 1, Infinity, true)
  if (typeof m.floor_enabled !== "boolean") issue("floor_enabled", "Boolean required", 4)
  const materials = ids(m.materials, "materials"),
    zones = ids(m.zones, "zones"),
    frameIds = ids(m.frame_stations, "frame_stations")
  const stringIds = ids(m.stringer_stations!, "stringer_stations")
  ids(m.segments, "segments")
  ids(m.partitions, "partitions")
  if (!zones.size) issue("zones", "At least one zone required")
  if (!m.segments.length) issue("segments", "At least one segment required")
  if (frameIds.size < 2) issue("frame_stations", "At least two frames required")
  m.materials.forEach((row, i) => {
    const p = "materials[" + i + "]."
    num(row.conductivity_w_m_k, p + "conductivity_w_m_k", pos)
    for (const k of ["density_kg_m3", "specific_heat_j_kg_k", "thermal_diffusivity_m2_s"] as const)
      if (row[k] != null) num(row[k], p + k, pos)
    for (const k of ["emissivity_ir", "solar_absorptivity"] as const)
      if (row[k] != null) num(row[k], p + k, 0, 1)
  })
  if (needsInteriorH) {
    choice(d?.cabin_convection_mode, "velocity direct", "thermal_defaults.cabin_convection_mode")
    if (d?.cabin_convection_mode === "velocity")
      num(d.cabin_velocity_m_s, "thermal_defaults.cabin_velocity_m_s")
    else num(d?.cabin_h_w_m2_k, "thermal_defaults.cabin_h_w_m2_k", pos)
  }
  if (wallOn) {
    for (const k of ["skin", "insulation", "liner"] as const) {
      num(d?.[`${k}_thickness_m`], "thermal_defaults." + k + "_thickness_m")
      num(d?.[`${k}_conductivity_w_m_k`], "thermal_defaults." + k + "_conductivity_w_m_k", pos)
    }
    for (const key of ["emissivity_hot", "emissivity_cold"] as const)
      num(d?.[key], "thermal_defaults." + key, pos, 1)
  }
  const hasSolarWindow = m.segments.some(
    (s) => Array.isArray(s.windows) && s.windows.some((w) => typeof w?.transmittance === "number" && Number.isFinite(w.transmittance) && w.transmittance > 0),
  )
  if (solarOn && hasSolarWindow) {
    choice(m.solar_policy?.mode, "direct side_independent max_projection", "solar_policy.mode")
    if (m.solar_policy?.mode === "direct") {
      num(m.solar_policy.azimuth_deg, "solar_policy.azimuth_deg", -Infinity)
      num(m.solar_policy.elevation_deg, "solar_policy.elevation_deg", -90, 90)
    }
  }
  const orders = new Set<number>()
  let x = num(m.reference_datum_m, "reference_datum_m", -Infinity)
  const frames = m.frame_stations
    .slice()
    .sort((a, b) => a.order - b.order)
    .map((f, i): Station => {
      const p = "frame_stations[" + m.frame_stations.indexOf(f) + "]."
      if (typeof f.label !== "string" || !f.label.trim()) issue(p + "label", "Missing label")
      if (orders.has(f.order)) issue(p + "order", "Duplicate order")
      orders.add(num(f.order, p + "order", 0, Infinity, true))
      if (wallOn) {
        if (!materials.has(f.material_id)) issue(p + "material_id", "Unknown material " + f.material_id, 2)
        for (const key of ["height_m", "thickness_m", "root_width_m", "perimeter_factor"] as const)
          num(f[key], p + key, pos)
        if (f.perimeter_m == null && f.perimeter_mode === "segment_equivalent")
          issue(p + "perimeter_m", "Using segment equivalent", 2, true)
        else num(f.perimeter_m, p + "perimeter_m", pos)
      }
      for (const key of ["section_width_m", "section_height_m"] as const)
        if (f[key] != null) num(f[key], p + key, pos)
      if (f.z_center_m != null) num(f.z_center_m, p + "z_center_m", -Infinity)
      if (f.station_role)
        choice(
          f.station_role,
          "auto normal pressure_bulkhead_fwd pressure_bulkhead_aft zone_divider wing_spar_fwd wing_spar_aft interpolated",
          p + "station_role",
        )
      if (f.section_width_m && f.section_height_m && f.perimeter_m) {
        const w = f.section_width_m,
          h = f.section_height_m,
          z = ((w - h) / (w + h)) ** 2
        if (
          Math.abs(
            (Math.PI * (w + h) * 0.5 * (1 + (3 * z) / (10 + Math.sqrt(4 - 3 * z)))) / f.perimeter_m - 1,
          ) > 0.25
        )
          issue(p + "perimeter_m", "Ellipse differs by over 25%", 2, true)
      }
      const last = i === m.frame_stations.length - 1
      if (!last && f.spacing_to_next_m == null && f.spacing_source === "segment_length")
        issue(p + "spacing_to_next_m", "Interpolated spacing", 1, true)
      const pitch = num(
        f.spacing_to_next_m ??
          (last ? 0 : f.spacing_source === "segment_length" ? f.interpolated_spacing_m : null),
        p + "spacing_to_next_m",
        last ? 0 : pos,
      )
      const result = { ...f, x_m: x, spacing_to_next_m: pitch }
      x += pitch
      return result
    })
  const index = (id: string): number => frames.findIndex((f) => f.id === id)
  m.stringer_stations!.forEach((row, i) => {
    const p = "stringer_stations[" + i + "]."
    choice(row.side, "left right full", p + "side")
    num(row.order, p + "order", 0, Infinity, true)
    if (index(row.start_frame_id) < 0 || index(row.end_frame_id) <= index(row.start_frame_id))
      issue(p + "end_frame_id", "Invalid stringer span")
    if (row.spacing_to_next_m == null) issue(p + "spacing_to_next_m", "Missing stringer pitch", 1, true)
    else num(row.spacing_to_next_m, p + "spacing_to_next_m")
  })
  m.zones.forEach((z, i) => {
    const p = "zones[" + i + "]."
    const zoneExt = z as typeof z & { equipment_thermal_mass_j_k?: number }
    if (z.default_temp_c != null) num(z.default_temp_c, p + "default_temp_c", -273.15)
    for (const k of ["volume_m3", "pressure_pa"] as const)
      if (z[k] != null) num(z[k], p + k, pos)
    for (const k of ["thermal_mass_j_k", "equipment_thermal_mass_j_k", "nominal_delta_p_pa"] as const)
      if (zoneExt[k] != null) num(zoneExt[k], p + k, 0)
    if (z.target_rh != null) num(z.target_rh, p + "target_rh", 0, 1)
    if (z.air_exchange_mode != null)
      choice(z.air_exchange_mode, "fresh_only recirculating", p + "air_exchange_mode")
  })
  if (partitionsOn) {
    const edgeFinPartition = methods.partition === "textbook_edge_fin_3_43"
    m.partitions.forEach((b, i) => {
      const p = "partitions[" + i + "]."
      if (!frameIds.has(b.frame_id!)) issue(p + "frame_id", "Unknown frame")
      choice(b.side, "full left right", p + "side")
      if (b.left_zone_id === b.right_zone_id || (!b.left_zone_id && !b.right_zone_id))
        issue(p + "right_zone_id", "Distinct zones required")
      for (const k of ["left_zone_id", "right_zone_id"] as const)
        if (b[k] && !zones.has(b[k]!)) issue(p + k, "Unknown zone")
      num(b.area_m2, p + "area_m2", pos)
      const pairs = edgeFinPartition
        ? ([
            ["thickness_m", "conductivity_w_m_k"],
            ["insulation_m", "insulation_k"],
            ["metal_thickness_m", "metal_conductivity_w_m_k"],
            ["insulation_thickness_m", "insulation_conductivity_w_m_k"],
          ] as const)
        : ([
            ["thickness_m", "conductivity_w_m_k"],
            ["insulation_m", "insulation_k"],
          ] as const)
      for (const [key, k] of pairs) {
        if (
          b[key] != null &&
          num(b[key], p + key) &&
          (!key.includes("thickness_") || key === "thickness_m" || b[k] != null)
        )
          num(b[k], p + k, pos)
      }
      if (edgeFinPartition) {
        if (b.edge_fin_geometry != null)
          choice(b.edge_fin_geometry, "strip circular rectangular", p + "edge_fin_geometry")
        if (b.perimeter_m != null) num(b.perimeter_m, p + "perimeter_m")
        if (b.adjacent_h_w_m2_k != null) num(b.adjacent_h_w_m2_k, p + "adjacent_h_w_m2_k", pos)
      }
    })
  }
  if (personnelOn || equipmentOn) {
    m.internal_loads.forEach((l, i) => {
      const p = "internal_loads[" + i + "]."
      const hasAlt = l.rated_power_w != null || l.activity_level != null || l.sensible_w_per_person != null
      if (hasAlt) {
        l.people_count ??= 0
        l.per_person_w ??= 0
        l.equipment_w ??= 0
      }
      if (!zones.has(l.zone_id)) issue(p + "zone_id", "Unknown zone", 6)
      if (personnelOn) {
        for (const k of ["people_count", "per_person_w"] as const)
          if (!hasAlt || l[k] != null) num(l[k], p + k, 0, Infinity, k === "people_count", 6)
        if (l.cold_factor != null) num(l.cold_factor, p + "cold_factor", 0, Infinity, false, 6)
      }
      if (equipmentOn) {
        if (!hasAlt || l.equipment_w != null) num(l.equipment_w, p + "equipment_w", 0, Infinity, false, 6)
        if (l.temperature_slope_w_k != null)
          num(l.temperature_slope_w_k, p + "temperature_slope_w_k", 0, Infinity, false, 6)
      }
    })
  }
  const ends = new Set(m.segments.map((s) => s.bounds?.end_frame_id)),
    winIds = new Set<string>()
  m.segments.forEach((s, i) => {
    const p = "segments[" + i + "].",
      b = s.bounds,
      start = index(b?.start_frame_id),
      end = index(b?.end_frame_id)
    if (!zones.has(s.zone_id)) issue(p + "zone_id", "Unknown zone")
    if (start < 0 || end <= start) {
      issue(p + "bounds.end_frame_id", "Invalid station interval")
      return
    }
    choice(b.coverage, "full left right sector", p + "bounds.coverage")
    if (b.coverage === "sector") num(b.sector_fraction, p + "bounds.sector_fraction", pos, 1)
    const fraction = coverageFraction(b),
      span = frames.slice(start, end + 1),
      owned = span.slice(ends.has(b.start_frame_id) ? 1 : 0)
    const length = frames[end].x_m - frames[start].x_m
    const f = s.floor,
      active = floorSwitch && !!f?.enabled && m.floor_enabled === true
    if (floorSwitch && m.floor_enabled === true && (!f || typeof f.enabled !== "boolean"))
      issue(p + "floor.enabled", "Boolean required", 4)
    if (active) {
      const q = p + "floor.",
        adj = f.adjacent
      num(f.area_m2, q + "area_m2", pos)
      choice(f.position?.mode, "height stringer", q + "position.mode")
      if (f.position?.mode === "stringer" && !stringIds.has(f.position.stringer_id!))
        issue(q + "position.stringer_id", "Unknown stringer", 4)
      if (f.position?.mode === "height" && f.position.height_m != null)
        num(f.position.height_m, q + "position.height_m", -Infinity)
      if (f.position?.mode === "height" && f.position.height_m == null)
        issue(q + "position.height_m", "Missing floor height", 4, true)
      choice(adj?.kind, "zone external", q + "adjacent.kind")
      if (adj?.kind === "zone") {
        if (!zones.has(adj.zone_id!) || s.zone_id === adj.zone_id)
          issue(q + "adjacent.zone_id", "Invalid adjacent zone", 4)
        choice(adj.temp_mode, "adjacent", q + "adjacent.temp_mode")
      } else choice(adj?.temp_mode, "fixed ambient wingbox", q + "adjacent.temp_mode")
      if (adj?.temp_mode === "fixed") num(adj.fixed_temp_c, q + "adjacent.fixed_temp_c", -273.15)
      choice(f.method, "specified_u layered_beam handoff_wingbox", q + "method")
      if (f.method === "specified_u") num(f.specified_u_w_m2_k, q + "specified_u_w_m2_k", pos)
      else {
        const wing = f.method === "handoff_wingbox",
          key = wing ? "wingbox" : "beam"
        for (const field of (wing
          ? "length_m beam_height_m beam_thickness_m beam_spacing_m beam_count cavity_count outside_h_w_m2_k effective_emissivity"
          : "count perimeter_m fin_length_m conductivity_w_m_k top_area_m2 bottom_area_m2 side_area_m2 conduction_area_m2"
        ).split(" "))
          num(
            f[key]?.[field],
            q + key + "." + field,
            pos,
            field === "effective_emissivity" ? 1 : Infinity,
            field.endsWith("count"),
            4,
          )
        for (const k of ["deck", "insulation", "ceiling", "felt"] as const)
          if (wing ? k !== "felt" : f[k]?.enabled === true) {
            num(f[k]?.thickness_m, q + k + ".thickness_m", pos)
            num(f[k]?.conductivity_w_m_k, q + k + ".conductivity_w_m_k", pos)
          }
      }
    }
    if (
      !Array.isArray(s.windows) ||
      !Array.isArray(s.stringers) ||
      !s.skin_area ||
      !s.wall?.net_skin ||
      !s.wall.rib
    ) {
      issue(p + "wall", "Missing segment tables or section")
      return
    }
    let glass = 0
    s.windows.forEach((w, j) => {
      const q = p + "windows[" + j + "]."
      if (!w.id || winIds.has(w.id)) issue(q + "id", "Missing or duplicate window", 5)
      winIds.add(w.id)
      const wCount = num(w.count, q + "count", 1, Infinity, true),
        wArea = num(w.area_m2, q + "area_m2", pos)
      glass += wCount * wArea
      if (glazingOn) num(w.u_w_m2_k, q + "u_w_m2_k", pos)
      if (solarOn) {
        const trans = num(w.transmittance, q + "transmittance", 0, 1)
        if (typeof w.symmetric !== "boolean" || typeof w.optical_override !== "boolean")
          issue(q + "optical_override", "Boolean flags required", 5)
        const effOptArea = w.optical_override
          ? num(w.optical_count, q + "optical_count", 0, Infinity, true) *
            num(w.optical_area_m2, q + "optical_area_m2")
          : wCount * wArea
        if (
          trans > 0 &&
          effOptArea > 0 &&
          (w.normal?.length !== 3 ||
            !w.normal.every(Number.isFinite) ||
            Math.abs(Math.hypot(...w.normal) - 1) > 0.005)
        )
          issue(q + "normal", "Unit normal required", 5)
      }
    })
    const basis = s.skin_area.basis
    choice(basis, "geometry gross_given opaque_given", p + "skin_area.basis")
    if (basis === "geometry" && span.some((f) => f.perimeter_m == null))
      issue(p + "skin_area.basis", "Measured perimeters required", 2)
    const value =
      basis === "geometry"
        ? fraction *
          sum(
            span
              .slice(1)
              .map(
                (f, j) =>
                  ((span[j].perimeter_m ?? 0) + (f.perimeter_m ?? 0)) * 0.5 * span[j].spacing_to_next_m,
              ),
          )
        : num(s.skin_area.value_m2, p + "skin_area.value_m2", pos)
    const opaque = basis === "opaque_given" ? value : value - glass,
      gross = basis === "opaque_given" ? value + glass : value
    const section = (sec: Section, height: number, rib: boolean): Closure => {
      const q = p + "wall." + (rib ? "rib" : "net_skin")
      if (rib && sec.fin_height_source !== "geometry") issue(q + ".fin_height_source", "Expected geometry", 3)
      num(sec.clearance_m, q + ".clearance_m")
      for (const k of ["skin", "insulation", "liner"] as const) {
        num(sec[k]?.thickness_m, q + "." + k + ".thickness_m")
        num(sec[k]?.conductivity_w_m_k, q + "." + k + ".conductivity_w_m_k", pos)
      }
      let badFixedGap = false
      for (const k of ["outer_gap", "inner_gap"] as const) {
        if (rib && k === "outer_gap") continue
        const g = sec[k],
          path = q + "." + k + "."
        if (typeof g?.enabled !== "boolean") issue(path + "enabled", "Boolean required", 3)
        if (!g?.enabled) continue
        choice(g.thickness_mode, "residual fixed equivalent_r", path + "thickness_mode")
        if (g.thickness_mode === "equivalent_r") num(g.equivalent_r_m2_k_w, path + "equivalent_r_m2_k_w", pos)
        else {
          for (const key of ["emissivity_hot", "emissivity_cold"] as const) num(g[key], path + key, pos, 1)
          if (g.thickness_mode === "fixed") {
            const t = num(g.thickness_m, path + "thickness_m", pos, Infinity, false, 3)
            if (t <= 0) badFixedGap = true
          }
        }
      }
      const safeGap = (g?: Section["outer_gap"]): Section["outer_gap"] =>
        g?.enabled &&
        g.thickness_mode === "fixed" &&
        !(typeof g.thickness_m === "number" && Number.isFinite(g.thickness_m) && g.thickness_m > 0)
          ? { ...g, enabled: false }
          : g
      const secForClose: Section = badFixedGap
        ? { ...sec, outer_gap: safeGap(sec.outer_gap), inner_gap: safeGap(sec.inner_gap)! }
        : sec
      let c: Closure
      try {
        c = closeSection(secForClose, height)
      } catch (error) {
        if (!(error instanceof RangeError)) throw error
        issue(q + ".inner_gap.thickness_mode", error.message, 3)
        c = closeSection(
          { ...secForClose, outer_gap: undefined, inner_gap: { ...secForClose.inner_gap, enabled: false } },
          height,
        )
      }
      if (c.conflict || c.unclosed)
        issue(q + ".clearance_m", c.conflict ? "Rigid interference" : "Unused clearance", 3, c.unclosed)
      return c
    }
    if (!d) return
    let net: Closure = emptySection(),
      ribs: Member[] = [],
      strings: Member[] = [],
      root = 0
    if (wallOn) {
      net = section(s.wall.net_skin, 0, false)
      const width = sum(owned.map((f) => f.root_width_m)) / owned.length
      ribs = owned.map((f) => {
        const arc = f.perimeter_m == null ? opaque / length : f.perimeter_m * fraction
        return {
          ...section(s.wall.rib, f.height_m, true),
          frame_id: f.id,
          root_m2: arc * f.root_width_m,
          length_m: arc * f.perimeter_factor * (s.glass_span_reduction && gross ? opaque / gross : 1),
        }
      })
      ids(s.stringers, p + "stringers")
      strings = s.stringers.map((t, j) => {
        const q = p + "stringers[" + j + "]."
        for (const k of ["thickness_m", "conductivity_w_m_k", "height_m", "root_width_m", "count"] as const)
          num(t[k], q + k, pos, Infinity, k === "count")
        const len = num(t.total_length_m ?? length * t.count, q + "total_length_m", pos),
          cross = num(t.crossings ?? owned.length * t.count, q + "crossings", 0, Infinity, true)
        const overlap = cross * width * t.root_width_m
        if (cross > owned.length * t.count || overlap > len * t.root_width_m)
          issue(q + "crossings", "Excessive crossings", 2)
        return {
          ...section(s.wall.rib, t.height_m, true),
          stringer_id: t.id,
          length_m: len,
          overlap_m2: overlap,
          root_m2: len * t.root_width_m - overlap,
        }
      })
      const all = [...ribs, ...strings]
      root = sum(all.map((r) => r.root_m2))
      if (opaque < 0 || opaque - root < 0)
        issue(p + "skin_area.value_m2", "Negative opaque or net skin area", 2)
      s.wall.bands.forEach((band, j) => {
        const q = p + "wall.bands[" + j + "]."
        num(band.fraction, q + "fraction", pos)
        if (band.clearance_m != null) num(band.clearance_m, q + "clearance_m")
        if (band.clearance_offset_m != null) num(band.clearance_offset_m, q + "clearance_offset_m", -Infinity)
        if (
          [net, ...all].some(
            (c) =>
              c.rigid_clearance_m +
                (band.clearance_m ?? c.clearance_m + (band.clearance_offset_m ?? 0)) -
                c.clearance_m <
              -1e-12,
          )
        )
          issue(q + "clearance_m", "Band interference", 3)
      })
    } else if (opaque < 0) {
      issue(p + "skin_area.value_m2", "Negative opaque or net skin area", 2)
    }
    if (s.role)
      choice(
        s.role,
        "auto radome cockpit cabin_fwd cabin_mid cabin_aft cargo_fwd cargo_aft tail_cone equipment_bay",
        p + "role",
      )
    if (s.underfloor_feature)
      choice(
        s.underfloor_feature,
        "none wingbox_carrythrough cargo_bay landing_gear_bay equipment_bay fuel_tank",
        p + "underfloor_feature",
      )
    const cs = s.cross_section_override
    if (cs?.shape) choice(cs.shape, "circle ellipse double_bubble", p + "cross_section_override.shape")
    if (cs)
      for (const k of ["width_m", "height_m", "lower_radius_ratio", "crease_z_m", "z_center_m"] as const)
        if (cs[k] != null)
          num(
            cs[k],
            p + "cross_section_override." + k,
            k.includes("z_") ? -Infinity : pos,
            k === "lower_radius_ratio" ? 2 : Infinity,
          )
    segments.push({
      id: s.id,
      name: s.name ?? s.id,
      zone_id: s.zone_id,
      ...b,
      start_x_m: frames[start].x_m,
      end_x_m: frames[end].x_m,
      area_glass_m2: glass,
      area_gross_m2: gross,
      area_opaque_m2: opaque,
      area_root_m2: root,
      area_net_m2: opaque - root,
      wall_net_skin: net,
      wall_rib_frames: ribs,
      wall_rib_stringers: strings,
      floor_active: active,
      role: s.role,
      underfloor_feature: s.underfloor_feature,
      cross_section_override: s.cross_section_override,
    })
  })
  const env = m.airframe_envelope ?? {}
  for (const [k, choices] of Object.entries({
    layout_class: "auto canopy jet airliner",
    tail_config: "auto conventional t-tail",
    engine_mount: "auto none aft-fuselage underwing",
    cross_section_default: "circle ellipse double_bubble",
  })) {
    const v = env[k as keyof typeof env]
    if (v != null) choice(v, choices, "airframe_envelope." + k)
  }
  for (const [name, row] of Object.entries(env))
    if (row && typeof row === "object") {
      const obj = row as Device
      if (obj.enabled === false) continue
      for (const [k, v] of Object.entries(obj)) {
        const q = "airframe_envelope." + name + "." + k
        if (v == null) continue
        if (k.endsWith("frame_id") && !frameIds.has(String(v))) issue(q, "Unknown frame " + v)
        if (k === "enabled" && typeof v !== "boolean") issue(q, "Boolean required")
        if (
          [
            "length_m",
            "width_m",
            "height_m",
            "span_m",
            "root_chord_m",
            "tip_chord_m",
            "tip_radius_m",
          ].includes(k)
        )
          num(v, q, pos)
        if (["z_offset_m", "tip_offset_z_m", "sweep_deg", "dihedral_deg"].includes(k)) num(v, q, -Infinity)
        if (k === "taper_ratio") num(v, q, pos, 1)
        if (k === "upsweep_deg") num(v, q, 0, 45)
      }
    }
  const length = frames.length ? frames.at(-1)!.x_m - frames[0].x_m : 0,
    totals: Values = {}
  for (const k of [
    "area_gross_m2",
    "area_glass_m2",
    "area_opaque_m2",
    "area_root_m2",
    "area_net_m2",
  ] as const)
    totals[k] = sum(segments.map((s) => s[k]))
  return {
    valid: !diagnostics.some((d) => d.severity === "error"),
    diagnostics,
    model: m,
    resolved: {
      frames,
      segments,
      length_m: length,
      totals,
      envelope_derived: envelope(m, frames, segments, length),
    },
  }
}

/** Validate scenario groups separately so a partial draft can still be edited. */
export function resolveAircraftProject(project: Project, options?: PhysicsOptions): Resolution {
  const rawOpts = options ?? project.workflow?.options
  const { switches } = effectiveOptions(rawOpts)
  const report = resolveVnextModel(project.model, rawOpts)
  if (!report.valid) return report
  const fail = (path: string, message: string): void => {
    report.diagnostics.push({ path, step: 6, severity: "error", message })
    report.valid = false
  }
  const groups = new Set<string>()
  if (!project.scenario_sets?.length) fail("scenario_sets", "At least one scenario set is required")
  for (const [i, g] of (project.scenario_sets ?? []).entries()) {
    const base = "scenario_sets[" + i + "]",
      ids = new Set<string>()
    if (!g.id || groups.has(g.id)) fail(base + ".id", "Missing or duplicate group id")
    groups.add(g.id)
    if (!g.scenarios?.length) fail(base + ".scenarios", "At least one operating point is required")
    for (const [j, s] of (g.scenarios ?? []).entries()) {
      const p = base + ".scenarios[" + j + "]."
      if (!s.id || ids.has(s.id)) fail(p + "id", "Missing or duplicate scenario id")
      ids.add(s.id)
      if ((s.domain_id != null && s.domain_id !== "thermal_cabin") || s.target_c != null)
        fail(p + "domain_id", "Expected thermal_cabin")
      for (const [key, allowed] of Object.entries({
        mode: ["ground", "flight"],
        skin_mode: ["specified", "ambient", "recovery"],
        ambient_mode: ["specified", "isa_offset"],
        speed_mode: ["mach", "tas_ms", "tas_kmh", "tas_kt"],
        recovery_factor_mode: ["handoff_table", "handoff_poly", "fixed", "cold"],
      })) {
        if (s[key] != null && !allowed.includes(String(s[key]))) fail(p + key, "Invalid mode " + s[key])
      }
      for (const k of ["cold", "ambient_is_skin"])
        if (s[k] != null && typeof s[k] !== "boolean") fail(p + k, "Boolean required")
      for (const key of [
        "ambient_c",
        "ambient_temperature_c",
        "skin_c",
        "skin_temperature_c",
        "cabin_c",
        "cabin_temperature_c",
        "wingbox_c",
        "mach",
        "solar_irradiance_w_m2",
        "altitude_m",
        "isa_delta_c",
        "speed_value",
        "recovery_factor",
      ]) {
        if (key === "solar_irradiance_w_m2" && switches.solar_radiation === false) continue
        if (key === "recovery_factor" && s.recovery_factor_mode != null && s.recovery_factor_mode !== "fixed")
          continue
        const v = s[key],
          min = key === "altitude_m" || key === "isa_delta_c" ? -Infinity : key.endsWith("_c") ? -273.15 : 0
        if (
          v != null &&
          (typeof v !== "number" || !Number.isFinite(v) || v < min || (key === "recovery_factor" && v > 2))
        )
          fail(p + key, "Invalid value " + v)
      }
      const skin = s.skin_c ?? s.skin_temperature_c
      if (s.skin_mode === "specified" && skin == null)
        fail(p + "skin_c", "Missing specified skin temperature")
      if (skin == null || s.skin_mode === "ambient" || s.skin_mode === "recovery") {
        if (s.ambient_mode !== "isa_offset" && s.ambient_c == null && s.ambient_temperature_c == null)
          fail(p + "ambient_c", "Missing ambient temperature")
        if (
          s.mode === "flight" &&
          s.mach == null &&
          !(s.speed_mode && s.speed_value != null) &&
          !s.ambient_is_skin &&
          s.skin_mode !== "ambient"
        )
          fail(p + "mach", "Missing flight speed")
      }
      const overrides = { ...s.cabin_temp_overrides_c, ...s.zone_temperatures }
      for (const [id, t] of Object.entries(overrides)) {
        if (!report.model.zones.some((z) => z.id === id || z.group === id))
          fail(p + "zone_temperatures." + id, "Unknown zone")
        if (t != null && (!Number.isFinite(t) || t < -273.15))
          fail(p + "zone_temperatures." + id, "Invalid temperature")
      }
      for (const z of report.model.zones)
        if (
          (overrides[z.id] ??
            (z.group ? overrides[z.group] : undefined) ??
            s[z.id + "_temperature_c"] ??
            s.cabin_c ??
            s.cabin_temperature_c ??
            z.default_temp_c) == null
        )
          fail(p + "cabin_c", "Missing temperature for " + z.id)
    }
  }
  return report
}
