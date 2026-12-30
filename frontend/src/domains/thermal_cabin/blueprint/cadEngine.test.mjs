/**
 * Clean-room implementation plan and acceptance criteria
 * 1. Resolve station order, SI spacing, pressure limits and layout independently of the skin.
 * 2. Share monotone Bezier control polygons between side profiles and rail thumbnails.
 * 3. Project canonical picks onto the skin and keep the section in its own coordinates.
 * 4. Verify emitted curves, selection, source identity, overrides and warm CPU budgets
 *    against the five vnext samples plus incomplete and adversarial inputs.
 */

import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { performance } from 'node:perf_hooks'
import test from 'node:test'
import { buildCadBlueprint, buildCadThumbnail, computeCadDigest } from './cadEngine.js'

const samples = JSON.parse(readFileSync(new URL('../../../../../tmp/astra_cleanroom/sample_vnext_models.json', import.meta.url), 'utf8'))
const cases = {
  'handoff-cabin-20261220': 'bizjet',
  'preset:airliner-78': 'airliner',
  'preset:bizjet-4zone': 'bizjet',
  'preset:supersonic-demo': 'fighter',
  'preset:widebody-280': 'widebody',
}
const blank = { model_version: 'vnext-1', frame_stations: [
  { id: 'front', label: 'F', order: 0, spacing_to_next_m: 0.5 },
  { id: 'rear', label: 'R', order: 1 },
], segments: [] }
const base = samples['handoff-cabin-20261220']

/** Recursively check every coordinate and path string. @param {unknown} value @param {string} [key] @returns {void} */
function validate(value, key = '') {
  if (typeof value === 'number') assert.ok(Number.isFinite(value), key)
  else if (typeof value === 'string') {
    assert.doesNotMatch(value, /NaN|Infinity|undefined/)
    if (key === 'd' || /Path$/.test(key) || value.startsWith('M') && /\d/.test(value)) {
      if (value) assert.match(value, /^M[\d .,\-MLHVAQCZ]+$/, key)
    }
  } else if (value && typeof value === 'object') {
    for (const [name, child] of Object.entries(value)) validate(child, name)
  }
}

/** Evaluate one coordinate of the emitted cubic at a parameter. @param {number[]} c @param {number} axis @param {number} t @returns {number} */
function evaluate(c, axis, t) {
  const u = 1 - t
  return c[axis] * u ** 3 + 3 * c[axis + 2] * t * u ** 2 + 3 * c[axis + 4] * u * t ** 2 + c[axis + 6] * t ** 3
}

/** Independently sample the actual SVG edge at a common longitudinal coordinate. @param {number[][]} curves @param {number} x @returns {number} */
function heightAt(curves, x) {
  const c = curves.find(row => x <= row[6]) ?? curves.at(-1)
  let lo = 0, hi = 1
  for (let j = 0; j < 35; j++) {
    const mid = (lo + hi) / 2
    if (evaluate(c, 0, mid) < x) lo = mid
    else hi = mid
  }
  return evaluate(c, 1, (lo + hi) / 2)
}

/** Recover the exact rounded SVG cubics, then prove ordering and test depth at 513 stations. @param {string} d @returns {void} */
function antiPinch(d) {
  const ops = d.match(/[A-Z][^A-Z]*/g)
  const numbers = ops.map(op => op.slice(1).trim().split(' ').map(Number))
  assert.equal(ops.map(op => op[0]).join(''), 'MCCCHCCVCCHCCCZ')
  const crown = [], belly = []
  let top = numbers[0], lower = numbers[0]
  for (let j = 0; j < 3; j++) {
    const c = [...top, ...numbers[j + 1]]
    const rev = numbers[13 - j]
    // SVG H inherits its ordinate from the preceding aft belly cubic.
    const endpoint = j === 2 ? [numbers[10][0], numbers[9][5]] : numbers[12 - j].slice(-2)
    const b = [...lower, ...rev.slice(2, 4), ...rev.slice(0, 2), ...endpoint]
    crown.push(c)
    belly.push(b)
    top = c.slice(-2)
    lower = b.slice(-2)
    for (let i = 2; i <= 6; i += 2) {
      assert.ok(c[i] >= c[i - 2] && b[i] >= b[i - 2], 'increasing abscissae')
      assert.ok(c[i + 1] <= c[i - 1] && b[i + 1] >= b[i - 1], 'monotone control ordinates')
    }
  }
  for (const edge of [crown, belly]) {
    const last = edge.at(-1)
    assert.equal(last[3], last[5])
    assert.equal(last[5], last[7])
    for (let k = 1; k < edge.length; k++) {
      const pre = edge[k - 1], next = edge[k]
      const slope = (pre[7] - pre[5]) / (pre[6] - pre[4])
      const tangent = (next[3] - next[1]) / (next[2] - next[0])
      assert.ok(Math.abs(slope - tangent) < 0.012, 'tangent match after SVG rounding')
    }
  }
  let previous = 0
  for (let i = 0; i <= 512; i++) {
    const x = numbers[0][0] + (top[0] - numbers[0][0]) * i / 512
    const depth = heightAt(belly, x) - heightAt(crown, x)
    assert.ok(depth >= previous - 1e-8, 'neck at ' + x)
    previous = depth
  }
}

/** Check a canonical path against the unchanged source object. @param {object} model @param {object} item @returns {void} */
function picked(model, item) {
  assert.ok(item.pick)
  assert.equal(item.pick.path, item.path)
  assert.match(item.path, /^model\.(frame_stations\.\d+|segments\.\d+(\.windows\.\d+|\.floor)?)$/)
  const source = item.path.split('.').reduce((row, key) => row[key], { model })
  assert.ok(source)
  if (item.role !== 'floor') assert.equal(source.id, item.pick.id)
}

for (const [name, expected] of Object.entries(cases)) {
  test(name + ' / elevation, identity, section, thumbnail and fairing', () => {
    const model = samples[name]
    const before = structuredClone(model)
    const result = buildCadBlueprint({ model })
    const { layoutClass, side, section, thumbnail } = result
    assert.equal(layoutClass, expected)
    assert.equal(result.viewBox, '0 0 960 320')
    assert.equal(section.viewBox, '0 0 520 340')
    assert.equal(thumbnail.viewBox, '0 0 220 68')
    assert.deepEqual(thumbnail, buildCadThumbnail(model))
    assert.equal(result.digest, computeCadDigest(model))
    assert.deepEqual(model, before)
    validate(result)
    antiPinch(side.hullPath)
    antiPinch(thumbnail.hullPath)
    assert.deepEqual(Object.keys(side.layers), ['oml', 'segments', 'frames', 'floor', 'windows', 'bulkheads', 'ruler'])
    assert.equal(side.frames.length, model.frame_stations.length)
    assert.equal(side.ruler.ticks.length, side.frames.length)
    assert.equal(side.segments.length, model.segments.length)
    assert.equal(side.bulkheads.length, 2)
    assert.equal(side.floor.length, model.segments.filter(s => s.floor.enabled).length)
    for (const item of [...side.frames, ...side.segments, ...side.windows, ...side.bulkheads, ...side.floor]) picked(model, item)
    for (const [i, segment] of model.segments.entries()) {
      for (const j of segment.windows.keys()) {
        assert.ok(side.windows.some(w => w.path === 'model.segments.' + i + '.windows.' + j))
      }
    }
    assert.ok(side.frames.every(f => f.yBot >= f.yTop))
    for (const role of ['hull', 'radome', 'tail_fin', 'h_stab', 'wing_box', ...(expected === 'fighter'
      ? ['dorsal_spine', 'delta_wing', 'nozzle'] : ['entry_door', 'cargo_bay', 'wing_root', 'nacelle'])]) {
      assert.ok(side.oml.some(item => item.role === role), role)
    }
    assert.equal(side.windows.some(w => w.role === 'canopy'), expected === 'fighter')
    assert.equal(side.windows.some(w => w.role === 'cabin_window'), expected !== 'fighter')
    assert.ok(!('section' in side) && !('frames' in section))
    assert.ok(section.outerPath && section.innerPath && section.flangePath && section.deckPath && section.bayPath)
    assert.equal(section.axes.length, 2)
    assert.equal(section.dimensions.length, 4)
    assert.ok(section.stringers.length >= 18)
    assert.equal(section.paths[0].fillRule, 'evenodd')
    if (expected === 'widebody') assert.equal(section.shape, 'double_bubble')
  })
}

test('blank, missing and incomplete stations do not invent editable rows', () => {
  for (const model of [blank, {}, { frame_stations: [{ id: 'a', x_m: -5 }] }]) {
    const result = buildCadBlueprint(model)
    validate(result)
    antiPinch(result.side.hullPath)
    assert.equal(result.side.frames.length, model.frame_stations?.length ?? 0)
    assert.equal(result.side.windows.filter(w => w.pick).length, 0)
  }
  assert.equal(buildCadBlueprint(blank).side.bulkheads.length, 2)
})

test('thermal perimeter changes cannot deform the OML, even across interpolated frames', () => {
  const original = buildCadBlueprint(base)
  const model = structuredClone(base)
  model.frame_stations.forEach((f, i) => { f.perimeter_m = i % 2 ? 0.2 : 75 })
  const modified = buildCadBlueprint(model)
  assert.equal(original.side.hullPath, modified.side.hullPath)
  assert.notEqual(original.digest, modified.digest)
  assert.equal(original.side.frames[1].x_m, 0.359)
  assert.deepEqual(original.side.ruler.ticks.filter(t => t.major).map(t => t.label), ['4', '11', '16', '23', '26'])
  assert.equal(original.side.bulkheads[0].label, '4 框前气密框')
  assert.equal(original.side.bulkheads[1].label, '26 框后气密框')
  assert.equal(original.side.windows.filter(w => w.role === 'cabin_window').length, 7)
})

test('segment bounds, pressure roles, order and overlapping sector picks', () => {
  const model = structuredClone(samples['preset:airliner-78'])
  const original = buildCadBlueprint(model)
  assert.deepEqual(original.side.bulkheads.map(b => b.label), ['2 框前气密框', '57 框后气密框'])
  assert.notEqual(original.side.segments[1].label.y, original.side.segments[2].label.y)
  const sector = buildCadBlueprint(model, { selectedSegmentId: model.segments[2].id })
  assert.equal(sector.section.segment_id, model.segments[2].id)
  assert.deepEqual(original.side, sector.side)
  assert.ok(sector.thumbnail.highlightPath)
  model.frame_stations[4].role = 'pressure_bulkhead_fwd'
  model.frame_stations.reverse()
  const moved = buildCadBlueprint(model)
  assert.equal(moved.side.bulkheads[0].frame_id, model.frame_stations.at(-5).id)
  for (const f of moved.side.frames) picked(model, f)
})

test('explicit section, floor, insulation, tail, wing, cargo and engine dimensions', () => {
  const model = structuredClone(base)
  model.airframe_envelope = { layout_class: 'twin_jet', width_m: 3, height_m: 2.5, cross_section_shape: 'ellipse',
    nose: { length_m: 4 }, tail: { length_m: 5, upsweep_ratio: 0.55 }, vertical_tail: { height_m: 1.1 },
    tail_config: 'conventional', engine_mount: 'none', wing_box: { start_frame_id: 'frame-11', end_frame_id: 'frame-16' },
    cargo_bay: { enabled: false } }
  model.segments[2].floor.position.height_m = 0.6
  model.segments[2].wall.net_skin.insulation.thickness_m = 0.0475
  const result = buildCadBlueprint(model, { selectedFrameId: 'frame-18' })
  assert.equal(result.layoutClass, 'twin_jet')
  assert.equal(result.meta.noseLength_m, 4)
  assert.equal(result.meta.tailLength_m, 5)
  assert.equal(result.thumbnail.nacellePath, '')
  assert.equal(result.section.shape, 'oval')
  assert.equal(result.section.width_m, 3)
  assert.equal(result.section.height_m, 2.5)
  assert.equal(result.section.insulation_mm, 47.5)
  assert.ok(Math.abs(result.section.floor_height_m - 0.6) < 1e-9)
  assert.equal(result.section.frame_id, 'frame-18')
  assert.equal(result.section.segment_id, 'C')
  assert.equal(result.section.zoneRole, 'underfloor')
  assert.equal(result.side.bays.length, 1)
  assert.equal(result.side.bays[0].x0, result.side.frames[7].svgX)
  assert.equal(result.side.bays[0].x1, result.side.frames[12].svgX)
  assert.equal(result.meta.tailConfig, 'conventional')
  antiPinch(result.side.hullPath)
})

test('layout aliases and explicit styles work on a two-frame model', () => {
  for (const [layout_class, expected] of Object.entries({ auto: 'bizjet', canopy: 'fighter', jet: 'bizjet',
    bizjet: 'bizjet', twin_jet: 'twin_jet', airliner: 'airliner', widebody: 'widebody', fighter: 'fighter' })) {
    const result = buildCadBlueprint({ ...blank, airframe_envelope: { layout_class } })
    assert.equal(result.layoutClass, expected)
    assert.ok(result.side.barrelEndX - result.side.barrelStartX > 300)
    validate(result)
    antiPinch(result.side.hullPath)
    antiPinch(result.thumbnail.hullPath)
  }
})

test('digest ignores object key order, material loads and revision but captures geometry', () => {
  const a = { ...base, airframe_envelope: { nose: { length_m: 3 }, layout_class: 'bizjet' } }
  const b = { ...base, airframe_envelope: { layout_class: 'bizjet', nose: { length_m: 3 } }, revision: 5, internal_loads: [] }
  assert.equal(computeCadDigest(a), computeCadDigest(b))
  b.airframe_envelope.nose.length_m = 3.2
  assert.notEqual(computeCadDigest(a), computeCadDigest(b))
  assert.deepEqual(buildCadBlueprint(a), buildCadBlueprint(a))
})

test('underfloor_feature on a disabled floor segment cannot move blueprint wingbox or cargo bay', () => {
  const baseline = buildCadBlueprint({ model: base })
  const mutated = structuredClone(base)
  mutated.segments[0].floor.enabled = false
  mutated.segments[0].underfloor_feature = 'wingbox_carrythrough'
  mutated.segments[1].floor.enabled = false
  mutated.segments[1].underfloor_feature = 'cargo_bay'
  const after = buildCadBlueprint({ model: mutated })
  assert.deepEqual(after.side.bays, baseline.side.bays)
})

test('source punctuation and geometry-only output', () => {
  for (const file of ['./cadEngine.js', './cadEngine.test.mjs']) {
    const text = readFileSync(new URL(file, import.meta.url), 'utf8')
    assert.ok(!text.includes(String.fromCharCode(183)))
    if (file.endsWith('.js')) assert.doesNotMatch(text, /#[a-f0-9]{3,8}\b|<(svg|path|g|text|line)\b/i)
  }
})

/** Report the steady-state median across repeated batches to exclude GC outliers. @param {Function} build @param {object[]} models @returns {number} */
function benchmark(build, models) {
  const timings = []
  for (let i = 0; i < 37; i++) {
    const t = performance.now()
    for (const model of models) build(model)
    if (i >= 12) timings.push(performance.now() - t)
  }
  return timings.sort((a, b) => a - b)[12]
}

test('steady-state five-aircraft, individual and thumbnail CPU budgets', t => {
  const models = Object.values(samples)
  const all = benchmark(buildCadBlueprint, models)
  const single = Math.max(...models.map(m => benchmark(buildCadBlueprint, [m])))
  const card = Math.max(...models.map(m => benchmark(buildCadThumbnail, [m])))
  t.diagnostic('median ms - batch ' + all.toFixed(3) + ', slowest aircraft ' + single.toFixed(3) + ', slowest card ' + card.toFixed(3))
  assert.ok(all < 15, 'five-aircraft batch ' + all)
  assert.ok(single < 2, 'single draft ' + single)
  assert.ok(card < 0.2, 'card ' + card)
})
