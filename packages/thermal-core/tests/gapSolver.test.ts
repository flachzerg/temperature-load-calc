import test from "node:test"
import assert from "node:assert/strict"
import { solveGaps, stillAirGap, ventilatedFlux } from "../src/gapSolver.ts"
test("Both cavities update from the same interface state", () => {
  const layers = [
    { id: "a", r: 0, d: 0.02 },
    { id: "board", r: 0.3 },
    { id: "b", r: 0, d: 0.01 },
  ]
  const r = solveGaps(layers, 45, 20)
  assert.ok(r.converged)
  assert.equal(r.iterations[1].iteration, 1)
  assert.deepEqual(Object.keys(r.gap_resistances_m2_k_w), ["a", "b"])
  assert.equal(r.iterations[1].gap_id, "b")
  assert.equal(r.interface_temperatures_c.at(-1), 20)
  assert.equal(solveGaps(layers, 45, 20, { maxIterations: 1 }).converged, false)
})
test("Zero flow and stable horizontal convection", () => {
  assert.equal(ventilatedFlux(0.03, 50, 10, 0, {}), stillAirGap(0.03, 50, 10).heat_flux_w_m2)
  assert.equal(stillAirGap(0.1, 80, 20, 0.5, { orientation: "horizontal_hot_above" }).nusselt, 1)
})
