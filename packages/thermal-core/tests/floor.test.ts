import test from "node:test"
import assert from "node:assert/strict"
import { solveFloor, dynamicFloor } from "../src/floor.ts"
test("Floor gates and adjacent bay sign", () => {
  assert.equal(solveFloor({ enabled: false }, 0, 20).heat_w, 0)
  assert.equal(
    solveFloor({ enabled: true, method: "specified_u", specified_u_w_m2_k: 2, area_m2: 3 }, 40, 20, 10)
      .heat_w,
    -60,
  )
})
test("Beam cavity closes across zero Celsius", () => {
  const layer = { enabled: false, thickness_m: 0, conductivity_w_m_k: 1 }
  const r = solveFloor(
    {
      enabled: true,
      method: "layered_beam",
      area_m2: 8,
      deck: layer,
      ceiling: layer,
      insulation: layer,
      felt: layer,
      beam: {
        count: 3,
        perimeter_m: 0.12,
        fin_length_m: 0.35,
        conductivity_w_m_k: 120.8,
        top_area_m2: 0.05,
        bottom_area_m2: 0.04,
        side_area_m2: 0.1,
        conduction_area_m2: 0.002,
      },
    },
    -20,
    0,
    -12,
  )
  assert.ok(r.heat_w < 0 && r.balance_residual_w < 1e-7)
})

test("Exercise 10 resolves beam and lower-bay temperatures independently", () => {
  const blank = { enabled: false, thickness_m: 0, conductivity_w_m_k: 1 }
  const f = dynamicFloor(
    {
      enabled: true,
      method: "layered_beam",
      area_m2: 0.627,
      insulation: { thickness_m: 0.003, conductivity_w_m_k: 0.0208 },
      felt: blank,
      deck: blank,
      ceiling: blank,
      beam: {
        count: 1,
        perimeter_m: 0.658,
        fin_length_m: 1.372,
        conductivity_w_m_k: 17.31,
        top_area_m2: 0.043,
        bottom_area_m2: 0.043,
        side_area_m2: 0.783,
        conduction_area_m2: 7.54e-4,
      },
    },
    { model: "double_cavity_fin_v1" },
    -44,
    21,
    12.354,
    7.2,
  )
  assert.ok(f.heat_w < 0 && f.balance_residual_w < 1e-5)
  assert.ok(f.cavity_temp_c > -44 && f.cavity_temp_c < 21)
})
