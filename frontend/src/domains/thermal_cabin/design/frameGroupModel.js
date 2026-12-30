/**
 * Pure frame station position resolution, engineering section grouping, and range batch/loft
 * mutation helpers for the Thermal Cabin Aircraft Design Dock.
 *
 * Zero DOM / React dependencies: safe to import directly in Node tests and workers.
 */

const EPS = 1e-6;
const DEFAULT_SPACING_M = 0.5;
const UNIFORM_PATCH_KEYS = [
  "spacing_to_next_m",
  "height_m",
  "thickness_m",
  "perimeter_m",
  "material_id",
];

/**
 * Round a finite number to 6 decimal places to suppress IEEE-754 accumulation drift.
 * @param {number} value
 * @returns {number}
 */
function round6(value) {
  return Math.round(value * 1e6) / 1e6;
}

/**
 * Check whether a value is a finite number.
 * @param {unknown} value
 * @returns {value is number}
 */
function isFiniteNum(value) {
  return typeof value === "number" && Number.isFinite(value);
}

/**
 * Compare two optional numeric values within tolerance.
 * Both missing/non-finite counts as equal; one finite and one missing counts as unequal.
 * @param {number | null | undefined} a
 * @param {number | null | undefined} b
 * @param {number} [tol]
 * @returns {boolean}
 */
function sameNum(a, b, tol = EPS) {
  const fa = isFiniteNum(a);
  const fb = isFiniteNum(b);
  if (!fa && !fb) return true;
  if (!fa || !fb) return false;
  return Math.abs(a - b) <= tol;
}

/**
 * Resolve display label for a frame station.
 * @param {unknown} label
 * @param {number} index
 * @returns {string}
 */
function normalizeLabel(label, index) {
  const text = typeof label === "string" ? label.trim() : String(label ?? "").trim();
  return text || String(index + 1);
}

/**
 * Resolve effective inter-frame spacing (m) for non-terminal stations.
 * @param {object | null | undefined} frame
 * @param {boolean} isLast
 * @returns {number | null}
 */
function resolveEffectiveSpacing(frame, isLast) {
  if (isLast || !frame) return null;
  if (isFiniteNum(frame.spacing_to_next_m)) return frame.spacing_to_next_m;
  if (isFiniteNum(frame.interpolated_spacing_m)) return frame.interpolated_spacing_m;
  return null;
}

/**
 * Clamp and order an inclusive `[startIndex, endIndex]` range into `[0, length - 1]`.
 * @param {number} length
 * @param {number} startIndex
 * @param {number} endIndex
 * @returns {[number, number] | null}
 */
function clampRange(length, startIndex, endIndex) {
  if (!Number.isInteger(length) || length <= 0) return null;
  const rawA = Number.isFinite(startIndex) ? Math.trunc(startIndex) : 0;
  const rawB = Number.isFinite(endIndex) ? Math.trunc(endIndex) : rawA;
  const lo = Math.max(0, Math.min(length - 1, Math.min(rawA, rawB)));
  const hi = Math.max(0, Math.min(length - 1, Math.max(rawA, rawB)));
  return [lo, hi];
}

/**
 * Compute min, max, and uniformity flag for an array of optional numeric values.
 * @param {Array<number | null | undefined>} values
 * @returns {{min: number | null, max: number | null, uniform: boolean}}
 */
function computeNumericStats(values) {
  if (!values.length) {
    return {min: null, max: null, uniform: true};
  }
  let min = Infinity;
  let max = -Infinity;
  let finiteCount = 0;
  for (const v of values) {
    if (isFiniteNum(v)) {
      finiteCount += 1;
      if (v < min) min = v;
      if (v > max) max = v;
    }
  }
  if (finiteCount === 0) {
    return {min: null, max: null, uniform: true};
  }
  const hasMissing = finiteCount < values.length;
  return {
    min: round6(min),
    max: round6(max),
    uniform: !hasMissing && max - min <= EPS,
  };
}

/**
 * Check whether an error lookup (Map or plain object) records any validation error for row `idx`.
 * @param {Map<number, unknown> | Record<number, unknown> | null | undefined} errorsByRowIndex
 * @param {number} idx
 * @returns {boolean}
 */
function rowHasError(errorsByRowIndex, idx) {
  if (!errorsByRowIndex) return false;
  const entry = errorsByRowIndex instanceof Map ? errorsByRowIndex.get(idx) : errorsByRowIndex[idx];
  if (!entry) return false;
  if (typeof entry === "boolean") return entry;
  if (Array.isArray(entry)) return entry.length > 0;
  if (typeof entry === "object") return Object.keys(entry).length > 0;
  return Boolean(entry);
}

/**
 * Resolve axial station positions and normalized engineering dimensions for every frame station.
 * `x_m` is taken from `resolvedFrames[i]?.x_m` when finite; otherwise accumulated from
 * `spacing_to_next_m ?? interpolated_spacing_m ?? 0.5`.
 *
 * @param {object[]} frames
 * @param {object[]} [resolvedFrames]
 * @returns {Array<{
 *   index: number,
 *   id: string,
 *   label: string,
 *   x_m: number,
 *   spacing_to_next_m: number | null,
 *   height_m: number | null,
 *   thickness_m: number | null,
 *   perimeter_m: number | null,
 *   material_id: string,
 * }>}
 */
export function resolveFramePositions(frames = [], resolvedFrames = []) {
  const list = Array.isArray(frames) ? frames : [];
  const resList = Array.isArray(resolvedFrames) ? resolvedFrames : [];
  const total = list.length;
  const out = new Array(total);
  let cumulativeX = 0;

  for (let i = 0; i < total; i += 1) {
    const f = list[i] ?? {};
    const isLast = i === total - 1;
    const resolvedX = resList[i]?.x_m;
    const xM = isFiniteNum(resolvedX) ? round6(resolvedX) : round6(cumulativeX);
    const spacing = resolveEffectiveSpacing(f, isLast);
    const step = spacing ?? DEFAULT_SPACING_M;
    cumulativeX = round6(xM + step);

    out[i] = {
      index: i,
      id: typeof f.id === "string" && f.id ? f.id : `frame-${i}`,
      label: normalizeLabel(f.label, i),
      x_m: xM,
      spacing_to_next_m: spacing,
      height_m: isFiniteNum(f.height_m) ? f.height_m : null,
      thickness_m: isFiniteNum(f.thickness_m) ? f.thickness_m : null,
      perimeter_m: isFiniteNum(f.perimeter_m) ? f.perimeter_m : null,
      material_id: typeof f.material_id === "string" ? f.material_id : "",
    };
  }

  return out;
}

/**
 * Determine whether two resolved frame positions belong to the same constant-section run.
 * Ignores the terminal aircraft frame's null `spacing_to_next_m`.
 * @param {object} anchor
 * @param {object} candidate
 * @param {number} total
 * @returns {boolean}
 */
function isConstantCompatible(anchor, candidate, total) {
  if (anchor.material_id !== candidate.material_id) return false;
  if (!sameNum(anchor.height_m, candidate.height_m, EPS)) return false;
  if (!sameNum(anchor.thickness_m, candidate.thickness_m, EPS)) return false;
  if (!sameNum(anchor.perimeter_m, candidate.perimeter_m, EPS)) return false;
  const anchorIsLast = anchor.index === total - 1;
  const candIsLast = candidate.index === total - 1;
  if (anchorIsLast || candIsLast) return true;
  return sameNum(anchor.spacing_to_next_m, candidate.spacing_to_next_m, EPS);
}

/**
 * Build a normalized frame group summary record.
 * @param {Array<ReturnType<typeof resolveFramePositions>[number]>} positions
 * @param {number} startIndex
 * @param {number} endIndex
 * @param {"constant" | "taper_expand" | "taper_shrink" | "single"} kind
 * @param {Map<number, unknown> | Record<number, unknown> | null | undefined} errorsByRowIndex
 * @returns {object}
 */
function buildGroupRecord(positions, startIndex, endIndex, kind, errorsByRowIndex) {
  const total = positions.length;
  const slice = positions.slice(startIndex, endIndex + 1);
  const first = slice[0];
  const last = slice[slice.length - 1];

  const kindLabelMap = {
    constant: "等截面段",
    taper_expand: "锥形过渡",
    taper_shrink: startIndex >= total / 2 ? "尾锥收口" : "收口过渡",
    single: "单框",
  };

  const spacingValues = [];
  for (let i = startIndex; i <= endIndex; i += 1) {
    if (i < total - 1) {
      spacingValues.push(positions[i].spacing_to_next_m);
    }
  }
  const spacingStats = computeNumericStats(spacingValues);
  const heightStats = computeNumericStats(slice.map((p) => p.height_m));
  const thicknessStats = computeNumericStats(slice.map((p) => p.thickness_m));
  const perimeterStats = computeNumericStats(slice.map((p) => p.perimeter_m));

  const firstMat = first.material_id;
  const uniformMat = slice.every((p) => p.material_id === firstMat);

  let hasErrors = false;
  for (let i = startIndex; i <= endIndex; i += 1) {
    if (rowHasError(errorsByRowIndex, i)) {
      hasErrors = true;
      break;
    }
  }

  return {
    id: `grp-${first.id}-${last.id}-${kind}`,
    startIndex,
    endIndex,
    count: endIndex - startIndex + 1,
    startId: first.id,
    endId: last.id,
    startLabel: first.label,
    endLabel: last.label,
    kind,
    kindLabel: kindLabelMap[kind],
    startX: first.x_m,
    endX: last.x_m,
    spanM: round6(Math.max(0, last.x_m - first.x_m)),
    spacingMin: spacingStats.min,
    spacingMax: spacingStats.max,
    spacingUniform: spacingStats.uniform,
    heightMin: heightStats.min,
    heightMax: heightStats.max,
    heightUniform: heightStats.uniform,
    thicknessMin: thicknessStats.min,
    thicknessMax: thicknessStats.max,
    thicknessUniform: thicknessStats.uniform,
    perimeterStart: first.perimeter_m,
    perimeterEnd: last.perimeter_m,
    perimeterUniform: perimeterStats.uniform,
    material_id: uniformMat ? firstMat : "",
    materialUniform: uniformMat,
    hasErrors,
  };
}

/**
 * Partition an ungrouped contiguous slice `[uStart..uEnd]` into monotonic taper runs
 * (`taper_expand` / `taper_shrink`) and remaining `single` frames.
 *
 * @param {Array<ReturnType<typeof resolveFramePositions>[number]>} positions
 * @param {number} uStart
 * @param {number} uEnd
 * @param {Map<number, unknown> | Record<number, unknown> | null | undefined} errorsByRowIndex
 * @returns {object[]}
 */
function clusterUngroupedSlice(positions, uStart, uEnd, errorsByRowIndex) {
  const out = [];
  let i = uStart;

  while (i <= uEnd) {
    if (i === uEnd) {
      out.push(buildGroupRecord(positions, i, i, "single", errorsByRowIndex));
      break;
    }

    const mat = positions[i].material_id;
    let j = i;
    let dir = 0;

    while (j + 1 <= uEnd) {
      const cur = positions[j];
      const nxt = positions[j + 1];
      if (nxt.material_id !== mat) break;
      if (!isFiniteNum(cur.perimeter_m) || !isFiniteNum(nxt.perimeter_m)) break;

      const delta = nxt.perimeter_m - cur.perimeter_m;
      if (dir === 0) {
        if (delta > EPS) dir = 1;
        else if (delta < -EPS) dir = -1;
      } else if (dir === 1 && delta < -EPS) {
        break;
      } else if (dir === -1 && delta > EPS) {
        break;
      }
      j += 1;
    }

    if (j > i && dir !== 0) {
      const kind = dir > 0 ? "taper_expand" : "taper_shrink";
      out.push(buildGroupRecord(positions, i, j, kind, errorsByRowIndex));
      i = j + 1;
    } else {
      out.push(buildGroupRecord(positions, i, i, "single", errorsByRowIndex));
      i += 1;
    }
  }

  return out;
}

/**
 * Auto-group a contiguous inclusive slice `[sliceStart..sliceEnd]` of resolved positions
 * using constant-section runs followed by monotonic tapers and singles.
 * @param {Array<ReturnType<typeof resolveFramePositions>[number]>} positions
 * @param {number} sliceStart
 * @param {number} sliceEnd
 * @param {Map<number, unknown> | Record<number, unknown> | null | undefined} errorsByRowIndex
 * @returns {object[]}
 */
function autoGroupSlice(positions, sliceStart, sliceEnd, errorsByRowIndex) {
  const total = positions.length;
  if (sliceStart > sliceEnd || sliceStart < 0 || sliceEnd >= total) return [];

  // Pass 1: identify maximal constant-section runs of length >= 2 within slice
  const constantRuns = [];
  let cursor = sliceStart;
  while (cursor <= sliceEnd) {
    let end = cursor;
    while (end + 1 <= sliceEnd && isConstantCompatible(positions[cursor], positions[end + 1], total)) {
      end += 1;
    }
    if (end - cursor + 1 >= 2) {
      constantRuns.push([cursor, end]);
    }
    cursor = end + 1;
  }

  // Pass 2: assemble ordered groups, clustering ungrouped gaps into tapers or singles
  const groups = [];
  let pos = sliceStart;
  for (const [cStart, cEnd] of constantRuns) {
    if (pos < cStart) {
      groups.push(...clusterUngroupedSlice(positions, pos, cStart - 1, errorsByRowIndex));
    }
    groups.push(buildGroupRecord(positions, cStart, cEnd, "constant", errorsByRowIndex));
    pos = cEnd + 1;
  }
  if (pos <= sliceEnd) {
    groups.push(...clusterUngroupedSlice(positions, pos, sliceEnd, errorsByRowIndex));
  }

  return groups;
}

/**
 * Infer a natural section kind for a user-defined custom frame group span.
 * @param {Array<ReturnType<typeof resolveFramePositions>[number]>} positions
 * @param {number} startIndex
 * @param {number} endIndex
 * @returns {"constant" | "taper_expand" | "taper_shrink" | "single"}
 */
function inferCustomGroupKind(positions, startIndex, endIndex) {
  if (startIndex === endIndex) return "single";
  const total = positions.length;
  let allConstant = true;
  for (let i = startIndex + 1; i <= endIndex; i += 1) {
    if (!isConstantCompatible(positions[startIndex], positions[i], total)) {
      allConstant = false;
      break;
    }
  }
  if (allConstant) return "constant";

  const pStart = positions[startIndex].perimeter_m;
  const pEnd = positions[endIndex].perimeter_m;
  if (isFiniteNum(pStart) && isFiniteNum(pEnd)) {
    if (pEnd - pStart > EPS) return "taper_expand";
    if (pStart - pEnd > EPS) return "taper_shrink";
  }
  return "constant";
}

/**
 * Cluster contiguous aircraft frame stations into engineering groups:
 * 1. Constant-section runs (`constant` / "等截面段") sharing `(height_m, thickness_m, perimeter_m, material_id)`
 *    within `1e-6` and compatible `spacing_to_next_m` (ignoring the final aircraft frame's null spacing).
 * 2. Monotonic taper runs (`taper_expand` / "锥形过渡" or `taper_shrink` / "尾锥收口") over remaining
 *    ungrouped frames sharing `material_id` and monotonic `perimeter_m`.
 * 3. Remaining individual frames (`single` / "单框").
 *
 * @param {object[]} frames
 * @param {object[]} [resolvedFrames]
 * @param {Map<number, unknown> | Record<number, unknown> | null} [errorsByRowIndex]
 * @returns {Array<{
 *   id: string,
 *   startIndex: number,
 *   endIndex: number,
 *   count: number,
 *   startId: string,
 *   endId: string,
 *   startLabel: string,
 *   endLabel: string,
 *   kind: "constant" | "taper_expand" | "taper_shrink" | "single",
 *   kindLabel: string,
 *   startX: number,
 *   endX: number,
 *   spanM: number,
 *   spacingMin: number | null,
 *   spacingMax: number | null,
 *   spacingUniform: boolean,
 *   heightMin: number | null,
 *   heightMax: number | null,
 *   heightUniform: boolean,
 *   thicknessMin: number | null,
 *   thicknessMax: number | null,
 *   thicknessUniform: boolean,
 *   perimeterStart: number | null,
 *   perimeterEnd: number | null,
 *   perimeterUniform: boolean,
 *   material_id: string,
 *   materialUniform: boolean,
 *   hasErrors: boolean,
 * }>}
 */
export function groupFrameStations(frames = [], resolvedFrames = [], errorsByRowIndex = null) {
  const positions = resolveFramePositions(frames, resolvedFrames);
  const total = positions.length;
  if (total === 0) return [];
  return autoGroupSlice(positions, 0, total - 1, errorsByRowIndex);
}

/**
 * Resolve frame groups combining optional user-defined custom groups (`model.frame_groups`)
 * with automatic grouping for any uncovered spans.
 * Guarantees 100% coverage of `0..frames.length - 1` with zero overlaps and zero gaps.
 *
 * @param {object[]} frames
 * @param {object[]} [resolvedFrames]
 * @param {Array<{id: string, name?: string, start_frame_id: string, end_frame_id: string}> | null} [customGroups]
 * @param {Map<number, unknown> | Record<number, unknown> | null} [errorsByRowIndex]
 * @returns {object[]}
 */
export function resolveFrameGroups(
  frames = [],
  resolvedFrames = [],
  customGroups = null,
  errorsByRowIndex = null,
) {
  if (!Array.isArray(customGroups) || customGroups.length === 0) {
    return groupFrameStations(frames, resolvedFrames, errorsByRowIndex);
  }

  const positions = resolveFramePositions(frames, resolvedFrames);
  const total = positions.length;
  if (total === 0) return [];

  const indexById = new Map(positions.map((p) => [p.id, p.index]));
  const rawSpans = [];
  customGroups.forEach((cg, order) => {
    if (!cg || typeof cg !== "object") return;
    const iA = indexById.get(cg.start_frame_id);
    const iB = indexById.get(cg.end_frame_id);
    if (iA == null || iB == null) return;
    const startIndex = Math.min(iA, iB);
    const endIndex = Math.max(iA, iB);
    rawSpans.push({cg, startIndex, endIndex, order});
  });

  if (rawSpans.length === 0) {
    return groupFrameStations(frames, resolvedFrames, errorsByRowIndex);
  }

  rawSpans.sort((a, b) => a.startIndex - b.startIndex || a.endIndex - b.endIndex || a.order - b.order);

  // Enforce strict non-overlap in case caller supplies overlapping metadata
  const spans = [];
  let lastEnd = -1;
  for (const item of rawSpans) {
    const startIndex = Math.max(item.startIndex, lastEnd + 1);
    if (startIndex > item.endIndex) continue;
    spans.push({cg: item.cg, startIndex, endIndex: item.endIndex});
    lastEnd = item.endIndex;
  }

  if (spans.length === 0) {
    return groupFrameStations(frames, resolvedFrames, errorsByRowIndex);
  }

  const groups = [];
  let cursor = 0;
  for (const {cg, startIndex, endIndex} of spans) {
    if (cursor < startIndex) {
      groups.push(...autoGroupSlice(positions, cursor, startIndex - 1, errorsByRowIndex));
    }
    const kind = inferCustomGroupKind(positions, startIndex, endIndex);
    const record = buildGroupRecord(positions, startIndex, endIndex, kind, errorsByRowIndex);
    const customId = typeof cg.id === "string" && cg.id ? cg.id : `cg-${startIndex}-${endIndex}`;
    const customName = typeof cg.name === "string" ? cg.name.trim() : "";
    groups.push({
      ...record,
      id: `custom-${customId}`,
      isCustom: true,
      customId,
      customName,
    });
    cursor = endIndex + 1;
  }
  if (cursor < total) {
    groups.push(...autoGroupSlice(positions, cursor, total - 1, errorsByRowIndex));
  }

  return groups;
}

/**
 * Generate a collision-free custom group ID from frame boundaries.
 * @param {Set<string>} usedIds
 * @param {string} base
 * @returns {string}
 */
function uniqueCustomGroupId(usedIds, base) {
  let candidate = base;
  let suffix = 1;
  while (usedIds.has(candidate)) {
    candidate = `${base}-${suffix}`;
    suffix += 1;
  }
  usedIds.add(candidate);
  return candidate;
}

/**
 * Immutably upsert a user custom frame group for `[startIndex..endIndex]`.
 * Trims or removes any overlapping existing custom groups so all custom groups remain
 * strictly non-overlapping and sorted by `startIndex`.
 *
 * @param {object[]} frames
 * @param {Array<{id: string, name?: string, start_frame_id: string, end_frame_id: string}> | null | undefined} existingCustomGroups
 * @param {number} startIndex
 * @param {number} endIndex
 * @param {string} [name]
 * @returns {Array<{id: string, name: string, start_frame_id: string, end_frame_id: string}>}
 */
export function upsertCustomFrameGroup(
  frames = [],
  existingCustomGroups = [],
  startIndex,
  endIndex,
  name = "",
) {
  const list = Array.isArray(frames) ? frames : [];
  const bounds = clampRange(list.length, startIndex, endIndex);
  const existing = Array.isArray(existingCustomGroups) ? existingCustomGroups : [];
  if (!bounds) {
    return existing.map((cg) => ({...cg}));
  }

  const [lo, hi] = bounds;
  const frameIds = list.map((f, i) => (typeof f?.id === "string" && f.id ? f.id : `frame-${i}`));
  const indexById = new Map(frameIds.map((id, i) => [id, i]));

  const usedIds = new Set();
  const entries = [];

  for (const cg of existing) {
    if (!cg || typeof cg !== "object") continue;
    const iA = indexById.get(cg.start_frame_id);
    const iB = indexById.get(cg.end_frame_id);
    if (iA == null || iB == null) continue;
    const s = Math.min(iA, iB);
    const e = Math.max(iA, iB);
    const cgName = typeof cg.name === "string" ? cg.name.trim() : "";
    const baseId = typeof cg.id === "string" && cg.id ? cg.id : `fg-${frameIds[s]}-${frameIds[e]}`;

    if (e < lo || s > hi) {
      // Strictly disjoint
      const id = uniqueCustomGroupId(usedIds, baseId);
      entries.push({
        start: s,
        record: {id, name: cgName, start_frame_id: frameIds[s], end_frame_id: frameIds[e]},
      });
    } else if (s < lo && e > hi) {
      // Existing group strictly encloses [lo..hi]: split into left and right remainders
      const leftId = uniqueCustomGroupId(usedIds, baseId);
      entries.push({
        start: s,
        record: {id: leftId, name: cgName, start_frame_id: frameIds[s], end_frame_id: frameIds[lo - 1]},
      });
      const rightId = uniqueCustomGroupId(usedIds, `${baseId}-split`);
      entries.push({
        start: hi + 1,
        record: {id: rightId, name: cgName, start_frame_id: frameIds[hi + 1], end_frame_id: frameIds[e]},
      });
    } else if (s < lo) {
      // Overlaps on right side -> trim right end
      const id = uniqueCustomGroupId(usedIds, baseId);
      entries.push({
        start: s,
        record: {id, name: cgName, start_frame_id: frameIds[s], end_frame_id: frameIds[lo - 1]},
      });
    } else if (e > hi) {
      // Overlaps on left side -> trim left end
      const id = uniqueCustomGroupId(usedIds, baseId);
      entries.push({
        start: hi + 1,
        record: {id, name: cgName, start_frame_id: frameIds[hi + 1], end_frame_id: frameIds[e]},
      });
    }
    // Otherwise (s >= lo && e <= hi): completely absorbed by the new group
  }

  const newId = uniqueCustomGroupId(usedIds, `fg-${frameIds[lo]}-${frameIds[hi]}`);
  entries.push({
    start: lo,
    record: {
      id: newId,
      name: typeof name === "string" ? name.trim() : "",
      start_frame_id: frameIds[lo],
      end_frame_id: frameIds[hi],
    },
  });

  entries.sort((a, b) => a.start - b.start);
  return entries.map((item) => item.record);
}

/**
 * Immutably remove a single custom frame group by `customId`, reverting its frames to auto-grouping.
 *
 * @param {Array<{id: string, name?: string, start_frame_id: string, end_frame_id: string}> | null | undefined} existingCustomGroups
 * @param {string} customId
 * @returns {Array<{id: string, name?: string, start_frame_id: string, end_frame_id: string}>}
 */
export function removeCustomFrameGroup(existingCustomGroups = [], customId) {
  if (!Array.isArray(existingCustomGroups)) return [];
  return existingCustomGroups.filter((cg) => cg && cg.id !== customId).map((cg) => ({...cg}));
}

/**
 * Immutably merge two adjacent groups (`groupA`, `groupB`) into a single custom frame group
 * spanning `[minStart..maxEnd]`.
 *
 * @param {object[]} frames
 * @param {Array<{id: string, name?: string, start_frame_id: string, end_frame_id: string}> | null | undefined} existingCustomGroups
 * @param {{startIndex: number, endIndex: number, customName?: string}} groupA
 * @param {{startIndex: number, endIndex: number, customName?: string}} groupB
 * @returns {Array<{id: string, name: string, start_frame_id: string, end_frame_id: string}>}
 */
export function mergeFrameGroups(frames = [], existingCustomGroups = [], groupA, groupB) {
  const existing = Array.isArray(existingCustomGroups) ? existingCustomGroups : [];
  if (!groupA || !groupB || !Array.isArray(frames) || frames.length === 0) {
    return existing.map((cg) => ({...cg}));
  }
  const minStart = Math.min(groupA.startIndex, groupB.startIndex);
  const maxEnd = Math.max(groupA.endIndex, groupB.endIndex);
  const mergedName = groupA.customName || groupB.customName || "";
  return upsertCustomFrameGroup(frames, existing, minStart, maxEnd, mergedName);
}

/**
 * Immutably apply a uniform field patch across an inclusive `[startIndex, endIndex]` frame range.
 * Only defined keys from `{ spacing_to_next_m, height_m, thickness_m, perimeter_m, material_id }`
 * are written. Never assigns `spacing_to_next_m` onto the very last aircraft frame.
 * Preserves all frame UUIDs (`id`) and untouched fields.
 *
 * @param {object[]} frames
 * @param {number} startIndex
 * @param {number} endIndex
 * @param {{
 *   spacing_to_next_m?: number | null,
 *   height_m?: number | null,
 *   thickness_m?: number | null,
 *   perimeter_m?: number | null,
 *   material_id?: string,
 * }} patch
 * @returns {object[]}
 */
export function applyUniformPatchToRange(frames = [], startIndex, endIndex, patch = {}) {
  const list = Array.isArray(frames) ? frames : [];
  const bounds = clampRange(list.length, startIndex, endIndex);
  if (!bounds || !patch || typeof patch !== "object") {
    return list.slice();
  }

  const activeEntries = [];
  for (const key of UNIFORM_PATCH_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(patch, key)) continue;
    const val = patch[key];
    if (val === undefined) continue;
    if (key !== "material_id" && val !== null && !isFiniteNum(val)) continue;
    activeEntries.push([key, val]);
  }
  if (activeEntries.length === 0) {
    return list.slice();
  }

  const [lo, hi] = bounds;
  const lastIdx = list.length - 1;

  return list.map((row, idx) => {
    if (idx < lo || idx > hi) return row;
    const next = {...row};
    for (const [key, val] of activeEntries) {
      if (key === "spacing_to_next_m" && idx === lastIdx) {
        if (next.spacing_to_next_m != null) {
          next.spacing_to_next_m = null;
        }
        continue;
      }
      next[key] = val;
    }
    return next;
  });
}

/**
 * Immutably interpolate geometric properties linearly along cumulative axial station `x_m`
 * across an inclusive `[startIndex, endIndex]` frame range.
 * Falls back to index ratio when axial span is `<= 1e-9`.
 * Never writes `spacing_to_next_m` onto the very last aircraft frame.
 * Preserves all frame UUIDs (`id`) and untouched fields.
 *
 * @param {object[]} frames
 * @param {number} startIndex
 * @param {number} endIndex
 * @param {object[]} [resolvedFrames]
 * @param {{
 *   perimeterStart?: number,
 *   perimeterEnd?: number,
 *   heightStart?: number,
 *   heightEnd?: number,
 *   thicknessStart?: number,
 *   thicknessEnd?: number,
 *   spacingStart?: number,
 *   spacingEnd?: number,
 * }} [loftSpec]
 * @returns {object[]}
 */
export function applyLinearLoftToRange(
  frames = [],
  startIndex,
  endIndex,
  resolvedFrames = [],
  loftSpec = {},
) {
  const list = Array.isArray(frames) ? frames : [];
  const bounds = clampRange(list.length, startIndex, endIndex);
  if (!bounds || !loftSpec || typeof loftSpec !== "object") {
    return list.slice();
  }

  const pairs = [
    ["perimeter_m", loftSpec.perimeterStart, loftSpec.perimeterEnd],
    ["height_m", loftSpec.heightStart, loftSpec.heightEnd],
    ["thickness_m", loftSpec.thicknessStart, loftSpec.thicknessEnd],
    ["spacing_to_next_m", loftSpec.spacingStart, loftSpec.spacingEnd],
  ].filter(([, s, e]) => isFiniteNum(s) && isFiniteNum(e));

  if (pairs.length === 0) {
    return list.slice();
  }

  const [lo, hi] = bounds;
  const lastIdx = list.length - 1;
  const positions = resolveFramePositions(list, resolvedFrames);
  const xStart = positions[lo].x_m;
  const xEnd = positions[hi].x_m;
  const xSpan = xEnd - xStart;
  const useAxial = xSpan > 1e-9;
  const idxDenom = Math.max(1, hi - lo);

  return list.map((row, idx) => {
    if (idx < lo || idx > hi) return row;
    const rawT = useAxial
      ? (positions[idx].x_m - xStart) / xSpan
      : (lo === hi ? 0 : (idx - lo) / idxDenom);
    const t = Math.max(0, Math.min(1, rawT));
    const next = {...row};

    for (const [key, startVal, endVal] of pairs) {
      if (key === "spacing_to_next_m" && idx === lastIdx) {
        if (next.spacing_to_next_m != null) {
          next.spacing_to_next_m = null;
        }
        continue;
      }
      next[key] = round6(startVal + (endVal - startVal) * t);
    }

    return next;
  });
}

/**
 * Summarize field values and mixed-state flags across an inclusive `[startIndex, endIndex]`
 * range for pre-filling the contextual uniform/loft batch editor.
 *
 * @param {object[]} frames
 * @param {number} startIndex
 * @param {number} endIndex
 * @param {object[]} [resolvedFrames]
 * @returns {{
 *   startLabel: string,
 *   endLabel: string,
 *   count: number,
 *   spanM: number,
 *   spacing: number | null,
 *   heightMm: number | null,
 *   thicknessMm: number | null,
 *   perimeterStart: number | null,
 *   perimeterEnd: number | null,
 *   heightStartMm: number | null,
 *   heightEndMm: number | null,
 *   materialId: string,
 *   mixed: {
 *     spacing: boolean,
 *     height: boolean,
 *     thickness: boolean,
 *     perimeter: boolean,
 *     material: boolean,
 *   },
 * }}
 */
export function summarizeRangeFields(frames = [], startIndex, endIndex, resolvedFrames = []) {
  const list = Array.isArray(frames) ? frames : [];
  const bounds = clampRange(list.length, startIndex, endIndex);
  if (!bounds) {
    return {
      startLabel: "",
      endLabel: "",
      count: 0,
      spanM: 0,
      spacing: null,
      heightMm: null,
      thicknessMm: null,
      perimeterStart: null,
      perimeterEnd: null,
      heightStartMm: null,
      heightEndMm: null,
      materialId: "",
      mixed: {
        spacing: false,
        height: false,
        thickness: false,
        perimeter: false,
        material: false,
      },
    };
  }

  const [lo, hi] = bounds;
  const positions = resolveFramePositions(list, resolvedFrames);
  const total = positions.length;
  const slice = positions.slice(lo, hi + 1);
  const first = slice[0];
  const last = slice[slice.length - 1];

  const spacingValues = [];
  for (let i = lo; i <= hi; i += 1) {
    if (i < total - 1) spacingValues.push(positions[i].spacing_to_next_m);
  }
  const spacingStats = computeNumericStats(spacingValues);
  const heightStats = computeNumericStats(slice.map((p) => p.height_m));
  const thicknessStats = computeNumericStats(slice.map((p) => p.thickness_m));
  const perimeterStats = computeNumericStats(slice.map((p) => p.perimeter_m));

  const firstMat = first.material_id;
  const uniformMat = slice.every((p) => p.material_id === firstMat);

  return {
    startLabel: first.label,
    endLabel: last.label,
    count: hi - lo + 1,
    spanM: round6(Math.max(0, last.x_m - first.x_m)),
    spacing: spacingStats.uniform ? spacingStats.min : null,
    heightMm: heightStats.uniform && heightStats.min != null ? round6(heightStats.min * 1000) : null,
    thicknessMm: thicknessStats.uniform && thicknessStats.min != null ? round6(thicknessStats.min * 1000) : null,
    perimeterStart: isFiniteNum(first.perimeter_m) ? round6(first.perimeter_m) : null,
    perimeterEnd: isFiniteNum(last.perimeter_m) ? round6(last.perimeter_m) : null,
    heightStartMm: isFiniteNum(first.height_m) ? round6(first.height_m * 1000) : null,
    heightEndMm: isFiniteNum(last.height_m) ? round6(last.height_m * 1000) : null,
    materialId: uniformMat ? firstMat : "",
    mixed: {
      spacing: !spacingStats.uniform,
      height: !heightStats.uniform,
      thickness: !thicknessStats.uniform,
      perimeter: !perimeterStats.uniform,
      material: !uniformMat,
    },
  };
}
