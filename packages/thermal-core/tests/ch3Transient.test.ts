import test from "node:test"
import assert from "node:assert/strict"
import { transientLumped, implicitFdm, insulatedSeries } from "../src/ch3Transient.ts"
const layer = { thickness_m: 0.05, conductivity_w_m_k: 0.04, density_kg_m3: 100, specific_heat_j_kg_k: 900 }
test("Biot limit, repeated root and long-time insulated slab", () => {
  assert.throws(() => transientLumped(10, [1], 2, 0.2), /Biot/)
  assert.equal(transientLumped(10, [2], 2)[0], 10 * (1 - 2 * Math.exp(-1)))
  assert.equal(insulatedSeries(10, [1e7], layer, 12)[0], 10)
})
test("An unforced zero state stays at equilibrium", () => {
  const r = implicitFdm(
    [layer],
    [0, 20, 23].map((time_s) => ({ time_s, ambient_temp_c: 0, internal_heat_w: 0 })),
    10000,
    5,
    12,
    1,
  )
  assert.deepEqual(r.air, [0, 0, 0])
})
