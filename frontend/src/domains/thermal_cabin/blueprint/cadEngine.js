/**
 * Orthographic drafts in SVG user units. Model abscissae and dimensions are SI.
 * Paths are data only. Draw side.layers in insertion order, clip segment fills to
 * side.hullPath and use evenodd for compound rings. Selection leaves side unchanged.
 * @typedef {Record<string, any>} Row
 * @typedef {{selectedFrameId?:string, selectedSegmentId?:string}} Selection
 * @typedef {number[]} Curve Cubic coordinates [x0,y0,x1,y1,x2,y2,x3,y3].
 */

const TAU = 2 * Math.PI
const SIDE = '0 0 960 320'
const layouts = {
  bizjet:    { diameter: 2.36, nose: 0.205, tail: 0.31, height: 94, fin: 1.12 },
  airliner:  { diameter: 3.65, nose: 0.155, tail: 0.245, height: 79, fin: 1.29 },
  widebody:  { diameter: 5.86, nose: 0.143, tail: 0.235, height: 85, fin: 1.24 },
  fighter:   { diameter: 1.56, nose: 0.73, tail: 0.77, height: 62, fin: 1.48 },
  twin_jet:  { diameter: 2.55, nose: 0.21, tail: 0.32, height: 91, fin: 1.1 },
}

/** Bound a drawing parameter. @param {number} n @param {number} lo @param {number} hi @returns {number} */
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n))
/** Read a finite SI number. @param {unknown} value @param {number} fallback @returns {number} */
const num = (value, fallback) => Number.isFinite(value) ? Number(value) : fallback
/** Supply missing positive dimensions. @param {number} value @param {number} fallback @returns {number} */
const pos = (value, fallback) => num(value, 0) > 0 ? value : fallback
/** Round only at serialization. @param {number} value @returns {number} */
const q = value => Math.round(value * 1000) / 1000
/** Serialize a coordinate pair. @param {number} x @param {number} y @returns {string} */
const pt = (x, y) => q(x) + ' ' + q(y)
/** Serialize a line. @param {number} x @param {number} y @param {number} u @param {number} v @returns {string} */
const line = (x, y, u, v) => 'M' + pt(x, y) + 'L' + pt(u, v)
/** Make a semantic path. @param {string} role @param {string} d @param {Row} [extra] @returns {Row} */
const shape = (role, d, extra) => ({ role, d, ...extra })
/** Recover the editable aircraft. @param {Row} project @returns {Row} */
const aircraft = project => project?.model ?? project ?? {}
/** Resolve optional feature switches. @param {Row|boolean} field @returns {boolean} */
const enabled = field => field !== false && field?.enabled !== false

/** Draw a round-cornered door, light or bay. @param {number} x @param {number} y @param {number} w @param {number} h @param {number} radius @returns {string} */
function rect(x, y, w, h, radius) {
  const r = Math.min(radius, w / 2, h / 2)
  return 'M' + pt(x + r, y) + 'H' + q(x + w - r) + 'Q' + pt(x + w, y) + ' ' + pt(x + w, y + r)
    + 'V' + q(y + h - r) + 'Q' + pt(x + w, y + h) + ' ' + pt(x + w - r, y + h)
    + 'H' + q(x + r) + 'Q' + pt(x, y + h) + ' ' + pt(x, y + h - r)
    + 'V' + q(y + r) + 'Q' + pt(x, y) + ' ' + pt(x + r, y) + 'Z'
}

/** Classify a model without relying on preset IDs. @param {Row} m @param {Row} env @param {number} length @returns {string} */
function classify(m, env, length) {
  const type = env.layout_class
  if (Object.hasOwn(layouts, type)) return type
  if (type === 'canopy') return 'fighter'
  if (type === 'jet') return 'bizjet'
  if (/超声速|单座|fighter|supersonic/i.test(m.name) ||
      m.segments?.some(s => s.windows?.some(w => /canopy|座舱罩/i.test(w.id + w.name)))) return 'fighter'
  if (/宽体|widebody/i.test(m.name) || env.cross_section_shape === 'double_bubble' ||
      pos(env.width_m ?? env.max_width_m ?? env.diameter_m, 0) > 5) return 'widebody'
  return length > 19 || /客机|airliner/i.test(m.name) ? 'airliner' : 'bizjet'
}

/**
 * Integrate station spacings in physical order, retaining original JSON indices.
 * Explicit station roles take precedence over the union of pressure segment bounds.
 * @param {Row} m @returns {Row}
 */
function resolve(m) {
  const env = m.airframe_envelope ?? {}
  const frames = (m.frame_stations ?? []).map((row, i) => ({ row, i, x: 0 }))
  frames.sort((a, b) => num(a.row.order, a.i) - num(b.row.order, b.i))
  const byId = new Map()
  let x = num(m.reference_datum_m, 0)
  for (const f of frames) {
    const r = f.row
    f.x = num(r.x_m, x)
    byId.set(r.id, f.x)
    x = f.x + pos(r.spacing_to_next_m, pos(r.interpolated_spacing_m, 0.5))
  }
  const first = frames[0]?.x ?? 0
  const last = frames.at(-1)?.x ?? first
  const segments = (m.segments ?? []).map((row, i) => {
    const b = row.bounds ?? row
    const x0 = byId.get(b.start_frame_id) ?? num(b.x0_m, first)
    const x1 = byId.get(b.end_frame_id) ?? num(b.x1_m, last)
    return { row, i, x0: Math.min(x0, x1), x1: Math.max(x0, x1) }
  })
  const pressure = segments.filter(s => !['radome', 'tail_cone'].includes(s.row.role) && s.x1 > s.x0)
  /** Locate a semantic frame in SI coordinates. @param {string} role @returns {number|undefined} */
  const station = role => frames.find(f => (f.row.role ?? f.row.station_role) === role)?.x
  let start = byId.get(env.forward_bulkhead_frame_id) ?? station('pressure_bulkhead_fwd')
    ?? (pressure.length ? Math.min(...pressure.map(s => s.x0)) : first)
  let end = byId.get(env.aft_bulkhead_frame_id) ?? station('pressure_bulkhead_aft')
    ?? (pressure.length ? Math.max(...pressure.map(s => s.x1)) : last)
  if (end <= start) {
    start = first
    end = first + pos(last - first, 10)
  }
  const length = end - start
  const layoutClass = classify(m, env, length)
  const spec = layouts[layoutClass]
  const fighter = layoutClass === 'fighter'
  const rear = ['bizjet', 'twin_jet'].includes(layoutClass)
  const mount = !env.engine_mount || env.engine_mount === 'auto'
    ? (fighter ? 'internal' : rear ? 'aft-fuselage' : 'underwing') : env.engine_mount
  const tTail = env.tail_config === 't-tail' || (rear && (!env.tail_config || env.tail_config === 'auto'))
  const shapeName = env.cross_section_shape ?? (layoutClass === 'widebody' ? 'double_bubble' : fighter ? 'oval' : 'circle')
  const sectionShape = shapeName === 'ellipse' ? 'oval' : shapeName
  const width = pos(env.width_m ?? env.max_width_m ?? env.diameter_m, spec.diameter)
  const height = sectionShape === 'circle' ? width : pos(env.height_m ?? env.max_height_m, width * (sectionShape === 'oval' ? 0.85 : 1.08))
  // Keep schematic proportions even when a short study covers only one bay.
  const nose = Math.max(start - first, pos(env.nose?.length_m ?? env.nose_length_m, length * spec.nose))
  const tail = Math.max(last - end, pos(env.tail?.length_m ?? env.tail_length_m, length * spec.tail))
  const a = { m, env, frames, segments, byId, start, end, length, nose, tail, spec, width, height,
    layoutClass, sectionShape, fighter, mount, tTail }
  return { ...a, wingSpan: bay(a, true), cargoSpan: bay(a, false) }
}

/** Evaluate a cubic coordinate. @param {Curve} c @param {number} k @param {number} t @returns {number} */
function bez(c, k, t) {
  const u = 1 - t
  return u ** 3 * c[k] + 3 * u * t * (u * c[k + 2] + t * c[k + 4]) + t ** 3 * c[k + 6]
}

/** Invert a monotone cubic in x. @param {Curve} c @param {number} x @returns {number} */
function ordinate(c, x) {
  if (x <= c[0]) return c[1]
  if (x >= c[6]) return c[7]
  let a = 0, b = 1
  for (let i = 0; i < 26; i++) {
    const t = (a + b) / 2
    if (bez(c, 0, t) < x) a = t
    else b = t
  }
  return bez(c, 1, (a + b) / 2)
}

/** Serialize a cubic in either traversal direction. @param {Curve} c @param {boolean} [back] @returns {string} */
function cubic(c, back = false) {
  return back ? 'C' + pt(c[4], c[5]) + ' ' + pt(c[2], c[3]) + ' ' + pt(c[0], c[1])
    : 'C' + pt(c[2], c[3]) + ' ' + pt(c[4], c[5]) + ' ' + pt(c[6], c[7])
}

/**
 * Ordered Bezier ordinates guarantee a nondecreasing nose depth. Adjacent
 * handles are collinear, and the last three ordinates at each barrel join
 * coincide, giving zero curvature there. Thermal perimeters never enter.
 * @param {Row} a @param {boolean} mini @returns {Row}
 */
function profile(a, mini) {
  const { start, end, length, nose, tail, fighter, spec, env } = a
  const scale = (mini ? 201 : 831) / (nose + length + tail)
  const left = mini ? 6 : 48
  /** Project a world station. @param {number} x @returns {number} */
  const X = x => left + (x - start + nose) * scale
  const f = X(start), b = X(end), right = X(end + tail)
  const n = f - left, t = right - b
  const h = clamp(spec.height * a.height / spec.diameter, 51, 96) * (mini ? 0.226 : 1)
  const top = (mini ? 39 : 163) - h * 0.5, bot = top + h
  const tip = top + h * clamp(num(env.nose?.tip_height_ratio, fighter ? 0.64 : 0.76), 0.6, 0.88)
  const seam = left + n * clamp(num(env.nose?.radome_ratio, fighter ? 0.52 : 0.32), 0.2, 0.55)
  const u = seam - left, v = f - seam
  const y = tip - h * (fighter ? 0.31 : 0.29)
  const z = tip + (bot - tip) * (fighter ? 0.55 : 0.76)
  const ramp = seam + v * 0.57
  const crown = [
    [left, tip, left + (fighter ? u * 0.32 : 0), tip - h * 0.1, seam - 0.29 * u, y + h * 0.06, seam, y],
    [seam, y, seam + 0.29 * u, y - h * 0.06, ramp - v * 0.16, top + h * 0.17, ramp, top + h * 0.085],
    [ramp, top + h * 0.085, ramp + v * 0.16, top, f - v * 0.13, top, f, top],
  ]
  const belly = [
    [left, tip, left + (fighter ? u * 0.32 : 0), tip + (bot - tip) * 0.35, seam - u * 0.28, z - (bot - tip) * 0.1, seam, z],
    [seam, z, seam + u * 0.28, z + (bot - tip) * 0.1, f - v * 0.39, bot, f - v * 0.24, bot],
    [f - v * 0.24, bot, f - v * 0.16, bot, f - v * 0.08, bot, f, bot],
  ]
  const rise = clamp(num(env.tail?.upsweep_ratio, fighter ? 0.23 : 0.67), 0.12, 0.83)
  const lower = bot - h * rise
  const upper = Math.max(top + h * 0.04, lower - h * (fighter ? 0.57 : 0.098))
  /** Fair an aft contour into the barrel. @param {number} base @param {number} target @returns {Curve[]} */
  const aft = (base, target) => {
    const mid = base + (target - base) * 0.31
    return [[b, base, b + t * 0.1, base, b + t * 0.22, base, b + t * 0.43, mid],
      [b + t * 0.43, mid, b + t * 0.64, mid * 2 - base, right - t * 0.05, target, right, target]]
  }
  const upperAft = aft(top, upper), lowerAft = aft(bot, lower)
  const hullPath = 'M' + pt(left, tip) + cubic(crown[0]) + cubic(crown[1]) + cubic(crown[2])
    + 'H' + q(b) + cubic(upperAft[0]) + cubic(upperAft[1]) + 'V' + q(lower)
    + cubic(lowerAft[1], true) + cubic(lowerAft[0], true) + 'H' + q(f)
    + cubic(belly[2], true) + cubic(belly[1], true) + cubic(belly[0], true) + 'Z'
  const nosePath = 'M' + pt(left, tip) + cubic(crown[0]) + 'Q' + pt(seam + n * 0.035, (y + z) / 2)
    + ' ' + pt(seam, z) + cubic(belly[0], true) + 'Z'
  /** Intersect an edge with a vertical plane. @param {number} x @param {Curve[]} fore @param {Curve[]} rear @param {number} flat @returns {number} */
  const yAt = (x, fore, rear, flat) => x < f ? ordinate(fore.find(c => x <= c[6]) ?? fore[2], x)
    : x > b ? ordinate(x <= rear[0][6] ? rear[0] : rear[1], x) : flat
  /** Obtain local skin extents. @param {number} x @returns {Row} */
  const at = x => ({ yTop: yAt(x, crown, upperAft, top), yBot: yAt(x, belly, lowerAft, bot) })
  return { X, left, right, f, b, h, top, bot, n, t, seam, tip, upper, lower, hullPath, nosePath, at, scale,
    curves: { crown, belly, upperAft, lowerAft } }
}

/** Resolve an underfloor interval in metres for both projections. @param {Row} a @param {boolean} wing @returns {number[]} */
function bay(a, wing) {
  const config = (wing ? a.env.wing_box : a.env.cargo_bay) ?? {}
  const floorEnabledFor = s => a.m.floor_enabled !== false && s.row.floor?.enabled !== false
  const owner = a.segments.find(s => config.segment_id ? s.row.id === config.segment_id : (wing
    ? floorEnabledFor(s) && (s.row.underfloor_feature === 'wingbox_carrythrough' || s.row.floor?.adjacent?.temp_mode === 'wingbox')
    : (floorEnabledFor(s) && s.row.underfloor_feature === 'cargo_bay')
      || (s.x0 > a.start + a.length * 0.63 && /cargo|货舱|行李/.test(s.row.id + s.row.name))))
  const start = a.byId.get(config.start_frame_id) ?? num(config.x0_m ?? config.start_m, owner?.x0 ?? a.start + a.length * (wing ? 0.38 : 0.79))
  const end = a.byId.get(config.end_frame_id) ?? num(config.x1_m ?? config.end_m, config.length_m > 0
    ? start + config.length_m : owner?.x1 ?? a.start + a.length * (wing ? 0.66 : 0.973))
  return [clamp(start, a.start, a.end), clamp(end, a.start, a.end)]
}

/** Construct swept surfaces in local chord coordinates. @param {Row} a @param {Row} p @returns {Row} */
function surfaces(a, p) {
  const { env, fighter, tTail, mount } = a
  const { top, bot, h, f, b, right, t, scale, upper, lower } = p
  const fin = env.vertical_tail ?? {}
  const finH = clamp(pos(fin.height_m, 0) * scale || h * a.spec.fin, 0.32 * h, top - h * 0.094)
  const cap = top - finH
  const sweep = clamp(num(fin.sweep_deg, fighter ? 49 : 38), 12, 64)
  const toe = b - (fighter ? 0.13 : 0.085) * (b - f)
  const apex = clamp(toe + Math.tan(sweep * Math.PI / 180) * finH + 0.25 * t, b + 0.29 * t, b + 0.7 * t)
  const capEnd = Math.min(right, apex + (pos(fin.tip_chord_m, 0) * scale || 0.29 * t))
  const tail = 'M' + pt(toe, top) + 'C' + pt(b + 0.15 * t, top - 0.055 * h) + ' '
    + pt(b + 0.15 * t, top - 0.04 * h) + ' ' + pt(apex - 0.07 * t, cap + 0.105 * finH)
    + 'Q' + pt(apex - 0.026 * t, cap) + ' ' + pt(apex + 0.05 * t, cap)
    + 'H' + q(capEnd) + 'L' + pt(right - 0.14 * t, upper + h * 0.03) + 'Z'
  const stabY = tTail ? cap + h * 0.037 : upper + h * 0.05
  const stabX = tTail ? apex - 0.025 * t : right - t * 0.54
  const stabEnd = right + Math.min(t * 0.092, h * 0.45)
  const stab = 'M' + pt(stabX, stabY) + 'Q' + pt(stabX + t * 0.09, stabY - h * 0.1)
    + ' ' + pt(stabEnd, stabY - h * 0.028) + 'Q' + pt(stabX, stabY + h * 0.14) + ' ' + pt(stabX, stabY) + 'Z'
  const [w0, w1] = a.wingSpan.map(p.X)
  const root = fighter ? f + (b - f) * 0.16 : w0 - (b - f) * 0.066
  const chord = fighter ? right - root - t * 0.16 : Math.max((b - f) * 0.23, w1 - root + (b - f) * 0.08)
  /** Project a wing coordinate. @param {number} x @param {number} y @returns {string} */
  const wingPoint = (x, y) => pt(root + chord * x, top + h * y)
  const wing = fighter
    ? 'M' + wingPoint(0, 0.61) + 'L' + wingPoint(0.92, 0.4) + 'L' + wingPoint(1, 0.44)
      + 'L' + wingPoint(0.75, 0.59) + 'Q' + wingPoint(0.43, 0.69) + ' ' + wingPoint(0, 0.61) + 'Z'
    : 'M' + wingPoint(0.13, 0.875) + 'Q' + wingPoint(0.14, 0.82) + ' ' + wingPoint(0.29, 0.8)
      + 'L' + wingPoint(0.83, 0.62) + 'L' + wingPoint(0.974, 0.41) + 'L' + wingPoint(1, 0.41)
      + 'L' + wingPoint(0.92, 0.69) + 'L' + wingPoint(0.55, 0.89)
      + 'Q' + wingPoint(0.16, 1.01) + ' ' + wingPoint(0.13, 0.875) + 'Z'
  const fairing = 'M' + wingPoint(0, 0.93) + 'C' + wingPoint(0.04, 0.64) + ' ' + wingPoint(0.75, 0.65)
    + ' ' + wingPoint(0.97, 0.91) + 'C' + wingPoint(1.08, 1.1) + ' ' + wingPoint(0, 1.16) + ' ' + wingPoint(0, 0.93) + 'Z'
  let nacelle = '', detail = ''
  if (mount === 'aft-fuselage' || mount === 'underwing') {
    const aft = mount === 'aft-fuselage'
    const width = Math.min(h * (aft ? 1.31 : 1.48), (b - f) * 0.34)
    const x = aft ? b - width * 0.76 : root + chord * 0.15 - width * 0.56
    const y = aft ? top + 0.307 * h : bot + 0.096 * h
    /** Project a nacelle coordinate. @param {number} u @param {number} v @returns {string} */
    const ep = (u, v) => pt(x + width * u, y + v * h * (aft ? 0.43 : 0.49))
    nacelle = 'M' + ep(0, -0.35) + 'C' + ep(0, -0.59) + ' ' + ep(0.56, -0.56) + ' ' + ep(0.91, -0.23)
      + 'L' + ep(0.91, 0.25) + 'C' + ep(0.57, 0.52) + ' ' + ep(0, 0.61) + ' ' + ep(0, 0.35) + 'Z'
    detail = 'M' + ep(0.105, -0.47) + 'Q' + ep(0.14, 0) + ' ' + ep(0.105, 0.46)
      + 'M' + ep(0.91, -0.1) + 'L' + ep(1.09, 0.055) + 'L' + ep(0.91, 0.14)
  } else if (fighter && mount !== 'none') {
    const tip = right + Math.min(t * 0.135, h * 0.67)
    nacelle = 'M' + pt(right, upper) + 'L' + pt(tip, upper + h * 0.054) + 'V' + q(lower - h * 0.054) + 'L' + pt(right, lower) + 'Z'
    for (let i = 1; i <= 4; i++) detail += line(right, upper + (lower - upper) * i / 5, tip, upper + (lower - upper) * i / 5)
  }
  return { tail: enabled(fin) ? tail : '', stab: enabled(env.horizontal_tail) ? stab : '', wing, fairing,
    nacelle, detail, w0, w1, cap, apex, capEnd, wingPoint }
}

/** Position model glazing, using one pick per visible instance. @param {Row} a @param {Row} p @param {boolean} mini @returns {Row[]} */
function glazing(a, p, mini) {
  const { f, b, top, h, n, X } = p
  const panes = [], cabin = []
  for (const s of a.segments) {
    const ws = s.row.windows ?? []
    const cockpit = s.row.role === 'cockpit' || /cockpit|驾驶舱/i.test(s.row.id + s.row.name + s.row.zone_id)
    const groups = []
    let total = 0
    for (let i = 0; i < ws.length; i++) {
      const w = ws[i]
      const count = clamp(Math.floor(num(w.count, 1)), 0, 240)
      if (!count) continue
      const path = 'model.segments.' + s.i + '.windows.' + i
      const pick = { kind: 'window', path, id: w.id, segment_id: s.row.id, window_id: w.id }
      const item = { path, pick, name: w.name, segment_id: s.row.id, window_id: w.id, count }
      if (cockpit || /windshield|canopy|风挡|座舱罩/i.test(w.id + w.name)) panes.push(item)
      else if (!a.fighter) {
        groups.push(item)
        total += count
      }
    }
    if (!total) continue
    const lo = Math.max(f + Math.min(h * 0.63, (b - f) * 0.13), X(s.x0))
    const hi = Math.min(b, X(s.x1))
    if (hi <= lo) continue
    const stride = mini ? Math.max(1, Math.ceil(total / ((hi - lo) / 3.4))) : 1
    const pitch = (hi - lo) / total, w = Math.min(pitch * stride * 0.57, h * 0.11)
    const height = Math.min(h * 0.17, w * 1.8)
    let j = 0
    for (const group of groups) {
      for (let i = 0; i < group.count; i++, j++) {
        if (j % stride) continue
        const x = lo + (j + Math.min(stride, total - j) / 2) * pitch
        const y = top + h * 0.397
        const d = rect(x - w / 2, y - height / 2, w, height, 0.45 * w)
        cabin.push(shape('cabin_window', d, { ...group, id: group.path + ':' + i, x, y }))
      }
    }
  }
  if (!panes.length) panes.push({})
  const windows = []
  if (a.fighter) {
    const length = Math.min((b - f) * 0.63, h * 3.25)
    /** Project a canopy coordinate. @param {number} u @param {number} v @returns {string} */
    const cp = (u, v) => pt(f + length * (u - 0.19), top + h * v)
    const front = panes.find(w => /windshield|风挡/.test(w.window_id + w.name))
    const bubble = panes.find(w => w !== front) ?? panes[0]
    windows.push(shape('windshield', 'M' + cp(0, 0.108) + 'Q' + cp(0.13, -0.28) + ' ' + cp(0.32, -0.422)
      + 'L' + cp(0.36, 0.064) + 'Z', { ...front, id: 'windshield' }))
    windows.push(shape('canopy', 'M' + cp(0.335, -0.432) + 'C' + cp(0.55, -0.61) + ' '
      + cp(0.77, -0.37) + ' ' + cp(1, 0.032) + 'L' + cp(0.374, 0.064) + 'Z', { ...bubble, id: 'canopy' }))
  } else {
    if (panes.length === 1 && !panes[0].pick) panes.push({})
    const width = n * 0.421 / panes.length
    for (let i = 0; i < panes.length; i++) {
      const x = f - 0.48 * n + i * width
      const l = x + width * (i === 0 ? 0.53 : 0.19), r = x + width * 1.055
      const d = 'M' + pt(x, top + h * 0.428) + 'L' + pt(l, Math.max(top + h * 0.205, p.at(l).yTop + h * 0.035))
        + 'L' + pt(r, Math.max(top + h * 0.21, p.at(r).yTop + h * 0.035))
        + 'L' + pt(x + width * 0.913, top + h * (i === 0 ? 0.409 : 0.455)) + 'Z'
      windows.push(shape('windshield', d, { ...panes[i], id: 'windshield:' + i }))
    }
  }
  return windows.concat(cabin)
}

/** Draw only the reduced set of rail features. @param {Row} a @param {Selection} options @returns {Row} */
function miniature(a, options) {
  const p = profile(a, true), s = surfaces(a, p)
  const selected = a.segments.find(item => item.row.id === options.selectedSegmentId)
  return { viewBox: '0 0 220 68', layoutClass: a.layoutClass, hullPath: p.hullPath, nosePath: p.nosePath,
    tailPath: s.tail + s.stab, wingPath: s.wing, nacellePath: s.nacelle,
    windowPaths: glazing(a, p, true).map(w => w.d),
    bulkheadLines: [p.f, p.b].map(x => line(x, p.top, x, p.bot)),
    highlightPath: selected ? rect(p.X(selected.x0), p.top, (selected.x1 - selected.x0) * p.scale, p.h, 0) : '' }
}

/** Build a standalone card without drafting stations or a section. @param {Row} project @param {Selection} [options] @returns {Row} */
export function buildCadThumbnail(project, options = {}) {
  return miniature(resolve(aircraft(project)), options)
}

/** Map deck height above the keel to a normalized ordinate. @param {Row} a @param {Row} [segment] @returns {number} */
function deckRatio(a, segment) {
  const height = segment?.floor?.position?.height_m ?? a.env.floor_height_m
  return 1 - clamp(num(height, a.height * (a.fighter ? 0.19 : 0.295)) / a.height, 0.13, 0.53)
}

/** Project station, segment and ruler primitives with editable identities. @param {Row} a @param {Row} p @returns {Row} */
function stations(a, p) {
  const { X, at, f, b, h, top, bot } = p
  const majors = new Set([a.start, a.end])
  const labels = new Map()
  const segments = a.segments.map(({ row, i, x0, x1 }) => {
    const svgX0 = X(x0), svgX1 = X(x1)
    const path = 'model.segments.' + i
    majors.add(x0)
    majors.add(x1)
    const lane = labels.get(x0) ?? 0
    labels.set(x0, lane + 1)
    const name = row.name ?? row.id
    const label = { x: (svgX0 + svgX1) / 2, y: top - 19 - lane * 18, text: name.replace(/绝热外壁段|（.*框.*）/g, '') }
    const pick = { kind: 'segment', id: row.id, segment_id: row.id, path }
    return shape('segment', rect(svgX0, top, svgX1 - svgX0, h, 0), { id: row.id, name, zone_id: row.zone_id,
      x0, x1, svgX0, svgX1, yTop: top, yBot: bot, label, path, pick })
  })
  const frames = a.frames.map(({ row, i, x }) => {
    const svgX = X(x), { yTop, yBot } = at(svgX)
    const path = 'model.frame_stations.' + i
    const segment = segments.find(s => x >= s.x0 && x < s.x1) ?? segments.find(s => x === s.x1)
    const segment_id = segment?.id ?? null
    const pick = { kind: 'frame', id: row.id, frame_id: row.id, segment_id, path }
    return shape('frame', line(svgX, yTop, svgX, yBot), { id: row.id, frame_id: row.id, label: String(row.label ?? row.id ?? i),
      x_m: x, svgX, yTop, yBot, perimeter_m: num(row.perimeter_m, null), segment_id, path, pick })
  })
  const bulkheads = []
  for (const [x, suffix, role] of [[a.start, ' 框前气密框', 'bulkhead_fwd'], [a.end, ' 框后气密框', 'bulkhead_aft']]) {
    const frame = frames.find(r => r.x_m === x)
    if (!frame) continue
    bulkheads.push({ ...frame, role, dash: '5 4', label: frame.label + suffix,
      labelX: frame.svgX, labelY: role === 'bulkhead_fwd' ? top - 55 : bot + 34,
      d: line(frame.svgX, top - (role === 'bulkhead_fwd' ? 47 : 7), frame.svgX, bot + (role === 'bulkhead_aft' ? 21 : 6)),
      pick: { ...frame.pick, kind: 'bulkhead' } })
  }
  const floor = []
  for (const s of a.segments) {
    if (a.m.floor_enabled === false || !s.row.floor || s.row.floor.enabled === false) continue
    const x0 = Math.max(f, X(s.x0)), x1 = Math.min(b, X(s.x1))
    if (x1 <= x0) continue
    const y = top + h * deckRatio(a, s.row)
    const path = 'model.segments.' + s.i + '.floor'
    floor.push(shape('floor', line(x0, y, x1, y), { id: s.row.id, path, x0, x1, y,
      pick: { kind: 'floor', id: s.row.id, segment_id: s.row.id, path } }))
  }
  const y = 269
  const ticks = frames.map(r => {
    const major = majors.has(r.x_m)
    return shape(major ? 'major_tick' : 'minor_tick', line(r.svgX, y, r.svgX, y - (major ? 12 : 6)),
      { major, x: r.svgX, y: y + 15, label: major ? r.label : '', frame_id: r.id })
  })
  const ruler = { y, ticks, x0: f, x1: b, length_m: a.length, label: a.length.toFixed(2) + ' m',
    labelX: (f + b) / 2, labelY: 306, d: line(p.left, y, p.right, y),
    dimensionPath: line(f, 302, (f + b) / 2 - 36, 302) + line((f + b) / 2 + 36, 302, b, 302)
      + line(f, 297, f, 307) + line(b, 297, b, 307) }
  return { frames, segments, bulkheads, floor, ruler }
}

/** Assemble the elevation only. Labels carry separate leader paths. @param {Row} a @param {Row} p @param {Row} s @returns {Row} */
function elevation(a, p, s) {
  const { f, b, h, top, bot, seam, left, hullPath } = p
  const { frames, segments, bulkheads, floor, ruler } = stations(a, p)
  const windows = glazing(a, p, false)
  const oml = []
  const callouts = []
  if (s.tail) {
    oml.push(shape('tail_fin', s.tail))
    oml.push(shape('rudder', line(s.apex + (s.capEnd - s.apex) * 0.7, s.cap + h * 0.105, p.right - p.t * 0.3, p.upper - h * 0.05)))
  }
  oml.push(shape('hull', hullPath))
  if (s.stab) oml.push(shape('h_stab', s.stab))
  if (enabled(a.env.nose?.radome)) {
    oml.push(shape('radome', p.nosePath, { hatch: 'radome' }))
    const x = (left + seam) / 2
    callouts.push({ role: 'radome', text: '雷达罩', x: Math.max(58, x), y: 240, d: line(x, p.tip, x + 8, 224) })
  }
  if (a.fighter) {
    oml.push(shape('dorsal_spine', 'M' + pt(f + (b - f) * 0.26, top + 2) + 'Q' + pt(f + (b - f) * 0.4, top - h * 0.26)
      + ' ' + pt(b + 0.2 * p.t, top - h * 0.045) + 'L' + pt(b, top + 2) + 'Z'))
    oml.push(shape('intake', 'M' + pt(f + 0.18 * (b - f), top + h * 0.42) + 'L' + pt(f + 0.49 * (b - f), top + h * 0.62)
      + 'L' + pt(f + 0.24 * (b - f), bot - h * 0.11) + 'Z'))
  } else {
    const doorW = Math.min(h * 0.295, (b - f) * 0.067)
    oml.push(shape('entry_door', rect(f + doorW * 0.53, top + h * 0.11, doorW, h * 0.72, doorW * 0.18)))
    oml.push(shape('wing_fairing', s.fairing))
  }
  const bays = []
  const [c0, c1] = a.cargoSpan.map(p.X)
  for (const [role, label, x0, x1, config] of [
    ['wing_box', '中央翼盒', s.w0, s.w1, a.env.wing_box], ['cargo_bay', '下方货舱', c0, c1, a.env.cargo_bay],
  ]) {
    if (x1 <= x0 || !enabled(config) || (a.fighter && role === 'cargo_bay' && !config)) continue
    const y = top + h * deckRatio(a), x = (x0 + x1) / 2
    const wing = role === 'wing_box'
    const d = rect(x0, y, x1 - x0, (bot - y) * (wing ? 0.955 : 0.77), wing ? 1 : 5)
    const feature = shape(role, d, { x0, x1, label, hatch: wing ? 'wing_box' : null })
    bays.push(feature)
    oml.push(feature)
    const labelX = a.mount === 'underwing' && wing ? x1 - (x1 - x0) * 0.23 : x
    callouts.push({ role, text: label, x: labelX, y: 242, d: line(labelX - 5, bot - 5, labelX, 228) })
  }
  oml.push(shape(a.fighter ? 'delta_wing' : 'wing_root', s.wing))
  if (!a.fighter) {
    const wp = s.wingPoint
    oml.push(shape('flaps', 'M' + wp(0.33, 0.88) + 'L' + wp(0.86, 0.69)
      + 'M' + wp(0.56, 0.807) + 'L' + wp(0.65, 0.843) + 'M' + wp(0.69, 0.75) + 'L' + wp(0.77, 0.772)))
  }
  if (s.nacelle) oml.push(shape(a.fighter ? 'nozzle' : 'nacelle', s.nacelle), shape('engine_detail', s.detail))
  const layers = { oml, segments, frames, floor, windows, bulkheads, ruler: [
    shape('baseline', ruler.d), ...ruler.ticks, shape('dimension', ruler.dimensionPath),
  ] }
  return { viewBox: SIDE, hullPath, oml, windows, segments, frames, floor, bulkheads, ruler, layers, bays, callouts,
    glazing: windows.filter(w => w.role !== 'cabin_window'), curves: p.curves,
    noseX: left, barrelStartX: f, barrelEndX: b, tailX: p.right, yTop: top, yBot: bot }
}

/**
 * Unit oval or two intersecting elliptical lobes. Both arcs meet at the same
 * half chord. Arc-length samples supply equidistant stringers and a scale for
 * matching the selected thermal perimeter independently of elevation.
 * @param {boolean} double @param {number} ratio @returns {Row}
 */
function contour(double, ratio) {
  const seam = 0.22, cy = -0.16, ry = 0.84, low = 0.46, lowerRy = 0.54
  const alpha = Math.asin((seam - cy) / ry), beta = Math.asin((low - seam) / lowerRy)
  const chord = Math.cos(alpha), lowerRx = chord / Math.cos(beta)
  const arcs = double ? [[1, ry, cy, Math.PI - alpha, TAU + alpha], [lowerRx, lowerRy, low, -beta, Math.PI + beta]]
    : [[1, 1, 0, -Math.PI / 2, 1.5 * Math.PI]]
  const samples = []
  let length = 0
  for (const [rx, ry0, center, start, end] of arcs) {
    for (let i = 0; i <= 192; i++) {
      const angle = start + i * (end - start) / 192
      const x = rx * Math.cos(angle), y = (center + ry0 * Math.sin(angle)) * ratio
      const last = samples.at(-1)
      if (last) length += Math.hypot(x - last.x, y - last.y)
      samples.push({ x, y, length })
    }
  }
  // Correct polygonal chord bias for a circular section.
  if (!double && ratio === 1) length = TAU
  /** Serialize both skin arcs. @param {number} cx @param {number} center @param {number} rx @param {number} ry0 @returns {string} */
  const path = (cx, center, rx, ry0) => {
    const dx = double ? chord * rx : rx, y = center + (double ? seam * ry0 : 0)
    return 'M' + pt(cx - dx, y) + 'A' + pt(rx, double ? ry * ry0 : ry0) + ' 0 1 1 ' + pt(cx + dx, y)
      + 'A' + pt(double ? lowerRx * rx : rx, double ? lowerRy * ry0 : ry0) + ' 0 1 1 ' + pt(cx - dx, y) + 'Z'
  }
  /** Solve the local deck chord. @param {number} y @returns {number} */
  const halfWidth = y => {
    const lower = double && y > seam
    const v = !double ? y : lower ? (y - low) / lowerRy : (y - cy) / ry
    return (lower ? lowerRx : 1) * Math.sqrt(Math.max(0, 1 - v * v))
  }
  return { length, samples, path, halfWidth }
}

/** Choose a station and retain a selected overlapping sector when possible. @param {Row} a @param {Selection} options @returns {Row} */
function choose(a, options) {
  const selected = a.segments.find(s => s.row.id === options.selectedSegmentId)
  const mid = selected ? (selected.x0 + selected.x1) / 2 : (a.start + a.end) / 2
  const frame = a.frames.find(f => f.row.id === options.selectedFrameId)
    ?? a.frames.reduce((best, f) => !best || Math.abs(f.x - mid) < Math.abs(best.x - mid) ? f : best, null)
  const x = frame?.x ?? mid
  const segment = selected && x >= selected.x0 && x <= selected.x1 ? selected
    : a.segments.find(s => x >= s.x0 && x < s.x1) ?? a.segments.find(s => s.x1 === x)
  return { frame, segment, x }
}

/** Build a self-contained section from physical station data. @param {Row} a @param {Selection} options @returns {Row} */
function sectionView(a, options) {
  const { frame, segment, x } = choose(a, options)
  const row = segment?.row, station = frame?.row
  const ratio = clamp(a.height / a.width, 0.64, 1.43)
  const c = contour(a.sectionShape === 'double_bubble', ratio)
  const explicit = a.env.width_m ?? a.env.diameter_m ?? a.env.max_width_m
  const radius = explicit > 0 ? a.width / 2 : pos(station?.perimeter_m, c.length * a.width / 2) / c.length
  const width = 2 * radius, height = width * ratio
  const cx = 232, cy = 154, rx = Math.min(137, 119 / ratio), ry = rx * ratio
  const scale = rx / radius
  const wall = row?.wall?.net_skin
  const insulation = Math.max(0, num(wall?.insulation?.thickness_m, num(a.m.thermal_defaults?.insulation_thickness_m, 0.0508)))
  const skin = pos(wall?.skin?.thickness_m, 0.0015)
  const liner = pos(wall?.liner?.thickness_m, 0.003)
  const inset = clamp((skin + insulation + liner) * scale, 1.2, Math.min(rx, ry) * 0.2)
  const outerPath = c.path(cx, cy, rx, ry)
  const innerPath = c.path(cx, cy, rx - inset, ry - inset)
  const flange = clamp(pos(station?.height_m, 0.054) * scale, 2, Math.min(rx, ry) * 0.15)
  const flangePath = c.path(cx, cy, rx - flange, ry - flange)
  const count = clamp(Math.round(row?.stringers?.reduce((sum, run) => sum + num(run.count, 0), 0) || a.m.stringer_stations?.length || 36), 1, 240)
  const stringers = []
  let j = 1
  for (let i = 0; i < count; i++) {
    const distance = i * c.length / count
    while (j < c.samples.length - 1 && c.samples[j].length < distance) j++
    const prev = c.samples[j - 1], next = c.samples[j]
    const span = next.length - prev.length
    const dx = (next.x - prev.x) / span, dy = (next.y - prev.y) / span
    const u = cx + rx * (prev.x + (distance - prev.length) * dx)
    const v = cy + rx * (prev.y + (distance - prev.length) * dy)
    const tx = u - dy * (flange + 2), ty = v + dx * (flange + 2)
    stringers.push(shape('stringer', line(u, v, tx, ty) + line(tx - dx * 1.65, ty - dy * 1.65, tx + dx * 1.65, ty + dy * 1.65)))
  }
  const floorFraction = 1 - deckRatio({ ...a, height }, row)
  const fy = cy + ry * (1 - 2 * floorFraction)
  const half = (rx - inset) * c.halfWidth((fy - cy) / (ry - inset))
  const deckPath = a.m.floor_enabled === false ? '' : rect(cx - half, fy - 2, half * 2, 5, 0.8)
  const inWing = enabled(a.env.wing_box) && x >= a.wingSpan[0] && x <= a.wingSpan[1]
  const inCargo = enabled(a.env.cargo_bay) && x >= a.cargoSpan[0] && x <= a.cargoSpan[1]
    && (!a.fighter || a.env.cargo_bay)
  const zoneRole = inWing ? 'wing_box' : inCargo ? 'cargo_bay' : a.fighter ? 'equipment_bay' : 'underfloor'
  const depth = cy + ry - inset - fy
  const bayPath = 'M' + pt(cx - half * 0.79, fy + 5) + 'H' + q(cx + half * 0.79)
    + 'L' + pt(cx + half * 0.47, fy + depth * 0.75) + 'H' + q(cx - half * 0.47) + 'Z'
  const axes = [shape('axis_vertical', line(cx, cy - ry - 14, cx, cy + ry + 14)),
    shape('axis_horizontal', line(cx - rx - 16, cy, cx + rx + 16, cy))]
  const dimensions = [
    { role: 'width', text: (a.sectionShape === 'circle' ? '直径 ' : '外宽 ') + width.toFixed(3) + ' m', x: cx, y: 324,
      d: line(cx - rx, 305, cx + rx, 305) + line(cx - rx, 297, cx - rx, 311) + line(cx + rx, 297, cx + rx, 311) },
    { role: 'floor_height', text: '地板高 ' + (height * floorFraction).toFixed(2) + ' m', x: 62, y: fy - 11,
      d: line(64, fy, 64, cy + ry) + line(58, fy, cx - half, fy) + line(58, cy + ry, cx, cy + ry) },
    { role: 'insulation', text: '绝热 ' + q(insulation * 1000) + ' mm', x: 433, y: 66,
      d: line(cx + rx * 0.73, cy - ry * 0.68, 385, 73) + 'H485' },
    { role: 'perimeter', text: '周长 ' + (radius * c.length).toFixed(3) + ' m', x: 433, y: 192,
      d: line(cx + rx, cy, 382, 199) + 'H485' },
  ]
  const paths = [shape('insulation', outerPath + innerPath, { fillRule: 'evenodd' }), shape('outer_skin', outerPath),
    shape('inner_lining', innerPath), shape('frame_flange', flangePath), ...stringers, shape(zoneRole, bayPath),
    ...(deckPath ? [shape('deck_beam', deckPath)] : []), ...axes]
  return { viewBox: '0 0 520 340', shape: a.sectionShape, frame_id: station?.id ?? null, segment_id: row?.id ?? null,
    label: station?.label ?? '', x_m: x, width_m: width, height_m: height, perimeter_m: radius * c.length,
    insulation_mm: insulation * 1000, floor_height_m: height * floorFraction,
    outerPath, innerPath, flangePath, deckPath, bayPath, zoneRole, axes, stringers, dimensions, paths }
}

/** Stable key traversal for nested geometry options. @param {unknown} value @returns {unknown} */
function ordered(value) {
  if (Array.isArray(value)) return value.map(ordered)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(Object.keys(value).sort().map(k => [k, ordered(value[k])]))
}

/** Fingerprint geometry inputs, excluding project revisions and thermal loads. @param {Row} project @returns {string} */
export function computeCadDigest(project) {
  const m = aircraft(project)
  const data = JSON.stringify([m.name, m.reference_datum_m, m.floor_enabled, ordered(m.airframe_envelope),
    m.thermal_defaults?.insulation_thickness_m, m.stringer_stations?.length,
    m.frame_stations?.map(f => [f.id, f.label, f.order, f.x_m, f.spacing_to_next_m, f.interpolated_spacing_m,
      f.perimeter_m, f.height_m, f.role, f.station_role]),
    m.segments?.map(s => [s.id, s.name, s.zone_id, s.role, s.underfloor_feature, ordered(s.bounds),
      s.start_frame_id, s.end_frame_id, s.x0_m, s.x1_m, s.windows?.map(w => [w.id, w.name, w.count]),
      s.stringers?.map(r => r.count), Boolean(s.floor), s.floor?.enabled, s.floor?.position?.height_m,
      s.floor?.adjacent?.temp_mode, ...['skin', 'insulation', 'liner'].map(k => s.wall?.net_skin?.[k]?.thickness_m)])])
  let hash = 2166136261
  for (let i = 0; i < data.length; i++) hash = Math.imul(hash ^ data.charCodeAt(i), 16777619)
  return 'cad1-' + (hash >>> 0).toString(16).padStart(8, '0')
}

/** Build deterministic drawing data in three independent view boxes. @param {Row} project @param {Selection} [options] @returns {Row} */
export function buildCadBlueprint(project, options = {}) {
  const a = resolve(aircraft(project)), p = profile(a, false)
  const side = elevation(a, p, surfaces(a, p))
  const meta = { cabinLength_m: a.length, totalLength_m: a.nose + a.length + a.tail,
    start_m: a.start, end_m: a.end, noseLength_m: a.nose, tailLength_m: a.tail, scaleX: p.scale,
    sectionShape: a.sectionShape, engineMount: a.mount, tailConfig: a.tTail ? 't-tail' : 'conventional',
    frameCount: a.frames.length, segmentCount: a.segments.length }
  return { layoutClass: a.layoutClass, viewBox: SIDE, meta, side, section: sectionView(a, options),
    thumbnail: miniature(a, options), digest: computeCadDigest(project) }
}
