import test from "node:test"
import assert from "node:assert/strict"
import { finEfficiency, finUA, closeArea } from "../src/ribFin.ts"
test("Zero-height limit and developed faces", () => {
  assert.equal(finEfficiency(1, 0.01, 0, 120).efficiency, 1)
  assert.ok(finUA(1, 0.01, 0.1, 120, 1) < 0.2)
})
test("Projected roots close without negative net area", () => {
  assert.equal(closeArea(4, [1, 0.5]).area_net_m2, 2.5)
  assert.throws(() => closeArea(1, [2]), /net skin/)
})
