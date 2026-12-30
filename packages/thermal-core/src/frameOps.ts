import type { Aircraft, Diagnostic, Frame, Segment } from "./types.ts"
import { coverageFraction, resolveVnextModel } from "./vnextResolver.ts"
import { positive, sum } from "./constants.ts"

/** Label policy is independent of stable station references. */
export type LabelPolicy = "shift_following_numeric" | "keep_labels" | "suffix_legacy"
/** Edit summary with validation of the updated aircraft. */
export interface FrameEdit {
  model: Aircraft
  summary: {
    operation: "insert" | "delete"
    inserted_frame_ids: string[]
    deleted_frame_ids: string[]
    renumbered: { frame_id: string; old_label: string; new_label: string }[]
    affected_segment_ids: string[]
    old_length_m: number
    new_length_m: number
    delta_length_m: number
    warnings: string[]
    valid: boolean
    diagnostics: Diagnostic[]
  }
}
/** Explicit pitch takes precedence over an interpolated historical station. */
function pitch(f: Frame): number {
  return f.spacing_to_next_m ?? (f.spacing_source === "segment_length" ? (f.interpolated_spacing_m ?? 0) : 0)
}
/** Keep the optional historical pitch in sync with the geometric spacing. */
function setPitch(f: Frame, d: number | null): void {
  f.spacing_to_next_m = d
  if (f.spacing_source === "segment_length") f.interpolated_spacing_m = d ?? undefined
}
/** Preserve an alphabetic suffix when shifting an existing label. */
function shift(f: Frame, n: number, rows: FrameEdit["summary"]["renumbered"]): void {
  const match = /^(\d+)([A-Za-z]*)$/.exec(f.label.trim())
  if (!n || !match || Number(match[1]) + n < 0) return
  const label = String(Number(match[1]) + n) + match[2]
  rows.push({ frame_id: f.id, old_label: f.label, new_label: label })
  f.label = label
}
/** Change measured stringer quantities only when they were explicitly supplied. */
function updateRuns(s: Segment, count: number, length: number): void {
  for (const t of s.stringers) {
    if (t.crossings != null) t.crossings = Math.max(0, t.crossings + t.count * count)
    if (t.total_length_m != null) t.total_length_m = Math.max(0, t.total_length_m + t.count * length)
  }
}
/** Restore consecutive order, increment the revision and recompute the full geometry. */
function finish(
  old: Aircraft,
  m: Aircraft,
  inserted: string[],
  deleted: string[],
  changed: string[],
  renumbered: FrameEdit["summary"]["renumbered"],
  warnings: string[],
): FrameEdit {
  const start = m.frame_stations[0].order
  m.frame_stations.forEach((f, i) => {
    f.order = start + i
  })
  m.revision = (m.revision ?? 1) + 1
  const before = resolveVnextModel(old).resolved.length_m,
    report = resolveVnextModel(m),
    after = report.resolved.length_m
  return {
    model: m,
    summary: {
      operation: inserted.length ? "insert" : "delete",
      inserted_frame_ids: inserted,
      deleted_frame_ids: deleted,
      renumbered,
      affected_segment_ids: changed,
      old_length_m: before,
      new_length_m: after,
      delta_length_m: after - before,
      warnings,
      valid: report.valid,
      diagnostics: report.diagnostics,
    },
  }
}
/** Insert bays after a stable frame id, extending the aircraft or subdividing the current bay. */
export function insertFramesAndRenumber(
  model: Aircraft,
  after: string,
  count: number,
  opts: {
    spacing_m?: number
    mode?: "shift_renumber" | "local_subdivide"
    section_mode?: "interpolate" | "copy_prev"
    renumber_policy?: LabelPolicy
    scale_area?: "geometry_only" | "proportional"
  } = {},
): FrameEdit {
  if (!Number.isInteger(count) || count < 1) throw new RangeError("Invalid insert count " + count)
  const m = structuredClone(model),
    frames = m.frame_stations.sort((a, b) => a.order - b.order)
  const index = (id: string): number => frames.findIndex((f) => f.id === id)
  const i = index(after),
    prev = frames[i],
    next = frames[i + 1],
    sub = opts.mode === "local_subdivide",
    policy = opts.renumber_policy ?? "shift_following_numeric"
  if (!prev || (sub && !next)) throw new Error("Invalid insertion station " + after)
  const step = positive(sub ? pitch(prev) / (count + 1) : (opts.spacing_m ?? pitch(prev)), "spacing_m"),
    delta = sub ? 0 : step * count
  const tail = prev.spacing_to_next_m === 0 ? 0 : null
  if (sub || !next) setPitch(prev, step)
  const ids = new Set(frames.map((f) => f.id)),
    base = /^(\d+)[A-Za-z]*$/.exec(prev.label.trim())
  const added: Frame[] = [],
    renumbered: FrameEdit["summary"]["renumbered"] = [],
    changed: string[] = [],
    warnings: string[] = []
  let serial = 0
  for (let j = 1; j <= count; j++) {
    let id: string
    do {
      id = "frame-" + after + "-" + ++serial
    } while (ids.has(id))
    ids.add(id)
    const label =
      base && policy === "shift_following_numeric"
        ? String(Number(base[1]) + j)
        : policy === "suffix_legacy" && j <= 26
          ? prev.label + String.fromCharCode(96 + j)
          : prev.label + "-" + j
    const f = { ...prev, id, label }
    if (next && opts.section_mode !== "copy_prev")
      for (const key of [
        "height_m",
        "thickness_m",
        "root_width_m",
        "perimeter_m",
        "perimeter_factor",
        "section_width_m",
        "section_height_m",
        "z_center_m",
      ] as const) {
        const a = prev[key],
          b = next[key]
        if (a != null && b != null) f[key] = a + (j / (count + 1)) * (b - a)
      }
    setPitch(f, !next && j === count ? tail : step)
    if (frames.some((f) => f.station_role)) f.station_role = "interpolated"
    added.push(f)
  }
  if (policy === "shift_following_numeric") for (const f of frames.slice(i + 1)) shift(f, count, renumbered)
  for (const s of m.segments)
    if (index(s.bounds.start_frame_id) <= i && i < index(s.bounds.end_frame_id)) {
      changed.push(s.id)
      updateRuns(s, count, delta)
      if (delta && s.skin_area.basis !== "geometry") {
        if (opts.scale_area === "proportional") {
          const perimeters = added.flatMap((f) => (f.perimeter_m == null ? [] : [f.perimeter_m]))
          const avg = perimeters.length ? sum(perimeters) / perimeters.length : (prev.perimeter_m ?? 0)
          s.skin_area.value_m2! += avg * delta * coverageFraction(s.bounds)
        } else warnings.push("Explicit area unchanged for " + s.id)
      }
    }
  frames.splice(i + 1, 0, ...added)
  return finish(
    model,
    m,
    added.map((f) => f.id),
    [],
    changed,
    renumbered,
    warnings,
  )
}
/** Remove unreferenced stations, optionally merging pitches into preceding bays. */
export function deleteFramesAndRenumber(
  model: Aircraft,
  ids: string[],
  opts: { merge_spacing?: boolean; renumber_policy?: LabelPolicy } = {},
): FrameEdit {
  const m = structuredClone(model),
    frames = m.frame_stations.sort((a, b) => a.order - b.order),
    removed = new Set(ids),
    merge = opts.merge_spacing !== false
  if (!ids.length || frames.length - removed.size < 2)
    throw new RangeError("Select frames while retaining at least two stations")
  const index = (id: string): number => frames.findIndex((f) => f.id === id)
  const positions = [...removed]
    .map((id) => {
      const i = index(id)
      if (i < 0) throw new Error("Unknown frame " + id)
      return i
    })
    .sort((a, b) => b - a)
  const check = (value: unknown, path: string): void => {
    if (!value || typeof value !== "object") return
    for (const [k, v] of Object.entries(value)) {
      if (path === "model" && k === "frame_groups") continue
      if (k.endsWith("frame_id") && removed.has(v))
        throw new Error("Referenced frame " + path + "." + k + " -> " + v)
      check(v, path + "." + k)
    }
  }
  check(m, "model")
  const changed: string[] = [],
    renumbered: FrameEdit["summary"]["renumbered"] = []
  for (const s of m.segments) {
    const inside = positions.filter(
      (i) => index(s.bounds.start_frame_id) < i && i < index(s.bounds.end_frame_id),
    )
    if (inside.length) {
      changed.push(s.id)
      updateRuns(s, -inside.length, merge ? 0 : -sum(inside.map((i) => pitch(frames[i]))))
    }
  }
  if (!opts.renumber_policy || opts.renumber_policy === "shift_following_numeric")
    frames.forEach((f, i) => {
      if (!removed.has(f.id)) shift(f, -positions.filter((p) => p < i).length, renumbered)
    })
  type FrameGroup = { id?: string; start_frame_id: string; end_frame_id: string; [key: string]: unknown }
  const modelWithGroups = m as Aircraft & { frame_groups?: FrameGroup[] }
  if (Array.isArray(modelWithGroups.frame_groups) && modelWithGroups.frame_groups.length) {
    const nextGroups: FrameGroup[] = []
    for (const grp of modelWithGroups.frame_groups) {
      if (!grp || typeof grp !== "object") continue
      const sIdx = index(grp.start_frame_id),
        eIdx = index(grp.end_frame_id)
      if (sIdx < 0 || eIdx < 0) continue
      const lo = Math.min(sIdx, eIdx),
        hi = Math.max(sIdx, eIdx)
      const surviving: string[] = []
      for (let k = lo; k <= hi; k++) {
        if (!removed.has(frames[k].id)) surviving.push(frames[k].id)
      }
      if (surviving.length)
        nextGroups.push({
          ...grp,
          start_frame_id: surviving[0],
          end_frame_id: surviving[surviving.length - 1],
        })
    }
    modelWithGroups.frame_groups = nextGroups
  }
  for (const i of positions) {
    const [deleted] = frames.splice(i, 1)
    if (!merge) continue
    if (!i) m.reference_datum_m += pitch(deleted)
    else
      setPitch(
        frames[i - 1],
        i < frames.length
          ? pitch(frames[i - 1]) + pitch(deleted)
          : deleted.spacing_to_next_m === 0
            ? 0
            : null,
      )
  }
  return finish(model, m, [], [...removed], changed, renumbered, [])
}
