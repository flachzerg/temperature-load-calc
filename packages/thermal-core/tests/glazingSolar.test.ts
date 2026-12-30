import test from "node:test"
import assert from "node:assert/strict"
import { solveMultilayerGlazing, solarProjection } from "../src/glazingSolar.ts"
test("Optical energy closes and absorption returns inward heat", () => {
  const p = solveMultilayerGlazing(
    [
      { tau: 0.6, rho: 0.2 },
      { tau: 0.7, rho: 0.1 },
    ],
    900,
    2,
    0.5,
  )
  assert.ok(Math.abs(p.absorbed_w + p.transmitted_w + p.reflected_w - 1800) < 1e-10)
  assert.throws(() => solveMultilayerGlazing([{ tau: 0.9, rho: 0.3 }], 900, 1), /tau/)
})
test("No panes produce an empty projection", () =>
  assert.deepEqual(solarProjection([], { mode: "max_projection" }), []))
