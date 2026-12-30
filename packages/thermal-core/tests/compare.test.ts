import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { buildWorkbenchRun, compareSchemes, projectToVnext } from "../src/index.ts"
import type { SchemeComparisonInput } from "../src/index.ts"

const baseline = { ...projectToVnext(JSON.parse(readFileSync(
  new URL("../../../examples/handoff_cabin_20261220.json", import.meta.url), "utf8",
))), domain_id: "thermal_cabin" }
const focus = "air-ISAplus35-0"

/** Solve an independent handoff variant with explicit local and inherited wall layers. */
function scheme(id: string, thickness: number): SchemeComparisonInput {
  const project = structuredClone(baseline)
  project.model.thermal_defaults.insulation_thickness_m = thickness
  for (const s of project.model.segments)
    for (const section of [s.wall.net_skin, s.wall.rib]) section.insulation.thickness_m = thickness
  return { id, name: id === "A" ? "座舱结构基准机" : "减薄绝热版", project,
    run: buildWorkbenchRun(project, { activeCaseId: focus }) }
}
const a = scheme("A", 0.0508), b = scheme("B", 0.035)

test("50.8 to 35 mm insulation: independent governing extremes and complete signed delta ledgers", () => {
  const snapshot = JSON.stringify([a, b])
  const result = compareSchemes(a, b)
  assert.equal(result.structural_diffs.insulation_delta_mm, -15.8)
  assert.equal(result.structural_diffs.frame_count_delta, 0)
  assert.equal(result.structural_diffs.net_skin_area_delta_m2, 0)
  const diff = result.structural_diffs.param_diffs.find((d) => d.path === "model.thermal_defaults.insulation_thickness_m")
  assert.deepEqual([diff?.before, diff?.after, diff?.unit], ["50.8", "35", "mm"])
  assert.ok(result.structural_diffs.summary_chips[0].includes("-15.8"))
  for (const [metric, choose] of [[result.cooling_extreme, Math.max], [result.heating_extreme, Math.min]] as const) {
    const base = choose(...a.run.cases.map((r) => r.total_w)), target = choose(...b.run.cases.map((r) => r.total_w))
    assert.equal(metric.base_w, base)
    assert.equal(metric.target_w, target)
    assert.equal(metric.delta_w, target - base)
    assert.equal(metric.delta_pct, (target - base) / Math.abs(base) * 100)
    assert.equal(metric.target_case_id, b.run.cases.find((r) => r.total_w === target)?.scenario_id)
  }
  assert.equal(result.active_case.case_id, focus)
  assert.equal(result.active_case.delta_w, b.run.active_case_detail.total_w - a.run.active_case_detail.total_w)
  assert.ok(result.active_case.delta_w > 0)
  assert.deepEqual(result.path_deltas.map((s) => s.id), ["wall", "ribs", "floor", "bulkhead", "glazing", "solar", "internal"])
  for (const ledger of [result.path_deltas, result.zone_deltas, result.segment_deltas])
    assert.ok(Math.abs(ledger.reduce((v, d) => v + d.delta_w, 0) - result.active_case.delta_w) < 1e-9)
  assert.equal(JSON.stringify([a, b]), snapshot)
  console.log({ active: result.active_case, cooling: result.cooling_extreme, heating: result.heating_extreme })
})

test("Explicit scenario selection, additions, removals, zero denominator and missing demand", () => {
  const target = structuredClone(a)
  const row = target.run.cases.find((r) => r.scenario_id === focus)!
  target.run.cases = [row]
  const [first] = row.segment_loads
  row.segment_loads = [...row.segment_loads.slice(1).reverse(), { ...first, segment_id: "replacement" }]
  const result = compareSchemes(a, target, { caseId: focus })
  assert.equal(result.heating_extreme.target_case_id, null)
  assert.equal(result.heating_extreme.target_w, 0)
  assert.equal(result.segment_deltas.find((s) => s.id === first.segment_id)?.delta_w, -first.total_w)
  assert.equal(result.segment_deltas.at(-1)?.delta_pct, null)
  assert.equal(result.segment_deltas.at(-1)?.delta_w, first.total_w)
  assert.deepEqual(result.structural_diffs.param_diffs, [])
  assert.throws(() => compareSchemes(a, target, {caseId: "absent"}), /absent/)
  assert.equal(compareSchemes(a, b, {caseId: a.run.cases[0].scenario_id}).active_case.base_w, a.run.cases[0].total_w)
})
