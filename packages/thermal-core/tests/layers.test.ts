import test from "node:test"
import assert from "node:assert/strict"
import { resolveStack, solveStack } from "../src/layers.ts"
test("Rigid layers reserve clearance before blanket and residual air", () => {
  const rows = resolveStack(
    [
      { id: "air", kind: "air_gap", thickness_mode: "residual" },
      { id: "blanket", kind: "solid", thickness_m: 0.05, thickness_mode: "compressible" },
      { id: "deck", kind: "solid", thickness_m: 0.02 },
    ],
    0.06,
  )
  assert.equal(rows[0].thickness_m, 0)
  assert.ok(Math.abs(rows[1].thickness_m! - 0.04) < 1e-12)
  assert.throws(() => resolveStack(rows, 0.01), /exceed/)
})
test("Films and homogeneous slab add in series", () => {
  const r = solveStack([{ id: "slab", kind: "solid", thickness_m: 0.2, conductivity_w_m_k: 1 }], 40, 20, {
    insideH: 10,
    outsideH: 5,
  })
  assert.equal(r.heat_flux_w_m2, 40)
})
