import { positive, scalar } from "./constants.ts"
import { solveGaps } from "./gapSolver.ts"
import type { PathLayer, GapResult } from "./gapSolver.ts"
import type { Section, Gap } from "./types.ts"
import { resistance } from "./materials.ts"
import { finEfficiency } from "./ribFin.ts"

/** Legacy arbitrary-order stack layer. */
export interface Layer {
  id: string
  kind: "solid" | "air_gap" | "equivalent_resistance" | "fin"
  enabled?: boolean
  thickness_mode?: "fixed" | "residual" | "compressible" | "derived"
  thickness_m?: number
  resistance_m2_k_w?: number
  conductivity_w_m_k?: number
  metadata?: { surface_h_w_m2_k?: number }
}
/** Geometry after the rigid, compressible and residual passes. */
export interface Closure {
  clearance_m: number
  rigid_clearance_m: number
  fin_height_m: number
  effective_insulation_m: number
  compression_m: number
  auto_gap_m: number
  outer_gap_m: number
  inner_gap_m: number
  conflict: boolean
  unclosed: boolean
}
/** Resolve a native wall where only fins, insulation and physical cavities consume clearance. */
export function closeSection(s: Section, height: number = 0, depth: number = s.clearance_m): Closure {
  const fixed = (g?: Gap): number =>
    g?.enabled && g.thickness_mode === "fixed" ? positive(g.thickness_m, "fixed gap") : 0
  const auto = (g?: Gap): boolean => !!g?.enabled && g.thickness_mode === "residual"
  const outer = fixed(s.outer_gap),
    inner = fixed(s.inner_gap),
    a = auto(s.outer_gap),
    b = auto(s.inner_gap)
  if (a && b) throw new RangeError("Multiple residual gaps")
  const available = depth - height - (outer + inner),
    nominal = s.insulation.thickness_m
  const effective = Math.min(nominal, Math.max(0, available)),
    rest = available - effective
  const gap = rest > 1e-12 ? rest : 0
  return {
    clearance_m: depth,
    rigid_clearance_m: available,
    fin_height_m: height,
    effective_insulation_m: effective,
    compression_m: nominal - effective,
    auto_gap_m: a || b ? gap : 0,
    outer_gap_m: a ? gap : outer,
    inner_gap_m: b ? gap : inner,
    conflict: available < 0,
    unclosed: !a && !b && gap > 0,
  }
}
/** Compile a closed section in exterior-to-interior order, excluding the film. */
export function sectionPath(s: Section, c: Closure): PathLayer[] {
  if (c.conflict) throw new RangeError("Rigid interference " + c.rigid_clearance_m + " m")
  const path: PathLayer[] = []
  for (const id of ["skin", "outer_gap", "insulation", "inner_gap", "liner"] as const) {
    if (id === "outer_gap" || id === "inner_gap") {
      const g = s[id],
        d = id === "inner_gap" ? c.inner_gap_m : c.outer_gap_m
      if (!g?.enabled) continue
      if (g.thickness_mode === "equivalent_r") path.push({ id, r: positive(g.equivalent_r_m2_k_w, id) })
      else if (d > 0)
        path.push({ id, r: 0, d, epsilon: 1 / (1 / g.emissivity_hot + 1 / g.emissivity_cold - 1), cavity: g })
    } else if (s[id].enabled !== false)
      path.push({
        id,
        r: resistance(id === "insulation" ? { ...s[id], thickness_m: c.effective_insulation_m } : s[id]),
      })
  }
  return path
}
/** Reserve all rigid layers before allocating compressible solids, then residual air. */
export function resolveStack(layers: Layer[], clearance: number, finHeight: number = 0): Layer[] {
  const rows = layers
    .filter((l) => l.enabled !== false)
    .map((l) => ({ ...l, thickness_m: scalar(l.thickness_m ?? 0, l.id, 0) }))
  let remaining = scalar(clearance, "clearance", 0),
    auto: (typeof rows)[number] | undefined
  for (const l of rows) {
    if (l.kind === "air_gap" && (l.thickness_mode === "residual" || l.thickness_mode === "derived")) {
      if (auto) throw new RangeError("Multiple automatic gaps " + auto.id + " and " + l.id)
      auto = l
    } else if (l.kind !== "equivalent_resistance" && l.thickness_mode !== "compressible") {
      remaining -= l.kind === "fin" && l.thickness_mode === "derived" ? finHeight : l.thickness_m
    }
  }
  if (remaining < -1e-12) throw new RangeError("Rigid layers exceed clearance by " + -remaining + " m")
  for (const l of rows)
    if (l.thickness_mode === "compressible") {
      l.thickness_m = Math.min(l.thickness_m, Math.max(0, remaining))
      remaining -= l.thickness_m
    }
  if (auto) auto.thickness_m = remaining > 1e-12 ? remaining : 0
  return rows
}
/** Evaluate a generic multilayer wall including optional exterior and interior films. */
export function solveStack(
  layers: Layer[],
  outer: number,
  cabin: number,
  opts: {
    clearance?: number
    finHeight?: number
    insideH?: number
    outsideH?: number
    surfaceH?: number
    epsilon?: number
    ch3?: boolean
  } = {},
): GapResult & { u_w_m2_k: number } {
  const rows =
    opts.clearance == null
      ? layers.filter((l) => l.enabled !== false)
      : resolveStack(layers, opts.clearance, opts.finHeight)
  const path = rows.map((l): PathLayer => {
    const id = l.id,
      d = l.thickness_m ?? 0
    if (l.kind === "air_gap") return { id, d: scalar(d, id, 0), r: 0, epsilon: opts.epsilon }
    if (l.kind === "equivalent_resistance") return { id, r: scalar(l.resistance_m2_k_w, id, 0) }
    if (l.kind === "fin") {
      const h = l.metadata?.surface_h_w_m2_k ?? opts.surfaceH ?? opts.insideH ?? 12.354,
        height = l.thickness_mode === "derived" ? (opts.finHeight ?? 0) : d
      return {
        id,
        r: height
          ? 1 / (h * finEfficiency(h, Math.max(d, 1e-6), height, l.conductivity_w_m_k!).efficiency)
          : 0,
      }
    }
    return { id, r: d ? resistance(l) : 0 }
  })
  if (opts.outsideH != null) path.unshift({ id: "outside", r: 1 / positive(opts.outsideH, "outside film") })
  if (opts.insideH != null) path.push({ id: "inside", r: 1 / positive(opts.insideH, "inside film") })
  const solution = solveGaps(path, outer, cabin, { ch3: opts.ch3 })
  return { ...solution, u_w_m2_k: path.length ? 1 / solution.total_resistance_m2_k_w : 0 }
}
