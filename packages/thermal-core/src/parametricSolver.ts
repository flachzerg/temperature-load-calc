import type {
  Aircraft,
  Batch,
  Contribution,
  Device,
  Extremes,
  Input,
  PhysicsOptions,
  Scenario,
  Segment,
  SegmentBreakdown,
  SolvedCase,
  TraceStep,
  Values,
} from "./types.ts"
import { K, scalar, sum } from "./constants.ts"
import { resolveOperatingPoint } from "./atmosphere.ts"
import { deviceHeat, interiorH, internalRadiation, partitionHeat, solveSkinBalance } from "./ch3Physics.ts"
import { transientSeries } from "./ch3Transient.ts"
import { prepareWorkbench, workbenchWall } from "./legacyPhysics.ts"
import type { OldModel } from "./legacy.ts"
import { dynamicFloor, solveFloor } from "./floor.ts"
import { solveGaps, ventilatedFlux } from "./gapSolver.ts"
import type { PathLayer, GapResult } from "./gapSolver.ts"
import { solarProjection, solveGlazing, opticalArea } from "./glazingSolar.ts"
import { closeSection, sectionPath } from "./layers.ts"
import { projectToVnext } from "./legacy.ts"
import { normalizePhysicsOptions } from "./physicsOptions.ts"
import { finEfficiency } from "./ribFin.ts"
import { resolveVnextModel } from "./vnextResolver.ts"
import type { Geometry } from "./vnextResolver.ts"

type Options = ReturnType<typeof normalizePhysicsOptions>
type Band = {
  share: number
  skin: PathLayer[]
  fins: { path: PathLayer[]; k: number; thickness: number; height: number; area: number }[]
}
type Prepared = { geo: Geometry; seg: Segment; bands: Band[] }
type Wall = { skin: number; rib: number; flux: number; temperature: number }

/** Intern repeated sections within each segment, retaining the original summation order. */
function prepare(m: Aircraft, geo: Geometry, seg: Segment): Prepared {
  const w = seg.wall,
    bands = w.bands.length ? w.bands : [{ fraction: 1 }],
    scale = sum(bands.map((b) => b.fraction))
  const paths = new Map<string, PathLayer[]>()
  return {
    geo,
    seg,
    bands: bands.map((b) => {
      const share = b.fraction / scale
      const path = (rib: boolean, height: number): PathLayer[] => {
        const s = rib ? w.rib : w.net_skin,
          depth = b.clearance_m ?? s.clearance_m + (b.clearance_offset_m ?? 0)
        const key = [rib, height, depth].join("/")
        let result = paths.get(key)
        if (!result) {
          result = sectionPath(s, closeSection(s, height, depth))
          paths.set(key, result)
        }
        return result
      }
      const fins = [...geo.wall_rib_frames, ...geo.wall_rib_stringers].map((f) => {
        const frame = f.frame_id ? m.frame_stations.find((x) => x.id === f.frame_id) : undefined
        const stringer = frame ? undefined : seg.stringers.find((t) => t.id === f.stringer_id)!
        const k = frame
          ? m.materials.find((x) => x.id === frame.material_id)!.conductivity_w_m_k
          : stringer!.conductivity_w_m_k
        const height = f.fin_height_m
        return {
          path: path(true, height),
          height,
          thickness: frame?.thickness_m ?? stringer!.thickness_m,
          k,
          area: 2 * height * f.length_m * share,
        }
      })
      return { share, skin: path(false, 0), fins }
    }),
  }
}
/** Solve skin and fins with a fresh synchronous gap state for each distinct path. */
function wallHeat(p: Prepared, t: number, c: number, h: number, o: Options, s: Scenario): Wall {
  const cache = new Map<PathLayer[], GapResult>(),
    film = { id: "film", r: 1 / h }
  const solve = (path: PathLayer[]): GapResult => {
    let v = cache.get(path)
    if (!v) {
      v = solveGaps([...path, film], t, c, {
        native: true,
        ch3: o.methods.air_gap !== "handoff_legacy",
        trace: false,
      })
      cache.set(path, v)
    }
    return v
  }
  let skin = 0,
    rib = 0,
    flux = 0
  const vent = p.seg.wall.ventilation
  for (const b of p.bands) {
    let q = solve(b.skin).heat_flux_w_m2
    if (vent && o.switches.ventilated_gap) {
      const d = Number(
        vent.thickness_m ??
          b.skin.find((l) => l.id === "inner_gap")?.d ??
          b.skin.find((l) => l.d)?.d ??
          vent.rib_fin_height_m,
      )
      const flow = s.vent_gap_flow_kg_s ?? Number(vent.mass_flow_kg_s ?? 0)
      if (flow > 1e-9)
        q = ventilatedFlux(d, t, c, flow, {
          ...vent,
          ...(s.vent_gap_inlet_temp_c != null ? { inlet_temperature_c: s.vent_gap_inlet_temp_c } : {}),
        })
    }
    if (b === p.bands[0]) flux = q
    skin += q * b.share * p.geo.area_net_m2
    for (const f of b.fins) {
      const u = 1 / solve(f.path).total_resistance_m2_k_w
      rib += u * f.area * finEfficiency(u, f.thickness, f.height, f.k).efficiency * (t - c)
    }
  }
  return { skin, rib, flux, temperature: t }
}
/** Preserve the older ambient-only and classical recovery conventions for untyped scenarios. */
function boundary(
  s: Scenario,
  old?: OldModel,
): { scenario: Scenario; outer: number; recovery: number; explicit: boolean } {
  if (!s.id || (s.domain_id != null && s.domain_id !== "thermal_cabin") || s.target_c != null)
    throw new Error("Invalid cabin scenario " + s.id)
  const unified = [
    "ambient_mode",
    "isa_delta_c",
    "speed_mode",
    "speed_value",
    "recovery_factor_mode",
    "skin_mode",
    "solar_mode",
  ].some((k) => s[k] != null)
  const ambientOnly =
    !s.mode &&
    !s.skin_mode &&
    !s.ambient_mode &&
    s.isa_delta_c == null &&
    !s.speed_mode &&
    !s.speed_value &&
    !s.mach
  const op = resolveOperatingPoint({
    ...s,
    ambient_is_skin: s.skin_mode === "recovery" ? false : ambientOnly || s.ambient_is_skin,
  })
  const a = op.ambient_c,
    m = op.mach
  const recovery =
    (a + K) * (1 + (unified ? op.recovery_factor_effective : 0.2 * (s.recovery_factor ?? 0.89)) * m ** 2) - K
  const explicit = op.skin_source === "explicit_skin_c" || op.skin_source === "ambient_c"
  let outer = op.skin_c
  if (!unified && !explicit) {
    if (old || !s.mode) outer = m > 0 ? (a + K) * (1 + (s.recovery_factor || 0.89) * 0.2 * m * m) - K : a
    else if (s.mode === "flight") {
      if (s.mach == null) throw new Error(s.id + " requires Mach")
      outer = (a + K) * (1 + op.recovery_factor_effective * m ** 2) - K
    }
  }
  const solar =
    s.solar_irradiance_w_m2 ??
    (old && s.solar_mode == null ? old.metadata?.solar_irradiance_w_m2 : undefined) ??
    (unified || (!old && s.mode) ? op.solar_irradiance_w_m2 : 0)
  return {
    scenario: {
      ...s,
      ambient_c: a,
      mach: m,
      altitude_m: op.altitude_m,
      cold: op.cold,
      solar_irradiance_w_m2: solar,
    },
    outer,
    recovery,
    explicit: unified && explicit,
  }
}
/** Iterate the developed wall conductance into the external balance. */
function surface(
  p: Prepared,
  b: ReturnType<typeof boundary>,
  c: number,
  h: number,
  o: Options,
  old?: OldModel,
): Wall {
  const { scenario: s, recovery } = b,
    method = o.methods.skin_boundary
  const evaluate = (t: number): Wall =>
    o.switches.wall
      ? old
        ? workbenchWall(old, p.geo, t, c, h, o.methods, o.switches, s)
        : wallHeat(p, t, c, h, o, s)
      : { temperature: t, skin: 0, rib: 0, flux: 0 }
  if (method === "handoff_table") return evaluate(b.outer)
  if (method === "adiabatic_recovery") return evaluate(b.explicit ? b.outer : recovery)
  const sec = p.seg.wall.net_skin
  let u = o.switches.wall
    ? 1 /
      (1 / h +
        sum(
          [sec.skin, sec.insulation, sec.liner]
            .filter((l) => l.enabled !== false)
            .map((l) => l.thickness_m / l.conductivity_w_m_k),
        ))
    : 0
  const coupled = method === "coupled_balance_3_67",
    vent = p.seg.wall.ventilation
  if (old) u = o.switches.wall ? 0.8 : 0
  for (let i = 0; i < 30; i++) {
    const row = solveSkinBalance(
      s,
      p.seg.wall.outer_surface ?? {},
      c,
      recovery,
      u,
      coupled,
      o.methods.exterior_h === "laminar_plate_3_76",
    )
    const wall = evaluate(row.skin_temperature_c),
      heat = wall.skin + wall.rib,
      area = p.geo.area_opaque_m2
    if (
      old ||
      !coupled ||
      !o.switches.wall ||
      (vent &&
        o.switches.ventilated_gap &&
        (s.vent_gap_flow_kg_s ?? Number(vent.mass_flow_kg_s ?? 0)) > 1e-9) ||
      Math.abs(heat / area - row.wall_w_m2) < 1e-5
    )
      return wall
    u = heat / (area * (wall.temperature - c))
  }
  throw new Error(s.id + " segment " + p.seg.id + " did not converge after 30 wall coupling iterations")
}
/** Resolve cabin overrides from most specific to least specific. */
function temperatures(m: Aircraft, s: Scenario, old?: OldModel): Values {
  const overrides = { ...s.cabin_temp_overrides_c, ...s.zone_temperatures }
  for (const key of Object.keys(overrides))
    if (!m.zones.some((z) => z.id === key || z.group === key)) throw new Error(s.id + " unknown zone " + key)
  return Object.fromEntries(
    m.zones.map((z) => [
      z.id,
      scalar(
        overrides[z.id] ??
          (z.group ? overrides[z.group] : null) ??
          s[z.id + "_temperature_c"] ??
          (old
            ? (z.default_temp_c ?? s.cabin_temperature_c ?? s.cabin_c ?? 24)
            : (s.cabin_c ?? s.cabin_temperature_c ?? z.default_temp_c)),
        s.id + " zone " + z.id,
        -K,
      ),
    ]),
  )
}
/** Assemble each signed load once and allocate shared terms by opaque area. */
function evaluate(
  m: Aircraft,
  layout: Prepared[],
  fractions: number[],
  raw: Scenario,
  o: Options,
  old?: OldModel,
): SolvedCase {
  const b = boundary(raw, old),
    s = b.scenario,
    sw = o.switches,
    temp = temperatures(m, s, old),
    t = Object.values(temp)
  const h = interiorH(
    s,
    m.thermal_defaults,
    old ? (s.cabin_temperature_c ?? s.cabin_c ?? 24) : sum(t) / t.length,
    o.methods.interior_h,
  )
  const solved = layout.map((p) => surface(p, b, temp[p.seg.zone_id], h, o, old)),
    area = sum(layout.map((p) => p.geo.area_opaque_m2))
  const outer =
    o.methods.skin_boundary === "handoff_table"
      ? b.outer
      : old
        ? sum(solved.map((w) => w.temperature)) / solved.length
        : sum(layout.map((p, i) => p.geo.area_opaque_m2 * solved[i].temperature)) / area
  const by_zone: Values = Object.fromEntries(m.zones.map((z) => [z.id, 0])),
    by_segment: Values = Object.create(null)
  const segment_breakdown: Record<string, SegmentBreakdown> = Object.create(null),
    walls: SolvedCase["walls"] = Object.create(null)
  const paths: Contribution[] = [],
    trace: TraceStep[] = [],
    inner: Values = Object.create(null),
    conservation: number[] = []
  for (const { seg } of layout)
    segment_breakdown[seg.id] = {
      wall_w: 0,
      glazing_w: 0,
      floor_w: 0,
      partition_w: 0,
      solar_w: 0,
      internal_w: 0,
      structural_w: 0,
      total_w: 0,
      ua_w_k: null,
    }
  const credit = (
    id: string,
    kind: string,
    zone_id: string,
    heat_w: number,
    formula: string,
    inputs: Values,
    sid?: string,
    frame?: string,
  ): void => {
    if (!Object.hasOwn(by_zone, zone_id)) throw new Error(id + " unknown zone " + zone_id)
    by_zone[zone_id] += scalar(heat_w, s.id + " " + id)
    const legacyKinds: Record<string, string> = {
      wall: "segment_wall",
      partition: "bulkhead",
      internal: "internal_load",
    }
    const row = { id, kind: old ? (legacyKinds[kind] ?? kind) : kind, zone_id, heat_w }
    paths.push(row)
    trace.push({ ...row, formula, inputs })
    let owners = layout.filter((p) => p.geo.zone_id === zone_id && (!sid || p.geo.id === sid))
    if (frame) {
      const local = owners.filter((p) => p.geo.start_frame_id === frame || p.geo.end_frame_id === frame)
      if (local.length) owners = local
    }
    const area = sum(owners.map((p) => p.geo.area_opaque_m2))
    for (const { geo } of owners) {
      const r = segment_breakdown[geo.id],
        k = kind + "_w"
      r[k] = (r[k] ?? 0) + heat_w * (area ? geo.area_opaque_m2 / area : 1 / owners.length)
    }
  }
  layout.forEach(({ seg }, i) => {
    const w = solved[i],
      id = seg.id
    walls[id] = [w.skin, w.rib]
    if (sw.wall) {
      inner[id] = temp[seg.zone_id] + w.flux / h
      credit(
        "segment:" + id,
        "wall",
        seg.zone_id,
        w.skin + w.rib,
        "Q = Q_skin + sum(U A_fin eta deltaT)",
        { skin_w: w.skin, rib_w: w.rib, skin_c: w.temperature, h_inside: h },
        id,
      )
    }
  })
  let idx = 0
  layout.forEach(({ seg }, i) => {
    for (const w of seg.windows) {
      const fraction = fractions[idx++],
        delta = solved[i].temperature - temp[seg.zone_id],
        flux = sw.solar_radiation ? s.solar_irradiance_w_m2! : 0
      const q = solveGlazing(
        w,
        delta,
        flux,
        fraction,
        o.methods.glazing_optics === "multilayer_reflection_3_41",
      )
      if (old) {
        const conduction = sw.glazing_conduction ? q.conduction_w : 0
        credit(
          "window:" + w.id,
          "window",
          seg.zone_id,
          conduction + q.solar_w,
          "Q = UA deltaT + I A_opt tau",
          { conduction_w: conduction, solar_w: q.solar_w },
          seg.id,
        )
        const split = segment_breakdown[seg.id]
        split.glazing_w += conduction
        split.solar_w += q.solar_w
        delete split.window_w
        continue
      }
      credit(
        "window:" + w.id,
        "glazing",
        seg.zone_id,
        sw.glazing_conduction ? q.conduction_w : 0,
        "Q = U A deltaT",
        { u: w.u_w_m2_k, area_m2: w.area_m2 * w.count, delta },
        seg.id,
      )
      credit(
        "solar:" + w.id,
        "solar",
        seg.zone_id,
        q.solar_w,
        "Q = I A_projected (tau + alpha f)",
        { flux, area_m2: opticalArea(w) * fraction, tau: w.transmittance },
        seg.id,
      )
    }
  })
  for (const { seg, geo } of layout) {
    if (!sw.floor || !geo.floor_active) continue
    const f = seg.floor,
      adj = f.adjacent!,
      other = adj.kind === "zone" ? adj.zone_id : undefined,
      id = f.id ?? "floor:" + seg.id
    const lower = other
      ? temp[other]
      : adj.temp_mode === "fixed"
        ? adj.fixed_temp_c!
        : adj.temp_mode === "wingbox"
          ? (s.wingbox_c ?? s.ambient_c!)
          : s.ambient_c!
    const r = old
      ? dynamicFloor(f, old.floors.find((v) => v.id === id)!, outer, temp[seg.zone_id], h)
      : solveFloor(f, outer, temp[seg.zone_id], lower, h)
    credit(
      "floor:" + id,
      "floor",
      seg.zone_id,
      r.heat_w,
      "Q = Q_panel + Q_beam",
      { panel_w: r.panel_w, beam_w: r.beam_w, adjacent_c: lower },
      seg.id,
    )
    if (other)
      credit("adjacent:" + id, "floor", other, -r.heat_w, "Q_adjacent = -Q_floor", { floor_w: r.heat_w })
  }
  const edges: { id: string; zone: string; heat: number; eta: number }[] = []
  if (sw.partitions)
    for (const part of m.partitions) {
      const l = part.left_zone_id || part.right_zone_id!,
        r = part.left_zone_id ? part.right_zone_id : null
      const right = r ? temp[r] : (part.specified_ambient_c ?? outer)
      const edge = o.methods.partition === "textbook_edge_fin_3_43"
      const partData =
        old && edge ? { ...part, ...old.bulkheads.find((b) => b.id === part.id)?.metadata } : part
      const q = partitionHeat(
        partData,
        temp[l],
        right,
        outer,
        h,
        o.methods.partition === "textbook_edge_fin_3_43",
      )
      if (r) conservation.push(-q.direct_heat_w, q.direct_heat_w)
      for (const zone of r ? [l, r] : [l]) {
        const heat = zone === l ? -q.direct_heat_w : q.direct_heat_w
        credit(
          "partition:" + part.id + ":" + zone,
          "partition",
          zone,
          heat,
          "Q = U A (T_other - T_zone)",
          { area_m2: part.area_m2, left_c: temp[l], right_c: right },
          undefined,
          part.frame_id,
        )
        if (q.area)
          edges.push({
            id: part.id + ":" + zone,
            zone,
            heat: zone === l ? q.edge_left_w : q.edge_right_w,
            eta: q.eta,
          })
      }
    }
  m.internal_loads.forEach((l, i) => {
    const compat = o.profile === "handoff_compat",
      zone = l.zone_id
    let unit = l.sensible_w_per_person ?? l.per_person_w ?? 0
    if (!compat && l.activity_level && l.sensible_w_per_person == null && !unit)
      unit = scalar(
        ({ resting: 116, light: 145, moderate: 175, heavy: 245 } as Values)[l.activity_level],
        "activity " + l.activity_level,
      )
    unit += (l.temperature_slope_w_k ?? 0) * (24 - temp[zone])
    const people = sw.personnel
      ? (l.people_count ?? 0) *
        (compat ? 1 : scalar(s.occupancy_fraction ?? 1, "occupancy", 0, 1)) *
        unit *
        (s.cold ? (l.cold_factor ?? 1) : 1)
      : 0
    const equipment = compat
      ? (sw.equipment ? (l.equipment_w ?? 0) : 0)
      : !sw.equipment || l.cooling_routing === "exhausted"
        ? 0
        : (l.rated_power_w ?? l.equipment_w ?? 0) *
          (1 - (l.efficiency ?? 0)) *
          (l.duty_cycle ?? 1) *
          (s.avionics_load_fraction ?? 1)
    credit(
      "internal:" + (old ? Object.keys(old.metadata.internal_loads_w ?? {})[i] : i),
      "internal",
      zone,
      people + equipment,
      "Q = N q_sensible + P_net",
      { people_w: people, equipment_w: equipment },
    )
  })
  const radiation = [
    ...(m.internal_radiations ?? []),
    ...m.segments.flatMap((seg) =>
      (seg.internal_radiations ?? []).map((row) => ({ zone_id: seg.zone_id, ...row })),
    ),
  ]
  const devices: ["internal_radiation" | "anti_icing" | "leakage", Device[]][] = [
    ["internal_radiation", radiation],
    ["anti_icing", m.deicing_systems ?? []],
    ["leakage", m.leakage_paths ?? []],
  ]
  for (const [kind, rows] of devices)
    if (sw[kind]) {
      const ids = new Set<string>()
      rows.forEach((row, i) => {
        const uid = row.id ?? kind + ":" + i,
          zone = row.zone_id || m.zones[0].id
        if (ids.has(uid)) throw new Error("Duplicate " + kind + " " + uid)
        ids.add(uid)
        if (kind === "internal_radiation") {
          const a = Number(
            row.t_source_c ??
              row.source_temp_c ??
              row.source_temperature_c ??
              inner[String(row.source_segment_id)] ??
              outer,
          )
          const b = Number(
            row.t_target_c ??
              row.target_temp_c ??
              row.target_temperature_c ??
              inner[String(row.target_segment_id)] ??
              temp[zone],
          )
          const area = Number(row.area_m2 ?? 0),
            epsilon = Number(row.emissivity_eff ?? 0.5),
            view = Number(row.view_factor ?? 1)
          credit(
            kind + ":" + uid,
            kind,
            zone,
            internalRadiation(a, b, area, epsilon, view),
            "Q = epsilon sigma A F (Ts^4 - Tt^4)",
            { a, b, area, epsilon, view },
          )
        } else
          credit(
            kind + ":" + uid,
            kind,
            zone,
            deviceHeat(kind, row, s, temp[zone], outer),
            kind === "leakage" ? "Q = sign m cp deltaT" : "Q = f (P + Q_jet)",
            { cabin_c: temp[zone], outer },
          )
      })
    }
  for (const e of edges)
    credit("bulkhead_edge:" + e.id, "bulkhead_edge", e.zone, e.heat, "Q = h A eta (Ts - Tc)", {
      eta: e.eta,
      outer,
      cabin_c: temp[e.zone],
    })
  layout.forEach(({ seg }, i) => {
    const r = segment_breakdown[seg.id],
      delta = solved[i].temperature - temp[seg.zone_id]
    by_segment[seg.id] = r.structural_w =
      sum([r.wall_w, r.glazing_w, r.floor_w, r.partition_w]) + (r.bulkhead_edge_w ?? 0)
    if (old) by_segment[seg.id] = r.wall_w
    r.total_w =
      r.structural_w +
      r.solar_w +
      r.internal_w +
      sum([r.internal_radiation_w ?? 0, r.anti_icing_w ?? 0, r.leakage_w ?? 0])
    r.ua_w_k = delta ? r.structural_w / delta : null
  })
  const total_w = scalar(
    old ? Object.values(by_zone).reduce((v, q) => v + q, 0) : sum(Object.values(by_zone)),
    s.id + " total",
  )
  const transient = sw.transient
    ? transientSeries(
        s,
        o.transient_config,
        o.methods.transient_solver,
        m.thermal_defaults,
        m.materials,
        outer,
        area ? sum(layout.map((p) => p.geo.area_opaque_m2 * temp[p.geo.zone_id])) / area : t[0],
        h,
        area,
        total_w,
        sum(solved.map((w) => w.skin + w.rib)),
        sw.wall,
      )
    : []
  return {
    id: s.id,
    total_w,
    outer_temp_c: outer,
    by_zone,
    by_segment,
    segment_breakdown,
    partition_conservation_w: sum(conservation),
    paths,
    walls,
    trace,
    transient,
  }
}
/** Build a reusable in-memory solver over an isolated snapshot of a project. */
export function compileProject(
  input: Input,
  options?: PhysicsOptions,
): { solveCase: (scenario: Scenario) => SolvedCase; solveBatch: (scenarios?: Scenario[]) => Batch } {
  const old =
    "schema_version" in input &&
    input.schema_version === 3 &&
    input.model?.model_version !== "vnext-1" &&
    !("physics_profile" in input && input.physics_profile === "handoff_20261220_v1")
      ? (structuredClone(input.model) as OldModel)
      : undefined
  const project = projectToVnext(input),
    o = normalizePhysicsOptions(options ?? project.workflow?.options),
    report = resolveVnextModel(project.model, o)
  if (!report.valid)
    throw new Error(
      report.diagnostics
        .filter((d) => d.severity === "error")
        .map((d) => d.path + " " + d.message)
        .join(" | "),
    )
  const m = report.model
  if (old) prepareWorkbench(old, m, report.resolved.segments)
  const layout = report.resolved.segments.map((geo, i) => prepare(m, geo, m.segments[i]))
  const fractions = old
    ? old.windows.map(() => 1)
    : !o.switches.solar_radiation
      ? m.segments.flatMap((s) => s.windows).map(() => 0)
      : solarProjection(
          m.segments.flatMap((s) => s.windows),
          m.solar_policy,
        )
  const single = (s: Scenario): SolvedCase => evaluate(m, layout, fractions, s, o, old)
  const batch = (rows: Scenario[] = project.scenario_sets.flatMap((set) => set.scenarios)): Batch => {
    const extremes: Extremes = {}
    const cases = rows.map((s) => {
      const r = single(s),
        key =
          (s.mode ?? (s.mach || s.speed_value ? "flight" : "ground")) === "ground" ? "ground_hot" : "air_hot"
      if (!extremes[key] || r.total_w > extremes[key]!.total_w) extremes[key] = r
      if (
        (s.cold || s.recovery_factor_mode === "cold") &&
        (!extremes.cold_extreme || r.total_w < extremes.cold_extreme.total_w)
      )
        extremes.cold_extreme = r
      return r
    })
    return { cases, extremes }
  }
  return { solveCase: single, solveBatch: batch }
}
/** Solve a single operating point, including signed ledgers and numerical trace. */
export function solveCase(input: Input, scenario: Scenario, options?: PhysicsOptions): SolvedCase {
  return compileProject(input, options).solveCase(scenario)
}
/** Solve an ordered set of cases, using every scenario set when omitted. */
export function solveBatch(input: Input, scenarios?: Scenario[], options?: PhysicsOptions): Batch {
  return compileProject(input, options).solveBatch(scenarios)
}
