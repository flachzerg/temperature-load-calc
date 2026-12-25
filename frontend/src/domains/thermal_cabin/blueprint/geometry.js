/** Clamp a finite number inside [min, max]. @param {number} v @param {number} min @param {number} max */
export function clamp(v, min, max) {
  if (!Number.isFinite(v)) return min;
  return Math.min(max, Math.max(min, v));
}

/** Infer equivalent fuselage outer diameter (m) from real frame perimeters,
 * falling back to cabin floor width W_f / 0.86 (handles models where perimeter_m === 0),
 * and finally a fineness-ratio estimate clamped safely.
 * @param {object} spec
 * @returns {{diameterM: number, source: "perimeter"|"floor"|"fineness"}} */
export function estimateDiameter(spec) {
  const frames = spec?.frames ?? [];
  const lengthM = Number.isFinite(spec?.lengthM) && spec.lengthM > 0 ? spec.lengthM : 10;

  const perims = frames.map(f => f.perimeter_m).filter(p => Number.isFinite(p) && p > 0);
  if (perims.length) {
    perims.sort((a, b) => a - b);
    // Use 85th percentile so nose/tail taper does not shrink the barrel diameter.
    const idx = Math.min(perims.length - 1, Math.floor(perims.length * 0.85));
    const rawD = perims[idx] / Math.PI;
    // Guard against tiny partial-perimeter fixtures (e.g. single curved wall segment).
    const minFromLength = Math.max(1.2, lengthM / 13.5);
    const maxFromLength = Math.min(6.4, lengthM / 2.2);
    return {diameterM: clamp(rawD, minFromLength, maxFromLength), source: "perimeter"};
  }

  const widths = [];
  for (const fl of spec?.floors ?? []) {
    if (Number.isFinite(fl.width_m) && fl.width_m > 0) {
      widths.push(fl.width_m);
      continue;
    }
    const segLen = fl.length_m ?? spec?.segments?.find(s => s.id === fl.segment_id)?.length_m;
    if (Number.isFinite(fl.area_m2) && fl.area_m2 > 0 && Number.isFinite(segLen) && segLen > 0) {
      widths.push(fl.area_m2 / segLen);
    }
  }
  if (widths.length) {
    widths.sort((a, b) => a - b);
    const widest = widths.at(-1);
    const rawD = widest / 0.86;
    const minFromLength = Math.max(1.4, lengthM / 13.5);
    const maxFromLength = Math.min(6.4, lengthM / 2.6);
    return {diameterM: clamp(rawD, minFromLength, maxFromLength), source: "floor"};
  }

  const targetFineness = lengthM >= 18 ? 8.8 : lengthM >= 9 ? 5.6 : 4.4;
  return {diameterM: clamp(lengthM / targetFineness, 1.35, 6.0), source: "fineness"};
}

/** Classify airframe aerodynamic layout strictly from geometric traits (zero preset ID hardcoding).
 * @param {object} spec
 * @param {number} diameterM
 * @returns {{airframe: "canopy"|"jet"|"airliner", config: string, tail: "t-tail"|"conventional", engine: "none"|"aft-fuselage"|"underwing"}} */
export function classifyAirframe(spec, diameterM) {
  const frameCount = spec?.frames?.length ?? 0;
  const lengthM = spec?.lengthM ?? 0;
  const zoneCount = spec?.zones?.length ?? 0;
  const hasCanopy = (spec?.windows ?? []).some(w => w.kind === "canopy");
  const fineness = diameterM > 0 ? lengthM / diameterM : 0;

  const large = frameCount >= 30 || lengthM >= 18 || fineness >= 7.2;
  const canopy = !large && (hasCanopy || (frameCount < 12 && zoneCount <= 1));

  if (canopy) {
    return {airframe: "canopy", config: "single-canopy", tail: "conventional", engine: "none"};
  }
  if (large) {
    return {airframe: "airliner", config: "conventional", tail: "conventional", engine: "underwing"};
  }
  return {airframe: "jet", config: "t-tail", tail: "t-tail", engine: "aft-fuselage"};
}

/** Assign overlapping segments or bulkheads into vertical deck lanes, honoring explicit left/right sides.
 * Left maps to upper lane (lower SVG y), right maps to lower lane (higher SVG y).
 * @param {object[]} rows
 * @param {Record<string, string>} [sides]
 * @returns {object[]} */
export function assignDeckLanes(rows, sides = {}) {
  const columns = [];
  for (const row of rows) {
    const rawSide = row.side === "left" || row.side === "right" ? row.side : sides?.[row.id];
    row._side = rawSide === "left" || rawSide === "right" ? rawSide : null;
  }
  const ordered = [...rows].sort((a, b) => Number(Boolean(b._side)) - Number(Boolean(a._side)));
  for (const row of ordered) {
    let col = row._side === "right" ? 1 : 0;
    while (columns[col]?.some(other => other.x1 < row.x2 && other.x2 > row.x1)) col++;
    (columns[col] ??= []).push(row);
    row.col = col;
  }
  const count = Math.max(columns.length, rows.some(row => row._side) ? 2 : 1);
  for (const row of rows) {
    row.colCount = count;
    if (count > 2 && columns[1]?.some(item => item._side === "right")) {
      if (row.col === 1) row.col = count - 1;
      else if (row.col > 1) row.col--;
    }
  }
  return rows;
}

/** Compute 3-tier frame tick decluttering:
 *  - Tier 1: first, last, and pressurized boundary frames (always labeled)
 *  - Tier 2: segment boundary & partition frames (labeled if collision-free)
 *  - Tier 3: remaining real frames (faint short ticks, labeled only at spacious spacing)
 * @param {object[]} frames
 * @param {Map<any, number>} stationX
 * @param {object} options
 * @returns {object[]} */
export function computeFrameTicks(frames, stationX, {tier1Ids, tier2Ids, fontPx = 6.5, minGapPx = 4} = {}) {
  if (!frames.length) return [];
  const labelText = f => `FR.${f.label ?? f.id}`;
  const estHalf = f => (labelText(f).length * fontPx * 0.62) / 2 + 1.5;

  const entries = frames.map((frame, index) => {
    const x = stationX.get(frame.id) ?? 0;
    const isEdge = index === 0 || index === frames.length - 1;
    const tier = isEdge || tier1Ids?.has(frame.id)
      ? 1
      : tier2Ids?.has(frame.id)
        ? 2
        : 3;
    const text = labelText(frame);
    return {frame, index, x, tier, text, half: estHalf(frame), showLabel: false};
  });

  // Track placed label intervals [left, right]. Place Tier 1 first, then Tier 2, then Tier 3.
  const placed = [];
  const canPlace = entry => {
    const l = entry.x - entry.half;
    const r = entry.x + entry.half;
    return placed.every(([pl, pr]) => r + minGapPx <= pl || l >= pr + minGapPx);
  };
  const place = entry => {
    entry.showLabel = true;
    placed.push([entry.x - entry.half, entry.x + entry.half]);
  };

  // Always reserve first & last frame labels first.
  if (entries.length) place(entries[0]);
  if (entries.length > 1) {
    const last = entries.at(-1);
    if (canPlace(last)) place(last);
  }
  for (const tier of [1, 2, 3]) {
    for (const entry of entries) {
      if (entry.showLabel || entry.tier !== tier) continue;
      if (tier === 3 && entry.index % 2 !== 0 && frames.length > 24) continue;
      if (canPlace(entry)) place(entry);
    }
  }
  return entries;
}

const VARIANT_BOX = {
  catalog: {
    width: 240,
    height: 82,
    cy: 39,
    barrelLeft: 32,
    barrelRight: 196,
    minR: 7.2,
    maxR: 12.2,
    noseTipMin: 12,
    tailTipMax: 228,
    tickFont: 6.2,
    tickBottom: 59,
    labelY: 66.5,
    dimY: 75,
    dimTextY: 77.5,
  },
  card: {
    width: 360,
    height: 112,
    cy: 51,
    barrelLeft: 50,
    barrelRight: 300,
    minR: 9.0,
    maxR: 16.5,
    noseTipMin: 16,
    tailTipMax: 344,
    tickFont: 7.4,
    tickBottom: 78,
    labelY: 88,
    dimY: 100,
    dimTextY: 103,
  },
  detail: {
    width: 640,
    height: 200,
    cy: 88,
    barrelLeft: 86,
    barrelRight: 538,
    minR: 15.0,
    maxR: 29.0,
    noseTipMin: 26,
    tailTipMax: 614,
    tickFont: 9.5,
    tickBottom: 138,
    labelY: 154,
    dimY: 176,
    dimTextY: 180,
  },
};

/** Resolve full parametric side-elevation geometry for any variant viewport.
 * @param {object} spec
 * @param {"catalog"|"card"|"detail"} [variant]
 * @returns {object} */
export function computeElevationLayout(spec, variant = "card") {
  const box = VARIANT_BOX[variant] ?? VARIANT_BOX.card;
  const frames = spec?.frames ?? [];
  const lengthM = Number.isFinite(spec?.lengthM) && spec.lengthM > 0 ? spec.lengthM : 1;
  const {diameterM, source: diameterSource} = estimateDiameter(spec);
  const classification = classifyAirframe(spec, diameterM);
  const {airframe, config, tail, engine} = classification;
  const fineness = lengthM / diameterM;

  // Give compact aircraft a visibly shorter/thicker barrel and airliners a sleek slender barrel
  // so 23-frame handoff vs 65-frame airliner fineness ratios are obvious at a glance.
  const fullSpan = box.barrelRight - box.barrelLeft;
  const aspectFactor = airframe === "canopy"
    ? 0.78
    : clamp(0.76 + (fineness - 3.6) * 0.044, 0.76, 1.0);
  const barrelSpan = fullSpan * aspectFactor;
  const spanShift = (fullSpan - barrelSpan) * 0.45;
  const start = box.barrelLeft + spanShift;
  const end = start + barrelSpan;

  const trueRadius = (barrelSpan * 0.5) / Math.max(1.8, fineness);
  const radius = clamp(trueRadius, box.minR, box.maxR);
  const cy = box.cy;
  const top = cy - radius;
  const bottom = cy + radius;

  const noseLen = clamp(radius * (airframe === "canopy" ? 2.5 : airframe === "jet" ? 2.35 : 2.15), box.width * 0.08, start - box.noseTipMin);
  const noseTipX = Math.max(box.noseTipMin, start - noseLen);
  const tailLen = clamp(radius * (airframe === "canopy" ? 3.2 : 2.95), box.width * 0.1, box.tailTipMax - end);
  const tailTipX = Math.min(box.tailTipMax, end + tailLen);

  // Map real physical station x_m into [start, end].
  const x0 = frames.length ? frames[0].x_m : 0;
  const stationX = new Map();
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    const frac = lengthM > 0 && Number.isFinite(f.x_m)
      ? clamp((f.x_m - x0) / lengthM, 0, 1)
      : i / Math.max(1, frames.length - 1);
    stationX.set(f.id, start + barrelSpan * frac);
  }

  // Tier 1/2 frame sets for 3-tier tick decluttering & bulkhead placement.
  const tier1Ids = new Set();
  const tier2Ids = new Set();
  if (frames.length) {
    tier1Ids.add(frames[0].id);
    tier1Ids.add(frames.at(-1).id);
  }
  if (spec.pressurizedRange) {
    tier1Ids.add(spec.pressurizedRange.startId);
    tier1Ids.add(spec.pressurizedRange.endId);
  }

  const spans = (spec.segments ?? []).map(s => {
    const x1 = stationX.get(s.start_frame_id);
    const x2 = stationX.get(s.end_frame_id);
    tier2Ids.add(s.start_frame_id);
    tier2Ids.add(s.end_frame_id);
    return {...s, x1, x2};
  }).filter(s => Number.isFinite(s.x1) && Number.isFinite(s.x2) && s.x2 > s.x1);

  const partitions = (spec.partitions ?? []).filter(p => stationX.has(p.frame_id)).map(p => {
    tier2Ids.add(p.frame_id);
    return {...p, x: stationX.get(p.frame_id)};
  });

  // Group overlapping segments into vertical deck lanes (left = upper, right = lower).
  const sortedSpans = [...spans].sort((a, b) => a.x1 - b.x1 || a.x2 - b.x2);
  for (let i = 0; i < sortedSpans.length;) {
    let j = i + 1;
    let stop = sortedSpans[i].x2;
    while (j < sortedSpans.length && sortedSpans[j].x1 < stop) {
      stop = Math.max(stop, sortedSpans[j++].x2);
    }
    assignDeckLanes(sortedSpans.slice(i, j), spec.metadata?.segment_sides);
    i = j;
  }

  // Group co-located bulkheads into vertical lanes (left = upper, right = lower).
  const partGroups = new Map();
  for (const p of partitions) {
    const list = partGroups.get(p.frame_id) ?? [];
    list.push({...p, x1: p.x - 3, x2: p.x + 3});
    partGroups.set(p.frame_id, list);
  }
  const lanedPartitions = [];
  for (const group of partGroups.values()) {
    assignDeckLanes(group, spec.metadata?.bulkhead_sides);
    lanedPartitions.push(...group);
  }

  const pressFront = spec.pressurizedRange && stationX.has(spec.pressurizedRange.startId)
    ? stationX.get(spec.pressurizedRange.startId)
    : (spans.length ? Math.min(...spans.map(s => s.x1)) : start);
  const pressAft = spec.pressurizedRange && stationX.has(spec.pressurizedRange.endId)
    ? stationX.get(spec.pressurizedRange.endId)
    : (spans.length ? Math.max(...spans.map(s => s.x2)) : end);

  const ticks = computeFrameTicks(frames, stationX, {
    tier1Ids,
    tier2Ids,
    fontPx: box.tickFont,
    minGapPx: variant === "detail" ? 8 : 4,
  });

  // Floor beam position (cleanly below cabin window beltline).
  const floorTopY = cy + radius * 0.34;
  const floorBeamDepth = clamp(radius * 0.28, 2.2, 7.2);
  const floorBottomY = Math.min(bottom - 1.2, floorTopY + floorBeamDepth);

  return {
    variant,
    box,
    spec,
    airframe,
    config,
    tail,
    engine,
    diameterM,
    diameterSource,
    fineness,
    lengthM: spec.lengthM,
    cy,
    radius,
    top,
    bottom,
    start,
    end,
    noseTipX,
    tailTipX,
    pressFront,
    pressAft,
    floorTopY,
    floorBottomY,
    stationX,
    spans: sortedSpans,
    partitions: lanedPartitions,
    ticks,
    tier1Ids,
    tier2Ids,
  };
}
