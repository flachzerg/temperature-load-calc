import test from "node:test"
import assert from "node:assert/strict"
import { resolveOperatingPoint as op, isaPressurePa, recoveryFactor } from "../src/atmosphere.ts"
test("ISA table, polynomial limits and ground soak", () => {
  assert.equal(isaPressurePa(11000), 22630)
  assert.equal(recoveryFactor(7620, true), 0.18)
  assert.ok(Math.abs(op({ ambient_c: 30 }).skin_c - 39.52) < 1e-12)
  assert.equal(op({ ambient_mode: "isa_offset", altitude_m: 12000, isa_delta_c: 25 }).ambient_c, -31.5)
})
test("Speed units, cold recovery and invalid coefficients", () => {
  for (const [speed_mode, speed_value] of [
    ["tas_ms", 100],
    ["tas_kmh", 360],
    ["tas_kt", 360000 / 1852],
  ] as const) {
    const p = op({ ambient_c: 21, cold: true, speed_mode, speed_value })
    assert.ok(Math.abs(p.tas_ms - 100) < 1e-12)
    assert.equal(p.recovery_factor_effective, 0.18)
    assert.equal(p.solar_irradiance_w_m2, 0)
  }
  assert.throws(
    () => op({ ambient_c: 2, recovery_factor_mode: "fixed", recovery_factor: 3 }),
    /recovery_factor/,
  )
})

test("Fixed recovery uses the lumped coefficient without a second classical factor", () => {
  const state = op({
    ambient_c: -20,
    speed_mode: "mach",
    speed_value: 0.7,
    recovery_factor_mode: "fixed",
    recovery_factor: 0.18,
  })
  assert.equal(state.skin_c, (-20 + 273.15) * (1 + 0.18 * 0.7 * 0.7) - 273.15)
  assert.equal(
    op({ ambient_c: 20, recovery_factor_mode: "handoff_poly", altitude_m: 800 }).warnings.length,
    1,
  )
  assert.equal(op({ ambient_c: 30, skin_mode: "ambient", mach: 1 }).skin_c, 30)
})
