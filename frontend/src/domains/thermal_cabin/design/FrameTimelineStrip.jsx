import React, {useCallback, useEffect, useId, useMemo, useRef, useState} from "react";
import {ArrowRight, ChevronDown, ChevronRight, Plus} from "lucide-react";
import {
  AppTooltip,
  Button,
  Input,
  Label,
  SegmentedControl,
  WorkflowSelect,
} from "@/design-system/index.js";
import {frameSpacing} from "../editor/editorModel.js";
import {resolveFramePositions, summarizeRangeFields} from "./frameGroupModel.js";

const SVG_W = 800;
const SVG_H = 118;
const PLOT_LEFT = 46;
const PLOT_RIGHT = 784;
const PLOT_TOP = 12;
const PLOT_BOTTOM = 78;
const RULER_Y = 92;
const LABEL_Y = 109;

const METRIC_OPTIONS = [
  {value: "perimeter", label: "周长 m"},
  {value: "height", label: "框高 mm"},
  {value: "spacing", label: "框距 m"},
];

/**
 * Format a numeric value cleanly with trimmed trailing zeroes.
 * @param {number | null | undefined} value
 * @param {number} [decimals]
 * @returns {string}
 */
function formatValue(value, decimals = 2) {
  if (typeof value !== "number" || !Number.isFinite(value)) return "--";
  return String(Number(value.toFixed(decimals)));
}

/**
 * Parse a trimmed decimal draft string into a finite number or null.
 * @param {string} raw
 * @returns {number | null}
 */
function parseOptionalNumber(raw) {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : null;
}

/**
 * Extract the displayed metric value for a resolved frame station.
 * @param {object} pos
 * @param {"perimeter" | "height" | "spacing"} metric
 * @param {boolean} isLast
 * @returns {number | null}
 */
function readMetricValue(pos, metric, isLast) {
  if (metric === "perimeter") {
    return typeof pos.perimeter_m === "number" && Number.isFinite(pos.perimeter_m) ? pos.perimeter_m : null;
  }
  if (metric === "height") {
    return typeof pos.height_m === "number" && Number.isFinite(pos.height_m) ? pos.height_m * 1000 : null;
  }
  if (metric === "spacing") {
    if (isLast) return null;
    return typeof pos.spacing_to_next_m === "number" && Number.isFinite(pos.spacing_to_next_m)
      ? pos.spacing_to_next_m
      : null;
  }
  return null;
}

/**
 * Snap a horizontal SVG coordinate to the nearest frame station index inside `[minIdx, maxIdx]`.
 * @param {number[]} xs
 * @param {number} targetX
 * @param {number} minIdx
 * @param {number} maxIdx
 * @returns {number}
 */
function findNearestStationIndex(xs, targetX, minIdx, maxIdx) {
  let bestIdx = minIdx;
  let bestDist = Infinity;
  for (let i = minIdx; i <= maxIdx; i += 1) {
    const dist = Math.abs(xs[i] - targetX);
    if (dist < bestDist) {
      bestDist = dist;
      bestIdx = i;
    }
  }
  return bestIdx;
}

/**
 * Choose readable ruler station labels without horizontal overlap, prioritizing endpoints
 * and active brush selection boundaries.
 * @param {number[]} xs
 * @param {{startIndex: number, endIndex: number} | null} sel
 * @returns {Set<number>}
 */
function selectReadableLabelIndices(xs, sel) {
  const n = xs.length;
  const shown = new Set();
  if (n === 0) return shown;

  const minGapPx = 38;
  const priority = [0, n - 1];
  if (sel) {
    priority.push(sel.startIndex, sel.endIndex);
  }

  for (const idx of priority) {
    if (idx < 0 || idx >= n || shown.has(idx)) continue;
    let collides = false;
    for (const existing of shown) {
      if (Math.abs(xs[existing] - xs[idx]) < 24) {
        collides = true;
        break;
      }
    }
    if (!collides || idx === 0 || idx === n - 1) {
      shown.add(idx);
    }
  }

  const targetCount = Math.max(2, Math.floor((PLOT_RIGHT - PLOT_LEFT) / 72));
  const step = Math.max(1, Math.ceil((n - 1) / targetCount));
  for (let i = step; i < n - 1; i += step) {
    let collides = false;
    for (const existing of shown) {
      if (Math.abs(xs[existing] - xs[i]) < minGapPx) {
        collides = true;
        break;
      }
    }
    if (!collides) {
      shown.add(i);
    }
  }

  return shown;
}

/**
 * Bauhaus interactive fuselage frame timeline ruler, profile contour plot, brush range selector,
 * and contextual uniform/linear-loft batch editing strip.
 *
 * @param {{
 *   frames: object[],
 *   resolvedFrames?: object[],
 *   selection: {startIndex: number, endIndex: number} | null,
 *   onSelectRange?: (range: {startIndex: number, endIndex: number}) => void,
 *   onClearSelection?: () => void,
 *   materialOptions?: Array<[string, string] | {value: string, label: string}>,
 *   busy?: boolean,
 *   onApplyUniform?: (startIndex: number, endIndex: number, patch: object) => void,
 *   onApplyLoft?: (startIndex: number, endIndex: number, loftSpec: object) => void,
 *   onInsertAfter?: (afterIndex: number) => void,
 *   onQuickSplitAfter?: (afterIndex: number) => void,
 *   onCreateCustomGroup?: (startIndex: number, endIndex: number) => void,
 * }} props
 * @returns {React.JSX.Element}
 */
export function FrameTimelineStrip({
  frames = [],
  resolvedFrames = [],
  selection = null,
  onSelectRange,
  onClearSelection,
  materialOptions = [],
  busy = false,
  onApplyUniform,
  onApplyLoft,
  onInsertAfter,
  onQuickSplitAfter,
  onCreateCustomGroup,
}) {
  const uid = useId();
  const svgRef = useRef(null);

  const [collapsed, setCollapsed] = useState(false);
  const [metric, setMetric] = useState("perimeter");
  const [batchMode, setBatchMode] = useState("uniform");
  const [hoveredGap, setHoveredGap] = useState(null);
  const [draggingHandle, setDraggingHandle] = useState(null);
  const [dragRange, setDragRange] = useState(null);

  const positions = useMemo(
    () => resolveFramePositions(frames, resolvedFrames),
    [frames, resolvedFrames],
  );
  const n = positions.length;

  const normalizedSelection = useMemo(() => {
    if (!selection || n === 0) return null;
    const rawA = Number.isFinite(selection.startIndex) ? Math.trunc(selection.startIndex) : 0;
    const rawB = Number.isFinite(selection.endIndex) ? Math.trunc(selection.endIndex) : rawA;
    const startIndex = Math.max(0, Math.min(n - 1, Math.min(rawA, rawB)));
    const endIndex = Math.max(0, Math.min(n - 1, Math.max(rawA, rawB)));
    return {startIndex, endIndex};
  }, [selection, n]);

  const activeSelection = dragRange ?? normalizedSelection;

  const summary = useMemo(() => {
    if (!normalizedSelection) return null;
    return summarizeRangeFields(
      frames,
      normalizedSelection.startIndex,
      normalizedSelection.endIndex,
      resolvedFrames,
    );
  }, [frames, resolvedFrames, normalizedSelection]);

  // Uniform batch edit drafts & native HTML5 badInput tracking (catches "-", "1e", etc. where input.value === "")
  const [spacingDraft, setSpacingDraft] = useState("");
  const [heightMmDraft, setHeightMmDraft] = useState("");
  const [thicknessMmDraft, setThicknessMmDraft] = useState("");
  const [perimeterDraft, setPerimeterDraft] = useState("");
  const [materialDraft, setMaterialDraft] = useState("");
  const [badInputs, setBadInputs] = useState({});

  const updateBadInput = useCallback((key, isBad) => {
    setBadInputs((prev) => (Boolean(prev[key]) === Boolean(isBad) ? prev : {...prev, [key]: Boolean(isBad)}));
  }, []);

  // Linear loft drafts pre-seeded from selection endpoints
  const [loftPerimStart, setLoftPerimStart] = useState(() =>
    summary?.perimeterStart != null ? String(summary.perimeterStart) : "",
  );
  const [loftPerimEnd, setLoftPerimEnd] = useState(() =>
    summary?.perimeterEnd != null ? String(summary.perimeterEnd) : "",
  );
  const [loftHeightStartMm, setLoftHeightStartMm] = useState(() =>
    summary?.heightStartMm != null ? String(summary.heightStartMm) : "",
  );
  const [loftHeightEndMm, setLoftHeightEndMm] = useState(() =>
    summary?.heightEndMm != null ? String(summary.heightEndMm) : "",
  );

  const selectionKey = normalizedSelection
    ? `${normalizedSelection.startIndex}:${normalizedSelection.endIndex}`
    : "";

  useEffect(() => {
    setSpacingDraft("");
    setHeightMmDraft("");
    setThicknessMmDraft("");
    setPerimeterDraft("");
    setMaterialDraft("");
    setBadInputs({});
    if (summary) {
      setLoftPerimStart(summary.perimeterStart != null ? String(summary.perimeterStart) : "");
      setLoftPerimEnd(summary.perimeterEnd != null ? String(summary.perimeterEnd) : "");
      setLoftHeightStartMm(summary.heightStartMm != null ? String(summary.heightStartMm) : "");
      setLoftHeightEndMm(summary.heightEndMm != null ? String(summary.heightEndMm) : "");
    } else {
      setLoftPerimStart("");
      setLoftPerimEnd("");
      setLoftHeightStartMm("");
      setLoftHeightEndMm("");
    }
  }, [selectionKey, summary?.perimeterStart, summary?.perimeterEnd, summary?.heightStartMm, summary?.heightEndMm]);

  const effectiveBatchMode = summary && summary.count < 2 ? "uniform" : batchMode;

  useEffect(() => {
    setBadInputs({});
  }, [effectiveBatchMode]);

  const plotGeometry = useMemo(() => {
    const plotW = PLOT_RIGHT - PLOT_LEFT;
    const plotH = PLOT_BOTTOM - PLOT_TOP;
    if (n === 0) {
      return {
        xs: [],
        values: [],
        ys: [],
        yMin: 0,
        yMid: 0.5,
        yMax: 1,
        totalLengthM: 0,
        polylinePoints: "",
        unit: metric === "height" ? "mm" : "m",
        decimals: metric === "height" ? 1 : 2,
      };
    }

    const xMin = positions[0].x_m;
    const xMax = positions[n - 1].x_m;
    const xSpan = xMax - xMin;
    const useAxial = xSpan > 1e-9;

    const xs = positions.map((p, idx) => {
      const u = useAxial
        ? Math.max(0, Math.min(1, (p.x_m - xMin) / xSpan))
        : (n > 1 ? idx / (n - 1) : 0.5);
      return PLOT_LEFT + u * plotW;
    });

    const values = positions.map((p, idx) => readMetricValue(p, metric, idx === n - 1));
    const finite = values.filter((v) => v != null);

    let yMin = 0;
    let yMax = 1;
    if (finite.length > 0) {
      const rawMin = Math.min(...finite);
      const rawMax = Math.max(...finite);
      if (Math.abs(rawMax - rawMin) <= 1e-9) {
        const pad = Math.max(Math.abs(rawMax) * 0.15, 0.1);
        yMin = Math.max(0, rawMin - pad);
        yMax = rawMax + pad;
      } else {
        const pad = (rawMax - rawMin) * 0.08;
        yMin = Math.max(0, rawMin - pad);
        yMax = rawMax + pad;
      }
    }
    const ySpan = Math.max(1e-9, yMax - yMin);
    const ys = values.map((v) =>
      v == null ? null : PLOT_BOTTOM - ((v - yMin) / ySpan) * plotH,
    );

    const polylinePoints = xs
      .map((x, idx) => (ys[idx] != null ? `${x.toFixed(1)},${ys[idx].toFixed(1)}` : null))
      .filter(Boolean)
      .join(" ");

    return {
      xs,
      values,
      ys,
      yMin,
      yMid: (yMin + yMax) / 2,
      yMax,
      totalLengthM: Math.max(0, xSpan),
      polylinePoints,
      unit: metric === "height" ? "mm" : "m",
      decimals: metric === "height" ? 1 : 2,
    };
  }, [positions, n, metric]);

  const readableLabelSet = useMemo(
    () => selectReadableLabelIndices(plotGeometry.xs, activeSelection),
    [plotGeometry.xs, activeSelection],
  );

  const handleStationClick = useCallback(
    (index, event) => {
      if (busy || !onSelectRange) return;
      if (event.shiftKey && normalizedSelection) {
        const nextStart = Math.min(normalizedSelection.startIndex, index);
        const nextEnd = Math.max(normalizedSelection.endIndex, index);
        onSelectRange({startIndex: nextStart, endIndex: nextEnd});
      } else {
        onSelectRange({startIndex: index, endIndex: index});
      }
    },
    [busy, onSelectRange, normalizedSelection],
  );

  const handleBrushPointerDown = useCallback(
    (event, which) => {
      if (busy || !svgRef.current || !normalizedSelection || n === 0) return;
      event.preventDefault();
      event.stopPropagation();
      event.currentTarget.setPointerCapture?.(event.pointerId);

      const startFixed = normalizedSelection.startIndex;
      const endFixed = normalizedSelection.endIndex;
      const minIdx = which === "start" ? 0 : startFixed;
      const maxIdx = which === "start" ? endFixed : n - 1;
      const rect = svgRef.current.getBoundingClientRect();

      let latestRange = {startIndex: startFixed, endIndex: endFixed};
      setDraggingHandle(which);
      setDragRange(latestRange);

      const onMove = (moveEvent) => {
        if (rect.width <= 0) return;
        const svgX = ((moveEvent.clientX - rect.left) / rect.width) * SVG_W;
        const snapped = findNearestStationIndex(plotGeometry.xs, svgX, minIdx, maxIdx);
        latestRange = which === "start"
          ? {startIndex: snapped, endIndex: endFixed}
          : {startIndex: startFixed, endIndex: snapped};
        setDragRange(latestRange);
      };

      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
        setDraggingHandle(null);
        setDragRange(null);
        if (
          latestRange.startIndex !== normalizedSelection.startIndex ||
          latestRange.endIndex !== normalizedSelection.endIndex
        ) {
          onSelectRange?.(latestRange);
        }
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    },
    [busy, normalizedSelection, n, plotGeometry.xs, onSelectRange],
  );

  const handleBrushKeyDown = useCallback(
    (event, which) => {
      if (busy || !normalizedSelection || !onSelectRange || n === 0) return;
      const minIdx = which === "start" ? 0 : normalizedSelection.startIndex;
      const maxIdx = which === "start" ? normalizedSelection.endIndex : n - 1;
      const curIdx = which === "start" ? normalizedSelection.startIndex : normalizedSelection.endIndex;
      let nextIdx = null;
      if (event.key === "ArrowLeft" || event.key === "ArrowDown") {
        nextIdx = Math.max(minIdx, curIdx - 1);
      } else if (event.key === "ArrowRight" || event.key === "ArrowUp") {
        nextIdx = Math.min(maxIdx, curIdx + 1);
      } else if (event.key === "Home") {
        nextIdx = minIdx;
      } else if (event.key === "End") {
        nextIdx = maxIdx;
      }
      if (nextIdx === null) return;
      event.preventDefault();
      if (nextIdx === curIdx) return;
      if (which === "start") {
        onSelectRange({startIndex: nextIdx, endIndex: normalizedSelection.endIndex});
      } else {
        onSelectRange({startIndex: normalizedSelection.startIndex, endIndex: nextIdx});
      }
    },
    [busy, normalizedSelection, onSelectRange, n],
  );

  // Compute pending patch / loft payloads to drive Apply button availability
  const uniformPatch = useMemo(() => {
    const patch = {};
    const spacingNum = parseOptionalNumber(spacingDraft);
    if (spacingNum != null && spacingNum > 0) patch.spacing_to_next_m = spacingNum;
    const heightMmNum = parseOptionalNumber(heightMmDraft);
    if (heightMmNum != null && heightMmNum > 0) patch.height_m = heightMmNum / 1000;
    const thicknessMmNum = parseOptionalNumber(thicknessMmDraft);
    if (thicknessMmNum != null && thicknessMmNum > 0) patch.thickness_m = thicknessMmNum / 1000;
    const perimeterNum = parseOptionalNumber(perimeterDraft);
    if (perimeterNum != null && perimeterNum > 0) patch.perimeter_m = perimeterNum;
    if (materialDraft) patch.material_id = materialDraft;
    return patch;
  }, [spacingDraft, heightMmDraft, thicknessMmDraft, perimeterDraft, materialDraft]);

  const loftSpec = useMemo(() => {
    const spec = {};
    const pStart = parseOptionalNumber(loftPerimStart);
    const pEnd = parseOptionalNumber(loftPerimEnd);
    if (pStart != null && pEnd != null && pStart > 0 && pEnd > 0) {
      spec.perimeterStart = pStart;
      spec.perimeterEnd = pEnd;
    }
    const hStart = parseOptionalNumber(loftHeightStartMm);
    const hEnd = parseOptionalNumber(loftHeightEndMm);
    if (hStart != null && hEnd != null && hStart > 0 && hEnd > 0) {
      spec.heightStart = hStart / 1000;
      spec.heightEnd = hEnd / 1000;
    }
    return spec;
  }, [loftPerimStart, loftPerimEnd, loftHeightStartMm, loftHeightEndMm]);

  const isOnlyLastFrameSelected = Boolean(
    normalizedSelection && normalizedSelection.startIndex === n - 1 && normalizedSelection.endIndex === n - 1,
  );

  const hasInvalidUniformDraft = useMemo(() => {
    const entries = isOnlyLastFrameSelected
      ? [
          ["height", heightMmDraft],
          ["thickness", thicknessMmDraft],
          ["perimeter", perimeterDraft],
        ]
      : [
          ["spacing", spacingDraft],
          ["height", heightMmDraft],
          ["thickness", thicknessMmDraft],
          ["perimeter", perimeterDraft],
        ];
    return entries.some(([key, raw]) => {
      if (badInputs[key]) return true;
      if (String(raw ?? "").trim() === "") return false;
      const num = parseOptionalNumber(raw);
      return !(num != null && num > 0);
    });
  }, [isOnlyLastFrameSelected, badInputs, spacingDraft, heightMmDraft, thicknessMmDraft, perimeterDraft]);

  const hasInvalidLoftDraft = useMemo(() => {
    const pairs = [
      ["loftPerimStart", loftPerimStart, "loftPerimEnd", loftPerimEnd],
      ["loftHeightStart", loftHeightStartMm, "loftHeightEnd", loftHeightEndMm],
    ];
    return pairs.some(([kA, rawA, kB, rawB]) => {
      if (badInputs[kA] || badInputs[kB]) return true;
      const aEmpty = String(rawA ?? "").trim() === "";
      const bEmpty = String(rawB ?? "").trim() === "";
      if (aEmpty && bEmpty) return false;
      if (aEmpty !== bEmpty) return true;
      const a = parseOptionalNumber(rawA);
      const b = parseOptionalNumber(rawB);
      return !(a != null && a > 0 && b != null && b > 0);
    });
  }, [badInputs, loftPerimStart, loftPerimEnd, loftHeightStartMm, loftHeightEndMm]);

  const canApply = effectiveBatchMode === "uniform"
    ? Object.keys(uniformPatch).length > 0 && !hasInvalidUniformDraft
    : Object.keys(loftSpec).length > 0 && !hasInvalidLoftDraft && (summary?.count ?? 0) >= 2;

  const selectMaterialOptions = useMemo(() => {
    const base = Array.isArray(materialOptions) ? materialOptions : [];
    const keepLabel = summary?.mixed.material ? "多值（保持不变）" : "保持不变";
    return [["", keepLabel], ...base];
  }, [materialOptions, summary?.mixed.material]);

  function handleApplyBatch() {
    if (busy || !normalizedSelection || !canApply) return;
    if (effectiveBatchMode === "uniform") {
      onApplyUniform?.(normalizedSelection.startIndex, normalizedSelection.endIndex, uniformPatch);
      setSpacingDraft("");
      setHeightMmDraft("");
      setThicknessMmDraft("");
      setPerimeterDraft("");
      setMaterialDraft("");
      setBadInputs({});
    } else {
      onApplyLoft?.(normalizedSelection.startIndex, normalizedSelection.endIndex, loftSpec);
    }
  }

  // Brush coordinates when activeSelection is present
  const brushCoords = useMemo(() => {
    if (!activeSelection || n === 0) return null;
    const x0 = plotGeometry.xs[activeSelection.startIndex];
    const x1 = plotGeometry.xs[activeSelection.endIndex];
    if (!Number.isFinite(x0) || !Number.isFinite(x1)) return null;
    const singlePoint = activeSelection.startIndex === activeSelection.endIndex;
    const fillX = singlePoint ? x0 - 4 : x0;
    const fillW = singlePoint ? 8 : Math.max(4, x1 - x0);
    const startHandleX = singlePoint ? x0 - 4 : x0;
    const endHandleX = singlePoint ? x0 + 4 : x1;
    return {fillX, fillW, startHandleX, endHandleX};
  }, [activeSelection, n, plotGeometry.xs]);

  const insertTargetIndex = normalizedSelection ? normalizedSelection.endIndex : Math.max(0, n - 1);

  return (
    <div className="ad-ft-card" data-testid="frame-timeline-strip">
      {/* 1. Header bar */}
      <div className="ad-ft-head">
        <div className="ad-ft-head-left">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="ad-ft-toggle"
            aria-expanded={!collapsed}
            aria-label={collapsed ? "展开机身框位尺与轮廓曲线" : "收起机身框位尺与轮廓曲线"}
            onClick={() => setCollapsed((prev) => !prev)}
          >
            {collapsed ? (
              <ChevronRight size={13} aria-hidden="true" />
            ) : (
              <ChevronDown size={13} aria-hidden="true" />
            )}
            <span className="ad-ft-title">机身框位尺与轮廓曲线</span>
          </Button>
          <span className="ad-ft-meta">
            共 {n} 框，全长 {formatValue(plotGeometry.totalLengthM, 2)} m
          </span>
        </div>

        <div className="ad-ft-head-right">
          {onInsertAfter && n >= 1 && (
            <AppTooltip
              label={`在框 ${positions[insertTargetIndex]?.label ?? insertTargetIndex + 1} 后插入新隔框`}
              side="top"
            >
              <Button
                type="button"
                variant="outline"
                size="xs"
                className="ad-ft-insert-chip"
                data-testid="frame-timeline-insert"
                disabled={busy}
                onClick={() => onInsertAfter(insertTargetIndex)}
              >
                <Plus size={12} aria-hidden="true" />
                <span>插入</span>
              </Button>
            </AppTooltip>
          )}
          <SegmentedControl
            size="xs"
            data-testid="frame-timeline-metric"
            aria-label="轮廓曲线显示指标"
            value={metric}
            onValueChange={setMetric}
            options={METRIC_OPTIONS}
          />
        </div>
      </div>

      {/* 2. Interactive SVG Plot & Ruler */}
      {!collapsed && (
        <div className="ad-ft-plot-wrap">
          {n === 0 ? (
            <div className="ad-ft-empty">暂无隔框站位数据</div>
          ) : (
            <svg
              ref={svgRef}
              viewBox={`0 0 ${SVG_W} ${SVG_H}`}
              className="ad-ft-svg"
              role="group"
              aria-label="机身框位轮廓曲线与选区标尺"
              onPointerLeave={() => setHoveredGap(null)}
            >
              {/* Horizontal drafting grid lines & Y-axis labels */}
              {[
                {y: PLOT_TOP, val: plotGeometry.yMax},
                {y: (PLOT_TOP + PLOT_BOTTOM) / 2, val: plotGeometry.yMid},
                {y: PLOT_BOTTOM, val: plotGeometry.yMin},
              ].map((grid, idx) => (
                <g key={idx} className="ad-ft-grid">
                  <line
                    x1={PLOT_LEFT}
                    y1={grid.y}
                    x2={PLOT_RIGHT}
                    y2={grid.y}
                    className="ad-ft-grid-line"
                    stroke="var(--wb-border-hairline)"
                    strokeWidth="1"
                    strokeDasharray={idx === 1 ? "2 3" : undefined}
                  />
                  <text
                    x={PLOT_LEFT - 6}
                    y={grid.y + 3}
                    textAnchor="end"
                    className="ad-ft-axis-label"
                    fill="var(--wb-ink-muted)"
                    fontSize="9"
                  >
                    {formatValue(grid.val, plotGeometry.decimals)}
                  </text>
                </g>
              ))}

              {/* Interactive gap hover zones for 1-click default equal-split insert (only when interval spacing is valid > 0) */}
              {(onQuickSplitAfter || onInsertAfter) &&
                n >= 2 &&
                positions.slice(0, -1).map((pos, idx) => {
                  const effPitch = frameSpacing(frames[idx]);
                  const hasValidSpacing = effPitch != null && effPitch > 0;
                  if (onQuickSplitAfter && !hasValidSpacing) return null;
                  const nextPos = positions[idx + 1];
                  const xA = plotGeometry.xs[idx];
                  const xB = plotGeometry.xs[idx + 1];
                  const midX = (xA + xB) / 2;
                  const gapW = Math.max(4, xB - xA);
                  const isHovered = hoveredGap === idx;
                  const tipText = `在 ${pos.label}–${nextPos?.label ?? idx + 2} 框间等分插入 1 框`;
                  return (
                    <g
                      key={`gap-${pos.id}`}
                      className="ad-ft-gap-zone"
                      data-testid={`frame-gap-split-${idx}`}
                      onPointerEnter={() => setHoveredGap(idx)}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (busy) return;
                        if (onQuickSplitAfter) onQuickSplitAfter(idx);
                        else onInsertAfter?.(idx);
                      }}
                    >
                      <title>{tipText}</title>
                      <rect
                        x={xA + Math.min(3, gapW * 0.15)}
                        y={PLOT_TOP}
                        width={Math.max(2, gapW - Math.min(6, gapW * 0.3))}
                        height={RULER_Y - PLOT_TOP}
                        fill="transparent"
                      />
                      {isHovered && (
                        <g className="ad-ft-gap-indicator">
                          <line
                            x1={midX}
                            y1={PLOT_TOP}
                            x2={midX}
                            y2={RULER_Y}
                            stroke="var(--wb-blueprint-accent)"
                            strokeWidth="1"
                            strokeDasharray="2 2"
                          />
                          <rect
                            x={midX - 7}
                            y={RULER_Y - 16}
                            width="14"
                            height="14"
                            rx="2"
                            fill="var(--wb-bg-surface)"
                            stroke="var(--wb-blueprint-accent)"
                            strokeWidth="1"
                          />
                          <text
                            x={midX}
                            y={RULER_Y - 6}
                            textAnchor="middle"
                            fill="var(--wb-blueprint-accent)"
                            fontSize="10"
                            fontWeight="700"
                          >
                            +
                          </text>
                        </g>
                      )}
                    </g>
                  );
                })}

              {/* Brush selection translucent band */}
              {brushCoords && (
                <rect
                  className="ad-ft-brush-fill"
                  x={brushCoords.fillX}
                  y={PLOT_TOP}
                  width={brushCoords.fillW}
                  height={RULER_Y - PLOT_TOP}
                  fill="var(--wb-blueprint-accent)"
                  fillOpacity="0.14"
                  stroke="var(--wb-blueprint-accent)"
                  strokeOpacity="0.35"
                  strokeWidth="1"
                />
              )}

              {/* Smooth sky-blue metric curve */}
              {plotGeometry.polylinePoints && n >= 2 && (
                <polyline
                  className="ad-ft-curve"
                  fill="none"
                  stroke="var(--wb-blueprint-accent)"
                  strokeWidth="1.75"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  points={plotGeometry.polylinePoints}
                />
              )}

              {/* Bottom ruler baseline */}
              <line
                x1={PLOT_LEFT}
                y1={RULER_Y}
                x2={PLOT_RIGHT}
                y2={RULER_Y}
                className="ad-ft-ruler-line"
                stroke="var(--wb-border-strong)"
                strokeWidth="1"
              />

              {/* Station ticks, interactive dots, and readable labels */}
              {positions.map((pos, idx) => {
                const cx = plotGeometry.xs[idx];
                const cy = plotGeometry.ys[idx];
                const inSelection = Boolean(
                  activeSelection &&
                    idx >= activeSelection.startIndex &&
                    idx <= activeSelection.endIndex,
                );
                const showLabel = readableLabelSet.has(idx);
                return (
                  <g
                    key={pos.id}
                    className={`ad-ft-station${inSelection ? " is-selected" : ""}`}
                    data-station-index={idx}
                    onClick={(e) => handleStationClick(idx, e)}
                  >
                    <line
                      x1={cx}
                      y1={RULER_Y - (inSelection ? 5 : 3)}
                      x2={cx}
                      y2={RULER_Y + (showLabel ? 5 : 3)}
                      className="ad-ft-tick"
                      stroke={inSelection ? "var(--wb-blueprint-accent)" : "var(--wb-border-strong)"}
                      strokeWidth={inSelection ? "1.5" : "1"}
                    />
                    {cy != null && (
                      <circle
                        cx={cx}
                        cy={cy}
                        r={inSelection ? 3.5 : 2.6}
                        className="ad-ft-dot"
                        fill={inSelection ? "var(--wb-blueprint-accent)" : "var(--wb-bg-surface)"}
                        stroke="var(--wb-blueprint-accent)"
                        strokeWidth="1.5"
                      >
                        <title>
                          {`框 ${pos.label} | x=${formatValue(pos.x_m, 2)} m | ${formatValue(plotGeometry.values[idx], plotGeometry.decimals)} ${plotGeometry.unit}`}
                        </title>
                      </circle>
                    )}
                    {/* Invisible generous click hit target around station tick */}
                    <rect
                      x={cx - 5}
                      y={PLOT_TOP}
                      width="10"
                      height={RULER_Y - PLOT_TOP + 12}
                      fill="transparent"
                    />
                    {showLabel && (
                      <text
                        x={cx}
                        y={LABEL_Y}
                        textAnchor="middle"
                        className={`ad-ft-station-label${inSelection ? " is-selected" : ""}`}
                        fill={inSelection ? "var(--wb-blueprint-accent)" : "var(--wb-ink-muted)"}
                        fontSize="9.5"
                        fontWeight={inSelection ? "650" : "400"}
                      >
                        {pos.label}
                      </text>
                    )}
                  </g>
                );
              })}

              {/* Interactive brush left & right grab handles */}
              {brushCoords && activeSelection && (
                <>
                  <g
                    data-testid="frame-brush-start"
                    role="slider"
                    tabIndex={busy ? -1 : 0}
                    aria-label="选区起始框"
                    aria-valuemin={0}
                    aria-valuemax={activeSelection.endIndex}
                    aria-valuenow={activeSelection.startIndex}
                    aria-valuetext={`框 ${positions[activeSelection.startIndex]?.label ?? activeSelection.startIndex + 1}`}
                    className={`ad-ft-brush-handle${draggingHandle === "start" ? " is-dragging" : ""}`}
                    onPointerDown={(e) => handleBrushPointerDown(e, "start")}
                    onKeyDown={(e) => handleBrushKeyDown(e, "start")}
                  >
                    <rect
                      x={brushCoords.startHandleX - 7}
                      y={PLOT_TOP}
                      width="14"
                      height={RULER_Y - PLOT_TOP}
                      fill="transparent"
                    />
                    <line
                      x1={brushCoords.startHandleX}
                      y1={PLOT_TOP}
                      x2={brushCoords.startHandleX}
                      y2={RULER_Y}
                      stroke="var(--wb-blueprint-accent)"
                      strokeWidth="2"
                    />
                    <rect
                      x={brushCoords.startHandleX - 3}
                      y={(PLOT_TOP + RULER_Y) / 2 - 9}
                      width="6"
                      height="18"
                      rx="1.5"
                      fill="var(--wb-blueprint-accent)"
                    />
                  </g>

                  <g
                    data-testid="frame-brush-end"
                    role="slider"
                    tabIndex={busy ? -1 : 0}
                    aria-label="选区结束框"
                    aria-valuemin={activeSelection.startIndex}
                    aria-valuemax={n - 1}
                    aria-valuenow={activeSelection.endIndex}
                    aria-valuetext={`框 ${positions[activeSelection.endIndex]?.label ?? activeSelection.endIndex + 1}`}
                    className={`ad-ft-brush-handle${draggingHandle === "end" ? " is-dragging" : ""}`}
                    onPointerDown={(e) => handleBrushPointerDown(e, "end")}
                    onKeyDown={(e) => handleBrushKeyDown(e, "end")}
                  >
                    <rect
                      x={brushCoords.endHandleX - 7}
                      y={PLOT_TOP}
                      width="14"
                      height={RULER_Y - PLOT_TOP}
                      fill="transparent"
                    />
                    <line
                      x1={brushCoords.endHandleX}
                      y1={PLOT_TOP}
                      x2={brushCoords.endHandleX}
                      y2={RULER_Y}
                      stroke="var(--wb-blueprint-accent)"
                      strokeWidth="2"
                    />
                    <rect
                      x={brushCoords.endHandleX - 3}
                      y={(PLOT_TOP + RULER_Y) / 2 - 9}
                      width="6"
                      height="18"
                      rx="1.5"
                      fill="var(--wb-blueprint-accent)"
                    />
                  </g>
                </>
              )}
            </svg>
          )}
        </div>
      )}

      {/* 3. Contextual Batch & Loft Action Bar */}
      {normalizedSelection && summary && n > 0 && (
        <div className="ad-ft-batch-bar" data-testid="frame-batch-bar">
          <div className="ad-ft-batch-head">
            <strong className="ad-ft-batch-summary">
              已选 {summary.startLabel}–{summary.endLabel} 框，共 {summary.count} 框 ({formatValue(summary.spanM, 2)} m)
            </strong>
            <SegmentedControl
              size="xs"
              data-testid="frame-batch-mode"
              aria-label="批量修改模式"
              value={effectiveBatchMode}
              onValueChange={(nextMode) => {
                setBadInputs({});
                setBatchMode(nextMode);
              }}
              options={[
                {value: "uniform", label: "批量修改"},
                {
                  value: "loft",
                  label: "线性过渡",
                  disabled: summary.count < 2,
                  title: summary.count < 2 ? "至少选择 2 框才能启用线性过渡" : undefined,
                },
              ]}
            />
          </div>

          <div className="ad-ft-batch-body">
            {effectiveBatchMode === "uniform" ? (
              <div className="ad-ft-batch-fields">
                <div className="ad-ft-field">
                  <Label className="ad-ft-field-label" htmlFor={`${uid}-spacing`}>
                    间距 (m)
                  </Label>
                  <Input
                    id={`${uid}-spacing`}
                    size="xs"
                    type="number"
                    min={0}
                    step="any"
                    inputMode="decimal"
                    className="ad-ft-field-input"
                    aria-label="批量间距 (m)"
                    aria-invalid={Boolean(badInputs.spacing) || (spacingDraft.trim() !== "" && !(parseOptionalNumber(spacingDraft) > 0))}
                    disabled={busy || isOnlyLastFrameSelected}
                    placeholder={
                      isOnlyLastFrameSelected
                        ? "末框无距"
                        : summary.mixed.spacing
                          ? "多值"
                          : summary.spacing != null
                            ? String(summary.spacing)
                            : "未填"
                    }
                    value={spacingDraft}
                    onInput={(e) => updateBadInput("spacing", e.currentTarget.validity?.badInput)}
                    onChange={(e) => {
                      updateBadInput("spacing", e.target.validity?.badInput);
                      setSpacingDraft(e.target.value);
                    }}
                  />
                </div>

                <div className="ad-ft-field">
                  <Label className="ad-ft-field-label" htmlFor={`${uid}-height`}>
                    框高 (mm)
                  </Label>
                  <Input
                    id={`${uid}-height`}
                    size="xs"
                    type="number"
                    min={0}
                    step="any"
                    inputMode="decimal"
                    className="ad-ft-field-input"
                    aria-label="批量框高 (mm)"
                    aria-invalid={Boolean(badInputs.height) || (heightMmDraft.trim() !== "" && !(parseOptionalNumber(heightMmDraft) > 0))}
                    disabled={busy}
                    placeholder={
                      summary.mixed.height
                        ? "多值"
                        : summary.heightMm != null
                          ? String(summary.heightMm)
                          : "未填"
                    }
                    value={heightMmDraft}
                    onInput={(e) => updateBadInput("height", e.currentTarget.validity?.badInput)}
                    onChange={(e) => {
                      updateBadInput("height", e.target.validity?.badInput);
                      setHeightMmDraft(e.target.value);
                    }}
                  />
                </div>

                <div className="ad-ft-field">
                  <Label className="ad-ft-field-label" htmlFor={`${uid}-thickness`}>
                    框厚 (mm)
                  </Label>
                  <Input
                    id={`${uid}-thickness`}
                    size="xs"
                    type="number"
                    min={0}
                    step="any"
                    inputMode="decimal"
                    className="ad-ft-field-input"
                    aria-label="批量框厚 (mm)"
                    aria-invalid={Boolean(badInputs.thickness) || (thicknessMmDraft.trim() !== "" && !(parseOptionalNumber(thicknessMmDraft) > 0))}
                    disabled={busy}
                    placeholder={
                      summary.mixed.thickness
                        ? "多值"
                        : summary.thicknessMm != null
                          ? String(summary.thicknessMm)
                          : "未填"
                    }
                    value={thicknessMmDraft}
                    onInput={(e) => updateBadInput("thickness", e.currentTarget.validity?.badInput)}
                    onChange={(e) => {
                      updateBadInput("thickness", e.target.validity?.badInput);
                      setThicknessMmDraft(e.target.value);
                    }}
                  />
                </div>

                <div className="ad-ft-field">
                  <Label className="ad-ft-field-label" htmlFor={`${uid}-perimeter`}>
                    周长 (m)
                  </Label>
                  <Input
                    id={`${uid}-perimeter`}
                    size="xs"
                    type="number"
                    min={0}
                    step="any"
                    inputMode="decimal"
                    className="ad-ft-field-input"
                    aria-label="批量周长 (m)"
                    aria-invalid={Boolean(badInputs.perimeter) || (perimeterDraft.trim() !== "" && !(parseOptionalNumber(perimeterDraft) > 0))}
                    disabled={busy}
                    placeholder={
                      summary.mixed.perimeter
                        ? "多值"
                        : summary.perimeterStart != null
                          ? String(summary.perimeterStart)
                          : "未填"
                    }
                    value={perimeterDraft}
                    onInput={(e) => updateBadInput("perimeter", e.currentTarget.validity?.badInput)}
                    onChange={(e) => {
                      updateBadInput("perimeter", e.target.validity?.badInput);
                      setPerimeterDraft(e.target.value);
                    }}
                  />
                </div>

                <div className="ad-ft-field ad-ft-field-select">
                  <Label className="ad-ft-field-label" htmlFor={`${uid}-material`}>
                    材料
                  </Label>
                  <WorkflowSelect
                    id={`${uid}-material`}
                    compact
                    aria-label="批量材料"
                    disabled={busy}
                    options={selectMaterialOptions}
                    value={materialDraft}
                    placeholder={summary.mixed.material ? "多值" : "保持不变"}
                    onChange={setMaterialDraft}
                  />
                </div>
              </div>
            ) : (
              <div className="ad-ft-batch-fields ad-ft-loft-fields">
                <div className="ad-ft-loft-pair">
                  <Label className="ad-ft-field-label" htmlFor={`${uid}-loft-p0`}>
                    周长 (m)
                  </Label>
                  <div className="ad-ft-loft-inputs">
                    <Input
                      id={`${uid}-loft-p0`}
                      size="xs"
                      type="number"
                      min={0}
                      step="any"
                      inputMode="decimal"
                      className="ad-ft-field-input"
                      aria-label="周长首值 (m)"
                      aria-invalid={Boolean(badInputs.loftPerimStart) || (loftPerimStart.trim() !== "" && !(parseOptionalNumber(loftPerimStart) > 0))}
                      placeholder="首值"
                      disabled={busy}
                      value={loftPerimStart}
                      onInput={(e) => updateBadInput("loftPerimStart", e.currentTarget.validity?.badInput)}
                      onChange={(e) => {
                        updateBadInput("loftPerimStart", e.target.validity?.badInput);
                        setLoftPerimStart(e.target.value);
                      }}
                    />
                    <ArrowRight size={12} className="ad-ft-loft-arrow" aria-hidden="true" />
                    <Input
                      id={`${uid}-loft-p1`}
                      size="xs"
                      type="number"
                      min={0}
                      step="any"
                      inputMode="decimal"
                      className="ad-ft-field-input"
                      aria-label="周长末值 (m)"
                      aria-invalid={Boolean(badInputs.loftPerimEnd) || (loftPerimEnd.trim() !== "" && !(parseOptionalNumber(loftPerimEnd) > 0))}
                      placeholder="末值"
                      disabled={busy}
                      value={loftPerimEnd}
                      onInput={(e) => updateBadInput("loftPerimEnd", e.currentTarget.validity?.badInput)}
                      onChange={(e) => {
                        updateBadInput("loftPerimEnd", e.target.validity?.badInput);
                        setLoftPerimEnd(e.target.value);
                      }}
                    />
                  </div>
                </div>

                <div className="ad-ft-loft-pair">
                  <Label className="ad-ft-field-label" htmlFor={`${uid}-loft-h0`}>
                    框高 (mm)
                  </Label>
                  <div className="ad-ft-loft-inputs">
                    <Input
                      id={`${uid}-loft-h0`}
                      size="xs"
                      type="number"
                      min={0}
                      step="any"
                      inputMode="decimal"
                      className="ad-ft-field-input"
                      aria-label="框高首值 (mm)"
                      aria-invalid={Boolean(badInputs.loftHeightStart) || (loftHeightStartMm.trim() !== "" && !(parseOptionalNumber(loftHeightStartMm) > 0))}
                      placeholder="首值"
                      disabled={busy}
                      value={loftHeightStartMm}
                      onInput={(e) => updateBadInput("loftHeightStart", e.currentTarget.validity?.badInput)}
                      onChange={(e) => {
                        updateBadInput("loftHeightStart", e.target.validity?.badInput);
                        setLoftHeightStartMm(e.target.value);
                      }}
                    />
                    <ArrowRight size={12} className="ad-ft-loft-arrow" aria-hidden="true" />
                    <Input
                      id={`${uid}-loft-h1`}
                      size="xs"
                      type="number"
                      min={0}
                      step="any"
                      inputMode="decimal"
                      className="ad-ft-field-input"
                      aria-label="框高末值 (mm)"
                      aria-invalid={Boolean(badInputs.loftHeightEnd) || (loftHeightEndMm.trim() !== "" && !(parseOptionalNumber(loftHeightEndMm) > 0))}
                      placeholder="末值"
                      disabled={busy}
                      value={loftHeightEndMm}
                      onInput={(e) => updateBadInput("loftHeightEnd", e.currentTarget.validity?.badInput)}
                      onChange={(e) => {
                        updateBadInput("loftHeightEnd", e.target.validity?.badInput);
                        setLoftHeightEndMm(e.target.value);
                      }}
                    />
                  </div>
                </div>
              </div>
            )}

            <div className="ad-ft-batch-actions">
              <Button
                type="button"
                variant="default"
                size="xs"
                data-testid="frame-batch-apply"
                disabled={busy || !canApply}
                onClick={handleApplyBatch}
              >
                应用到 {summary.count} 框
              </Button>
              {onCreateCustomGroup && summary.count >= 1 && (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  data-testid="frame-batch-make-group"
                  disabled={busy}
                  onClick={() => onCreateCustomGroup(normalizedSelection.startIndex, normalizedSelection.endIndex)}
                >
                  设为分组
                </Button>
              )}
              {onInsertAfter && (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  data-testid="frame-batch-insert"
                  disabled={busy}
                  onClick={() => onInsertAfter(normalizedSelection.endIndex)}
                >
                  区间插入
                </Button>
              )}
              <Button
                type="button"
                variant="ghost"
                size="xs"
                data-testid="frame-batch-cancel"
                disabled={busy}
                onClick={() => onClearSelection?.()}
              >
                取消
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
