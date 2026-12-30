import test from "node:test"
import assert from "node:assert/strict"
import { resolveVnextModel, resolveAircraftProject } from "../src/vnextResolver.ts"
import type { Aircraft } from "../src/types.ts"
test("Draft validation accumulates field-specific missing geometry", () => {
  const r = resolveVnextModel({ model_version: "vnext-1" } as Aircraft)
  assert.equal(r.valid, false)
  assert.ok(r.diagnostics.some((d) => d.path === "model.frame_stations"))
  assert.ok(r.diagnostics.some((d) => d.path === "model.segments"))
})

import { projectToVnext } from "../src/legacy.ts"
import { readFileSync } from "node:fs"
const project = JSON.parse(
  readFileSync(new URL("../../../examples/handoff_cabin_20261220.json", import.meta.url), "utf8"),
)
test("Sector area, unique frame ownership and disabled floors", () => {
  const m = projectToVnext(project).model,
    s = m.segments[1]
  s.skin_area.basis = "geometry"
  s.bounds.coverage = "sector"
  s.bounds.sector_fraction = 0.4
  m.floor_enabled = false
  m.segments[2].floor.beam = {}
  const before = structuredClone(m),
    r = resolveVnextModel(m),
    g = r.resolved.segments[1]
  assert.equal(r.valid, true)
  assert.ok(Math.abs(g.area_gross_m2 - 7.42116 * 0.4 * (g.end_x_m - g.start_x_m)) < 1e-12)
  assert.equal(g.wall_rib_frames.length, 5)
  assert.ok(Math.abs(g.area_net_m2 + g.area_root_m2 - g.area_opaque_m2) < 1e-12)
  assert.deepEqual(m, before)
})
test("Multiple independent defects retain negative area and conflict evidence", () => {
  const m = projectToVnext(project).model,
    s = m.segments[0]
  s.skin_area = { basis: "gross_given", value_m2: 0.01 }
  s.wall.rib.clearance_m = 0.01
  s.wall.net_skin.outer_gap!.thickness_mode = "residual"
  const r = resolveVnextModel(m)
  assert.equal(r.valid, false)
  assert.ok(r.resolved.segments[0].area_net_m2 < 0)
  assert.ok(r.resolved.segments[0].wall_rib_frames[0].conflict)
  assert.ok(r.diagnostics.some((d) => d.path.endsWith("thickness_mode")))
})
test("Envelope references, ellipse mismatch and explicit wing positions", () => {
  const m = projectToVnext(project).model
  m.airframe_envelope = {
    layout_class: "jet",
    wing_box_ref: { fwd_frame_id: "frame-16", aft_frame_id: "frame-23" },
  }
  Object.assign(m.frame_stations[11], { section_width_m: 7, section_height_m: 7 })
  const r = resolveVnextModel(m)
  assert.equal(r.valid, true)
  assert.ok(r.diagnostics.some((d) => d.path.endsWith("[11].perimeter_m") && d.severity === "warning"))
  assert.equal(r.resolved.envelope_derived.layout_class, "jet")
  m.airframe_envelope.wing_box_ref!.aft_frame_id = "unknown"
  assert.equal(resolveVnextModel(m).valid, false)
})

test("Project diagnostics identify scenario fields and allow ISA plus true airspeed", () => {
  const p = projectToVnext(project)
  p.scenario_sets = [
    {
      id: "test",
      scenarios: [
        { id: "isa", mode: "flight", ambient_mode: "isa_offset", speed_mode: "tas_ms", speed_value: 160 },
      ],
    },
  ]
  assert.equal(resolveAircraftProject(p).valid, true)
  p.scenario_sets[0].scenarios[0].solar_irradiance_w_m2 = -1
  const r = resolveAircraftProject(p)
  assert.equal(r.valid, false)
  assert.ok(r.diagnostics.some((d) => d.path === "scenario_sets[0].scenarios[0].solar_irradiance_w_m2"))
})

test("Switch-gated validation skips disabled solar/floor/partition/internal checks and zero-transmittance normals", () => {
  const p = projectToVnext(project)
  const w0 = p.model.segments[0].windows[0]
  // Zero-transmittance window does not require unit normal even when solar_radiation is on.
  w0.transmittance = 0
  ;(w0 as unknown as { normal: unknown }).normal = [null, null, null]
  assert.equal(resolveAircraftProject(p).valid, true)

  // With transmittance > 0, missing normal errors when solar is on, but passes when solar_radiation is off.
  w0.transmittance = 0.72
  assert.equal(resolveAircraftProject(p).valid, false)
  p.workflow = {
    ...(p.workflow ?? {}),
    options: {
      profile: "custom",
      switches: { solar_radiation: false, floor: false, partitions: false, personnel: false, equipment: false },
    },
  }
  p.model.segments[0].floor.enabled = true
  ;(p.model.segments[0].floor as unknown as { area_m2: unknown }).area_m2 = null
  ;(p.model.partitions[0] as unknown as { area_m2: unknown }).area_m2 = null
  p.model.internal_loads = [
    { zone_id: p.model.zones[0].id, people_count: null as unknown as number, per_person_w: null as unknown as number, equipment_w: null as unknown as number },
  ]
  const res = resolveAircraftProject(p)
  assert.equal(res.valid, true, JSON.stringify(res.diagnostics))
})
