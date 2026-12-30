import test from "node:test"
import assert from "node:assert/strict"
import { solveCase, solveBatch } from "../src/parametricSolver.ts"
import { readFileSync } from "node:fs"
import { normalizePhysicsOptions } from "../src/physicsOptions.ts"
import type { LegacyProject } from "../src/types.ts"
import { projectToVnext } from "../src/legacy.ts"
const project: LegacyProject = JSON.parse(
  readFileSync(new URL("../../../examples/handoff_cabin_20261220.json", import.meta.url), "utf8"),
)
test("Handoff design point and path closure", () => {
  const s = project.scenario_sets!.flatMap((g) => g.scenarios).find((s) => s.id === "air-ISAplus35-0")!
  const r = solveCase(project, s)
  assert.ok(Math.abs(r.total_w - 6998.57855438952) < 1e-9, String(r.total_w))
  assert.ok(Math.abs(r.paths.reduce((a, v) => a + v.heat_w, 0) - r.total_w) < 1e-9)
})
test("Empty envelope and invalid options", () => {
  assert.deepEqual(solveBatch(project, []).extremes, {})
  assert.throws(() => normalizePhysicsOptions({ methods: { air_gap: "ventilated_gap_3_36_39" } }), /switch/)
})

test("Envelope extrema, cold sign and shared loads are independently reconstructible", () => {
  const input = projectToVnext(project)
  input.model.solar_policy = { mode: "direct", azimuth_deg: 45, elevation_deg: 30 }
  const rows = [
    { id: "ground", mode: "ground", ambient_c: 40 },
    { id: "flight", mode: "flight", ambient_c: 12, mach: 0.8 },
    { id: "cold", ambient_c: -40, cold: true },
  ] as const
  const result = solveBatch(input, [...rows])
  assert.equal(result.extremes.ground_hot?.id, "ground")
  assert.equal(result.extremes.air_hot?.id, "flight")
  assert.equal(result.extremes.cold_extreme?.id, "cold")
  for (const r of result.cases) {
    assert.equal(r.trace.length, r.paths.length)
    assert.ok(
      Math.abs(Object.values(r.segment_breakdown).reduce((q, v) => q + v.total_w, 0) - r.total_w) < 1e-9,
    )
  }
})
test("Workflow aliases, switches and an interzone floor conserve signed heat", () => {
  const input = projectToVnext(project)
  input.model.solar_policy = { mode: "direct", azimuth_deg: 0, elevation_deg: 0 }
  input.model.segments[2].floor.adjacent = { kind: "zone", temp_mode: "adjacent", zone_id: "cockpit" }
  const r = solveCase(
    input,
    { id: "floor", ambient_c: 20, zone_temperatures: { cockpit: 27, cabin: 19 } },
    {
      switches: { wall: false },
      h_interior_mode: "auto",
      transient_enabled: true,
      transient_config: { duration_s: 12, dt_s: 5 },
    },
  )
  assert.equal(r.transient.at(-1)?.time_s, 12)
  assert.equal(
    r.paths.filter((p) => p.kind === "floor").reduce((q, p) => q + p.heat_w, 0),
    0,
  )
  assert.ok(r.paths.every((p) => p.kind !== "wall"))
  assert.throws(
    () => solveCase(input, { id: "typo", ambient_c: 30, zone_temperatures: { missing: 10 } }),
    /missing/,
  )
})

test("A v3 handoff wrapper preserves the historical aircraft table", () => {
  const wrapped: LegacyProject = {
    schema_version: 3,
    physics_profile: "handoff_20261220_v1",
    model: project.aircraft,
    workflow: project.workflow,
    scenario_sets: project.scenario_sets,
  }
  const scenario = { id: "soak", ambient_c: 30, cabin_c: 22 }
  assert.equal(solveCase(wrapped, scenario).total_w, solveCase(project, scenario).total_w)
})
