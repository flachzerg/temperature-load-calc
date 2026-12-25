import {geometry} from "../geometry/model.js";

/** Sum only finite numeric entries, returning null when none exist.
 * @param {Array<number|null|undefined>} values
 * @returns {number|null} */
function finiteSum(values) {
  let found = false;
  let total = 0;
  for (const v of values) {
    if (Number.isFinite(v)) {
      total += v;
      found = true;
    }
  }
  return found ? total : null;
}

/** Merge sparse catalog row overrides over SI table schema defaults.
 * @param {object|undefined} table
 * @param {object[]|undefined} edits
 * @returns {object[]} */
function mergeTableRows(table, edits = []) {
  const rows = new Map(
    (table?.rows ?? []).map(row => [
      row.id,
      {
        id: row.id,
        ...Object.fromEntries(
          (row.items ?? []).map(cell => [cell.binding?.field ?? cell.column, cell.value ?? cell.default]),
        ),
      },
    ]),
  );
  for (const row of edits ?? []) {
    if (row && row.id != null) rows.set(row.id, {...rows.get(row.id), ...row});
  }
  return [...rows.values()];
}

/** Classify a window entity purely from its display name or identifier.
 * @param {object} win
 * @returns {"canopy"|"windshield"|"vent"|"obs"|"cabin"} */
export function classifyWindowKind(win) {
  const text = `${win?.name ?? ""} ${win?.id ?? ""}`;
  if (/canopy|座舱罩/i.test(text)) return "canopy";
  if (/windshield|风挡/i.test(text)) return "windshield";
  if (/vent|通风/i.test(text)) return "vent";
  if (/obs|observation|观察/i.test(text)) return "obs";
  return "cabin";
}

/** Build a canonical empty specification when no stationing or segments exist.
 * @param {"v2"|"v3"|"vnext-1"} schema
 * @param {string} name
 * @returns {object} */
function emptySpec(schema, name = "座舱") {
  return {
    schema,
    name,
    empty: true,
    frames: [],
    lengthM: 0,
    pressurizedRange: null,
    zones: [],
    segments: [],
    windows: [],
    floors: [],
    partitions: [],
    loads: {hasPersonnel: false, hasEquipment: false, equipmentEnabled: false, hasSolar: false, totalW: null},
    metadata: {},
  };
}

/** Match a frame identifier or label against the normalized frame list.
 * @param {object[]} frames
 * @param {string|number|null|undefined} token
 * @returns {object|null} */
function findFrame(frames, token) {
  if (token == null) return null;
  const key = String(token);
  return frames.find(f => String(f.id) === key) ?? frames.find(f => String(f.label) === key) ?? null;
}

/** Adapt a legacy v2 handoff project (frame_range + segments + optional catalog manifest).
 * @param {object} input
 * @param {object} [options]
 * @returns {object} */
export function adaptLegacyHandoff(input, options = {}) {
  const project = input?.project ?? input?.default_project ?? input ?? {};
  const model = project.aircraft ?? project.model ?? {};
  const tables = input?.parameter_catalog?.table_schemas ?? options.tableSchemas;
  const rawSegments = tables?.segments ? mergeTableRows(tables.segments, model.segments) : (model.segments ?? []);
  const rawWindows = tables?.glazing_conduction
    ? mergeTableRows(tables.glazing_conduction, model.glazing_conduction)
    : (model.glazing_conduction ?? model.windows ?? []);

  const first = Number(model.frame_range?.first ?? rawSegments[0]?.frame_range?.[0]);
  const last = Number(model.frame_range?.last ?? rawSegments.at(-1)?.frame_range?.[1]);
  if (!Number.isFinite(first) || !Number.isFinite(last) || last < first) {
    return emptySpec("v2", model.name || project.title || "座舱");
  }

  const count = Math.round(last - first) + 1;
  const segLenSum = rawSegments.length && rawSegments.every(s => Number.isFinite(s.length_m) && s.length_m > 0)
    ? finiteSum(rawSegments.map(s => s.length_m))
    : null;
  const lengthM = (Number.isFinite(model.length_m) && model.length_m > 0 ? model.length_m : null)
    ?? segLenSum
    ?? Math.max(1, last - first) * 0.45;

  const spanCount = Math.max(1, count - 1);
  const frameXMap = new Map();
  let cursor = 0;
  const frames = [];
  for (let i = 0; i < count; i++) {
    const id = first + i;
    const owner = rawSegments.find(s => Array.isArray(s.frame_range) && s.frame_range[0] <= id && id < s.frame_range[1]);
    let step = lengthM / spanCount;
    if (segLenSum && owner && owner.length_m > 0) {
      const segSpan = Math.max(1, owner.frame_range[1] - owner.frame_range[0]);
      step = owner.length_m / segSpan;
    }
    const perimeter = Number.isFinite(model.perimeter_m) && model.perimeter_m > 0
      ? model.perimeter_m
      : (rawSegments.length && owner?.perimeter_m > 0 ? owner.perimeter_m : null);
    frameXMap.set(id, cursor);
    frames.push({
      id,
      label: String(id),
      order: i,
      x_m: cursor,
      spacing_to_next_m: i < count - 1 ? step : 0,
      perimeter_m: perimeter,
      height_m: null,
    });
    if (i < count - 1) cursor += step;
  }
  const actualLength = frames.length ? frames.at(-1).x_m - frames[0].x_m : lengthM;

  const zoneIds = [...new Set(rawSegments.map(s => s.zone_id ?? s.aggregate).filter(Boolean))];
  const zones = zoneIds.map(id => ({
    id,
    name: id === "cockpit" ? "驾驶舱" : id === "cabin" ? "客舱" : String(id),
    group: id,
  }));

  const windows = rawWindows.map((w, idx) => {
    const id = String(w.id ?? `window-${idx}`);
    const kind = /cockpit|windshield|驾驶|风挡/i.test(`${w.name ?? ""} ${id}`) ? "windshield" : classifyWindowKind(w);
    const segmentId = w.segment_id
      ?? (kind === "windshield"
        ? rawSegments.find(s => s.aggregate === "cockpit")?.id
        : rawSegments.find(s => s.aggregate !== "cockpit")?.id)
      ?? null;
    return {
      id,
      name: w.name ?? (kind === "windshield" ? "驾驶舱透明面" : "客舱舷窗"),
      segment_id: segmentId,
      count: Number.isFinite(w.count) ? Math.max(0, w.count) : 0,
      area_m2: Number.isFinite(w.area_m2) ? w.area_m2 : null,
      kind,
    };
  });

  const segments = rawSegments.map(s => {
    const [f1, f2] = Array.isArray(s.frame_range) ? s.frame_range : [first, last];
    const x1 = frameXMap.get(f1) ?? 0;
    const x2 = frameXMap.get(f2) ?? actualLength;
    const segLen = Number.isFinite(s.length_m) && s.length_m > 0 ? s.length_m : Math.max(0, x2 - x1);
    const segWins = windows.filter(w => w.segment_id === s.id);
    const hasFloor = Boolean(s.has_airtight_floor);
    const floorArea = Number.isFinite(s.floor_area_m2) ? s.floor_area_m2 : null;
    const floors = hasFloor ? [{id: `floor-${s.id}`, name: "气密地板", segment_id: s.id, area_m2: floorArea, width_m: null, length_m: segLen, enabled: true}] : [];
    const currentSeg = options.current?.segments?.find(row => row.segment_id === s.id);
    return {
      id: String(s.id),
      name: s.name ?? String(s.id),
      zone_id: s.zone_id ?? s.aggregate ?? "cabin",
      aggregate: s.aggregate ?? null,
      start_frame_id: f1,
      end_frame_id: f2,
      side: "full",
      length_m: segLen,
      gross_m2: Number.isFinite(s.gross_skin_area_m2) ? s.gross_skin_area_m2 : null,
      net_m2: Number.isFinite(s.opaque_skin_area_m2) ? s.opaque_skin_area_m2 : null,
      layer_stack_id: null,
      hasFloor,
      floorAreaM2: floorArea,
      floors,
      windows: segWins,
      heatW: Number.isFinite(currentSeg?.structural_w) ? currentSeg.structural_w : null,
      legacyPartId: `seg-${s.id}`,
      stringer_count: Number.isFinite(s.stringer_count) ? s.stringer_count : null,
    };
  });

  const floors = segments.flatMap(s => s.floors);
  const partitions = [
    {id: `partition-b${first}`, name: `${first} 框前隔板`, frame_id: first, kind: "exterior", side: "full"},
    {id: `partition-b${last}`, name: `${last} 框后隔板`, frame_id: last, kind: "exterior", side: "full"},
  ];
  const wfNodes = project.workflow?.nodes ?? [];
  const equipmentEnabled = wfNodes.length
    ? wfNodes.some(node => node.type === "loads.equipment" && node.enabled !== false)
    : true;

  return {
    schema: "v2",
    name: model.name || project.title || "座舱",
    empty: !segments.length && !frames.length,
    frames,
    lengthM: actualLength,
    pressurizedRange: {startId: first, endId: last},
    zones,
    segments,
    windows,
    floors,
    partitions,
    loads: {
      hasPersonnel: true,
      hasEquipment: true,
      equipmentEnabled,
      hasSolar: true,
      totalW: Number.isFinite(options.current?.total_w) ? options.current.total_w : null,
    },
    metadata: model.metadata ?? {},
  };
}

/** Shared normalizer for v3 ParametricCabinModel and vnext-1 documents.
 * @param {"v3"|"vnext-1"} schema
 * @param {object} input
 * @param {object} [options]
 * @returns {object} */
function adaptStationModel(schema, input, options = {}) {
  const project = input?.project ?? input?.default_project ?? input ?? {};
  const model = project.model ?? project.aircraft ?? input?.model ?? input ?? {};
  const resolved = options.resolved;
  const drawing = options.drawing ?? geometry(model, resolved);
  const rawFrames = drawing.frames ?? [];
  if (!rawFrames.length) return emptySpec(schema, model.name || project.title || "座舱");

  const frames = rawFrames.map((f, idx) => ({
    id: f.id,
    label: String(f.label ?? f.id),
    order: Number.isFinite(f.order) ? f.order : idx,
    x_m: Number.isFinite(f.x_m) ? f.x_m : 0,
    spacing_to_next_m: Number.isFinite(f.spacing_to_next_m) ? f.spacing_to_next_m : null,
    perimeter_m: Number.isFinite(f.perimeter_m) ? f.perimeter_m : null,
    height_m: Number.isFinite(f.height_m) ? f.height_m : null,
  }));

  const lengthM = Number.isFinite(drawing.length) && drawing.length > 0
    ? drawing.length
    : Math.max(0, frames.at(-1).x_m - frames[0].x_m);

  const byId = new Map(frames.map(f => [f.id, f]));
  const segSides = model.metadata?.segment_sides ?? {};
  const bhSides = model.metadata?.bulkhead_sides ?? {};
  const current = options.current;

  const rawWindows = Array.isArray(model.windows)
    ? model.windows
    : (drawing.segments ?? []).flatMap(s => (s.windows ?? []).map(w => ({...w, segment_id: w.segment_id ?? s.id})));
  const windows = rawWindows.map((w, idx) => ({
    id: String(w.id ?? `window-${idx}`),
    name: w.name ?? w.label ?? "透明面",
    segment_id: w.segment_id ?? null,
    count: Number.isFinite(w.count) ? Math.max(0, w.count) : 0,
    area_m2: Number.isFinite(w.area_m2) ? w.area_m2 : null,
    kind: classifyWindowKind(w),
  }));

  const segments = (drawing.segments ?? []).map(s => {
    const startId = s.start_frame_id ?? s.bounds?.start_frame_id;
    const endId = s.end_frame_id ?? s.bounds?.end_frame_id;
    const left = byId.get(startId);
    const right = byId.get(endId);
    const segLen = Number.isFinite(s.length) && s.length > 0
      ? s.length
      : (left && right ? Math.max(0, right.x_m - left.x_m) : 0);
    const explicitSide = s.coverage === "left" || s.coverage === "right"
      ? s.coverage
      : (segSides[s.id] === "left" || segSides[s.id] === "right" ? segSides[s.id] : "full");
    const segFloors = (s.floors ?? []).map((fl, idx) => ({
      id: fl.id ?? `${s.id}-floor-${idx}`,
      name: fl.name ?? "气密地板",
      segment_id: s.id,
      area_m2: Number.isFinite(fl.area_m2) ? fl.area_m2 : null,
      width_m: Number.isFinite(fl.width_m) ? fl.width_m : null,
      length_m: Number.isFinite(fl.length_m) ? fl.length_m : (segLen > 0 ? segLen : null),
      enabled: fl.enabled !== false,
    }));
    const floorAreaM2 = finiteSum(segFloors.map(fl => fl.area_m2));
    const segWins = windows.filter(w => w.segment_id === s.id);
    const power = current?.final_totals?.by_segment?.[s.id] ?? current?.physical_outputs?.segments?.[s.id]?.heat_w;
    return {
      id: s.id,
      name: s.name ?? String(s.id),
      zone_id: s.zone_id ?? null,
      start_frame_id: startId,
      end_frame_id: endId,
      side: explicitSide,
      length_m: segLen,
      gross_m2: Number.isFinite(s.gross) ? s.gross : null,
      net_m2: Number.isFinite(s.net) ? s.net : null,
      layer_stack_id: s.layer_stack_id ?? null,
      hasFloor: segFloors.length > 0 || Boolean(s.has_airtight_floor),
      floorAreaM2,
      floors: segFloors,
      windows: segWins,
      heatW: Number.isFinite(power) ? power : null,
      legacyPartId: null,
      raw: s,
    };
  });

  const floors = segments.flatMap(s => s.floors);
  const rawParts = model.bulkheads ?? model.partitions ?? [];
  const partitions = rawParts.filter(p => byId.has(p.frame_id)).map((p, idx) => ({
    id: p.id ?? `partition-${idx}`,
    name: p.name ?? String(p.id ?? `隔板${idx + 1}`),
    frame_id: p.frame_id,
    kind: p.kind ?? "exterior",
    side: p.side === "left" || p.side === "right"
      ? p.side
      : (bhSides[p.id] === "left" || bhSides[p.id] === "right" ? bhSides[p.id] : "full"),
    raw: p,
  }));

  const zones = Array.isArray(model.zones) && model.zones.length
    ? model.zones.map(z => ({id: z.id, name: z.name ?? z.label ?? String(z.id), group: z.group ?? null}))
    : [...new Set(segments.map(s => s.zone_id).filter(Boolean))].map(id => ({id, name: String(id)}));

  let pressurizedRange = null;
  const metaRange = model.metadata?.pressurized_frame_range;
  if (Array.isArray(metaRange) && metaRange.length === 2) {
    const startFrame = findFrame(frames, metaRange[0]);
    const endFrame = findFrame(frames, metaRange[1]);
    if (startFrame && endFrame && startFrame.x_m <= endFrame.x_m) {
      pressurizedRange = {startId: startFrame.id, endId: endFrame.id};
    }
  }
  if (!pressurizedRange && segments.length) {
    let startF = null;
    let endF = null;
    for (const s of segments) {
      const lf = byId.get(s.start_frame_id);
      const rf = byId.get(s.end_frame_id);
      if (lf && (!startF || lf.x_m < startF.x_m)) startF = lf;
      if (rf && (!endF || rf.x_m > endF.x_m)) endF = rf;
    }
    if (startF && endF) pressurizedRange = {startId: startF.id, endId: endF.id};
  }
  if (!pressurizedRange && frames.length >= 2) {
    pressurizedRange = {startId: frames[0].id, endId: frames.at(-1).id};
  }

  const totalW = current?.total_w ?? current?.final_totals?.total_w;
  return {
    schema,
    name: model.name || project.title || "座舱",
    empty: !frames.length || !(lengthM > 0) || !segments.some(s => s.length_m > 0),
    frames,
    lengthM,
    pressurizedRange,
    zones,
    segments,
    windows,
    floors,
    partitions,
    loads: {
      hasPersonnel: false,
      hasEquipment: false,
      equipmentEnabled: false,
      hasSolar: false,
      totalW: Number.isFinite(totalW) ? totalW : null,
    },
    metadata: model.metadata ?? {},
    layer_stacks: model.layer_stacks ?? [],
    rawModel: model,
    drawing,
  };
}

/** Adapt a v3 ParametricCabinModel project or catalog entry.
 * @param {object} input
 * @param {object} [options]
 * @returns {object} */
export function adaptParametricV3(input, options = {}) {
  return adaptStationModel("v3", input, options);
}

/** Adapt a vnext-1 aircraft editor project or catalog entry.
 * @param {object} input
 * @param {object} [options]
 * @returns {object} */
export function adaptVNext(input, options = {}) {
  return adaptStationModel("vnext-1", input, options);
}

/** Adapt an already-extracted catalogGeometry object for backward-compatible callers.
 * @param {object} data
 * @returns {object} */
export function adaptCatalogData(data) {
  const framesRaw = data?.frames ?? [];
  if (!framesRaw.length) return emptySpec("v3", data?.model?.name ?? "座舱");
  if (framesRaw.every(f => Number.isFinite(f.x_m)) && !data?.model?.frame_range && !data?.segments?.some(s => s.frame_range)) {
    const drawing = data.drawing ?? {frames: framesRaw, segments: data.segments ?? [], length: data.lengthM ?? 0, byId: new Map(framesRaw.map(f => [f.id, f]))};
    const model = {...data.model, frames: framesRaw, segments: data.segments ?? [], zones: data.zones ?? [], windows: data.windows ?? []};
    return adaptStationModel(model.model_version === "vnext-1" ? "vnext-1" : "v3", {model}, {drawing});
  }
  return adaptLegacyHandoff({
    aircraft: {
      ...data.model,
      segments: data.segments ?? [],
      length_m: data.lengthM,
    },
    parameter_catalog: data.windows?.length ? {
      table_schemas: {
        glazing_conduction: {
          rows: data.windows.map((w, i) => ({
            id: w.id ?? `win-${i}`,
            items: [
              {column: "count", default: w.count ?? 0},
              {column: "area_m2", default: w.area_m2 ?? null},
              {column: "name", default: w.name ?? ""},
            ],
          })),
        },
      },
    } : undefined,
  });
}

/** Auto-detect schema and convert any project/catalog/model payload into CabinBlueprintSpec.
 * @param {object} input
 * @param {object} [options]
 * @returns {object} */
export function buildBlueprintSpec(input, options = {}) {
  if (input && typeof input === "object" && input.schema && Array.isArray(input.frames) && "pressurizedRange" in input) {
    return input;
  }
  const project = input?.project ?? input?.default_project ?? input ?? {};
  const model = project.model ?? project.aircraft ?? input?.model ?? {};
  if (model.model_version === "vnext-1" || Array.isArray(model.frame_stations)) {
    return adaptVNext(input, options);
  }
  if (project.aircraft?.frame_range || model.frame_range || model.segments?.some(s => Array.isArray(s.frame_range))) {
    return adaptLegacyHandoff(input, options);
  }
  if (Array.isArray(model.frames) || Array.isArray(model.segments)) {
    return adaptParametricV3(input, options);
  }
  return emptySpec("v3", model.name || project.title || "座舱");
}
