import { resolveOperatingPoint } from "./atmosphere.ts"
import { sum } from "./constants.ts"
import { solveBatch } from "./parametricSolver.ts"
import { normalizePhysicsOptions } from "./physicsOptions.ts"
import { resolveVnextModel } from "./vnextResolver.ts"
import type { Aircraft, Project, Scenario, SolvedCase, Switches, Values } from "./types.ts"
import type { Resolution } from "./vnextResolver.ts"

/** Selection and workbench edit signature for an envelope calculation. */
export interface WorkbenchRunOptions {
  scenarioSetId?: string
  activeCaseId?: string
  signature?: string
}
/** Address one formula in an operating point by instance id or public type. */
export interface WorkbenchTraceOptions {
  scenarioSetId?: string
  scenarioId: string
  nodeId: string
}
const stages = {
  geometry: ["几何统计", "net_area_m2", "净蒙皮面积", "m²"],
  boundary: ["工况边界", "outer_temp_c", "边界外温", "°C"],
  wall: ["各舱段传热", "wall_w", "外壁与框桁传热", "W"],
  floor_bulkhead: ["地板与外端隔板", "floor_bulkhead_w", "地板与隔板合计", "W"],
  glazing_solar: ["各透明面换热", "glazing_solar_w", "透明面与太阳合计", "W"],
  internal: ["舱内人员与设备", "internal_w", "内部热源", "W"],
  balance: ["分项热载荷", "total_w", "总热载荷", "W"],
} as const
type Stage = keyof typeof stages
type Nodes = Record<Stage, string>
const keys = Object.keys(stages) as Stage[]
const surfaces: Stage[] = ["wall", "floor_bulkhead", "glazing_solar"]
const branches: Stage[] = [...surfaces, "internal"]
type Data = Record<string, unknown>

/** Guard JSON records before reading an untrusted workflow. */
function record(value: unknown): value is Data {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

/** Detect nonempty plugin or strategy declarations, including malformed ones. */
function configured(value: unknown): boolean {
  return value != null && (typeof value !== "object" || Object.keys(value).length > 0)
}

/** Reject extensions at the project, graph and node boundaries before dropping graph metadata. */
function hasPlugins(value: Data): boolean {
  return ["plugins", "plugin", "plugin_id", "workflow_plugins", "plugin_strategies"].some(
    (key) => configured(value[key]))
}

/** Accept only the native dual-root DAG, allowing renamed instances and port-qualified edges. */
function nativeNodes(project: unknown): Nodes | null {
  if (!record(project) || project.domain_id !== "thermal_cabin" || !record(project.model) ||
      project.model.model_version !== "vnext-1" || (project.schema_version ?? 3) !== 3 ||
      (project.physics_profile ?? "parametric_cabin_v1") !== "parametric_cabin_v1" ||
      hasPlugins(project)) return null
  if (Array.isArray(project.scenario_sets) && project.scenario_sets.some(
    (set) => !record(set) || (set.domain_id ?? "thermal_cabin") !== "thermal_cabin",
  )) return null
  const g = project.workflow ?? {}
  if (!record(g) || (g.id ?? "parametric-cabin") !== "parametric-cabin" || (g.version ?? 1) !== 1 ||
      (g.enabled ?? true) !== true || g.disabled || hasPlugins(g) || configured(g.strategies) ||
      configured(g.disabled_nodes) || configured(g.disabled_edges)) return null
  if (g.options != null && (!record(g.options) || hasPlugins(g.options))) return null
  if (g.nodes === undefined && g.edges === undefined)
    return Object.fromEntries(keys.map((k) => [k, k])) as Nodes
  if (!Array.isArray(g.nodes) || !Array.isArray(g.edges) || g.nodes.length !== keys.length) return null
  const ids = new Map<string, Stage>()
  for (const node of g.nodes) {
    if (!record(node) || typeof node.id !== "string" || !node.id || ids.has(node.id) ||
        (node.enabled ?? true) !== true || node.disabled || hasPlugins(node) || configured(node.config)) return null
    const stage = keys.find((k) => node.type === "parametric." + k)
    if (!stage) return null
    ids.set(node.id, stage)
  }
  if (new Set(ids.values()).size !== keys.length) return null
  const expected = new Set([
    ...surfaces.map((k) => "geometry>" + k),
    ...branches.flatMap((k) => ["boundary>" + k, k + ">balance"]),
  ])
  for (const edge of g.edges) {
    if (!record(edge) || typeof edge.from !== "string" || typeof edge.to !== "string" ||
        (edge.enabled ?? true) !== true || edge.disabled ||
        !expected.delete(ids.get(edge.from.split(".")[0]) + ">" + ids.get(edge.to.split(".")[0]))) return null
  }
  return expected.size ? null : Object.fromEntries([...ids].map(([id, key]) => [key, id])) as Nodes
}

/** Route unsupported domains, extensions and topology edits back to the server. */
export function canSolveLocally(project: unknown): boolean {
  return nativeNodes(project) !== null
}

/** Validate the selection before invoking the numerical kernel. */
function prepare(project: Data, setId?: string, caseId?: string) {
  const nodes = nativeNodes(project)
  if (!nodes) throw new Error("Unsupported local workflow, expected native vnext-1 thermal_cabin")
  const input = { ...project, schema_version: 3 } as Project
  const sets = input.scenario_sets
  if (!Array.isArray(sets) || !sets.length) throw new Error("Missing scenario_sets")
  const id = setId ?? (sets.length === 1 ? sets[0].id : project.default_scenario_set_id)
  const group = sets.find((set) => set.id === id)
  if (!group?.scenarios?.length) throw new RangeError("Unknown or empty scenario set: " + id)
  const scenarios = group.scenarios
  if (new Set(scenarios.map((s) => s.id)).size !== scenarios.length)
    throw new Error("Duplicate scenario id in " + id)
  const active = caseId === undefined ? scenarios[0] : scenarios.find((s) => s.id === caseId)
  if (!active) throw new RangeError("Unknown scenario_id: " + caseId)
  const options = normalizePhysicsOptions(input.workflow?.options)
  const report = resolveVnextModel(input.model, options)
  if (!report.valid) throw new Error(report.diagnostics.filter((d) => d.severity === "error")
    .map((d) => d.path + " " + d.message).join(" | "))
  return { input, group, scenarios, active, nodes, report, options }
}
type Context = ReturnType<typeof prepare>

/** Collapse named zone groups for consumers that still expose two cabin readouts. */
function groupLoads(model: Aircraft, values: Values) {
  const load = (id: string): number =>
    sum(model.zones.filter((z) => (z.group ?? z.id) === id).map((z) => values[z.id]))
  return { cockpit_w: load("cockpit"), cabin_w: load("cabin") }
}

const channels = {
  wall: ["wall", "外壁净蒙皮", "net_skin"],
  ribs: ["wall", "框桁肋片", "rib"],
  floor: ["floor_bulkhead", "气密地板", "floor"],
  bulkhead: ["floor_bulkhead", "外端隔板", "bulkhead_ext"],
  glazing: ["glazing_solar", "透明面导热", "glazing"],
  solar: ["glazing_solar", "太阳辐射透射", "solar"],
  internal: ["internal", "内部热源", "internal"],
  internal_radiation: ["internal", "舱内辐射", "internal_radiation"],
  anti_icing: ["internal", "防冰系统", "anti_icing"],
  leakage: ["internal", "漏气换热", "leakage"],
  bulkhead_edge: ["floor_bulkhead", "隔板边缘肋片", "bulkhead_edge"],
} as const
type Channel = keyof typeof channels

/** Retain omitted floor, wall and partition diagnostics separately from applied watts. */
function exclusions({ model, resolved }: Resolution, sw: Switches) {
  const skipped: { id: string; label: string; reason_code: string; reason: string; total_w: number }[] = []
  for (const [i, seg] of model.segments.entries()) {
    if (!sw.wall) skipped.push({ id: "segment:" + seg.id, label: seg.name || seg.id,
      reason_code: "wall_switch_off", reason: "外壁开关关闭", total_w: 0 })
    if ((seg.floor.enabled || seg.floor.id) && (!sw.floor || !resolved.segments[i].floor_active)) {
      const closed = !model.floor_enabled || !seg.floor.enabled
      skipped.push({ id: "floor:" + (seg.floor.id ?? "floor:" + seg.id), label: resolved.segments[i].name + "地板",
        reason_code: !sw.floor ? "floor_switch_off" : closed ? "floor_gate_closed" : "zero_floor_area",
        reason: closed || !sw.floor ? "地板开关关闭" : "地板面积为零", total_w: 0 })
    }
  }
  if (!sw.partitions) for (const part of model.partitions)
    skipped.push({ id: "partition:" + part.id, label: part.id, reason_code: "partitions_switch_off",
      reason: "隔板开关关闭", total_w: 0 })
  return skipped
}

/** Map external paths and paired interzone credits into independent conservation checks. */
function heatFlow(ctx: Context, row: SolvedCase) {
  const { model } = ctx.report
  const zones = model.zones.map(({ id, name }, order) => ({
    id, key: id, label: name || id, order, total_w: row.by_zone[id],
  }))
  const names = new Map(zones.map((z) => [z.id, z.label]))
  const byPath = new Map<Channel, Values>()
  const allocate = (key: Channel): Values => {
    if (!byPath.has(key)) byPath.set(key, Object.fromEntries(zones.map((z) => [z.id, 0])))
    return byPath.get(key)!
  }
  for (const key of ["wall", "ribs", "floor", "bulkhead", "glazing", "solar"] as const) allocate(key)
  const transfers: {id: string; kind: string; label: string; from_zone: string; to_zone: string;
    from_label: string; to_label: string; heat_w: number; value_w: number; conservation_group: string}[] = []
  const transfer = (id: string, label: string, receiver: string, other: string, watts: number): void => {
    const [from, to] = watts < 0 ? [receiver, other] : [other, receiver]
    transfers.push({ id, label, kind: "interzone", from_zone: from, to_zone: to,
      from_label: names.get(from)!, to_label: names.get(to)!, heat_w: Math.abs(watts),
      value_w: Math.abs(watts), conservation_group: id })
  }
  for (const seg of model.segments) {
    const [skin, rib] = row.walls[seg.id]
    allocate("wall")[seg.zone_id] += skin
    allocate("ribs")[seg.zone_id] += rib
  }
  const adjacent = new Map(row.paths.filter((p) => p.id.startsWith("adjacent:"))
    .map((p) => [p.id.slice("adjacent:".length), p.zone_id]))
  const partitions = new Map(model.partitions.map((p) => [p.id, p]))
  for (const { kind, id, zone_id, heat_w } of row.paths) {
    if (kind === "wall" || id.startsWith("adjacent:")) continue
    if (kind === "floor") {
      const uid = id.slice("floor:".length), other = adjacent.get(uid)
      if (other) {
        transfer(uid, "气密地板", zone_id, other, heat_w)
        continue
      }
    }
    if (kind === "partition") {
      const uid = id.slice("partition:".length, -zone_id.length - 1), part = partitions.get(uid)!
      if (part.left_zone_id && part.right_zone_id) {
        if (zone_id === part.left_zone_id) transfer(uid, "舱间隔板", zone_id, part.right_zone_id, heat_w)
      } else allocate("bulkhead")[zone_id] += heat_w
      continue
    }
    if (!Object.hasOwn(channels, kind)) throw new Error("Unsupported heat path: " + kind)
    allocate(kind as Channel)[zone_id] += heat_w
  }
  const sources = [...byPath].map(([id, by_zone]) => {
    const [stage, label, category] = channels[id], total_w = sum(Object.values(by_zone))
    return { id, node_id: ctx.nodes[stage], port: stages[stage][1], label, category,
      status: "passed", total_w, value: total_w, by_zone, ...groupLoads(model, by_zone) }
  })
  const input_w = sum(sources.map((s) => s.total_w)), residual_w = input_w - row.total_w
  const credits = Object.fromEntries(zones.map(({ id }) => [id, sum(sources.map((s) => s.by_zone[id]))]))
  for (const t of transfers) {
    credits[t.from_zone] -= t.heat_w
    credits[t.to_zone] += t.heat_w
  }
  const zone_residuals_w = Object.fromEntries(zones.map((z) => [z.id, credits[z.id] - z.total_w]))
  const tolerance_w = 1e-4
  const passed = [residual_w, ...Object.values(zone_residuals_w)].every((q) => Math.abs(q) <= tolerance_w)
  return { schema_version: 1, zones, sources, targets: row.by_zone, transfers,
    excluded: exclusions(ctx.report, ctx.options.switches),
    balance: { input_w, output_w: row.total_w, residual_w, zone_residuals_w, tolerance_w, passed } }
}

/** Publish both Python's combined wall metric and separate skin/fin ledgers for the blueprint. */
function caseRow(ctx: Context, scenario: Scenario, solved: SolvedCase) {
  const { model, resolved } = ctx.report
  const sankey = heatFlow(ctx, solved)
  const watts = (id: Channel): number => sankey.sources.find((s) => s.id === id)?.total_w ?? 0
  const segment_loads = resolved.segments.map((seg) => {
    const r = solved.segment_breakdown[seg.id], [wall_w, ribs_w] = solved.walls[seg.id]
    return { ...r, segment_id: seg.id, name: seg.name || seg.id, zone_id: seg.zone_id,
      wall_w, ribs_w, net_area_m2: seg.area_net_m2, bulkhead_w: r.partition_w + (r.bulkhead_edge_w ?? 0),
      radiation_w: r.internal_radiation_w ?? 0 }
  })
  const op = resolveOperatingPoint(scenario)
  const cabin_c = scenario.cabin_c ?? scenario.cabin_temperature_c ?? model.zones[0].default_temp_c ?? 24
  const { total_w, outer_temp_c, by_zone, by_segment, segment_breakdown, partition_conservation_w } = solved
  const groups = groupLoads(model, by_zone)
  const wall_w = watts("wall") + watts("ribs"), floor_w = watts("floor"), bulkhead_w = watts("bulkhead")
  const floor_bulkhead_w = floor_w + bulkhead_w + watts("bulkhead_edge")
  const glazing_w = watts("glazing"), solar_w = watts("solar")
  const internal_w = watts("internal") + watts("internal_radiation") + watts("anti_icing") + watts("leakage")
  const metrics = { net_area_m2: resolved.totals.area_net_m2, outer_temp_c, wall_w, floor_bulkhead_w,
    glazing_solar_w: glazing_w + solar_w, internal_w, total_w }
  const node_outputs = Object.fromEntries(keys.map((k) => {
    const [, port, label, unit] = stages[k], value = metrics[port]
    return [ctx.nodes[k], { port, label, unit, value, text: value.toFixed(2) + " " + unit,
      ...(unit === "W" ? { value_w: value } : {}) }]
  }))
  const ua_total_w_k = segment_loads.some((s) => s.ua_w_k === null) ? null : sum(segment_loads.map((s) => s.ua_w_k!))
  return { scenario_id: scenario.id, label: String(scenario.label || scenario.id), scenario: structuredClone(scenario),
    mode: op.mode, cold: op.cold, weather: String(scenario.weather ?? ""), altitude_m: op.altitude_m,
    mach: op.mach, ambient_c: op.ambient_c, cabin_c, t_cabin_c: cabin_c, skin_c: outer_temp_c,
    t_skin_c: outer_temp_c, delta_t_k: outer_temp_c - cabin_c, ...metrics, ...groups,
    opposite_sign_zones: groups.cockpit_w * groups.cabin_w < 0, zone_loads: by_zone, segment_loads,
    net_skin_w: watts("wall"), ribs_w: watts("ribs"), floor_w, bulkhead_w, glazing_w, solar_w,
    structural_w: wall_w + floor_bulkhead_w + glazing_w, radiation_w: watts("internal_radiation"),
    internal_radiation_w: watts("internal_radiation"), anti_icing_w: watts("anti_icing"),
    leakage_w: watts("leakage"), bulkhead_edge_w: watts("bulkhead_edge"), ua_total_w_k,
    final_totals: { total_w, by_zone, by_segment, segment_breakdown, partition_conservation_w },
    applied_contributions: solved.paths, excluded: sankey.excluded, sankey, transient: solved.transient,
    ...(solved.transient.length ? { transient_series: { points: solved.transient } } : {}),
    node_outputs, converged: true, status: "passed" }
}

/** One complete envelope point, without expanded formula substitutions. */
export type WorkbenchCase = ReturnType<typeof caseRow>

/** Construct a directly renderable numerical operand. */
function term(name: string, label: string, value: number, unit = "W", symbol = name) {
  return { name, label, symbol, value, unit }
}
type Term = ReturnType<typeof term>

/** Construct one TraceDetail record, retaining the kernel's individual formula steps. */
function trace(node_id: string, key: string, title: string, formula_text: string, inputs: Term[],
               output: Term, steps: SolvedCase["trace"]) {
  return { node_id, node_type: "parametric." + key, title, status: "passed", formula_text,
    inputs, inputs_grouped: [{ group: title, items: inputs }], outputs: [output],
    symbols: [...inputs, output].map(({ symbol, label, unit }) => ({ symbol, description: label, unit })),
    substitutions: inputs.map(({ symbol, label, unit, value }) => ({ symbol, label, unit, value })),
    iterations: [], steps: steps.length ? steps : [{ formula: formula_text,
      inputs: Object.fromEntries(inputs.map((item) => [item.name, item.value])), value: output.value, unit: output.unit }] }
}

/** Structured formula, operands and outputs for the workbench inspector. */
export type WorkbenchTracePayload = ReturnType<typeof trace>

/** Expand stage traces only for the requested point, never for the entire envelope. */
function traces(ctx: Context, row: WorkbenchCase, solved: SolvedCase): Record<string, WorkbenchTracePayload> {
  const { model } = ctx.report, { scenario, segment_loads } = row
  const records: Record<string, WorkbenchTracePayload> = Object.create(null)
  const output = (key: Stage): Term => {
    const [, port, label, unit] = stages[key]
    return term(port, label, row[port], unit)
  }
  const stage = (key: Stage, formula: string, inputs: Term[], kinds: string[] = []): void => {
    const id = ctx.nodes[key]
    records[id] = trace(id, key, stages[key][0], formula, inputs, output(key),
      solved.trace.filter((s) => kinds.includes(s.kind)))
  }
  stage("geometry", "A_{skin} = ∑ A_{skin,i}", [
    term("frame_count", "隔框总数", model.frame_stations.length, "", "N_f"),
    term("segment_count", "舱段总数", segment_loads.length, "", "N_s"),
    term("zone_count", "温区总数", model.zones.length, "", "N_z"),
    term("opaque_area_m2", "蒙皮面积（含框桁）", ctx.report.resolved.totals.area_opaque_m2, "m²", "A_{opaque}"),
    ...segment_loads.map((s, i) => term(s.segment_id, s.name + "净蒙皮面积", s.net_area_m2, "m²", "A_" + (i + 1))),
  ])
  const op = resolveOperatingPoint(scenario)
  const inputs = [term("ambient_c", "环境温度", row.ambient_c, "°C", "T_a"),
    term("altitude_m", "飞行高度", row.altitude_m, "m", "h")]
  let boundary = "T_s = T_a"
  if (["coupled_balance_3_67", "adiabatic_radiation_3_68"].includes(ctx.options.methods.skin_boundary)) {
    boundary = "T_s = ∑(A_i T_{s,i}) / ∑ A_i"
    for (const s of solved.trace.filter((s) => s.kind === "wall")) {
      const seg = ctx.report.resolved.segments.find((v) => "segment:" + v.id === s.id)!
      inputs.push(term(s.id, seg.name + "蒙皮温度", s.inputs.skin_c, "°C"),
        term(s.id + ":area", seg.name + "不透明面积", seg.area_opaque_m2, "m²"))
    }
  } else if (op.skin_source === "explicit_skin_c" && row.skin_c === op.skin_c) {
    inputs.push(term("skin_c", "指定蒙皮温度", row.skin_c, "°C", "T_{given}"))
    boundary = "T_s = T_{given}"
  } else if (row.mode === "flight" && row.skin_c !== row.ambient_c) {
    const unified = ["ambient_mode", "isa_delta_c", "speed_mode", "speed_value", "recovery_factor_mode",
      "skin_mode", "solar_mode"].some((k) => scenario[k] != null)
    const classical = !unified && (!scenario.mode || ctx.options.methods.skin_boundary === "adiabatic_recovery")
    const factor = classical ? 0.2 * (scenario.recovery_factor ?? 0.89) : op.recovery_factor_effective
    inputs.push(term("mach", "马赫数", row.mach, "", "Ma"), term("recovery_factor", "恢复因子", factor, "", "f"))
    boundary = "T_s = (T_a + 273.15)(1 + f Ma²) − 273.15"
  } else if (row.skin_c !== row.ambient_c) boundary = "T_s = T_a + (17.136 − 0.0009 h / 0.3048) / 1.8"
  stage("boundary", boundary, inputs)
  const skin = segment_loads.map((s, i) => term(s.segment_id + ":skin", s.name + "净蒙皮", s.wall_w, "W", "Q_{s," + (i+1) + "}"))
  const ribs = segment_loads.map((s, i) => term(s.segment_id + ":rib", s.name + "框桁肋片", s.ribs_w, "W", "Q_{r," + (i+1) + "}"))
  stage("wall", "Q_{wall} = ∑(Q_{s,i} + Q_{r,i})", skin.flatMap((s, i) => [s, ribs[i]]), ["wall"])
  const terms = (key: Stage): Term[] => row.sankey.sources.filter((s) => s.node_id === ctx.nodes[key])
    .map((s) => term(s.id + "_w", s.label, s.total_w, "W", "Q_{" + s.id + "}"))
  stage("floor_bulkhead", "Q_{fb} = ∑ Q_i", terms("floor_bulkhead"), ["floor", "partition", "bulkhead_edge"])
  const windows = solved.trace.filter((s) => s.kind === "glazing" || s.kind === "solar")
    .map((s, i) => term(s.id, s.id.slice(s.id.indexOf(":") + 1) + (s.kind === "solar" ? "太阳透射" : "导热"),
      s.heat_w, "W", "Q_" + (i + 1)))
  stage("glazing_solar", "Q_{glz} = ∑(Q_{cond,i} + Q_{solar,i})", windows.length ? windows : terms("glazing_solar"),
    ["glazing", "solar"])
  const internal = solved.trace.filter((s) => ["internal", "internal_radiation", "anti_icing", "leakage"].includes(s.kind))
  stage("internal", "Q_{int} = ∑ Q_{int,i}", internal.map((s, i) =>
    term(s.id, channels[s.kind as Channel][1] + " " + (i + 1), s.heat_w, "W", "Q_" + (i + 1))),
    ["internal", "internal_radiation", "anti_icing", "leakage"])
  const symbols = ["Q_{wall}", "Q_{fb}", "Q_{glz}", "Q_{int}"]
  stage("balance", "Q_{total} = Q_{wall} + Q_{fb} + Q_{glz} + Q_{int}",
    branches.map((k, i) => ({ ...output(k), symbol: symbols[i] })))
  for (const source of row.sankey.sources) {
    const key = source.category
    if (Object.hasOwn(records, key)) continue
    const parts = key === "net_skin" ? skin : key === "rib" ? ribs :
      row.sankey.zones.map((z) => term(z.id, z.label, source.by_zone[z.id]))
    records[key] = trace(key, key, source.label, "Q = ∑ Q_i", parts, term(key + "_w", source.label, source.total_w), [])
  }
  return records
}

/** Build a stable, non-security-sensitive cache key over the calculation and its selection. */
function runKey(project: Data, options: WorkbenchRunOptions): string {
  const input = JSON.stringify([project, options.scenarioSetId, options.activeCaseId, options.signature])
  let hash = 2166136261
  for (let i = 0; i < input.length; i++) hash = Math.imul(hash ^ input.charCodeAt(i), 16777619)
  return "ts-local-" + (hash >>> 0).toString(36)
}

/** Solve one selected scenario set and expand only its focused formula inspector. */
export function buildWorkbenchRun(project: Data, options: WorkbenchRunOptions = {}) {
  const ctx = prepare(project, options.scenarioSetId, options.activeCaseId)
  const { cases: results, extremes } = solveBatch(ctx.input, ctx.scenarios)
  const cases = results.map((r, i) => caseRow(ctx, ctx.scenarios[i], r))
  const index = ctx.scenarios.indexOf(ctx.active), active = cases[index]
  const segments = Object.fromEntries(ctx.report.resolved.segments.map((seg) => {
    const [skin_heat_w, rib_heat_w] = results[index].walls[seg.id]
    return [seg.id, { zone_id: seg.zone_id, area_m2: seg.area_opaque_m2, net_skin_area_m2: seg.area_net_m2,
      rib_area_m2: seg.area_root_m2, skin_heat_w, rib_heat_w, heat_w: skin_heat_w + rib_heat_w }]
  }))
  const winner = (point?: SolvedCase) => {
    const row = cases.find((r) => r.scenario_id === point?.id)
    return row ? { scenario_id: row.scenario_id, label: row.label, total_w: row.total_w } : null
  }
  return { run_id: runKey(project, options), engine: "thermal-core-ts" as const, schema_version: 3,
    domain_id: "thermal_cabin", workflow_id: "parametric-cabin", workflow_version: 1, scope: "envelope",
    physics_profile: "parametric_cabin_v1", scenario_set_id: ctx.group.id, active_case_id: ctx.active.id,
    representative_scenario_id: ctx.active.id, signature: options.signature ?? "", cases,
    active_case_detail: { ...active, node_traces: traces(ctx, active, results[index]),
      physical_outputs: { segments, operating_point: resolveOperatingPoint(ctx.active) } },
    envelope_summary: { case_count: cases.length, extremes: {
      ground_hot: winner(extremes.ground_hot), air_hot: winner(extremes.air_hot), cold_extreme: winner(extremes.cold_extreme),
    } } }
}

/** Structured-cloneable result of a complete native workbench solve. */
export type WorkbenchRunPayload = ReturnType<typeof buildWorkbenchRun>

/** Resolve an individual formula by stage instance or type without solving other operating points. */
export function getWorkbenchNodeTrace(project: Data, options: WorkbenchTraceOptions): WorkbenchTracePayload {
  const ctx = prepare(project, options.scenarioSetId, options.scenarioId)
  const [solved] = solveBatch(ctx.input, [ctx.active]).cases
  const records = traces(ctx, caseRow(ctx, ctx.active, solved), solved)
  const found = records[options.nodeId] ?? Object.values(records).find((r) => r.node_type === options.nodeId)
  if (!found) throw new RangeError("Unknown node_id: " + options.nodeId)
  return found
}
