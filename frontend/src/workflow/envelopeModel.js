/** Frozen plotting fields and their display units. */
export const xAxes = {ambient_c: "环境温度 (°C)", t_skin_c: "蒙皮温度 (°C)"};
export const zAxes = {
  total_w: "整机热载荷 (W)", cockpit_w: "驾驶舱载荷 (W)",
  cabin_w: "客舱载荷 (W)", ua_total_w_k: "整机传热系数 UA (W/K)",
};
export const parametricZAxes = {
  total_w: "整机热载荷 (W)",
  wall_w: "外壁与框桁 (W)",
  floor_bulkhead_w: "地板与隔板 (W)",
  glazing_solar_w: "舷窗与日照 (W)",
  internal_w: "内部热载荷 (W)",
};
export const allZAxes = {...zAxes, ...parametricZAxes};
export const extremeLabels = {ground_hot: "地面制冷极值", air_hot: "空中制冷极值", cold_extreme: "冷天制热极值"};
export const defaultCamera = {view: "3d", yaw: 39, pitch: 19, zoom: 1};
export const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/** Sum physical heat flows before any adjustments to the applied structure. @param {object} row */
export function uaNumerator(row) {
  const parts = row.ua_numerator_breakdown;
  if (!parts || ![parts.wall_w, parts.floor_w, parts.partition_w].every(Number.isFinite)) return null;
  return parts.wall_w + parts.floor_w + parts.partition_w;
}

const SCENARIO_PHYSICS_KEYS = [
  "mode",
  "weather",
  "altitude_m",
  "ambient_mode",
  "isa_delta_c",
  "ambient_c",
  "cabin_c",
  "cabin_temp_c",
  "speed_mode",
  "speed_value",
  "mach",
  "recovery_factor_mode",
  "recovery_factor",
  "skin_mode",
  "skin_c",
  "solar_mode",
  "solar_irradiance_w_m2",
  "cabin_temp_overrides_c",
  "zone_temperatures",
  "cold",
  "ground_wind_speed_m_s",
  "cabin_pressure_pa",
  "ambient_is_skin",
];

/** Recursively canonicalize plain objects/arrays with sorted keys so signatures ignore property order. */
function canonicalScenarioValue(value) {
  if (Array.isArray(value)) return value.map(canonicalScenarioValue);
  if (!value || typeof value !== "object") return value;
  const out = {};
  for (const key of Object.keys(value).sort()) {
    const entry = value[key];
    if (entry === undefined) continue;
    out[key] = canonicalScenarioValue(entry);
  }
  return out;
}

/** Return a deterministic signature covering all scenario physics input fields. @param {object} row */
export function canonicalScenarioSignature(row) {
  if (!row || typeof row !== "object") return "";
  return JSON.stringify(canonicalScenarioValue(row));
}

/** Check whether a scenario input field differs from the solved case snapshot. */
function scenarioFieldChanged(key, input, match) {
  const nextVal = input[key];
  if (nextVal === undefined) return false;
  let prevVal;
  if (key === "cabin_c") prevVal = match.t_cabin_c ?? match.cabin_c;
  else if (key === "cabin_temp_c") prevVal = match.cabin_temp_c ?? match.t_cabin_c ?? match.cabin_c;
  else if (key === "skin_c") prevVal = match.t_skin_c ?? match.skin_c;
  else if (key === "recovery_factor") prevVal = match.recovery_factor ?? match.recovery_factor_effective;
  else if (key === "solar_irradiance_w_m2") prevVal = match.solar_irradiance_w_m2 ?? match.q_solar_w_m2;
  else prevVal = match[key];

  if (key === "cabin_temp_overrides_c" || key === "zone_temperatures") {
    const hasNext = Boolean(nextVal && typeof nextVal === "object" && Object.keys(nextVal).length > 0);
    const hasPrev = Boolean(prevVal && typeof prevVal === "object" && Object.keys(prevVal).length > 0);
    if (!hasNext && !hasPrev) return false;
    return canonicalScenarioSignature(nextVal ?? {}) !== canonicalScenarioSignature(prevVal ?? {});
  }

  if (nextVal === null && prevVal == null) return false;
  if (prevVal === undefined) return false;
  return JSON.stringify(canonicalScenarioValue(nextVal)) !== JSON.stringify(canonicalScenarioValue(prevVal));
}

/** Keep unsolved inputs distinct, including a replacement reusing an old ID.
 * Supports both legacy v2 handoff rows and v3 parametric cabin scenario rows.
 * @param {object[]} inputs @param {object[]} cases @param {object[]|null} [priorInputs] */
export function joinScenarios(inputs, cases, priorInputs = null) {
  if (!inputs) return cases;
  const byId = new Map(cases.map(row => [row.scenario_id, row]));
  const priorById = priorInputs ? new Map(priorInputs.map(row => [row.id, canonicalScenarioSignature(row)])) : null;
  return inputs.map(input => {
    const match = byId.get(input.id);
    const changed = !match || (priorById
      ? priorById.get(input.id) !== canonicalScenarioSignature(input)
      : SCENARIO_PHYSICS_KEYS.some(key => scenarioFieldChanged(key, input, match)));
    const merged = {...(changed ? {} : match), ...input, scenario_id: input.id, pending: changed};
    if (merged.mode == null) {
      merged.mode = Number(merged.mach) > 0 || Number(merged.altitude_m) > 0 ? "flight" : "ground";
    }
    if (!Number.isFinite(merged.altitude_m)) merged.altitude_m = 0;
    if (!Number.isFinite(merged.ambient_c)) {
      if (Number.isFinite(merged.outer_temp_c)) merged.ambient_c = merged.outer_temp_c;
      else if (Number.isFinite(merged.skin_c)) merged.ambient_c = merged.skin_c;
    }
    if (!Number.isFinite(merged.t_skin_c)) {
      if (Number.isFinite(merged.outer_temp_c)) merged.t_skin_c = merged.outer_temp_c;
      else if (Number.isFinite(merged.skin_c)) merged.t_skin_c = merged.skin_c;
    }
    if (!Number.isFinite(merged.cabin_c) && Number.isFinite(merged.t_cabin_c)) {
      merged.cabin_c = merged.t_cabin_c;
    }
    return merged;
  });
}

/** Match the solver's signed, unrounded extrema with nullable categories. @param {object[]} cases */
export function envelopeExtremes(cases) {
  const winners = {ground_hot: null, air_hot: null, cold_extreme: null};
  for (const row of cases) {
    if (!Number.isFinite(row.total_w)) continue;
    const key = row.mode === "ground" ? "ground_hot" : "air_hot";
    if (!winners[key] || row.total_w > winners[key].total_w) winners[key] = row;
    if (row.cold && (!winners.cold_extreme || row.total_w < winners.cold_extreme.total_w)) winners.cold_extreme = row;
  }
  return winners;
}

/** Use symmetric padding for constants and round useful nonconstant bounds outwards. @param {number[]} values @param {number} minimum */
function extent(values, minimum) {
  if (!values.length) return [-minimum, minimum];
  let lo = Infinity, hi = -Infinity;
  for (const value of values) {
    lo = Math.min(lo, value);
    hi = Math.max(hi, value);
  }
  const half = Math.max(minimum / 2, Math.abs(lo) * 1e-8);
  if (hi - lo < 2 * half) {
    const mid = lo / 2 + hi / 2;
    return [Math.max(-Number.MAX_VALUE, mid - half), Math.min(Number.MAX_VALUE, mid + half)];
  }
  const step = 10 ** Math.floor(Math.log10((hi - lo) / 4));
  if (!Number.isFinite(step)) return [lo, hi];
  return [Math.max(-Number.MAX_VALUE, Math.floor(lo / step) * step),
    Math.min(Number.MAX_VALUE, Math.ceil(hi / step) * step)];
}

/** Normalize even a signed interval spanning more than Number.MAX_VALUE. @param {number} value @param {number[]} bounds */
function fraction(value, [lo, hi]) {
  if (value <= lo) return 0;
  if (value >= hi) return 1;
  return (value / 2 - lo / 2) / (hi / 2 - lo / 2);
}

/** Limit UA excursions relative to the lower median magnitude of ordinary points. @param {object[]} rows */
function robustLimit(rows) {
  const ordinary = rows.filter(row => !row.small_delta_t);
  const values = (ordinary.length ? ordinary : rows).map(row => Math.abs(row.ua_total_w_k)).sort((a, b) => a - b);
  return Math.max(1, 3 * (values[Math.floor((values.length - 1) / 2)] ?? 0));
}

/** Build trajectories and complete rectangular cells independently of import order.
 * Duplicate coordinates in the weather/altitude grid invalidate their cell.
 * Keep missing UA and pending rows in the grid to prevent bridging holes.
 * @param {object[]} rows @param {Map<string,object>} points
 */
function mesh(rows, points) {
  const triangles = [], tracks = [];
  for (const mode of ["ground", "flight"]) {
    const grid = new Map();
    const levels = new Map();
    for (const row of rows) {
      if (row.mode !== mode || !row.weather || !Number.isFinite(row.altitude_m)) continue;
      if (!grid.has(row.weather)) grid.set(row.weather, new Map());
      const line = grid.get(row.weather);
      line.set(row.altitude_m, line.has(row.altitude_m) ? null : row);
      if (!levels.has(row.altitude_m)) levels.set(row.altitude_m, []);
      levels.get(row.altitude_m).push(row);
    }
    const heights = [...levels.keys()].sort((a, b) => a - b);
    // Rank weather independently at each level. A valid pair must remain
    // adjacent, in the same order, at both ends of the altitude interval.
    const neighbors = heights.map(height => {
      // Retain both positions of an ambiguous cell in this ordering so no
      // new edge can span it, even when neither duplicate is a mesh vertex.
      const level = levels.get(height).sort((a, b) => a.ambient_c - b.ambient_c);
      return new Map(level.map((row, i) => [row.weather, level[i + 1]?.weather]));
    });
    const index = new Map(heights.map((height, i) => [height, i]));
    for (const [name, line] of grid) {
      let track = [];
      for (const h of [...line.keys()].sort((a, b) => a - b)) {
        const j = index.get(h);
        if (!line.has(heights[j - 1])) track = [];
        const p = points.get(line.get(h)?.scenario_id);
        if (!p) {
          track = [];
          continue;
        }
        if (!track.length) tracks.push(track);
        track.push(p);
        const next = neighbors[j].get(name);
        if (!j || !next || next !== neighbors[j - 1].get(name)) continue;
        const neighbor = grid.get(next);
        const below = heights[j - 1];
        const a = points.get(line.get(below)?.scenario_id);
        const b = points.get(neighbor.get(below)?.scenario_id);
        const c = points.get(neighbor.get(h)?.scenario_id);
        if (a && b && c && a.xyz[0] < b.xyz[0] && p.xyz[0] < c.xyz[0]) {
          triangles.push([a, b, c], [a, c, p]);
        }
      }
    }
  }
  return {triangles, tracks: tracks.filter(track => track.length > 1)};
}

/** Produce finite unit-cube positions without altering the engineering measurements. @param {object[]} rows @param {object} options */
export function envelopeModel(rows, {x = "ambient_c", z = "total_w", robust = true} = {}) {
  const ua = z === "ua_total_w_k";
  const valid = rows.filter(row => !row.pending && !(ua && row.zero_delta_t) &&
    [row[x], row.altitude_m, row[z]].every(Number.isFinite));
  const limit = ua && robust ? robustLimit(valid) : Infinity;
  const values = valid.map(row => clamp(row[z], -limit, limit));
  const bounds = [extent(valid.map(row => row[x]), 2), extent(valid.map(row => row.altitude_m), 200),
    extent(values, ua ? 2 : 20)];
  const points = new Map();
  for (const row of valid) {
    const xyz = [row[x], row.altitude_m, row[z]].map((value, axis) => fraction(value, bounds[axis]));
    points.set(row.scenario_id, {id: row.scenario_id, row, xyz, value: row[z], clipped: row[z] < bounds[2][0] || row[z] > bounds[2][1]});
  }
  const crosses = values.some(v => v <= 0) && values.some(v => v >= 0);
  return {bounds, points: [...points.values()], ...mesh(rows, points), unit: ua ? "W/K" : "W",
    zero: crosses ? fraction(0, bounds[2]) : null, axes: [xAxes[x], "海拔高度 (m)", allZAxes[z] ?? zAxes[z] ?? z]};
}

/** Restrict interactive angles while allowing exact orthographic presets. @param {object} camera */
export function normalizeCamera(camera) {
  const next = {...defaultCamera, ...camera};
  return {...next, yaw: clamp(next.yaw, -85, 85), pitch: clamp(next.pitch, -85, 85), zoom: clamp(next.zoom, 0.55, 2.5)};
}

/** Project a normalized cube into the drawing's 800 by 580 viewbox. @param {object} camera */
export function projection(camera) {
  const {view, yaw, pitch, zoom} = normalizeCamera(camera);
  const az = yaw * Math.PI / 180, el = pitch * Math.PI / 180;
  const sa = Math.sin(az), ca = Math.cos(az), se = Math.sin(el), ce = Math.cos(el);
  /** Return screen coordinates and camera depth, increasing toward the viewer. @param {number[]} xyz */
  return ([u, v, w]) => {
    const x = u - .5, y = v - .5, z = w - .5;
    let dx, dy, depth;
    if (view === "xz") [dx, dy, depth] = [x * 590, -z * 390, -y];
    else if (view === "yz") [dx, dy, depth] = [y * 590, -z * 390, x];
    else if (view === "xy") [dx, dy, depth] = [x * 590, -y * 390, z];
    else {
      const forward = sa * x * 440 - ca * y * 385;
      depth = forward * ce + z * 310 * se;
      const scale = 1 / (1 - depth / 3000);
      dx = (ca * x * 440 + sa * y * 385) * scale;
      dy = (forward * se - z * 310 * ce) * scale;
    }
    return {x: 414 + zoom * dx, y: 267 + zoom * dy, depth};
  };
}

/** Offset coincident screen targets in stable ID order, preserving exact projection anchors. @param {object[]} points @param {Function} project */
export function projectPoints(points, project) {
  const groups = new Map();
  for (const point of points) {
    const anchor = project(point.xyz);
    const key = Math.round(anchor.x) + "," + Math.round(anchor.y);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({...point, ...anchor, anchor});
  }
  const result = [];
  for (const group of groups.values()) {
    group.sort((a, b) => a.id.localeCompare(b.id));
    const radius = group.length === 1 ? 0 : 7 / Math.sin(Math.PI / group.length);
    group.forEach((point, i) => {
      const angle = 2 * Math.PI * i / group.length;
      result.push({...point, x: point.x + radius * Math.cos(angle), y: point.y + radius * Math.sin(angle)});
    });
  }
  return result.sort((a, b) => a.depth - b.depth);
}

/** Position short callouts in non-overlapping rows, retaining their point anchors. @param {object[]} labels */
export function layoutLabels(labels) {
  const placed = [];
  for (const label of labels) {
    const {point} = label;
    const lowerLeft = point.x < 330 && point.y > 320;
    const x = clamp(point.x + (point.x > 630 ? -140 : lowerLeft ? -112 : 12), 6, 650);
    const target = clamp(point.y - (lowerLeft ? 62 : 54), 6, 530);
    const candidates = Array.from({length: 12}, (_, i) => 6 + 46 * i);
    const y = [target, ...candidates.sort((a, b) => Math.abs(a - target) - Math.abs(b - target))]
      .find(top => placed.every(other => Math.abs(other.x - x) >= 143 || Math.abs(other.y - top) >= 42));
    if (y !== undefined) placed.push({...label, x, y});
  }
  return placed;
}
