/**
 * Isomorphic First-Principles AirframeGeometryIR (`airframe-ir-1`) builder.
 * Mirrors the planned Python `temperature_load/blueprint/ir.py` contract so browser SVG/isometric
 * rendering and headless Blender 4.5 exports consume identical station coordinates, cross-section
 * rings (M=48), non-pressurized nose/tail lofts, wing-box carrythroughs, cargo bays, bulkheads,
 * windows, stringers, and a pure-geometry 16-hex `model_digest`.
 */

import {adaptLegacyHandoff, buildBlueprintSpec} from "./spec.js";
import {resolveEditor} from "../editor/editorModel.js";
import {clamp, classifyAirframe, estimateDiameter} from "./geometry.js";

export const IR_SCHEMA_VERSION = "airframe-ir-1";
export const RING_SAMPLES = 48;
export const NOSE_STATIONS = 8;
export const TAIL_STATIONS = 8;

const THERMAL_ONLY_KEYS = new Set([
  "conductivity_w_m_k",
  "insulation_conductivity_w_m_k",
  "insulation_k",
  "metal_conductivity_w_m_k",
  "emissivity",
  "emissivity_ir",
  "emissivity_hot",
  "emissivity_cold",
  "effective_emissivity",
  "solar_absorptivity",
  "density_kg_m3",
  "specific_heat_j_kg_k",
  "thermal_diffusivity_m2_s",
  "u_w_m2_k",
  "specified_u_w_m2_k",
  "transmittance",
  "cabin_h_w_m2_k",
  "outside_h_w_m2_k",
  "adjacent_h_w_m2_k",
  "adjacent_bay_h_w_m2_k",
  "equivalent_r_m2_k_w",
  "resistance_m2_k_w",
  "heatW",
  "heat_w",
  "structural_w",
  "power_w",
]);

/** Round a finite number to `digits` decimal places (normalizing -0 to 0).
 * @param {number} value
 * @param {number} [digits]
 * @returns {number} */
function roundN(value, digits = 6) {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** digits;
  const out = Math.round(value * factor) / factor;
  return Object.is(out, -0) ? 0 : out;
}

/** Return the first finite numeric value (explicitly preserving 0), or fallback.
 * @param {...unknown} values
 * @returns {number} */
function firstFinite(...values) {
  for (let i = 0; i < values.length - 1; i++) {
    const v = values[i];
    if (typeof v === "number" && Number.isFinite(v)) return v;
  }
  return Number(values[values.length - 1]);
}

/** Recursively canonicalize a value: round finite floats to 4 decimals (-0 -> 0),
 * sort object keys recursively, and omit undefined or thermal-only properties.
 * Matches Python `temperature_load/blueprint/ir.py` canonical digest contract.
 * @param {unknown} value
 * @returns {unknown} */
function canonicalizeGeometry(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return Number.isFinite(value) ? roundN(value, 4) : 0;
  if (typeof value === "boolean" || typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(item => canonicalizeGeometry(item));
  if (typeof value === "object") {
    const out = {};
    const keys = Object.keys(value)
      .filter(k => value[k] !== undefined && !THERMAL_ONLY_KEYS.has(k))
      .sort();
    for (const k of keys) {
      out[k] = canonicalizeGeometry(value[k]);
    }
    return out;
  }
  return null;
}

/** Pure-JS SHA-256 (FIPS 180-4) over UTF-8 bytes so digesting works identically in Node and browsers
 * with zero async WebCrypto or Node-only module dependencies.
 * @param {string} input
 * @returns {string} 64-char lowercase hex digest */
function sha256Hex(input) {
  const bytes = new TextEncoder().encode(input);
  const K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ];
  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  const hi = Math.floor(bitLen / 0x100000000);
  const lo = bitLen >>> 0;
  view.setUint32(paddedLen - 8, hi, false);
  view.setUint32(paddedLen - 4, lo, false);

  const w = new Uint32Array(64);
  const rotr = (n, x) => (x >>> n) | (x << (32 - n));

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(7, w[i - 15]) ^ rotr(18, w[i - 15]) ^ (w[i - 15] >>> 3);
      const s1 = rotr(17, w[i - 2]) ^ rotr(19, w[i - 2]) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(6, e) ^ rotr(11, e) ^ rotr(25, e);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = rotr(2, a) ^ rotr(13, a) ^ rotr(22, a);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map(v => v.toString(16).padStart(8, "0"))
    .join("");
}

/** Compute a deterministic 16-hex pure-geometry digest over a canonical IR geometry subset.
 * Rounds all finite numbers to 4 decimal places (-0 -> 0), sorts object keys recursively, and excludes thermal-only fields.
 * @param {object} irGeometrySubset
 * @returns {string} 16-character lowercase hex digest */
export function computeGeometryDigest(irGeometrySubset) {
  const canonical = canonicalizeGeometry(irGeometrySubset ?? {});
  const json = JSON.stringify(canonical);
  return sha256Hex(json).slice(0, 16);
}

/** Sample a closed cross-section ring of `M` points `[y, z]` around `(0, zCenter)`.
 * Coordinates follow right-handed aircraft axes: +x aft, +y starboard, +z up.
 * Parameterization starts at crown (+Z), sweeping starboard (+Y), belly (-Z), port (-Y)
 * — bit-for-bit identical to Python `temperature_load/blueprint/ir.py:_sample_ring`.
 * @param {"circle"|"ellipse"|"double_bubble"} shape
 * @param {number} widthM
 * @param {number} heightM
 * @param {number} [zCenterM]
 * @param {object} [options]
 * @returns {Array<[number, number]>} */
export function sampleCrossSectionRing(shape, widthM, heightM, zCenterM = 0, options = {}) {
  const a = Math.max(0.004, widthM * 0.5);
  const b = Math.max(0.004, heightM * 0.5);
  const count = Number.isInteger(options.samples) && options.samples >= 8 ? options.samples : RING_SAMPLES;
  const pts = [];

  if (shape === "circle") {
    const r = 0.5 * (a + b);
    for (let i = 0; i < count; i++) {
      const theta = (2 * Math.PI * i) / count;
      pts.push([roundN(r * Math.sin(theta), 6), roundN(zCenterM + r * Math.cos(theta), 6)]);
    }
    return pts;
  }

  if (shape === "double_bubble") {
    const rawRatio = Number.isFinite(options.lowerRadiusRatio) ? options.lowerRadiusRatio : 0.86;
    const ratio = clamp(rawRatio, 0.5, 1.0);
    let creaseRel;
    if (Number.isFinite(options.creaseZM)) {
      creaseRel = options.creaseZM - zCenterM;
    } else if (Number.isFinite(options.creaseRatio)) {
      creaseRel = options.creaseRatio * b;
    } else {
      creaseRel = -0.12 * heightM;
    }
    creaseRel = clamp(creaseRel, -0.4 * heightM, 0.25 * heightM);
    const aLo = a * ratio;
    const span = Math.max(0.08 * heightM, 1e-6);
    for (let i = 0; i < count; i++) {
      const theta = (2 * Math.PI * i) / count;
      const sy = Math.sin(theta);
      const cz = Math.cos(theta);
      const zRaw = b * cz;
      const blend = 0.5 * (1 + clamp((creaseRel - zRaw) / span, -1, 1));
      const aEff = a * (1 - blend) + aLo * blend;
      const pinch = 1 - 0.035 * Math.max(0, 1 - Math.abs(zRaw - creaseRel) / span);
      pts.push([roundN(aEff * pinch * sy, 6), roundN(zCenterM + zRaw, 6)]);
    }
    return pts;
  }

  for (let i = 0; i < count; i++) {
    const theta = (2 * Math.PI * i) / count;
    pts.push([roundN(a * Math.sin(theta), 6), roundN(zCenterM + b * Math.cos(theta), 6)]);
  }
  return pts;
}

/** Generate an inset inner structural ring from an outer ring for bulkhead/frame ribs.
 * @param {Array<[number, number]>} outerRing
 * @param {number} thicknessM
 * @param {number} [zCenterM]
 * @returns {Array<[number, number]>} */
function insetRing(outerRing, thicknessM, zCenterM = 0) {
  return outerRing.map(([y, z]) => {
    const dz = z - zCenterM;
    const r = Math.hypot(y, dz);
    if (r < 1e-6) return [roundN(y, 6), roundN(z, 6)];
    const scale = Math.max(0.35, (r - thicknessM) / r);
    return [roundN(y * scale, 6), roundN(zCenterM + dz * scale, 6)];
  });
}

/** Evaluate radial taper factor in [0, 1] for nose/tail loft profiles.
 * @param {"ogive"|"elliptic"|"parabolic"} profile
 * @param {number} t 0 at tip, 1 at pressurized bulkhead interface
 * @returns {number} */
function loftRadiusRatio(profile, t) {
  const u = clamp(t, 0, 1);
  if (profile === "elliptic") {
    return Math.sqrt(Math.max(0, 1 - (1 - u) ** 2));
  }
  if (profile === "parabolic") {
    return Math.max(0, 1 - (1 - u) ** 1.65);
  }
  // Tangent ogive approximation (Haack/Von-Karman-like crisp radome curvature)
  return Math.sin(u * Math.PI * 0.5) ** 0.82;
}

/** Infer semantic role of a segment from explicit role, name, zone, or axial position.
 * @param {object} seg
 * @param {number} index
 * @param {number} total
 * @returns {string} */
function inferSegmentRole(seg, index, total) {
  const rawRole = seg?.raw?.role ?? seg?.role;
  if (rawRole && rawRole !== "auto") return rawRole;
  const text = `${seg?.id ?? ""} ${seg?.name ?? ""} ${seg?.zone_id ?? ""} ${seg?.aggregate ?? ""}`.toLowerCase();
  if (/radome|雷达/.test(text)) return "radome";
  if (/cockpit|flight|驾驶/.test(text)) return "cockpit";
  if (/tail|尾锥/.test(text)) return "tail_cone";
  if (/rear[-_\s]?cargo|aft[-_\s]?cargo|后货舱/.test(text)) return "cargo_aft";
  if (/fwd[-_\s]?cargo|forward[-_\s]?cargo|前货舱/.test(text)) return "cargo_fwd";
  if (/cargo|货舱/.test(text)) return index >= total * 0.65 ? "cargo_aft" : "cargo_fwd";
  if (/equip|avionics|设备/.test(text)) return "equipment_bay";
  if (index === 0) return "cockpit";
  if (seg?.hasFloor) return "cabin_mid";
  if (index === total - 1 && total >= 3) return "cabin_aft";
  return index <= 1 ? "cabin_fwd" : "cabin_mid";
}

/** Infer underfloor feature semantics for a segment.
 * @param {object} seg
 * @param {string} role
 * @param {object} wingBoxRef
 * @param {object} frameById
 * @returns {string} */
function inferUnderfloorFeature(seg, role, wingBoxRef, frameById) {
  const explicit = seg?.raw?.underfloor_feature ?? seg?.underfloor_feature;
  if (explicit && explicit !== "none") return explicit;
  const text = `${seg?.id ?? ""} ${seg?.name ?? ""}`.toLowerCase();
  if (role === "cargo_aft" || role === "cargo_fwd" || /cargo|货舱/.test(text)) return "cargo_bay";
  if (seg?.hasFloor) return "wingbox_carrythrough";
  if (wingBoxRef?.active) {
    const x1 = frameById.get(seg?.start_frame_id)?.x_m ?? 0;
    const x2 = frameById.get(seg?.end_frame_id)?.x_m ?? 0;
    if (x2 > wingBoxRef.start_x_m && x1 < wingBoxRef.end_x_m) return "wingbox_carrythrough";
  }
  return "none";
}

/** Resolve equivalent width and height for a station from explicit override, frame fields, or perimeter.
 * @param {object} frame
 * @param {object|null} rawFrame
 * @param {number} defaultD
 * @param {object|null} csOverride
 * @param {"circle"|"ellipse"|"double_bubble"} defaultShape
 * @returns {{shape: string, widthM: number, heightM: number, zCenterM: number, creaseZ: number|null, lowerRadiusRatio: number|null}} */
function resolveStationCrossSection(frame, rawFrame, defaultD, csOverride, defaultShape) {
  const shape = csOverride?.shape ?? rawFrame?.cross_section_shape ?? defaultShape ?? "circle";
  const explicitW = Number.isFinite(rawFrame?.section_width_m) && rawFrame.section_width_m > 0
    ? rawFrame.section_width_m
    : (Number.isFinite(csOverride?.width_m) && csOverride.width_m > 0 ? csOverride.width_m : null);
  const explicitH = Number.isFinite(rawFrame?.section_height_m) && rawFrame.section_height_m > 0
    ? rawFrame.section_height_m
    : (Number.isFinite(csOverride?.height_m) && csOverride.height_m > 0 ? csOverride.height_m : null);

  let d = defaultD;
  if (Number.isFinite(frame?.perimeter_m) && frame.perimeter_m > 0) {
    d = frame.perimeter_m / Math.PI;
  }
  const aspectH = shape === "double_bubble" ? 1.07 : shape === "ellipse" ? 1.06 : 1.0;
  const aspectW = shape === "ellipse" ? 0.94 : 1.0;
  const widthM = explicitW ?? d * aspectW;
  const heightM = explicitH ?? d * aspectH;
  const zCenterM = Number.isFinite(rawFrame?.z_center_m)
    ? rawFrame.z_center_m
    : (Number.isFinite(csOverride?.z_center_m) ? csOverride.z_center_m : 0);
  return {
    shape,
    widthM,
    heightM,
    zCenterM,
    creaseZ: Number.isFinite(csOverride?.crease_z_m) ? Number(csOverride.crease_z_m) : null,
    lowerRadiusRatio: Number.isFinite(csOverride?.lower_radius_ratio)
      ? clamp(Number(csOverride.lower_radius_ratio), 0.5, 1.0)
      : 0.86,
  };
}

/** Determine the frame index closest to or matching an identifier/label.
 * @param {object[]} frames
 * @param {string|number|null|undefined} token
 * @returns {object|null} */
function lookupFrame(frames, token) {
  if (token == null) return null;
  const key = String(token);
  return frames.find(f => String(f.id) === key) ?? frames.find(f => String(f.label) === key) ?? null;
}

/** Extract a clean raw model object from project/catalog/model input.
 * @param {object} input
 * @returns {{project: object, model: object}} */
function unwrapInput(input) {
  const project = input?.project ?? input?.default_project ?? input ?? {};
  const model = project.model ?? project.aircraft ?? input?.model ?? input ?? {};
  return {project, model};
}

/** Build a first-principles isomorphic `AirframeGeometryIR` (`airframe-ir-1`) document.
 * Works identically for `v2` handoff aircraft, `v3` parametric models (e.g. 78-seat airliner),
 * and `vnext-1` station-owned aircraft with optional `airframe_envelope`.
 * @param {object} projectOrModel
 * @param {{resolved?: object, current?: object}} [options]
 * @returns {object} */
export function buildAirframeGeometryIR(projectOrModel, {resolved, current} = {}) {
  const {project, model} = unwrapInput(projectOrModel);
  const isV2Input = Boolean(
    project.aircraft?.frame_range
    || model.frame_range
    || (Array.isArray(model.segments) && model.segments.some(s => Array.isArray(s.frame_range))),
  );
  const spec = isV2Input
    ? adaptLegacyHandoff(projectOrModel, {current})
    : buildBlueprintSpec(projectOrModel, {resolved, current});

  const envInput = model.airframe_envelope ?? {};
  const envDerived = (resolved?.resolved ?? resolved)?.envelope_derived ?? {};
  const rawFramesInput = Array.isArray(model.frame_stations)
    ? model.frame_stations
    : (Array.isArray(model.frames) ? model.frames : []);
  const rawFrameMap = new Map(rawFramesInput.map(f => [String(f.id), f]));

  const lengthM = Number.isFinite(spec.lengthM) && spec.lengthM > 0 ? spec.lengthM : 0;
  const estDiam = estimateDiameter(spec);
  const diameterM = Number.isFinite(envDerived.max_diameter_m) && envDerived.max_diameter_m > 0
    ? Number(envDerived.max_diameter_m)
    : estDiam.diameterM;
  const diameterSource = estDiam.source;
  const cls = classifyAirframe(spec, diameterM);

  const layoutClass = envInput.layout_class && envInput.layout_class !== "auto"
    ? envInput.layout_class
    : (envDerived.layout_class ?? cls.airframe);
  const tailConfig = envInput.tail_config && envInput.tail_config !== "auto"
    ? envInput.tail_config
    : (envDerived.tail_config ?? cls.tail);
  const engineMount = envInput.engine_mount && envInput.engine_mount !== "auto"
    ? envInput.engine_mount
    : (envDerived.engine_mount ?? cls.engine);
  const defaultCrossShape = envInput.cross_section_default ?? envDerived.cross_section_default ?? "circle";

  // Build frame map and pressurized span.
  const baseFrames = spec.frames ?? [];
  const x0 = baseFrames.length ? baseFrames[0].x_m : 0;
  const xEnd = baseFrames.length ? baseFrames.at(-1).x_m : 0;
  const pressFwdFrame = lookupFrame(baseFrames, envInput.pressurized_span?.fwd_frame_id ?? envInput.pressurized_span?.start_frame_id ?? envDerived.pressurized_span?.fwd_frame_id ?? spec.pressurizedRange?.startId) ?? baseFrames[0] ?? null;
  const pressAftFrame = lookupFrame(baseFrames, envInput.pressurized_span?.aft_frame_id ?? envInput.pressurized_span?.end_frame_id ?? envDerived.pressurized_span?.aft_frame_id ?? spec.pressurizedRange?.endId) ?? baseFrames.at(-1) ?? null;
  const pressStartX = pressFwdFrame?.x_m ?? x0;
  const pressEndX = pressAftFrame?.x_m ?? xEnd;

  // Map segment cross-section overrides to frames they own (first-segment-wins, matching Python ir.py).
  const segByFrameOverride = new Map();
  for (const s of spec.segments ?? []) {
    const cs = s.raw?.cross_section_override ?? s.cross_section_override;
    if (!cs) continue;
    const sf = lookupFrame(baseFrames, s.start_frame_id);
    const ef = lookupFrame(baseFrames, s.end_frame_id);
    if (!sf || !ef) continue;
    for (const f of baseFrames) {
      if (f.x_m >= sf.x_m - 1e-6 && f.x_m <= ef.x_m + 1e-6 && !segByFrameOverride.has(String(f.id))) {
        segByFrameOverride.set(String(f.id), cs);
      }
    }
  }

  // Build stations with fixed M=48 outer & inner structural rings.
  const stations = baseFrames.map((f, idx) => {
    const rawF = rawFrameMap.get(String(f.id)) ?? null;
    const csOverride = segByFrameOverride.get(String(f.id)) ?? null;
    const cs = resolveStationCrossSection(f, rawF, diameterM, csOverride, defaultCrossShape);
    const ribHeightM = Number.isFinite(rawF?.height_m) && rawF.height_m > 0
      ? Number(rawF.height_m)
      : (Number.isFinite(f?.height_m) && f.height_m > 0 ? Number(f.height_m) : 0.05);
    const ribThicknessM = Number.isFinite(rawF?.thickness_m) && rawF.thickness_m > 0
      ? Number(rawF.thickness_m)
      : (Number.isFinite(f?.thickness_m) && f.thickness_m > 0 ? Number(f.thickness_m) : 0.003);
    const outerRing = sampleCrossSectionRing(cs.shape, cs.widthM, cs.heightM, cs.zCenterM, {
      samples: RING_SAMPLES,
      creaseZM: cs.creaseZ,
      lowerRadiusRatio: cs.lowerRadiusRatio,
    });
    const innerRing = insetRing(outerRing, ribHeightM, cs.zCenterM);
    const isFwdBulk = pressFwdFrame && String(f.id) === String(pressFwdFrame.id);
    const isAftBulk = pressAftFrame && String(f.id) === String(pressAftFrame.id);
    const role = rawF?.station_role && rawF.station_role !== "auto"
      ? rawF.station_role
      : (isFwdBulk ? "pressure_bulkhead_fwd" : isAftBulk ? "pressure_bulkhead_aft" : "normal");

    return {
      id: String(f.id),
      label: String(f.label ?? f.id),
      order: Number.isFinite(f.order) ? f.order : idx,
      x_m: f.x_m,
      spacing_to_next_m: Number.isFinite(f.spacing_to_next_m) ? f.spacing_to_next_m : 0,
      perimeter_m: Number.isFinite(f.perimeter_m) && f.perimeter_m > 0 ? f.perimeter_m : Math.PI * ((cs.widthM + cs.heightM) * 0.5),
      height_m: ribHeightM,
      thickness_m: ribThicknessM,
      rib_height_m: ribHeightM,
      rib_thickness_m: ribThicknessM,
      section_shape: cs.shape,
      section_width_m: cs.widthM,
      section_height_m: cs.heightM,
      z_center_m: cs.zCenterM,
      crease_z_m: cs.creaseZ,
      lower_radius_ratio: cs.lowerRadiusRatio,
      station_role: role,
      is_pressurized: f.x_m >= pressStartX - 1e-6 && f.x_m <= pressEndX + 1e-6,
      profile_ring: outerRing,
      inner_ring: innerRing,
    };
  });

  const stationById = new Map(stations.map(s => [s.id, s]));
  const findStation = token => {
    if (token == null) return null;
    const key = String(token);
    return stationById.get(key) ?? stations.find(s => s.label === key) ?? null;
  };

  const findStationAtX = xM => {
    if (!stations.length) return {x_m: xM, z_center_m: 0, section_width_m: diameterM, section_height_m: diameterM, section_shape: defaultCrossShape};
    if (xM <= stations[0].x_m) return stations[0];
    if (xM >= stations.at(-1).x_m) return stations.at(-1);
    for (let i = 0; i < stations.length - 1; i++) {
      const a = stations[i], b = stations[i + 1];
      if (a.x_m <= xM && xM <= b.x_m) {
        const span = b.x_m - a.x_m;
        const t = span <= 1e-12 ? 0 : (xM - a.x_m) / span;
        return {
          x_m: xM,
          z_center_m: a.z_center_m + t * (b.z_center_m - a.z_center_m),
          section_width_m: a.section_width_m + t * (b.section_width_m - a.section_width_m),
          section_height_m: a.section_height_m + t * (b.section_height_m - a.section_height_m),
          section_shape: a.section_shape,
        };
      }
    }
    return stations.at(-1);
  };

  // Resolve nose non-pressurized radome (forward of frame 4 / pressurized start).
  const firstStation = stations[0] ?? null;
  const lastStation = stations.at(-1) ?? null;
  const noseW = firstStation?.section_width_m ?? diameterM;
  const noseH = firstStation?.section_height_m ?? diameterM;
  const noseZ0 = firstStation?.z_center_m ?? 0;
  const rawNose = envInput.nose_section ?? {};
  const noseEnabled = rawNose.enabled !== undefined
    ? rawNose.enabled !== false
    : (envDerived.nose_section?.enabled !== false);
  const noseProfile = ["ogive", "elliptic", "parabolic"].includes(rawNose.profile)
    ? rawNose.profile
    : (["ogive", "elliptic", "parabolic"].includes(envDerived.nose_section?.profile)
      ? envDerived.nose_section.profile
      : (layoutClass === "airliner" ? "elliptic" : "ogive"));
  const noseLenM = Math.max(
    0.35,
    Number.isFinite(rawNose.length_m) && rawNose.length_m > 0
      ? Number(rawNose.length_m)
      : (Number.isFinite(envDerived.nose_section?.length_m) && envDerived.nose_section.length_m > 0
        ? Number(envDerived.nose_section.length_m)
        : Math.max(0.8, diameterM * 0.85)),
  );
  const noseStartX = pressStartX - noseLenM;
  const noseZOffsetM = firstFinite(rawNose.z_offset_m, rawNose.tip_offset_z_m, envDerived.nose_section?.z_offset_m, -0.08 * noseH);
  const noseTipZ = noseZ0 + noseZOffsetM;
  const noseLoft = [];
  if (noseEnabled) {
    for (let i = 0; i < NOSE_STATIONS; i++) {
      const t = i / (NOSE_STATIONS - 1);
      const ratio = i === 0 ? 0.02 : loftRadiusRatio(noseProfile, t);
      const x = noseStartX + t * noseLenM;
      const zc = noseTipZ + (noseZ0 - noseTipZ) * t;
      const w = Math.max(0.04, noseW * ratio);
      const h = Math.max(0.04, noseH * ratio);
      noseLoft.push({
        t: roundN(t, 6),
        x_m: roundN(x, 6),
        z_center_m: roundN(zc, 6),
        width_m: roundN(w, 6),
        height_m: roundN(h, 6),
        ring: sampleCrossSectionRing(firstStation?.section_shape ?? defaultCrossShape, w, h, zc, {samples: RING_SAMPLES}),
      });
    }
  }
  const noseSection = noseEnabled
    ? {
      id: "nonpressurized:nose",
      name: "前非气密雷达罩",
      enabled: true,
      profile: noseProfile,
      hatch_pattern: "diagonal",
      pressurized: false,
      start_x_m: roundN(noseStartX, 6),
      end_x_m: roundN(pressStartX, 6),
      length_m: roundN(noseLenM, 6),
      loft: noseLoft,
    }
    : null;

  // Resolve tail non-pressurized upswept cone (aft of frame 26 / pressurized end).
  const tailW = lastStation?.section_width_m ?? diameterM;
  const tailH = lastStation?.section_height_m ?? diameterM;
  const tailZ0 = lastStation?.z_center_m ?? 0;
  const rawTail = envInput.tail_section ?? {};
  const tailEnabled = rawTail.enabled !== undefined
    ? rawTail.enabled !== false
    : (envDerived.tail_section?.enabled !== false);
  const tailProfile = ["ogive", "elliptic", "parabolic"].includes(rawTail.profile) ? rawTail.profile : "parabolic";
  const tailLenM = Math.max(
    0.6,
    Number.isFinite(rawTail.length_m) && rawTail.length_m > 0
      ? Number(rawTail.length_m)
      : (Number.isFinite(envDerived.tail_section?.length_m) && envDerived.tail_section.length_m > 0
        ? Number(envDerived.tail_section.length_m)
        : Math.max(1.2, diameterM * 1.55)),
  );
  // Explicitly preserve upsweep_deg === 0 using Number.isFinite (never `||`).
  const tailUpsweepDeg = Number.isFinite(rawTail.upsweep_deg)
    ? Number(rawTail.upsweep_deg)
    : (Number.isFinite(rawTail.tip_offset_z_m)
      ? (Math.atan2(Number(rawTail.tip_offset_z_m), Math.max(tailLenM, 1e-6)) * 180) / Math.PI
      : (Number.isFinite(envDerived.tail_section?.upsweep_deg)
        ? Number(envDerived.tail_section.upsweep_deg)
        : (layoutClass === "canopy" ? 6.0 : 11.0)));
  const tailTipHeightRatio = clamp(
    firstFinite(rawTail.tip_height_ratio, envDerived.tail_section?.tip_height_ratio, 0.18),
    0.04,
    0.5,
  );
  const tailTipOffsetZ = Number.isFinite(rawTail.tip_offset_z_m)
    ? Number(rawTail.tip_offset_z_m)
    : (Number.isFinite(envDerived.tail_section?.tip_offset_z_m)
      ? Number(envDerived.tail_section.tip_offset_z_m)
      : tailLenM * Math.tan((tailUpsweepDeg * Math.PI) / 180));
  const tailEndX = pressEndX + tailLenM;
  const tailTipZ = tailZ0 + tailTipOffsetZ;
  const tailLoft = [];
  if (tailEnabled) {
    for (let i = 0; i < TAIL_STATIONS; i++) {
      const t = i / (TAIL_STATIONS - 1);
      const ratio = i === TAIL_STATIONS - 1 ? 0.08 : loftRadiusRatio(tailProfile, 1 - t);
      const x = pressEndX + t * tailLenM;
      const zc = tailZ0 + (tailTipZ - tailZ0) * (t ** 1.15);
      const w = Math.max(0.08, tailW * ratio);
      const h = Math.max(0.1, tailH * (0.08 + 0.92 * ratio));
      tailLoft.push({
        t: roundN(t, 6),
        x_m: roundN(x, 6),
        z_center_m: roundN(zc, 6),
        width_m: roundN(w, 6),
        height_m: roundN(h, 6),
        ring: sampleCrossSectionRing(lastStation?.section_shape ?? defaultCrossShape, w, h, zc, {samples: RING_SAMPLES}),
      });
    }
  }
  const tailSection = tailEnabled
    ? {
      id: "nonpressurized:tail",
      name: "后非气密尾锥",
      enabled: true,
      profile: tailProfile,
      upsweep_deg: roundN(tailUpsweepDeg, 6),
      tip_offset_z_m: roundN(tailTipOffsetZ, 6),
      hatch_pattern: "diagonal",
      pressurized: false,
      start_x_m: roundN(pressEndX, 6),
      end_x_m: roundN(tailEndX, 6),
      length_m: roundN(tailLenM, 6),
      loft: tailLoft,
    }
    : null;

  // Segments with semantic role & underfloor metadata.
  const rawSegments = spec.segments ?? [];
  const wingBoxRefInput = envInput.wing_box_ref ?? envDerived.wing_box_ref ?? {};
  // Prefer solver-aligned area closure (`area_net_m2` deducts glazing AND frame/stringer roots + honors coverage).
  const resolvedSegAreaMap = new Map();
  const resolvedPayload = resolved?.resolved ?? resolved ?? null;
  if (Array.isArray(resolvedPayload?.segments)) {
    for (const rs of resolvedPayload.segments) {
      if (rs?.id) resolvedSegAreaMap.set(String(rs.id), rs);
    }
  } else if (model.model_version === "vnext-1" && Array.isArray(model.frame_stations) && Array.isArray(model.segments)) {
    try {
      const localResolved = resolveEditor(project.model ? project : {model});
      for (const rs of localResolved?.segments ?? []) {
        if (rs?.id) resolvedSegAreaMap.set(String(rs.id), rs);
      }
    } catch {
      // Fall back cleanly to spec area estimates on partial drafts.
    }
  }

  const rawSegList = rawSegments.map((s, idx) => {
    const sf = findStation(s.start_frame_id);
    const ef = findStation(s.end_frame_id);
    const role = inferSegmentRole(s, idx, rawSegments.length);
    const segLen = Number.isFinite(s.length_m) && s.length_m > 0
      ? s.length_m
      : (sf && ef ? Math.max(0, ef.x_m - sf.x_m) : 0);
    const rs = resolvedSegAreaMap.get(String(s.id));
    const physSeg = current?.physical_outputs?.segments?.[String(s.id)];
    const grossArea = Number.isFinite(rs?.area_gross_m2)
      ? rs.area_gross_m2
      : (Number.isFinite(s.gross_m2) ? s.gross_m2 : null);
    const netArea = Number.isFinite(rs?.area_net_m2)
      ? rs.area_net_m2
      : (Number.isFinite(physSeg?.net_skin_area_m2)
        ? physSeg.net_skin_area_m2
        : (Number.isFinite(s.net_m2) ? s.net_m2 : null));
    return {
      id: String(s.id),
      name: String(s.name ?? s.id),
      zone_id: s.zone_id ?? "cabin",
      role,
      start_frame_id: sf?.id ?? String(s.start_frame_id),
      end_frame_id: ef?.id ?? String(s.end_frame_id),
      start_frame_label: sf?.label ?? String(s.start_frame_id),
      end_frame_label: ef?.label ?? String(s.end_frame_id),
      start_x_m: roundN(sf?.x_m ?? 0, 6),
      end_x_m: roundN(ef?.x_m ?? segLen, 6),
      length_m: roundN(segLen, 6),
      side: s.side ?? "full",
      gross_area_m2: grossArea != null ? roundN(grossArea, 6) : null,
      net_area_m2: netArea != null ? roundN(netArea, 6) : null,
      has_airtight_floor: Boolean(s.hasFloor),
      floor_area_m2: Number.isFinite(s.floorAreaM2) ? roundN(s.floorAreaM2, 6) : null,
      stringer_count: Number.isFinite(s.stringer_count) ? s.stringer_count : null,
      _orig: s,
    };
  });

  // Airtight floors & floor beams (computed before wingBox so wingBox top aligns cleanly with Python ir.py).
  const rawSegById = new Map((model.segments ?? []).map(s => [String(s.id), s]));
  const floors = (spec.floors ?? []).map((fl, idx) => {
    const owner = rawSegList.find(s => s.id === String(fl.segment_id));
    const startX = owner?.start_x_m ?? pressStartX;
    const endX = owner?.end_x_m ?? pressEndX;
    const mid = findStationAtX(0.5 * (startX + endX));
    const rawFloor = rawSegById.get(owner?.id ?? String(fl.segment_id ?? ""))?.floor ?? {};
    const posH = rawFloor?.position?.height_m;
    const zTop = Number.isFinite(posH)
      ? Number(posH)
      : (mid.z_center_m - 0.16 * mid.section_height_m);
    const widthM = Number.isFinite(fl.width_m) && fl.width_m > 0
      ? fl.width_m
      : (owner && Number.isFinite(fl.area_m2) && owner.length_m > 0
        ? clamp(fl.area_m2 / owner.length_m, 0.5, mid.section_width_m * 0.96)
        : mid.section_width_m * 0.86);
    const beamDepthM = clamp(mid.section_height_m * 0.085, 0.08, 0.24);
    const floorId = rawFloor?.id ?? (owner ? `floor:${owner.id}` : String(fl.id ?? `floor-${idx}`));
    return {
      id: String(floorId),
      name: String(fl.name ?? "气密地板"),
      segment_id: owner?.id ?? String(fl.segment_id ?? ""),
      start_x_m: startX,
      end_x_m: endX,
      z_m: zTop,
      beam_depth_m: roundN(beamDepthM, 6),
      width_m: roundN(widthM, 6),
      area_m2: Number.isFinite(fl.area_m2) ? roundN(fl.area_m2, 6) : roundN(widthM * Math.max(0, endX - startX), 6),
      enabled: fl.enabled !== false,
    };
  });

  // Resolve central wing-box carrythrough (matches Python resolver.py / ir.py coordinates).
  const explicitWingSeg = rawSegList.find(s => s._orig?.raw?.underfloor_feature === "wingbox_carrythrough" || s._orig?.underfloor_feature === "wingbox_carrythrough") ?? null;
  const floorSegs = rawSegList.filter(s => s.has_airtight_floor);
  const wingSeg = explicitWingSeg ?? (floorSegs.length === 1 ? floorSegs[0] : null);
  const inferredMultiFloor = !explicitWingSeg && floorSegs.length > 1;
  const wbFwd = findStation(wingBoxRefInput.fwd_frame_id ?? wingBoxRefInput.start_frame_id ?? wingSeg?.start_frame_id);
  const wbAft = findStation(wingBoxRefInput.aft_frame_id ?? wingBoxRefInput.end_frame_id ?? wingSeg?.end_frame_id);
  const hasExplicitWingBox = Boolean(wingBoxRefInput.fwd_frame_id || wingBoxRefInput.start_frame_id || wingBoxRefInput.active);
  const wingBoxActive = Boolean(wingSeg || inferredMultiFloor || hasExplicitWingBox || wingBoxRefInput.active) && layoutClass !== "canopy";

  let wingBox = null;
  if (wingBoxActive && (wbFwd || wbAft || lengthM > 0)) {
    const pSpan = Math.max(0, pressEndX - pressStartX);
    const defaultMultiChord = Math.min(pSpan * 0.24, Math.max(1.6, diameterM * 1.15));
    const startX = Number.isFinite(wingBoxRefInput.start_x_m)
      ? Number(wingBoxRefInput.start_x_m)
      : (wbFwd?.x_m ?? (inferredMultiFloor
        ? (pressStartX + pSpan * 0.46 - defaultMultiChord * 0.5)
        : (pressStartX + pSpan * 0.42)));
    let endX = Number.isFinite(wingBoxRefInput.end_x_m)
      ? Number(wingBoxRefInput.end_x_m)
      : (wbAft?.x_m ?? (inferredMultiFloor
        ? (pressStartX + pSpan * 0.46 + defaultMultiChord * 0.5)
        : (pressStartX + pSpan * 0.68)));
    if (endX <= startX) endX = startX + Math.max(1.0, diameterM * 0.9);
    const midStation = findStationAtX(0.5 * (startX + endX));
    const widthM = Number.isFinite(wingBoxRefInput.width_m) && wingBoxRefInput.width_m > 0
      ? wingBoxRefInput.width_m
      : midStation.section_width_m * 0.94;
    let zTop = floors.length
      ? floors[0].z_m - 0.04
      : midStation.z_center_m - midStation.section_height_m * 0.22;
    let zBottom;
    if (Number.isFinite(wingBoxRefInput.height_m) && wingBoxRefInput.height_m > 0) {
      zBottom = zTop - Number(wingBoxRefInput.height_m);
    } else {
      zBottom = midStation.z_center_m - midStation.section_height_m * 0.52;
      if (zTop <= zBottom + 0.08) {
        zTop = zBottom + Math.max(0.22, midStation.section_height_m * 0.26);
      }
    }
    const heightM = zTop - zBottom;
    const zCenterM = 0.5 * (zBottom + zTop);
    wingBox = {
      id: "wing_box:carrythrough",
      name: "中央翼盒（横穿段）",
      fwd_frame_id: wbFwd?.id ?? null,
      aft_frame_id: wbAft?.id ?? null,
      start_x_m: Math.min(startX, endX),
      end_x_m: Math.max(startX, endX),
      width_m: roundN(widthM, 6),
      height_m: roundN(heightM, 6),
      z_center_m: roundN(zCenterM, 6),
      z_top_m: zTop,
      z_bottom_m: zBottom,
      spar_count: 2,
      span_stub_m: roundN(widthM * 0.62, 6),
    };
  }

  // Finalize segments with resolved underfloor features and live thermal readout (excluded from digest).
  const segments = rawSegList.map(s => {
    const underfloor = inferUnderfloorFeature(s._orig, s.role, wingBox ? {active: true, start_x_m: wingBox.start_x_m, end_x_m: wingBox.end_x_m} : {active: false}, stationById);
    const heatW = Number.isFinite(s._orig?.heatW)
      ? s._orig.heatW
      : (current?.final_totals?.by_segment?.[s.id] ?? current?.physical_outputs?.segments?.[s.id]?.heat_w ?? null);
    const {_orig, ...pure} = s;
    return {
      ...pure,
      underfloor_feature: underfloor,
      heat_w: Number.isFinite(heatW) ? roundN(heatW, 3) : null,
    };
  });

  // Underfloor cargo bays (matches Python ir.py coordinates).
  const cargoBays = [];
  for (const s of segments) {
    if (s.role === "cargo_fwd" || s.role === "cargo_aft" || s.underfloor_feature === "cargo_bay") {
      const mid = findStationAtX(0.5 * (s.start_x_m + s.end_x_m));
      const d = mid.section_height_m;
      const zTop = floors.length ? floors[0].z_m - 0.03 : mid.z_center_m - d * 0.16;
      const zBot = mid.z_center_m - d * 0.45;
      if (zTop > zBot + 0.05) {
        cargoBays.push({
          id: `cargo:${s.id}`,
          name: s.name || (s.role === "cargo_fwd" ? "前下舱货舱" : "后下舱货舱"),
          segment_id: s.id,
          position: s.role === "cargo_fwd" ? "forward" : "aft",
          start_x_m: s.start_x_m + 0.08,
          end_x_m: s.end_x_m - 0.08,
          width_m: roundN(mid.section_width_m * 0.72, 6),
          height_m: roundN(zTop - zBot, 6),
          z_top_m: zTop,
          z_bottom_m: zBot,
        });
      }
    }
  }

  // Pressure and interzone bulkheads (matches Python ir.py dome depth formula).
  const bulkheads = (spec.partitions ?? []).map((p, idx) => {
    const st = findStation(p.frame_id);
    const w = st?.section_width_m ?? diameterM;
    const d = st?.section_height_m ?? diameterM;
    const leftZ = p.raw?.left_zone_id;
    const rightZ = p.raw?.right_zone_id;
    const hasZonePair = leftZ !== undefined || rightZ !== undefined;
    const isEndCap = hasZonePair
      ? !(leftZ && rightZ)
      : Boolean((pressFwdFrame && st && st.id === String(pressFwdFrame.id)) || (pressAftFrame && st && st.id === String(pressAftFrame.id)));
    const isFwd = isEndCap && (st ? st.x_m <= (pressStartX + pressEndX) * 0.5 : false);
    const domeDir = isEndCap ? (isFwd ? -1 : 1) : 0;
    const domeDepthM = domeDir === 0 ? 0 : Math.max(0.08, 0.16 * Math.max(w, d)) * domeDir;
    return {
      id: String(p.id ?? `bulkhead-${idx}`),
      name: String(p.name ?? p.id ?? `隔板 ${idx + 1}`),
      frame_id: st?.id ?? String(p.frame_id),
      frame_label: st?.label ?? String(p.frame_id),
      x_m: st?.x_m ?? 0,
      kind: p.kind ?? (isEndCap ? "exterior" : "interzone"),
      shape: p.shape ?? (domeDir !== 0 ? "dome" : "flat"),
      side: p.side ?? "full",
      width_m: w,
      height_m: d,
      z_center_m: st?.z_center_m ?? 0,
      dome_dir: domeDir,
      dome_depth_m: domeDepthM,
      sagitta_m: domeDepthM,
    };
  });

  // Windows mapped along real segment axial spans (preserving raw normal & symmetric for IR digest parity).
  const rawWindowLookup = new Map();
  if (Array.isArray(model.segments)) {
    for (const rawSeg of model.segments) {
      if (!rawSeg || typeof rawSeg !== "object") continue;
      for (const rw of rawSeg.windows ?? []) {
        if (!rw || typeof rw !== "object") continue;
        const wid = String(rw.id ?? "");
        if (wid) {
          rawWindowLookup.set(`${rawSeg.id ?? ""}::${wid}`, rw);
          if (!rawWindowLookup.has(wid)) rawWindowLookup.set(wid, rw);
        }
      }
    }
  }
  for (const rw of [...(model.windows ?? []), ...(model.glazing_conduction ?? [])]) {
    if (!rw || typeof rw !== "object") continue;
    const wid = String(rw.id ?? "");
    if (wid) {
      if (rw.segment_id != null) rawWindowLookup.set(`${rw.segment_id}::${wid}`, rw);
      if (!rawWindowLookup.has(wid)) rawWindowLookup.set(wid, rw);
    }
  }
  const windows = (spec.windows ?? []).map((w, idx) => {
    const owner = segments.find(s => s.id === String(w.segment_id)) ?? null;
    const startX = owner?.start_x_m ?? pressStartX;
    const endX = owner?.end_x_m ?? pressEndX;
    const count = Math.max(0, Math.round(w.count ?? 0));
    const perSide = w.kind === "windshield" || w.kind === "canopy" ? Math.max(1, count) : Math.ceil(count / 2);
    const pad = Math.min(0.45, (endX - startX) * 0.1);
    const x0w = startX + pad;
    const x1w = Math.max(x0w, endX - pad);
    const positions = [];
    for (let i = 0; i < Math.min(perSide, 28); i++) {
      const frac = (i + 0.5) / Math.max(1, Math.min(perSide, 28));
      const x = x0w + (x1w - x0w) * frac;
      const st = stations.find(s => s.x_m >= x) ?? stations.at(-1);
      positions.push({
        x_m: roundN(x, 6),
        z_m: roundN((st?.z_center_m ?? 0) + (st?.section_height_m ?? diameterM) * (w.kind === "windshield" ? 0.18 : 0.08), 6),
      });
    }
    const wid = String(w.id ?? `window-${idx}`);
    const rawWin = rawWindowLookup.get(`${owner?.id ?? w.segment_id ?? ""}::${wid}`) ?? rawWindowLookup.get(wid) ?? null;
    const rawNormal = rawWin?.normal;
    const normal = Array.isArray(rawNormal) && rawNormal.length === 3 && rawNormal.every(v => typeof v === "number" && Number.isFinite(v))
      ? [rawNormal[0], rawNormal[1], rawNormal[2]]
      : [0, 1, 0];
    const symmetric = (rawWin?.symmetric === undefined ? true : Boolean(rawWin.symmetric)) && Math.abs(normal[1]) > 0.05;
    return {
      id: wid,
      name: String(w.name ?? "透明面"),
      segment_id: owner?.id ?? null,
      kind: w.kind ?? "cabin",
      count,
      area_m2: Number.isFinite(w.area_m2) ? w.area_m2 : null,
      normal,
      symmetric,
      positions,
    };
  });

  // Longitudinal stringers distributed evenly around the upper and side crown/cheek arcs.
  const stringerRuns = Array.isArray(model.stringer_runs)
    ? model.stringer_runs
    : (Array.isArray(model.stringer_stations) ? model.stringer_stations : []);
  const stringers = [];
  if (stringerRuns.length) {
    stringerRuns.forEach((run, idx) => {
      const sf = findStation(run.start_frame_id) ?? firstStation;
      const ef = findStation(run.end_frame_id) ?? lastStation;
      const count = Math.max(2, Math.min(64, Math.round(run.count ?? 12)));
      const angles = Array.from({length: count}, (_, i) => roundN((2 * Math.PI * i) / count, 6));
      stringers.push({
        id: String(run.id ?? `stringer-run-${idx}`),
        name: String(run.name ?? `长桁组 ${idx + 1}`),
        start_x_m: roundN(sf?.x_m ?? pressStartX, 6),
        end_x_m: roundN(ef?.x_m ?? pressEndX, 6),
        count,
        height_m: roundN(Number.isFinite(run.height_m) && run.height_m > 0 ? run.height_m : 0.025, 6),
        angles_rad: angles,
      });
    });
  } else {
    const segCounts = segments.map(s => s.stringer_count).filter(n => Number.isFinite(n) && n > 0);
    const derivedCount = segCounts.length ? Math.round(Math.max(...segCounts)) : (layoutClass === "airliner" ? 24 : layoutClass === "jet" ? 16 : 12);
    const clampedCount = Math.max(6, Math.min(48, derivedCount));
    stringers.push({
      id: "stringer-run:default",
      name: `纵向长桁 (${clampedCount})`,
      start_x_m: roundN(pressStartX, 6),
      end_x_m: roundN(pressEndX, 6),
      count: clampedCount,
      height_m: 0.025,
      angles_rad: Array.from({length: clampedCount}, (_, i) => roundN((2 * Math.PI * i) / clampedCount, 6)),
    });
  }

  // Empennage (vertical stabilizer + horizontal stabilizer) anchored to frame_id station or aft tailcone.
  const rawVtail = envInput.vertical_tail_ref ?? envInput.vertical_tail ?? {};
  const vtEnabled = rawVtail.enabled !== undefined
    ? rawVtail.enabled !== false
    : (envDerived.vertical_tail_ref?.enabled !== false);
  const explicitVtFrame = findStation(rawVtail.frame_id ?? rawVtail.root_frame_id);
  const vtailRootX = Number.isFinite(rawVtail.x_m)
    ? Number(rawVtail.x_m)
    : explicitVtFrame
      ? explicitVtFrame.x_m
      : (tailEnabled ? pressEndX + tailLenM * 0.22 : pressEndX);
  const vtailChordBasis = tailEnabled ? tailLenM : Math.max(1.0, diameterM * 1.1);
  const vtailRootChord = firstFinite(
    Number.isFinite(rawVtail.root_chord_m) && rawVtail.root_chord_m > 0 ? Number(rawVtail.root_chord_m) : null,
    Number.isFinite(envDerived.vertical_tail_ref?.root_chord_m) && envDerived.vertical_tail_ref.root_chord_m > 0 ? Number(envDerived.vertical_tail_ref.root_chord_m) : null,
    Math.max(1.0, vtailChordBasis * 0.56),
  );
  // Canonical height_m with span_m fallback (matches Python ir.py).
  const vtailHeight = (Number.isFinite(rawVtail.height_m) && rawVtail.height_m > 0)
    ? Number(rawVtail.height_m)
    : (Number.isFinite(rawVtail.span_m) && rawVtail.span_m > 0)
      ? Number(rawVtail.span_m)
      : (Number.isFinite(envDerived.vertical_tail_ref?.height_m) && envDerived.vertical_tail_ref.height_m > 0)
        ? Number(envDerived.vertical_tail_ref.height_m)
        : (Number.isFinite(envDerived.vertical_tail_ref?.span_m) && envDerived.vertical_tail_ref.span_m > 0)
          ? Number(envDerived.vertical_tail_ref.span_m)
          : Math.max(1.1, (lastStation?.section_height_m ?? diameterM) * 1.15);
  const vtailTaper = firstFinite(rawVtail.taper_ratio, envDerived.vertical_tail_ref?.taper_ratio, 0.34);
  const vtailTipChord = firstFinite(
    Number.isFinite(rawVtail.tip_chord_m) && rawVtail.tip_chord_m > 0 ? Number(rawVtail.tip_chord_m) : null,
    Number.isFinite(envDerived.vertical_tail_ref?.tip_chord_m) && envDerived.vertical_tail_ref.tip_chord_m > 0 ? Number(envDerived.vertical_tail_ref.tip_chord_m) : null,
    vtailRootChord * vtailTaper,
  );
  const vtailSweepDeg = firstFinite(rawVtail.sweep_deg, envDerived.vertical_tail_ref?.sweep_deg, 36.0);
  const vtailSweepM = vtailHeight * Math.tan((vtailSweepDeg * Math.PI) / 180);
  const vtailRootStation = findStationAtX(Math.min(vtailRootX, pressEndX));
  const finBaseZ = (vtailRootStation?.z_center_m ?? tailZ0) + (vtailRootStation?.section_height_m ?? tailH) * 0.42;
  const finTipZ = finBaseZ + vtailHeight;

  const verticalTail = vtEnabled
    ? {
      id: "empennage:vertical_tail",
      name: "垂直尾翼",
      enabled: true,
      frame_id: explicitVtFrame?.id ?? null,
      root_le_x_m: roundN(vtailRootX, 6),
      root_te_x_m: roundN(vtailRootX + vtailRootChord, 6),
      root_x_start_m: roundN(vtailRootX, 6),
      root_x_end_m: roundN(vtailRootX + vtailRootChord, 6),
      root_z_m: roundN(finBaseZ, 6),
      z_root_m: roundN(finBaseZ, 6),
      tip_le_x_m: roundN(vtailRootX + vtailSweepM, 6),
      tip_te_x_m: roundN(vtailRootX + vtailSweepM + vtailTipChord, 6),
      tip_z_m: roundN(finTipZ, 6),
      z_tip_m: roundN(finTipZ, 6),
      height_m: roundN(vtailHeight, 6),
      span_m: roundN(vtailHeight, 6),
      dorsal_start_x_m: roundN(Math.max(pressStartX, vtailRootX - diameterM * 0.6), 6),
    }
    : null;

  const isTTailMounted = tailConfig === "t-tail" && vtEnabled;
  const horizontalTail = (tailEnabled || vtEnabled)
    ? {
      id: "empennage:horizontal_tail",
      name: "水平尾翼",
      is_t_tail: isTTailMounted,
      root_le_x_m: roundN(
        isTTailMounted
          ? vtailRootX + vtailSweepM - vtailTipChord * 0.1
          : (tailEnabled ? pressEndX + tailLenM * 0.16 : pressEndX),
        6,
      ),
      root_te_x_m: roundN(
        isTTailMounted
          ? vtailRootX + vtailSweepM + vtailTipChord * 1.15
          : (tailEnabled ? tailEndX + diameterM * 0.18 : pressEndX + diameterM * 0.6),
        6,
      ),
      z_m: roundN(isTTailMounted ? finTipZ - 0.06 : (tailEnabled ? tailTipZ : tailZ0), 6),
      half_span_m: roundN(diameterM * 1.45, 6),
    }
    : null;

  const empennage = {
    tail_config: tailConfig,
    vertical_tail: verticalTail,
    horizontal_tail: horizontalTail,
  };

  // Build unified loft_shells mirroring Python ir.py (only including enabled non-pressurized shells).
  const loftShells = [];
  if (noseEnabled && noseLoft.length) {
    loftShells.push({
      id: "shell:radome",
      segment_id: null,
      zone_id: null,
      name: "前非气密雷达罩",
      role: "radome",
      underfloor_feature: "none",
      pressurized: false,
      hatch_pattern: "diagonal",
      profile: noseProfile,
      x_start_m: roundN(noseStartX, 6),
      x_end_m: roundN(pressStartX, 6),
      rings: noseLoft.map(st => st.ring.map(([y, z]) => [st.x_m, y, z])),
    });
  }
  for (const seg of segments) {
    const segStations = stations.filter(st => st.x_m >= seg.start_x_m - 1e-6 && st.x_m <= seg.end_x_m + 1e-6);
    if (segStations.length < 2) continue;
    loftShells.push({
      id: `shell:${seg.id}`,
      segment_id: seg.id,
      zone_id: seg.zone_id ?? null,
      name: seg.name,
      role: seg.role,
      underfloor_feature: seg.underfloor_feature,
      pressurized: segStations.every(st => st.is_pressurized),
      hatch_pattern: null,
      x_start_m: segStations[0].x_m,
      x_end_m: segStations.at(-1).x_m,
      rings: segStations.map(st => st.profile_ring.map(([y, z]) => [st.x_m, y, z])),
    });
  }
  if (tailEnabled && tailLoft.length) {
    loftShells.push({
      id: "shell:tail_cone",
      segment_id: null,
      zone_id: null,
      name: "后非气密上翘尾锥",
      role: "tail_cone",
      underfloor_feature: "none",
      pressurized: false,
      hatch_pattern: "diagonal",
      profile: tailProfile,
      upsweep_deg: roundN(tailUpsweepDeg, 6),
      x_start_m: roundN(pressEndX, 6),
      x_end_m: roundN(tailEndX, 6),
      rings: tailLoft.map(st => st.ring.map(([y, z]) => [st.x_m, y, z])),
    });
  }

  // Canonical pure-geometry subset shared 1-to-1 with Python `temperature_load/blueprint/ir.py`.
  // Uses raw full-precision floats so `computeGeometryDigest` rounds once (eliminates R2-16 double-rounding).
  const geometrySubset = {
    schema_version: IR_SCHEMA_VERSION,
    ring_samples: RING_SAMPLES,
    envelope: {
      layout_class: layoutClass,
      tail_config: tailConfig,
      engine_mount: engineMount,
      cross_section_default: defaultCrossShape,
      nose_enabled: Boolean(noseEnabled),
      nose_profile: noseEnabled ? noseProfile : null,
      nose_length_m: noseEnabled ? noseLenM : null,
      nose_z_offset_m: noseEnabled ? noseZOffsetM : null,
      tail_enabled: Boolean(tailEnabled),
      tail_upsweep_deg: tailEnabled ? tailUpsweepDeg : null,
      tail_length_m: tailEnabled ? tailLenM : null,
      tail_tip_height_ratio: tailEnabled ? tailTipHeightRatio : null,
      vertical_tail_enabled: Boolean(vtEnabled),
      vertical_tail_height_m: vtEnabled ? vtailHeight : null,
      vertical_tail_root_x_m: vtEnabled ? vtailRootX : null,
      vertical_tail_root_chord_m: vtEnabled ? vtailRootChord : null,
      vertical_tail_tip_chord_m: vtEnabled ? vtailTipChord : null,
      vertical_tail_sweep_m: vtEnabled ? vtailSweepM : null,
      vertical_tail_z_root_m: vtEnabled ? finBaseZ : null,
    },
    stations: stations.map(st => ({
      id: st.id,
      label: st.label,
      order: st.order,
      x_m: st.x_m,
      z_center_m: st.z_center_m,
      width_m: st.section_width_m,
      height_m: st.section_height_m,
      shape: st.section_shape,
      crease_z_m: st.crease_z_m ?? null,
      lower_radius_ratio: st.lower_radius_ratio ?? 0.86,
      pressurized: st.is_pressurized,
      rib_height_m: st.rib_height_m,
      rib_thickness_m: st.rib_thickness_m,
    })),
    segments: segments.map(s => {
      const rawSeg = rawSegById.get(s.id);
      const strRows = Array.isArray(rawSeg?.stringers) ? rawSeg.stringers : null;
      const strCount = strRows
        ? strRows.reduce((acc, sr) => acc + (sr && typeof sr === "object" ? Math.max(1, Math.round(sr.count || 1)) : 0), 0)
        : (Number.isFinite(s.stringer_count) && s.stringer_count > 0 ? Math.round(s.stringer_count) : 0);
      return {
        id: s.id,
        start_frame_id: s.start_frame_id ?? null,
        end_frame_id: s.end_frame_id ?? null,
        stringer_count: strCount,
      };
    }),
    bulkheads: bulkheads.map(b => ({
      id: b.id,
      frame_id: b.frame_id ?? null,
      x_m: b.x_m,
      shape: b.shape ?? "flat",
      dome_depth_m: b.dome_depth_m ?? 0,
    })),
    floors: floors.map(fl => ({
      id: fl.id,
      segment_id: fl.segment_id ?? null,
      start_x_m: fl.start_x_m,
      end_x_m: fl.end_x_m,
      z_m: fl.z_m,
    })),
    wing_box: wingBox
      ? {start_x_m: wingBox.start_x_m, end_x_m: wingBox.end_x_m, z_top_m: wingBox.z_top_m, z_bottom_m: wingBox.z_bottom_m}
      : null,
    cargo_bays: cargoBays.map(cb => ({
      segment_id: cb.segment_id ?? null,
      start_x_m: cb.start_x_m,
      end_x_m: cb.end_x_m,
      z_top_m: cb.z_top_m,
      z_bottom_m: cb.z_bottom_m,
    })),
    windows: windows.map(w => ({
      id: w.id,
      segment_id: w.segment_id ?? null,
      count: Math.max(1, Math.round(w.count || 1)),
      area_m2: Math.max(0.01, Number.isFinite(w.area_m2) && w.area_m2 > 0 ? w.area_m2 : 0.08),
      normal: w.normal,
      symmetric: w.symmetric,
    })),
  };

  const modelDigest = computeGeometryDigest(geometrySubset);
  const totalGrossArea = segments.reduce((sum, s) => sum + (s.gross_area_m2 ?? 0), 0);
  const totalNetArea = segments.reduce((sum, s) => sum + (s.net_area_m2 ?? 0), 0);

  // Compute global bounds strictly over active geometry (omitting disabled nose, tail, and vertical tail).
  const xCandidates = stations.map(st => st.x_m);
  if (noseEnabled) xCandidates.push(noseStartX, pressStartX);
  if (tailEnabled) xCandidates.push(pressEndX, tailEndX);
  if (vtEnabled && verticalTail) {
    xCandidates.push(verticalTail.root_le_x_m, verticalTail.root_te_x_m, verticalTail.tip_le_x_m, verticalTail.tip_te_x_m);
  }
  const xMin = xCandidates.length ? Math.min(...xCandidates) : 0;
  const xMax = xCandidates.length ? Math.max(...xCandidates) : 0;
  const maxHalfW = Math.max(
    diameterM * 0.52,
    ...stations.map(st => st.section_width_m * 0.5),
    ...(wingBox ? [wingBox.width_m * 0.5] : []),
  );
  const yMin = -maxHalfW;
  const yMax = maxHalfW;
  const zCandidates = [-diameterM * 0.56, diameterM * 0.56];
  for (const st of stations) {
    zCandidates.push(st.z_center_m - st.section_height_m * 0.5, st.z_center_m + st.section_height_m * 0.5);
  }
  if (noseEnabled) {
    for (const st of noseLoft) {
      zCandidates.push(st.z_center_m - st.height_m * 0.5, st.z_center_m + st.height_m * 0.5);
    }
  }
  if (tailEnabled) {
    for (const st of tailLoft) {
      zCandidates.push(st.z_center_m - st.height_m * 0.5, st.z_center_m + st.height_m * 0.5);
    }
  }
  if (wingBox) zCandidates.push(wingBox.z_bottom_m, wingBox.z_top_m);
  if (vtEnabled && verticalTail) zCandidates.push(verticalTail.root_z_m, verticalTail.tip_z_m);
  const zMin = Math.min(...zCandidates);
  const zMax = Math.max(...zCandidates);

  const bodyMinX = noseEnabled ? Math.min(x0, noseStartX) : x0;
  const bodyMaxX = tailEnabled ? Math.max(xEnd, tailEndX) : xEnd;
  const overallLengthM = Math.max(0, bodyMaxX - bodyMinX);
  const boundsLengthM = Math.max(0, xMax - xMin);

  const components = {
    bulkheads,
    floors,
    wing_box: wingBox,
    cargo_bays: cargoBays,
    windows,
    stringers,
    empennage,
  };

  return {
    schema_version: IR_SCHEMA_VERSION,
    model_digest: modelDigest,
    name: String(spec.name ?? model.name ?? project.title ?? "座舱"),
    source_schema: spec.schema,
    empty: stations.length === 0,
    ring_samples: RING_SAMPLES,
    axes: {x: "aft", y: "starboard", z: "up", units: "m"},
    bounds: {
      min: [roundN(xMin, 6), roundN(yMin, 6), roundN(zMin, 6)],
      max: [roundN(xMax, 6), roundN(yMax, 6), roundN(zMax, 6)],
      length_m: roundN(boundsLengthM, 6),
      diameter_m: roundN(diameterM, 6),
      fineness: roundN(boundsLengthM / Math.max(diameterM, 1e-6), 6),
      x_min_m: roundN(xMin, 6),
      x_max_m: roundN(xMax, 6),
      y_min_m: roundN(yMin, 6),
      y_max_m: roundN(yMax, 6),
      z_min_m: roundN(zMin, 6),
      z_max_m: roundN(zMax, 6),
    },
    envelope_meta: {
      layout_class: layoutClass,
      tail_config: tailConfig,
      engine_mount: engineMount,
      cross_section_default: defaultCrossShape,
      diameter_source: diameterSource,
      nose_enabled: Boolean(noseEnabled),
      tail_enabled: Boolean(tailEnabled),
      vertical_tail_enabled: Boolean(vtEnabled),
    },
    summary: {
      frame_count: stations.length,
      segment_count: segments.length,
      pressurized_length_m: roundN(Math.max(0, pressEndX - pressStartX), 6),
      overall_length_m: roundN(overallLengthM, 6),
      max_diameter_m: roundN(diameterM, 6),
      diameter_source: diameterSource,
      gross_area_m2: roundN(totalGrossArea, 3),
      net_area_m2: roundN(totalNetArea, 3),
      total_heat_w: Number.isFinite(spec.loads?.totalW) ? roundN(spec.loads.totalW, 2) : null,
    },
    airframe_envelope: {
      layout_class: layoutClass,
      tail_config: tailConfig,
      engine_mount: engineMount,
      cross_section_default: defaultCrossShape,
      pressurized_span: {
        fwd_frame_id: pressFwdFrame?.id ?? null,
        aft_frame_id: pressAftFrame?.id ?? null,
        fwd_frame_label: pressFwdFrame?.label ?? null,
        aft_frame_label: pressAftFrame?.label ?? null,
        start_x_m: roundN(pressStartX, 6),
        end_x_m: roundN(pressEndX, 6),
      },
      nose_section: noseSection,
      tail_section: tailSection,
    },
    stations,
    loft_shells: loftShells,
    segments,
    components,
    bulkheads,
    floors,
    wing_box: wingBox,
    cargo_bays: cargoBays,
    windows,
    stringers,
    empennage,
    loads: {
      has_personnel: Boolean(spec.loads?.hasPersonnel),
      has_equipment: Boolean(spec.loads?.hasEquipment),
      equipment_enabled: Boolean(spec.loads?.equipmentEnabled),
      has_solar: Boolean(spec.loads?.hasSolar),
      total_w: Number.isFinite(spec.loads?.totalW) ? roundN(spec.loads.totalW, 2) : null,
    },
  };
}
