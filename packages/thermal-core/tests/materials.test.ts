import test from "node:test"
import assert from "node:assert/strict"
import { standardMaterials, resistance } from "../src/materials.ts"
test("Material conductivity resolves independently of caller edits", () => {
  const a = standardMaterials()
  a[0].conductivity_w_m_k = 0
  assert.equal(
    resistance({ material_id: "aluminium", thickness_m: 0.002 }, standardMaterials()),
    0.002 / 120.8,
  )
  assert.throws(() => resistance({ material_id: "missing", thickness_m: 0.001 }, a), /missing/)
})
