import { sum } from "./constants.ts"
import { solveStack } from "./layers.ts"
import { finEfficiency } from "./ribFin.ts"
import { ventilatedFlux } from "./gapSolver.ts"
import type { Aircraft, Methods, Scenario, Switches } from "./types.ts"
import type { OldModel } from "./legacy.ts"
import type { Geometry } from "./vnextResolver.ts"

/** Restore the unconverted v3 projected-root convention, including shared frame ownership. */
export function prepareWorkbench(a: OldModel, m: Aircraft, rows: Geometry[]): void {
  const meta = a.metadata ?? {},
    frames = a.frames.slice().sort((x, y) => x.order - y.order),
    claimed = new Set<string>()
  let x = frames[0].x_m ?? 0
  const stations = new Map(
    frames.map((f) => {
      const start = x
      x += f.spacing_to_next_m ?? 0
      return [f.id, start]
    }),
  )
  Object.assign(m.thermal_defaults, meta, {
    insulation_conductivity_w_m_k:
      meta.insulation_conductivity_w_m_k ??
      a.materials.find((v) => v.id === "insulation")?.conductivity_w_m_k ??
      0.038,
  })
  m.materials = a.materials
  m.internal_radiations = a.internal_radiations
  m.deicing_systems = a.deicing_systems
  m.leakage_paths = a.leakage_paths
  for (const [i, g] of rows.entries()) {
    const s = a.segments[i],
      seg = m.segments[i],
      len = g.end_x_m - g.start_x_m
    const start = frames.findIndex((f) => f.id === s.start_frame_id),
      end = frames.findIndex((f) => f.id === s.end_frame_id)
    const l = frames[start],
      r = frames[end]
    if (s.area_mode !== "opaque_given") {
      const p = (l.perimeter_m ?? 0) + (r.perimeter_m ?? 0)
      g.area_opaque_m2 = Math.max(
        0,
        len * (s.width_m ?? s.height_m ?? (p ? p / 2 : l.height_m + r.height_m || 1)) - g.area_glass_m2,
      )
    }
    const area = g.area_opaque_m2
    let root = 0,
      strings = 0
    for (let j = start; j <= end; j++) {
      const f = frames[j]
      if (
        (j === start && !(s.boundary_left_closed ?? i === 0)) ||
        (j === end && s.boundary_right_closed === false) ||
        claimed.has(f.id)
      )
        continue
      claimed.add(f.id)
      root += f.thickness_m * (f.perimeter_m || area / len)
    }
    const parallel = a.segments.filter(
      (t) => t.start_frame_id === s.start_frame_id && t.end_frame_id === s.end_frame_id,
    ).length
    for (const run of a.stringer_runs ?? []) {
      const left = stations.get(run.start_frame_id)!,
        right = stations.get(run.end_frame_id)!
      const overlap = Math.min(g.end_x_m, right) - Math.max(g.start_x_m, left)
      if (!(overlap > 0)) continue
      if (run.area_m2 != null && ["measured", "override"].includes(run.source))
        strings += run.area_m2 * (overlap / (right - left))
      else {
        const width = run.per_string_overrides?.length
          ? sum(run.per_string_overrides)
          : run.count * (a.stringer_profiles.find((t) => t.id === run.profile_id)?.thickness_m ?? 0)
        strings += overlap * width * (1 / parallel)
      }
    }
    const bands = a.bands?.filter((t) => t.segment_id === s.id)
    let net = 0
    if (bands?.length) {
      root = strings = 0
      for (const b of bands) {
        const value = Math.max(0, b.area_m2 ?? area * b.fraction)
        if (["frame", "stringer", "rib", "fin"].includes(b.kind)) root += value
        else net += value
      }
    }
    g.area_root_m2 = Math.min(area, root + strings)
    g.area_net_m2 = Math.min(area - g.area_root_m2, net || area)
    Object.assign(seg.wall, s.metadata)
    seg.internal_radiations = s.metadata?.internal_radiations
    for (const w of seg.windows) {
      const data = a.windows.find((v) => v.id === w.id)?.metadata
      w.optical_layers = data?.optical_layers ?? data?.layers
      w.inner_secondary_heat_fraction = data?.inner_secondary_heat_fraction
    }
  }
}
/** Workbench layer-stack heat per projected area, including optional forced ventilation. */
export function workbenchWall(
  a: OldModel,
  g: Geometry,
  t: number,
  c: number,
  h: number,
  methods: Methods,
  sw: Switches,
  s: Scenario,
): { skin: number; rib: number; flux: number; temperature: number } {
  const seg = a.segments.find((v) => v.id === g.id)!,
    stack = a.layer_stacks.find((l) => l.id === seg.layer_stack_id)
  const ribStack = a.layer_stacks.find((l) => l.id === a.metadata?.rib_stacks?.[g.id])
  const start = a.frames.find((f) => f.id === seg.start_frame_id)!.height_m
  const solve = (l: OldModel["layer_stacks"][number]): number => {
    const height = a.frames.find((f) => f.id === l.metadata?.reference_frame_id)?.height_m ?? start
    const r = solveStack(l.enabled === false ? [] : l.layers, t, c, {
      clearance: l.net_clearance_m || undefined,
      finHeight: height,
      surfaceH: h,
      ch3: methods.air_gap !== "handoff_legacy",
    })
    if (!r.converged) throw new Error(g.id + " stack " + l.id + " did not converge")
    return r.heat_flux_w_m2
  }
  let flux = stack ? solve(stack) : 0.8 * (t - c),
    skin = stack ? g.area_net_m2 * flux : g.area_net_m2 * 0.8 * (t - c)
  const rib = !g.area_root_m2
    ? 0
    : ribStack
      ? g.area_root_m2 * solve(ribStack)
      : g.area_root_m2 * (h * finEfficiency(h, 0.0015, start || 0.05, 120.8).efficiency) * (t - c)
  const vent = seg.metadata?.ventilation
  if (vent && sw.ventilated_gap) {
    const flow = s.vent_gap_flow_kg_s ?? Number(vent.mass_flow_kg_s ?? 0)
    const d = Number(
      vent.thickness_m ??
        stack?.layers.find((l) => l.kind === "air_gap" && l.thickness_m)?.thickness_m ??
        vent.rib_fin_height_m,
    )
    if (flow > 1e-9 || !stack) {
      flux = ventilatedFlux(d, t, c, flow, {
        ...vent,
        ...(s.vent_gap_inlet_temp_c != null ? { inlet_temperature_c: s.vent_gap_inlet_temp_c } : {}),
      })
      skin = g.area_net_m2 * flux
    }
  }
  return { skin, rib, flux: g.area_net_m2 ? skin / g.area_net_m2 : 0, temperature: t }
}
