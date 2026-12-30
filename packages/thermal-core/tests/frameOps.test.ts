import test from "node:test"
import assert from "node:assert/strict"
import { insertFramesAndRenumber, deleteFramesAndRenumber } from "../src/frameOps.ts"
import { readFileSync } from "node:fs"
import { projectToVnext } from "../src/legacy.ts"
const model = projectToVnext(
  JSON.parse(readFileSync(new URL("../../../examples/handoff_cabin_20261220.json", import.meta.url), "utf8")),
).model
test("Shift and reverse insertion preserve references and measured runs", () => {
  const a = insertFramesAndRenumber(model, "frame-13", 2, { spacing_m: 0.5, scale_area: "proportional" })
  assert.equal(a.summary.valid, true)
  assert.equal(a.model.frame_stations.find((f) => f.id === "frame-14")?.label, "16")
  assert.equal(a.model.segments[1].stringers[0].crossings, 378)
  const b = deleteFramesAndRenumber(a.model, a.summary.inserted_frame_ids, { merge_spacing: false })
  assert.equal(b.model.segments[1].stringers[0].crossings, 270)
  assert.equal(b.summary.new_length_m, a.summary.old_length_m)
  assert.equal(model.frame_stations.length, 23)
})
test("Local subdivision preserves pitch sum and protected bounds cannot be deleted", () => {
  const a = insertFramesAndRenumber(model, "frame-6", 2, {
    mode: "local_subdivide",
    renumber_policy: "suffix_legacy",
  })
  assert.ok(Math.abs(a.summary.delta_length_m) < 1e-12)
  assert.throws(() => deleteFramesAndRenumber(model, ["frame-11"]), /Referenced/)
})
