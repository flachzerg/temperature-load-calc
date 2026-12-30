import type { WorkbenchCase, WorkbenchRunPayload } from "./workbenchBridge.ts"
import type { Aircraft } from "./types.ts"

/** A solved aircraft snapshot paired with its user-visible identity. */
export interface SchemeComparisonInput {
  id: string
  name: string
  project: Record<string, unknown>
  run: WorkbenchRunPayload
}

/** One editable field or derived geometry difference, in display units. */
interface ParameterDiff {
  path: string
  label: string
  before: string
  after: string
  unit?: string
}

/** Signed target minus base, normalized by baseline magnitude to retain the direction of heat flow. */
function delta(base_w: number, target_w: number) {
  const delta_w = target_w - base_w
  return { base_w, target_w, delta_w, delta_pct: base_w === 0 ? null : delta_w / Math.abs(base_w) * 100 }
}

/** Select each scheme's own governing case. Absent demand has zero watts and no case id. */
function extreme(a: WorkbenchCase[], b: WorkbenchCase[], sign: 1 | -1) {
  const winner = (rows: WorkbenchCase[]): WorkbenchCase | undefined => rows.reduce<WorkbenchCase | undefined>(
    (best, row) => sign * row.total_w > sign * (best?.total_w ?? 0) ? row : best, undefined)
  const left = winner(a), right = winner(b)
  return { ...delta(left?.total_w ?? 0, right?.total_w ?? 0),
    base_case_id: left?.scenario_id ?? null, target_case_id: right?.scenario_id ?? null }
}

/** Align by stable identity, retaining additions and removals in deterministic order. */
function align<T extends {total_w: number}>(a: T[], b: T[], key: (item: T) => string) {
  const left = new Map(a.map((s) => [key(s), s])), right = new Map(b.map((s) => [key(s), s]))
  return [...new Set([...left.keys(), ...right.keys()])].map((id) => {
    const before = left.get(id), after = right.get(id)
    return { id, item: (after ?? before)!, ...delta(before?.total_w ?? 0, after?.total_w ?? 0) }
  })
}

const labels: Record<string, string> = {
  thermal_defaults: "全机默认", insulation_thickness_m: "绝热层厚度", skin_thickness_m: "蒙皮厚度",
  liner_thickness_m: "内饰板厚度", insulation_conductivity_w_m_k: "绝热层导热系数",
  frame_stations: "隔框", stringer_stations: "桁条站位", segments: "舱段", zones: "温区",
  partitions: "隔板", internal_loads: "内部热源", materials: "材料", floor: "地板",
  wall: "壁板", net_skin: "净蒙皮", rib: "框桁", insulation: "绝热层", thickness_m: "厚度",
  clearance_m: "净空", root_width_m: "根宽", height_m: "高度", perimeter_m: "周长",
  spacing_to_next_m: "框距", area_m2: "面积", count: "数量", windows: "透明面",
  stringers: "桁条", equipment_w: "设备功率", people_count: "人数", enabled: "启用",
  floor_enabled: "气密地板", conductivity_w_m_k: "导热系数", default_temp_c: "默认温度",
  skin_area: "蒙皮面积", value_m2: "指定面积", per_person_w: "人均散热", transmittance: "透射率",
}

/** Convert one numeric input to engineering display units without rounding the computed deltas. */
function display(value: unknown, scale: number): string {
  if (value == null) return "—"
  if (typeof value === "number") return String(Number((value * scale).toPrecision(12)))
  if (typeof value === "boolean") return value ? "是" : "否"
  return String(value)
}

/** Compare nested engineering inputs by entity id where available, ignoring document bookkeeping. */
function parameters(a: Aircraft, b: Aircraft): ParameterDiff[] {
  const diffs: ParameterDiff[] = []
  const entries = (value: unknown): Map<string, unknown> => {
    if (Array.isArray(value)) return new Map(value.map((v, i) => [String(v?.id ?? i), v]))
    return new Map(value && typeof value === "object" ? Object.entries(value) : [])
  }
  const visit = (left: unknown, right: unknown, path: string, title: string, key: string): void => {
    if (left === right) return
    if ((left && typeof left === "object") || (right && typeof right === "object")) {
      const before = entries(left), after = entries(right)
      for (const k of new Set([...before.keys(), ...after.keys()])) {
        if (path === "model" && ["id", "name", "revision"].includes(k)) continue
        const name = Array.isArray(left) || Array.isArray(right) ? k : labels[k] ?? k
        visit(before.get(k), after.get(k), path + "." + k, (title + " " + name).trim(), k)
      }
      return
    }
    const unit = /(?:thickness|clearance|width|height)_m$/.test(key) ? "mm" :
      key.endsWith("_m2") ? "m²" : key.endsWith("_w_m_k") ? "W/(m·K)" :
      key.endsWith("_m") ? "m" : key.endsWith("_w") ? "W" : key.endsWith("_c") ? "°C" : undefined
    const scale = unit === "mm" ? 1000 : 1
    diffs.push({ path, label: title, before: display(left, scale), after: display(right, scale), ...(unit ? { unit } : {}) })
  }
  visit(a, b, "model", "", "")
  return diffs
}

/** Summarize nominal insulation and frames alongside the resolved net skin area. */
function structural(a: SchemeComparisonInput, b: SchemeComparisonInput) {
  const left = a.project.model as Aircraft, right = b.project.model as Aircraft
  const param_diffs = parameters(left, right)
  const mm = (m: Aircraft): number => m.thermal_defaults?.insulation_thickness_m * 1000
  const thickness = mm(right) - mm(left)
  const insulation_delta_mm = Number.isFinite(thickness) ? Number(thickness.toPrecision(12)) : null
  const frame_count_delta = (right.frame_stations?.length ?? 0) - (left.frame_stations?.length ?? 0)
  const areaA = a.run.active_case_detail.net_area_m2, areaB = b.run.active_case_detail.net_area_m2
  const net_skin_area_delta_m2 = Number.isFinite(areaA) && Number.isFinite(areaB) ? areaB - areaA : null
  const summary_chips: string[] = []
  for (const [label, value, unit] of [
    ["绝热层", insulation_delta_mm, " mm"], ["隔框", frame_count_delta, " 个"], ["净蒙皮", net_skin_area_delta_m2, " m²"],
  ] as const) {
    if (value) summary_chips.push(label + " " + (value > 0 ? "+" : "") + Number(value.toPrecision(6)) + unit)
  }
  if (net_skin_area_delta_m2) param_diffs.push({ path: "resolved.totals.area_net_m2", label: "净蒙皮面积",
    before: display(areaA, 1), after: display(areaB, 1), unit: "m²" })
  if (!summary_chips.length && param_diffs.length) summary_chips.push(param_diffs.length + " 项参数变更")
  return { insulation_delta_mm, frame_count_delta, net_skin_area_delta_m2, summary_chips, param_diffs }
}

/** Compare independent envelope extremes and signed component deltas at a shared operating point. */
export function compareSchemes(a: SchemeComparisonInput, b: SchemeComparisonInput, options: { caseId?: string } = {}) {
  const left = new Map(a.run.cases.map((r) => [r.scenario_id, r]))
  const right = new Map(b.run.cases.map((r) => [r.scenario_id, r]))
  const id = options.caseId ?? [a.run.active_case_id, b.run.active_case_id, ...left.keys()].find(
    (key) => left.has(key) && right.has(key))
  if (!id || !left.has(id) || !right.has(id)) throw new RangeError("No shared scenario_id: " + (id ?? "none"))
  const x = left.get(id)!, y = right.get(id)!
  const paths = align(x.sankey.sources, y.sankey.sources, (s) => s.id)
  const zoneRows = (row: WorkbenchCase) => row.sankey.zones.map(({ id, label }) =>
    ({ id, label, total_w: row.zone_loads[id] }))
  const zones = align(zoneRows(x), zoneRows(y), (z) => z.id)
  const segments = align(x.segment_loads, y.segment_loads, (s) => s.segment_id)
  return {
    base: { id: a.id, name: a.name }, target: { id: b.id, name: b.name },
    cooling_extreme: extreme(a.run.cases, b.run.cases, 1),
    heating_extreme: extreme(a.run.cases, b.run.cases, -1),
    active_case: { case_id: id, label: x.label, ...delta(x.total_w, y.total_w) },
    path_deltas: paths.map(({item, ...values}) => ({ ...values, label: item.label, node_id: item.node_id })),
    zone_deltas: zones.map(({item, ...values}) => ({ ...values, label: item.label })),
    segment_deltas: segments.map(({item, ...values}) => ({ ...values, name: item.name, zone_id: item.zone_id })),
    structural_diffs: structural(a, b),
  }
}

/** Transferable comparison of governing extremes, matched paths and structural inputs. */
export type SchemeComparisonResult = ReturnType<typeof compareSchemes>
