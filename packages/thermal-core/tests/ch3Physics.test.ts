import test from "node:test"
import assert from "node:assert/strict"
import {
  internalRadiation,
  exteriorH,
  solveSkinBalance,
  partitionHeat,
  deviceHeat,
} from "../src/ch3Physics.ts"
test("Radiation reverses sign and vanishes at equilibrium", () => {
  assert.equal(internalRadiation(10, 10, 1), 0)
  assert.equal(internalRadiation(40, 10, 2), -internalRadiation(10, 40, 2))
})
test("Still air and radiative exterior balance", () => {
  assert.equal(exteriorH(20, 20, 20, 0, 0, 1), 2)
  assert.ok(Math.abs(solveSkinBalance({ id: "soak", ambient_c: 32 }, {}, 24, 32, 1).residual_w_m2) < 1e-4)
})
test("Edge fins and directional leaks retain distinct signs", () => {
  const p = partitionHeat(
    { id: "b", area_m2: 3, metal_thickness_m: 0.003, metal_conductivity_w_m_k: 120, perimeter_m: 4 },
    24,
    20,
    40,
    12,
    true,
  )
  assert.ok(p.edge_left_w > 0 && p.direct_heat_w > 0)
  assert.equal(
    deviceHeat("leakage", { direction: "inflow", mass_flow_kg_s: 0.1 }, { id: "a", ambient_c: 10 }, 20, 0),
    -1005,
  )
})
