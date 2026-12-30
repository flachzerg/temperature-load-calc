import React, {useCallback, useMemo, useRef, useState} from "react";
import {AppTooltip, Button, Input} from "@/design-system/index.js";
import {recomputeSegmentStringers} from "../editor/editorModel.js";
import {cleanText, formatNum} from "./BodySkeletonPanel.jsx";

/**
 * Compute normalized axial coordinates [0, 1] for every frame station and determine whether
 * full-coverage segments form a contiguous chain suitable for linked gradient-stop boundary dragging.
 *
 * @param {object[]} segments
 * @param {object[]} frameStations
 * @param {object[]} [resolvedFrames]
 * @returns {{
 *   frames: Array<{id: string, label: string, index: number, xM: number|null, u: number}>,
 *   frameIndexById: Map<string, number>,
 *   bands: Array<{
 *     seg: object,
 *     segIndex: number,
 *     startIdx: number,
 *     endIdx: number,
 *     u0: number,
 *     u1: number,
 *     valid: boolean,
 *     toneIndex: number,
 *   }>,
 *   stops: Array<{
 *     key: string,
 *     kind: "shared"|"start"|"end",
 *     frameIdx: number,
 *     minIdx: number,
 *     maxIdx: number,
 *     leftSegIndex: number|null,
 *     rightSegIndex: number|null,
 *     u: number,
 *     label: string,
 *   }>,
 *   totalLengthM: number|null,
 *   hasInvalidRange: boolean,
 * }}
 */
export function buildPartitionSliderModel(segments = [], frameStations = [], resolvedFrames = []) {
  const rawFrames = Array.isArray(frameStations) ? frameStations : [];
  const resFrames = Array.isArray(resolvedFrames) ? resolvedFrames : [];
  const xById = new Map();
  let xMin = Infinity;
  let xMax = -Infinity;
  for (const rf of resFrames) {
    if (rf?.id != null && Number.isFinite(rf.x_m)) {
      xById.set(rf.id, rf.x_m);
      if (rf.x_m < xMin) xMin = rf.x_m;
      if (rf.x_m > xMax) xMax = rf.x_m;
    }
  }
  const xSpan = Number.isFinite(xMin) && Number.isFinite(xMax) && xMax - xMin > 1e-9 ? xMax - xMin : 0;
  const count = rawFrames.length;

  const frames = rawFrames.map((f, index) => {
    const xM = xById.has(f.id) ? xById.get(f.id) : null;
    const u = xSpan > 0 && xM != null
      ? Math.max(0, Math.min(1, (xM - xMin) / xSpan))
      : (count > 1 ? index / (count - 1) : 0);
    return {
      id: f.id,
      label: cleanText(f.label) || String(index + 1),
      index,
      xM,
      u,
    };
  });

  const frameIndexById = new Map(frames.map((f) => [f.id, f.index]));
  const segList = Array.isArray(segments) ? segments : [];

  let hasInvalidRange = false;
  const bands = segList.map((seg, segIndex) => {
    const sIdx = frameIndexById.get(seg?.bounds?.start_frame_id);
    const eIdx = frameIndexById.get(seg?.bounds?.end_frame_id);
    const valid = sIdx != null && eIdx != null && eIdx > sIdx;
    if (!valid) hasInvalidRange = true;
    const safeStart = sIdx ?? 0;
    const safeEnd = valid ? eIdx : Math.min(Math.max(safeStart + 1, eIdx ?? safeStart + 1), Math.max(0, count - 1));
    const u0 = frames[safeStart]?.u ?? 0;
    const u1 = frames[safeEnd]?.u ?? 1;
    return {
      seg,
      segIndex,
      startIdx: safeStart,
      endIdx: valid ? eIdx : safeEnd,
      u0: Math.min(u0, u1),
      u1: Math.max(u0, u1),
      valid,
      toneIndex: segIndex % 5,
    };
  });

  const orderedValid = bands
    .filter((b) => b.valid && (b.seg?.bounds?.coverage ?? "full") === "full")
    .sort((a, b) => a.startIdx - b.startIdx || a.endIdx - b.endIdx);

  const stops = [];
  for (let i = 0; i < orderedValid.length - 1; i += 1) {
    const left = orderedValid[i];
    const right = orderedValid[i + 1];
    if (left.endIdx === right.startIdx) {
      const frame = frames[left.endIdx];
      stops.push({
        key: `shared-${left.segIndex}-${right.segIndex}`,
        kind: "shared",
        frameIdx: left.endIdx,
        minIdx: left.startIdx + 1,
        maxIdx: right.endIdx - 1,
        leftSegIndex: left.segIndex,
        rightSegIndex: right.segIndex,
        u: frame?.u ?? left.u1,
        label: `${cleanText(left.seg.name) || `舱段 ${left.segIndex + 1}`} / ${cleanText(right.seg.name) || `舱段 ${right.segIndex + 1}`} 交界框`,
      });
    }
  }

  // Expose outer start/end handles for the chain when multiple stations exist
  if (orderedValid.length >= 1 && count >= 2) {
    const first = orderedValid[0];
    const last = orderedValid[orderedValid.length - 1];
    stops.unshift({
      key: `start-${first.segIndex}`,
      kind: "start",
      frameIdx: first.startIdx,
      minIdx: 0,
      maxIdx: first.endIdx - 1,
      leftSegIndex: null,
      rightSegIndex: first.segIndex,
      u: frames[first.startIdx]?.u ?? 0,
      label: `${cleanText(first.seg.name) || `舱段 ${first.segIndex + 1}`} 起始框`,
    });
    stops.push({
      key: `end-${last.segIndex}`,
      kind: "end",
      frameIdx: last.endIdx,
      minIdx: last.startIdx + 1,
      maxIdx: count - 1,
      leftSegIndex: last.segIndex,
      rightSegIndex: null,
      u: frames[last.endIdx]?.u ?? 1,
      label: `${cleanText(last.seg.name) || `舱段 ${last.segIndex + 1}`} 终止框`,
    });
  }

  return {
    frames,
    frameIndexById,
    bands,
    stops,
    totalLengthM: xSpan > 0 ? xSpan : null,
    hasInvalidRange,
  };
}

/**
 * Atomically update segment bounds when dragging a shared bulkhead stop or an outer boundary stop.
 * Guarantees `startIdx < endIdx` so invalid inverted ranges can never be produced by dragging.
 * When `frameStations` is supplied, also synchronizes affected segments' typical stringer
 * `crossings` and `total_length_m` to match the new frame span so dragging never triggers
 * stale crossings-out-of-range errors.
 *
 * @param {object[]} segments
 * @param {{kind: "shared"|"start"|"end", leftSegIndex: number|null, rightSegIndex: number|null, minIdx: number, maxIdx: number}} stop
 * @param {number} targetFrameIdx
 * @param {object[]} frames
 * @param {object[]} [frameStations]
 * @returns {object[] | null}
 */
export function applyPartitionStopMove(segments, stop, targetFrameIdx, frames, frameStations = null) {
  if (!Array.isArray(segments) || !Array.isArray(frames) || !stop) return null;
  const clamped = Math.max(stop.minIdx, Math.min(stop.maxIdx, Math.round(targetFrameIdx)));
  const targetFrame = frames[clamped];
  if (!targetFrame?.id) return null;

  const next = segments.slice();
  const touchedIds = [];
  let changed = false;

  if (stop.leftSegIndex != null && next[stop.leftSegIndex]) {
    const left = next[stop.leftSegIndex];
    if (left.bounds?.end_frame_id !== targetFrame.id) {
      next[stop.leftSegIndex] = {
        ...left,
        bounds: {...left.bounds, end_frame_id: targetFrame.id},
      };
      if (left.id) touchedIds.push(left.id);
      changed = true;
    }
  }
  if (stop.rightSegIndex != null && next[stop.rightSegIndex]) {
    const right = next[stop.rightSegIndex];
    if (right.bounds?.start_frame_id !== targetFrame.id) {
      next[stop.rightSegIndex] = {
        ...right,
        bounds: {...right.bounds, start_frame_id: targetFrame.id},
      };
      if (right.id) touchedIds.push(right.id);
      changed = true;
    }
  }
  if (!changed) return null;

  if (Array.isArray(frameStations) && frameStations.length >= 2 && touchedIds.length > 0) {
    let workingModel = {frame_stations: frameStations, segments: next};
    for (const segId of touchedIds) {
      workingModel = recomputeSegmentStringers(workingModel, segId).nextModel;
    }
    return workingModel.segments;
  }
  return next;
}

/**
 * Proportionally scale all inter-frame spacings to reach a target overall fuselage length (m),
 * preserving frame IDs, labels, and segment references.
 *
 * @param {object[]} frameStations
 * @param {number} targetLengthM
 * @returns {object[] | null}
 */
export function scaleFramesToTargetLength(frameStations, targetLengthM) {
  if (!Array.isArray(frameStations) || frameStations.length < 2) return null;
  if (!Number.isFinite(targetLengthM) || targetLengthM <= 0) return null;
  const intervals = frameStations.slice(0, -1).map((f) => {
    const direct = f.spacing_to_next_m;
    if (Number.isFinite(direct) && direct > 0) return direct;
    if (f.spacing_source === "segment_length" && Number.isFinite(f.interpolated_spacing_m) && f.interpolated_spacing_m > 0) {
      return f.interpolated_spacing_m;
    }
    return null;
  });
  if (intervals.some((v) => v == null)) return null;
  const currentTotal = intervals.reduce((sum, v) => sum + v, 0);
  if (!(currentTotal > 1e-9)) return null;
  const factor = targetLengthM / currentTotal;
  if (Math.abs(factor - 1) < 1e-9) return null;

  return frameStations.map((f, i) => {
    if (i >= frameStations.length - 1) return f;
    const nextRow = {...f};
    if (Number.isFinite(f.spacing_to_next_m) && f.spacing_to_next_m > 0) {
      nextRow.spacing_to_next_m = Number((f.spacing_to_next_m * factor).toPrecision(10));
    }
    if (f.spacing_source === "segment_length" && Number.isFinite(f.interpolated_spacing_m) && f.interpolated_spacing_m > 0) {
      nextRow.interpolated_spacing_m = Number((f.interpolated_spacing_m * factor).toPrecision(10));
    }
    return nextRow;
  });
}

/**
 * Find the nearest valid frame index inside `[minIdx, maxIdx]` to a normalized horizontal ratio `u`.
 * @param {Array<{index: number, u: number}>} frames
 * @param {number} u
 * @param {number} minIdx
 * @param {number} maxIdx
 * @returns {number}
 */
function findNearestFrameIndex(frames, u, minIdx, maxIdx) {
  let bestIdx = minIdx;
  let bestDist = Infinity;
  for (let i = minIdx; i <= maxIdx; i += 1) {
    const f = frames[i];
    if (!f) continue;
    const d = Math.abs(f.u - u);
    if (d < bestDist) {
      bestDist = d;
      bestIdx = i;
    }
  }
  return bestIdx;
}

/**
 * Bauhaus gradient-stop style multi-handle fuselage compartment partition slider.
 * Allows engineers to drag bulkhead dividers along the real axial frame track to resize adjacent
 * compartments atomically with zero risk of gaps or inverted frame bounds.
 *
 * @param {{
 *   ctx: object,
 *   compact?: boolean,
 *   showLengthScale?: boolean,
 *   onSelectSegment?: (seg: object, segIndex: number) => void,
 * }} props
 */
export function FuselagePartitionSlider({
  ctx,
  compact = false,
  showLengthScale = false,
  onSelectSegment,
}) {
  const {model, local, resolved, busy, segment, terms} = ctx;
  const trackRef = useRef(null);
  const [draggingKey, setDraggingKey] = useState(null);
  const [dragHoverIdx, setDragHoverIdx] = useState(null);
  const [lengthDraft, setLengthDraft] = useState(null);

  const slider = useMemo(
    () => buildPartitionSliderModel(model.segments, model.frame_stations, resolved?.frames ?? local?.frames),
    [model.segments, model.frame_stations, resolved?.frames, local?.frames],
  );

  const commitStopMove = useCallback(
    (stop, targetIdx) => {
      if (busy) return;
      const nextSegments = applyPartitionStopMove(model.segments, stop, targetIdx, slider.frames, model.frame_stations);
      if (nextSegments) {
        ctx.set("model.segments", nextSegments);
      }
    },
    [busy, model.segments, model.frame_stations, slider.frames, ctx],
  );

  const handleStopPointerDown = useCallback(
    (event, stop) => {
      if (busy || !trackRef.current || stop.minIdx > stop.maxIdx) return;
      event.preventDefault();
      event.stopPropagation();
      const targetEl = event.currentTarget;
      targetEl.setPointerCapture?.(event.pointerId);
      setDraggingKey(stop.key);
      setDragHoverIdx(stop.frameIdx);

      const rect = trackRef.current.getBoundingClientRect();
      let latestIdx = stop.frameIdx;

      const onMove = (moveEvent) => {
        if (rect.width <= 0) return;
        const u = Math.max(0, Math.min(1, (moveEvent.clientX - rect.left) / rect.width));
        const snapped = findNearestFrameIndex(slider.frames, u, stop.minIdx, stop.maxIdx);
        latestIdx = snapped;
        setDragHoverIdx(snapped);
      };

      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
        setDraggingKey(null);
        setDragHoverIdx(null);
        if (latestIdx !== stop.frameIdx) {
          commitStopMove(stop, latestIdx);
        }
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    },
    [busy, slider.frames, commitStopMove],
  );

  const handleStopKeyDown = useCallback(
    (event, stop) => {
      if (busy) return;
      if (event.key === "ArrowLeft" || event.key === "ArrowDown") {
        event.preventDefault();
        commitStopMove(stop, stop.frameIdx - 1);
      } else if (event.key === "ArrowRight" || event.key === "ArrowUp") {
        event.preventDefault();
        commitStopMove(stop, stop.frameIdx + 1);
      } else if (event.key === "Home") {
        event.preventDefault();
        commitStopMove(stop, stop.minIdx);
      } else if (event.key === "End") {
        event.preventDefault();
        commitStopMove(stop, stop.maxIdx);
      }
    },
    [busy, commitStopMove],
  );

  function commitLengthScale() {
    if (lengthDraft === null) return;
    const raw = lengthDraft.trim();
    setLengthDraft(null);
    if (!raw) return;
    const target = Number(raw);
    if (!Number.isFinite(target) || target <= 0) return;
    const scaled = scaleFramesToTargetLength(model.frame_stations, target);
    if (scaled) {
      ctx.set("model.frame_stations", scaled);
    }
  }

  if (slider.frames.length < 2 || !slider.bands.length) {
    return null;
  }

  // Build live preview bands while dragging a stop so the colored segments follow the pointer smoothly
  const activeStop = draggingKey ? slider.stops.find((s) => s.key === draggingKey) : null;
  const previewBands = slider.bands.map((band) => {
    if (!activeStop || dragHoverIdx == null) return band;
    let sIdx = band.startIdx;
    let eIdx = band.endIdx;
    if (activeStop.leftSegIndex === band.segIndex) eIdx = dragHoverIdx;
    if (activeStop.rightSegIndex === band.segIndex) sIdx = dragHoverIdx;
    const u0 = slider.frames[sIdx]?.u ?? band.u0;
    const u1 = slider.frames[eIdx]?.u ?? band.u1;
    return {...band, startIdx: sIdx, endIdx: eIdx, u0: Math.min(u0, u1), u1: Math.max(u0, u1)};
  });

  const firstFrame = slider.frames[0];
  const lastFrame = slider.frames[slider.frames.length - 1];

  return (
    <div
      className={`ad-part-slider${compact ? " is-compact" : ""}`}
      data-testid={compact ? "segment-partition-slider" : "fuselage-partition-slider"}
    >
      <div className="ad-part-slider-head">
        <span className="ad-part-slider-title">
          {compact ? "机身站位分舱条" : "全机站位分舱滑轨"}
        </span>
        <span className="ad-part-slider-meta">
          第 {firstFrame.label} 框 — 第 {lastFrame.label} 框
          {slider.totalLengthM != null ? `，全长 ${formatNum(slider.totalLengthM, 2)} m` : ""}
        </span>
        {showLengthScale && slider.totalLengthM != null && (
          <div className="ad-part-scale-wrap">
            <span className="ad-part-scale-label">等比缩放全长</span>
            <Input
              type="number"
              step="any"
              min="0.1"
              disabled={busy}
              aria-label="等比缩放机身全长"
              data-testid="fuselage-length-scale-input"
              className="ad-part-scale-input"
              value={lengthDraft ?? formatNum(slider.totalLengthM, 2)}
              onChange={(e) => setLengthDraft(e.target.value)}
              onBlur={commitLengthScale}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  e.currentTarget.blur();
                } else if (e.key === "Escape") {
                  setLengthDraft(null);
                  e.currentTarget.blur();
                }
              }}
            />
            <span className="ad-inline-unit">m</span>
          </div>
        )}
      </div>

      {/* Gradient-stop style segmented fuselage track */}
      <div className="ad-part-track-outer">
        <div className="ad-part-track" ref={trackRef}>
          {/* Subtle frame tick marks along the track */}
          <div className="ad-part-ticks" aria-hidden="true">
            {slider.frames.map((frame) => (
              <span
                key={frame.id}
                className="ad-part-tick"
                style={{left: `${frame.u * 100}%`}}
              />
            ))}
          </div>

          {/* Colored proportional compartment bands */}
          {previewBands.map((band) => {
            const leftPct = band.u0 * 100;
            const widthPct = Math.max(1.5, (band.u1 - band.u0) * 100);
            const isSelected = segment?.id === band.seg.id;
            const sLabel = slider.frames[band.startIdx]?.label ?? "?";
            const eLabel = slider.frames[band.endIdx]?.label ?? "?";
            const rawName = cleanText(band.seg.name) || `${terms.segment} ${band.segIndex + 1}`;
            const shortName = rawName.replace(/\s*[（(][^）)]*框[^）)]*[）)]\s*$/, "").trim() || rawName;
            return (
              <AppTooltip
                key={band.seg.id ?? band.segIndex}
                label={`${shortName}：第 ${sLabel}—${eLabel} 框${band.valid ? "" : "（框号范围无效）"}`}
                side="top"
              >
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  data-testid={`partition-band-${band.segIndex}`}
                  data-tone={band.toneIndex}
                  data-invalid={!band.valid ? "true" : undefined}
                  aria-pressed={isSelected}
                  className={`ad-part-band${isSelected ? " is-selected" : ""}${!band.valid ? " is-invalid" : ""}`}
                  style={{left: `${leftPct}%`, width: `${widthPct}%`}}
                  onClick={() => {
                    if (onSelectSegment) {
                      onSelectSegment(band.seg, band.segIndex);
                    } else {
                      ctx.selectSegment(band.seg.id, `model.segments.${band.segIndex}`);
                    }
                  }}
                >
                  <span className="ad-part-band-name">{shortName}</span>
                  {!compact && widthPct >= 16 && (
                    <span className="ad-part-band-span">{sLabel}—{eLabel}</span>
                  )}
                </Button>
              </AppTooltip>
            );
          })}

          {/* Draggable gradient-stop bulkhead handles */}
          {slider.stops.map((stop) => {
            const isDragging = draggingKey === stop.key;
            const activeFrameIdx = isDragging && dragHoverIdx != null ? dragHoverIdx : stop.frameIdx;
            const frame = slider.frames[activeFrameIdx];
            const u = frame?.u ?? stop.u;
            const canDrag = !busy && stop.minIdx <= stop.maxIdx;
            return (
              <div
                key={stop.key}
                role="slider"
                tabIndex={canDrag ? 0 : -1}
                aria-label={stop.label}
                aria-valuemin={stop.minIdx}
                aria-valuemax={stop.maxIdx}
                aria-valuenow={activeFrameIdx}
                aria-valuetext={`第 ${frame?.label ?? "?"} 框`}
                data-testid={`partition-stop-${stop.key}`}
                data-kind={stop.kind}
                data-dragging={isDragging ? "true" : undefined}
                className={`ad-part-stop is-${stop.kind}${isDragging ? " is-dragging" : ""}`}
                style={{left: `${u * 100}%`}}
                onPointerDown={(e) => handleStopPointerDown(e, stop)}
                onKeyDown={(e) => handleStopKeyDown(e, stop)}
              >
                <span className="ad-part-stop-line" aria-hidden="true" />
                <span className="ad-part-stop-knob" aria-hidden="true" />
                <span className="ad-part-stop-tag" aria-hidden="true">
                  {frame?.label}框
                  {isDragging && frame?.xM != null ? ` (${formatNum(frame.xM, 2)}m)` : ""}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      {!compact && (
        <div className="ad-part-slider-foot">
          <span>拖动菱形滑块调整相邻{terms.segment}分界框，点击色块切换{terms.segment}。</span>
        </div>
      )}
    </div>
  );
}
