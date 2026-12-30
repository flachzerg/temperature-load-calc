import test from "node:test"
import assert from "node:assert/strict"
import { verifyExample31 } from "../src/example31.ts"
test("Printed subtotal counted once and floor continuity closes", () => {
  const r = verifyExample31()
  assert.equal(r.printed.sum_residual_w, 0)
  assert.ok(Math.abs(r.textbook_recalculation.total_w - 11350.10635811542) < 1e-9)
  assert.ok(Math.abs(r.si_recalculation.total_w - 11328.421746469347) < 1e-9)
  assert.ok(r.si_recalculation.floor_iterations.every((x) => Math.abs(x.continuity_residual_w) < 1e-10))
})
