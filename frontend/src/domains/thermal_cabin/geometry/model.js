/** Format a finite engineering value without trailing zeroes. @param {number} value @param {number} digits */
export function fmt(value, digits = 3) {
  return Number.isFinite(value) ? String(Number(value.toFixed(digits))) : "—";
}

/** Return a stable unused identifier without depending on mutable display names. @param {object[]} rows @param {string} prefix */
export function nextId(rows, prefix) {
  const ids = new Set(rows.map(row => row.id));
  let index = rows.length + 1;
  while (ids.has(prefix + ":" + index)) index++;
  return prefix + ":" + index;
}

/** Replace a single entity without touching other collections. @param {object} model @param {string} group @param {string} id @param {object} patch */
export function update(model, group, id, patch) {
  return {...model, [group]: model[group].map(row => row.id === id ? {...row, ...patch} : row)};
}

/** Mirror the solver's project, instance, segment and branch gates. @param {object} model @param {object} floor */
export function floorActive(model, floor) {
  const segment = model.segments?.find(item => item.id === floor.segment_id);
  return model.project_floor_enabled !== false && floor.project_floor_enabled !== false &&
    (!segment || segment.floor_enabled !== false) &&
    floor.segment_floor_enabled !== false && floor.branch_enabled !== false;
}

/** Identify the row that would be left with a dangling reference. @param {object} model @param {string} group @param {string} id */
export function referencedBy(model, group, id) {
  const fields = {
    zones: ["zone_id","left_zone_id","right_zone_id"], frames: ["start_frame_id","end_frame_id","frame_id"],
    segments: ["segment_id"], stringer_profiles: ["profile_id"],
  }[group];
  if (!fields) return null;
  for (const key of ["segments","stringer_runs","bulkheads","bands","windows","floors"]) {
    const match = model[key]?.find(row => fields.some(field => row[field] === id));
    if (match) return match.name || match.id;
  }
  return null;
}

/** Resolve non-uniform stations and net opaque areas, rejecting stale server coordinates. @param {object} model @param {object} resolved */
export function geometry(model, resolved) {
  const server = resolved?.resolved ?? resolved;
  const stations = new Map(server?.frames?.map(row => [row.id, row.x_m]));
  const rawFrames = model.frames ?? model.frame_stations ?? [];
  const ordered = [...rawFrames].sort((a,b) => a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  let position = ordered[0]?.x_m ?? model.reference_datum_m ?? 0;
  const frames = ordered.map(frame => {
    const x = stations.get(frame.id);
    const x_m = Math.abs(x - position) < 1e-10 && Number.isFinite(x) ? x : position;
    const step = Number.isFinite(frame.spacing_to_next_m)
      ? frame.spacing_to_next_m
      : (frame.spacing_source === "segment_length" && Number.isFinite(frame.interpolated_spacing_m)
        ? frame.interpolated_spacing_m
        : 0);
    position += step;
    return {...frame, x_m, spacing_to_next_m: Number.isFinite(frame.spacing_to_next_m) ? frame.spacing_to_next_m : (step > 0 ? step : frame.spacing_to_next_m)};
  });
  const byId = new Map(frames.map(frame => [frame.id, frame]));
  const segments = (model.segments ?? []).map(row => {
    const startId = row.start_frame_id ?? row.bounds?.start_frame_id;
    const endId = row.end_frame_id ?? row.bounds?.end_frame_id;
    const left = byId.get(startId), right = byId.get(endId);
    const length = right?.x_m - left?.x_m;
    const perimeter = ((left?.perimeter_m ?? 0) + (right?.perimeter_m ?? 0)) / 2;
    const span = row.width_m != null && row.height_m != null ? row.width_m * row.height_m :
      perimeter || ((left?.height_m ?? 0) + (right?.height_m ?? 0)) || 1;
    const windows = Array.isArray(row.windows) ? row.windows : (model.windows ?? []).filter(w => w.segment_id === row.id);
    const glazing = windows.reduce((sum,w) => sum + (w.count ?? 0) * (w.area_m2 ?? 0), 0);
    const basis = row.skin_area?.basis ?? row.area_mode;
    const givenArea = row.skin_area?.value_m2 ?? row.area_m2;
    const supplied = basis === "opaque_given";
    const gross = supplied ? (givenArea ?? 0) + glazing : (basis === "gross_given" && Number.isFinite(givenArea) ? givenArea : span * length);
    const net = supplied ? (givenArea ?? 0) : Math.max(0, gross - glazing);
    const floors = row.floor
      ? (model.floor_enabled !== false && row.floor.enabled ? [{id: row.floor.id || ("floor:" + row.id), name: "气密地板", ...row.floor}] : [])
      : (model.floors?.filter(f => f.segment_id === row.id && floorActive(model,f)) ?? []);
    return {...row, start_frame_id: startId, end_frame_id: endId, left, right, length, net, gross, windows, floors};
  });
  return {frames, byId, segments, length:frames.length ? frames.at(-1).x_m - frames[0].x_m : 0};
}
