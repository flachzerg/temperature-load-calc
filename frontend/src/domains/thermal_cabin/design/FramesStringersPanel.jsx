import React, {memo, useCallback, useEffect, useMemo, useRef, useState} from "react";
import {ArrowRight, ChevronDown, ChevronRight, CircleAlert, Columns3, Plus, RefreshCw, Trash2} from "lucide-react";
import {
  AppTooltip,
  Badge,
  Button,
  Input,
  Label,
  SegmentedControl,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  WorkflowSelect,
} from "@/design-system/index.js";
import {
  applyGrid,
  deleteFrameShift,
  insertFramesShift,
  makeRow,
  previewDeleteFrameShift,
  recomputeSegmentStringers,
  rowReferenced,
  sides,
  stations,
  syncFrameGroups,
} from "../editor/editorModel.js";
import {
  DockCaption,
  DockCollapsible,
  DockField,
  DockNumberInput,
  DockPasteDialog,
  DockSection,
  cleanText,
  formatNum,
  optionPairs,
} from "./BodySkeletonPanel.jsx";
import {InsertFramesPopover} from "./InsertFramesPopover.jsx";
import {FrameTimelineStrip} from "./FrameTimelineStrip.jsx";
import {
  applyLinearLoftToRange,
  applyUniformPatchToRange,
  mergeFrameGroups,
  removeCustomFrameGroup,
  resolveFrameGroups,
  upsertCustomFrameGroup,
} from "./frameGroupModel.js";
import {
  IconBeamHeight,
  IconFrameRib,
  IconPerimeterArc,
  IconPlateThickness,
  IconSpanCaliper,
  IconStationRuler,
  IconTagNote,
  ParamColHeader,
} from "./ThermalIcons.jsx";
import {DEFAULT_ROW_HEIGHT, DEFAULT_VIRTUAL_THRESHOLD, useVirtualRows} from "./useVirtualRows.js";
import {useResizableColumns} from "../../../workbench/ui/useResizableColumns.jsx";

const FRAME_VIEW_MODE_OPTIONS = Object.freeze([
  {value: "grouped", label: "等截面分组"},
  {value: "detail", label: "逐框明细"},
]);

const GROUP_TABLE_COLUMNS = Object.freeze([
  {key: "range", defaultWidth: 148, minWidth: 112, maxWidth: 220},
  {key: "kind", defaultWidth: 86, minWidth: 70, maxWidth: 130},
  {key: "spacing", defaultWidth: 88, minWidth: 68, maxWidth: 150},
  {key: "height", defaultWidth: 92, minWidth: 68, maxWidth: 150},
  {key: "thickness", defaultWidth: 86, minWidth: 66, maxWidth: 150},
  {key: "perimeter", defaultWidth: 146, minWidth: 116, maxWidth: 220},
  {key: "material", defaultWidth: 118, minWidth: 84, maxWidth: 200},
  {key: "actions", defaultWidth: 134, minWidth: 112, maxWidth: 180, fixed: true},
]);

const FRAME_TABLE_COLUMNS = Object.freeze([
  {key: "label", defaultWidth: 74, minWidth: 56, maxWidth: 140},
  {key: "spacing", defaultWidth: 86, minWidth: 66, maxWidth: 150},
  {key: "x_m", defaultWidth: 88, minWidth: 68, maxWidth: 150},
  {key: "height", defaultWidth: 82, minWidth: 64, maxWidth: 150},
  {key: "thickness", defaultWidth: 82, minWidth: 64, maxWidth: 150},
  {key: "perimeter", defaultWidth: 84, minWidth: 66, maxWidth: 150},
  {key: "root_width", defaultWidth: 82, minWidth: 64, maxWidth: 150},
  {key: "material", defaultWidth: 132, minWidth: 92, maxWidth: 240},
  {key: "perimeter_factor", defaultWidth: 88, minWidth: 66, maxWidth: 150},
  {key: "station_role", defaultWidth: 112, minWidth: 86, maxWidth: 200},
  {key: "actions", defaultWidth: 68, minWidth: 62, maxWidth: 100, fixed: true},
]);

const STATION_ROLE_OPTIONS = [
  ["auto", "自动"],
  ["normal", "普通框"],
  ["pressure_bulkhead_fwd", "前气密框"],
  ["pressure_bulkhead_aft", "后气密框"],
  ["zone_divider", "温区隔框"],
  ["wing_spar_fwd", "翼盒前梁框"],
  ["wing_spar_aft", "翼盒后梁框"],
  ["interpolated", "插入框"],
];

const RANGE_COPY_KEYS = [
  "height_m",
  "thickness_m",
  "perimeter_m",
  "root_width_m",
  "material_id",
  "perimeter_factor",
  "station_role",
];

/**
 * Uncontrolled/draft grid cell that commits only on blur or Enter (and cancels on Escape).
 * Prevents full-aircraft re-renders during rapid typing in 65-78 frame models.
 */
const DraftCell = memo(function DraftCell({
  value,
  onCommit,
  text = false,
  scale = 1,
  min,
  max,
  strictPositive = false,
  disabled = false,
  path,
  label,
  error,
  placeholder = "未填",
}) {
  const displayValue = useMemo(() => {
    if (text) return String(value ?? "");
    return Number.isFinite(value) ? String(Number((value * scale).toPrecision(12))) : "";
  }, [value, text, scale]);

  const [draft, setDraft] = useState(null);
  const shown = draft !== null ? draft : displayValue;

  const draftInvalid = useMemo(() => {
    if (text || draft === null) return false;
    const trimmed = String(draft).trim();
    if (trimmed === "") return false;
    const num = Number(trimmed);
    if (!Number.isFinite(num)) return true;
    const siVal = num / scale;
    if (strictPositive && siVal <= 0) return true;
    if (min != null && siVal < min) return true;
    if (max != null && siVal > max) return true;
    return false;
  }, [text, draft, scale, strictPositive, min, max]);

  function commit(rawText) {
    if (text) {
      setDraft(null);
      if (rawText !== displayValue) onCommit(rawText);
      return;
    }
    const trimmed = String(rawText ?? "").trim();
    if (trimmed === "") {
      setDraft(null);
      if (value != null) onCommit(null);
      return;
    }
    const num = Number(trimmed);
    if (!Number.isFinite(num)) return;
    const siVal = num / scale;
    if ((strictPositive && siVal <= 0) || (min != null && siVal < min) || (max != null && siVal > max)) {
      return;
    }
    setDraft(null);
    if (value == null || Math.abs(siVal - value) > 1e-12) {
      onCommit(siVal);
    }
  }

  return (
    <span className="ad-control-wrap">
      <Input
        size="xs"
        type={text ? "text" : "number"}
        min={text ? undefined : (min ?? (strictPositive ? 0 : undefined))}
        max={text ? undefined : max}
        step={text ? undefined : "any"}
        inputMode={text ? undefined : "decimal"}
        data-path={path}
        aria-label={label}
        aria-invalid={Boolean(error || draftInvalid)}
        disabled={disabled}
        placeholder={placeholder}
        value={shown}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={(e) => {
          if (draft !== null) commit(e.currentTarget.value);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            commit(e.currentTarget.value);
            e.currentTarget.blur();
          } else if (e.key === "Escape") {
            setDraft(null);
            e.currentTarget.blur();
          }
        }}
      />
      {error && (
        <AppTooltip label={error.message} side="top">
          <span className="ad-field-error" aria-label={error.message}>
            <CircleAlert size={12} aria-hidden="true" />
          </span>
        </AppTooltip>
      )}
    </span>
  );
});

/** Memoized frame station row with sticky left label and sticky right actions. */
const FrameStationRow = memo(function FrameStationRow({
  row,
  index,
  total,
  xM,
  rows,
  materialOptions,
  showMoreCols,
  busy,
  selected,
  blocked,
  rowErrors,
  onPatch,
  onInsert,
  onDelete,
  onSelect,
}) {
  const base = `model.frame_stations.${index}`;
  const isLast = index === total - 1;
  const effectiveSpacing = row.spacing_to_next_m ?? (row.spacing_source === "segment_length" ? row.interpolated_spacing_m : null);

  return (
    <TableRow
      data-path={base}
      data-row-index={index}
      data-state={selected ? "selected" : undefined}
      className="ad-frame-row"
      onClick={() => onSelect(row.id, base)}
    >
      {/* 1. 框号 (sticky left) */}
      <TableCell className="ad-sticky-left ad-frame-label-cell">
        <DraftCell
          text
          value={row.label}
          path={`${base}.label`}
          label="框号"
          disabled={busy}
          error={rowErrors.label}
          onCommit={(v) => onPatch(index, "label", v)}
        />
      </TableCell>

      {/* 2. 框间距 (m) */}
      <TableCell>
        <DraftCell
          value={isLast ? null : effectiveSpacing}
          min={0}
          strictPositive
          path={`${base}.spacing_to_next_m`}
          label="框间距"
          disabled={busy || isLast}
          placeholder={isLast ? "末框" : "未填"}
          error={rowErrors.spacing_to_next_m}
          onCommit={(v) => onPatch(index, "spacing_to_next_m", v)}
        />
      </TableCell>

      {/* 3. 累计站位 x (m) */}
      <TableCell className="ad-derived-cell" data-path={`${base}.x_m`}>
        {formatNum(xM, 3)}
      </TableCell>

      {/* 4. 框高 (mm) */}
      <TableCell>
        <DraftCell
          value={row.height_m}
          scale={1000}
          min={0}
          strictPositive
          path={`${base}.height_m`}
          label="框高"
          disabled={busy}
          error={rowErrors.height_m}
          onCommit={(v) => onPatch(index, "height_m", v)}
        />
      </TableCell>

      {/* 5. 框厚 (mm) */}
      <TableCell>
        <DraftCell
          value={row.thickness_m}
          scale={1000}
          min={0}
          strictPositive
          path={`${base}.thickness_m`}
          label="框厚"
          disabled={busy}
          error={rowErrors.thickness_m}
          onCommit={(v) => onPatch(index, "thickness_m", v)}
        />
      </TableCell>

      {/* 6. 周长 (m) */}
      <TableCell>
        <DraftCell
          value={row.perimeter_m}
          min={0}
          strictPositive
          path={`${base}.perimeter_m`}
          label="周长"
          disabled={busy}
          error={rowErrors.perimeter_m}
          onCommit={(v) => onPatch(index, "perimeter_m", v)}
        />
      </TableCell>

      {/* 7. 根宽 (mm) - low frequency */}
      {showMoreCols && (
        <TableCell>
          <DraftCell
            value={row.root_width_m}
            scale={1000}
            min={0}
            strictPositive
            path={`${base}.root_width_m`}
            label="根宽"
            disabled={busy}
            error={rowErrors.root_width_m}
            onCommit={(v) => onPatch(index, "root_width_m", v)}
          />
        </TableCell>
      )}

      {/* 8. 材料 */}
      <TableCell>
        <span className="ad-control-wrap">
          <WorkflowSelect
            compact
            aria-label="框材料"
            aria-invalid={Boolean(rowErrors.material_id)}
            data-path={`${base}.material_id`}
            disabled={busy}
            options={materialOptions}
            value={row.material_id ?? ""}
            placeholder="待选"
            onChange={(v) => onPatch(index, "material_id", v)}
          />
          {rowErrors.material_id && (
            <AppTooltip label={rowErrors.material_id.message} side="top">
              <span className="ad-field-error" aria-label={rowErrors.material_id.message}>
                <CircleAlert size={12} aria-hidden="true" />
              </span>
            </AppTooltip>
          )}
        </span>
      </TableCell>

      {/* 9. 周长系数 - low frequency */}
      {showMoreCols && (
        <TableCell>
          <DraftCell
            value={row.perimeter_factor}
            min={0}
            strictPositive
            path={`${base}.perimeter_factor`}
            label="周长系数"
            disabled={busy}
            error={rowErrors.perimeter_factor}
            onCommit={(v) => onPatch(index, "perimeter_factor", v)}
          />
        </TableCell>
      )}

      {/* 10. 隔框类型 (station_role) - low frequency */}
      {showMoreCols && (
        <TableCell>
          <WorkflowSelect
            compact
            aria-label="隔框类型"
            data-path={`${base}.station_role`}
            disabled={busy}
            options={[["", "未指定"], ...STATION_ROLE_OPTIONS]}
            value={row.station_role ?? ""}
            placeholder="自动"
            onChange={(v) => onPatch(index, "station_role", v || undefined)}
          />
        </TableCell>
      )}

      {/* Actions (sticky right) */}
      <TableCell className="ad-sticky-right" onClick={(e) => e.stopPropagation()}>
        <div className="ad-row-tools">
          <InsertFramesPopover rows={rows} afterIndex={index} disabled={busy} onConfirm={onInsert} />
          <AppTooltip label={blocked ? "该隔框已被结构引用或仅剩两道隔框，点击查看原因" : "删除隔框（后续框号自动前移）"} side="top">
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="ad-delete-btn"
              disabled={busy}
              data-blocked={blocked ? "true" : undefined}
              aria-label={`删除框 ${cleanText(row.label) || index + 1}`}
              onClick={() => onDelete(index)}
            >
              <Trash2 size={12} aria-hidden="true" />
            </Button>
          </AppTooltip>
        </div>
      </TableCell>
    </TableRow>
  );
});

/** Compute automatic total_length_m and crossings for each segment's typical stringers. */
function computeSegmentStringerAuto(model) {
  const frames = model.frame_stations ?? [];
  const segments = model.segments ?? [];
  const indexById = new Map(frames.map((f, i) => [f.id, i]));
  const endpoints = new Set(segments.map((s) => s.bounds?.end_frame_id));
  const map = new Map();

  for (const seg of segments) {
    const a = indexById.get(seg.bounds?.start_frame_id);
    const b = indexById.get(seg.bounds?.end_frame_id);
    if (a == null || b == null || b <= a) {
      map.set(seg.id, {spanLength: null, ownedCount: 0});
      continue;
    }
    const span = frames.slice(a, b + 1);
    const owned = endpoints.has(seg.bounds?.start_frame_id) ? span.slice(1) : span;
    const spacings = span.slice(0, -1).map((f) => {
      if (Number.isFinite(f.spacing_to_next_m) && f.spacing_to_next_m > 0) return f.spacing_to_next_m;
      if (f.spacing_source === "segment_length" && Number.isFinite(f.interpolated_spacing_m)) return f.interpolated_spacing_m;
      return null;
    });
    const spanLength = spacings.every(Number.isFinite) ? spacings.reduce((acc, v) => acc + v, 0) : null;
    map.set(seg.id, {spanLength, ownedCount: owned.length});
  }
  return map;
}

/**
 * Panel 2: Merged Frames & Stringers Structural Editor (`FramesStringersPanel`).
 * Features the unified 10-column frame grid (sticky first/last cols, DraftCell blur/Enter commit,
 * React.memo rows, auto-virtualization > 60 rows, RangeFill, TSV/CSV batch paste, InsertFramesPopover)
 * plus inline stringer stations collapsible and typical stringers table with 1-click recompute.
 *
 * @param {{ctx: object}} props
 * @returns {React.JSX.Element}
 */
export function FramesStringersPanel({ctx}) {
  const {project, model, resolved, terms} = ctx;
  const frames = model.frame_stations ?? [];
  const stringerStations = model.stringer_stations ?? [];
  const materialOptions = useMemo(() => optionPairs(model.materials, "材料"), [model.materials]);
  const frameOptions = useMemo(() => optionPairs(frames, "框"), [frames]);

  // Toolbar local states for frames table
  const [countDraft, setCountDraft] = useState(null);
  const [countError, setCountError] = useState("");
  const [deleteError, setDeleteError] = useState("");
  const [insertNotice, setInsertNotice] = useState("");
  const [expandedGroupIds, setExpandedGroupIds] = useState(() => new Set());
  const [uniformSpacing, setUniformSpacing] = useState(null);
  const [rangeFrom, setRangeFrom] = useState("");
  const [rangeTo, setRangeTo] = useState("");
  const [strSpacing, setStrSpacing] = useState(null);
  const [stringerSegFilter, setStringerSegFilter] = useState("all");
  const [recomputeNotice, setRecomputeNotice] = useState("");
  const frameFocusMatch = /^model\.frame_stations\.(\d+)/.exec(ctx.focusTarget ?? "");
  const [viewMode, setViewMode] = useState(() => (frameFocusMatch ? "detail" : "grouped"));
  const [selectionIds, setSelectionIds] = useState(null);
  const [timelineInsertAfter, setTimelineInsertAfter] = useState(null);
  const extraColFocused = /\.(root_width_m|perimeter_factor|station_role|total_length_m|crossings)$/.test(
    ctx.focusTarget ?? "",
  );
  const [showMoreCols, setShowMoreCols] = useState(extraColFocused);

  // Resolve UUID-anchored selection endpoints back to current array indices so insert/delete never drifts targets.
  const selection = useMemo(() => {
    if (!selectionIds || !frames.length) return null;
    const a = frames.findIndex((f) => f.id === selectionIds.startId);
    const b = frames.findIndex((f) => f.id === selectionIds.endId);
    if (a < 0 || b < 0) return null;
    return {startIndex: Math.min(a, b), endIndex: Math.max(a, b)};
  }, [selectionIds, frames]);

  useEffect(() => {
    if (extraColFocused) setShowMoreCols(true);
  }, [extraColFocused]);

  // Clear orphaned selection & blueprint highlight if either endpoint UUID was removed.
  useEffect(() => {
    if (selectionIds && !selection) {
      setSelectionIds(null);
      ctx.pickPart(null);
    }
  }, [selectionIds, selection, ctx]);

  const virtual = useVirtualRows({
    rowCount: frames.length,
    rowHeight: DEFAULT_ROW_HEIGHT,
    viewportHeight: 420,
    overscan: 8,
    threshold: DEFAULT_VIRTUAL_THRESHOLD,
  });

  const framesRef = useRef(frames);
  framesRef.current = frames;
  const lastConsumedFocusRef = useRef("");
  const lastConsumedActivePartRef = useRef(null);

  // Switch to detail view & scroll virtualized frame list strictly once per focus request (never re-fired on frames mutation).
  useEffect(() => {
    const token = ctx.focusTarget ? `${ctx.focusSeq ?? 0}:${ctx.focusTarget}` : "";
    if (!token || token === lastConsumedFocusRef.current) return;
    lastConsumedFocusRef.current = token;
    const match = /^model\.frame_stations\.(\d+)/.exec(ctx.focusTarget ?? "");
    if (match) {
      const idx = Number(match[1]);
      const curFrames = framesRef.current;
      setViewMode("detail");
      if (idx >= 0 && idx < curFrames.length && curFrames[idx]?.id) {
        setSelectionIds({startId: curFrames[idx].id, endId: curFrames[idx].id});
      }
      virtual.scrollToRow(idx);
    }
  }, [ctx.focusTarget, ctx.focusSeq, virtual.scrollToRow]);

  // Sync single-frame pick coming from top CAD blueprint into timeline selection strictly when activePartId changes.
  useEffect(() => {
    if (!ctx.activePartId) {
      lastConsumedActivePartRef.current = null;
      return;
    }
    if (ctx.activePartId === lastConsumedActivePartRef.current) return;
    const curFrames = framesRef.current;
    const idx = curFrames.findIndex((f) => f.id === ctx.activePartId);
    if (idx >= 0) {
      lastConsumedActivePartRef.current = ctx.activePartId;
      const fid = curFrames[idx].id;
      setSelectionIds((prev) =>
        prev && prev.startId === fid && prev.endId === fid ? prev : {startId: fid, endId: fid},
      );
    }
  }, [ctx.activePartId]);

  // Auto-switch stringer filter if focusPath targets a segment's stringers.
  useEffect(() => {
    const match = /^model\.segments\.(\d+)\.stringers\b/.exec(ctx.focusTarget ?? "");
    if (match) {
      const seg = model.segments[Number(match[1])];
      if (seg) setStringerSegFilter(seg.id);
    }
  }, [ctx.focusTarget, model.segments]);

  const stringerStationFocus = /^model\.stringer_stations\b/.test(ctx.focusTarget ?? "");

  /** Patch a single field on frame index i immutably. */
  const handlePatchFrame = useCallback(
    (index, key, value) => {
      const next = frames.slice();
      const row = {...next[index]};
      if (value === undefined) delete row[key];
      else row[key] = value;
      next[index] = row;
      ctx.set("model.frame_stations", next);
    },
    [frames, ctx],
  );

  /** Atomically apply UUID-preserving numeric-shift frame insertion and update cross-span stringers. */
  const handleConfirmInsert = useCallback(
    ({afterIndex, count, spacingMode, customSpacingM, inheritGeometry}) => {
      const oldFrames = model.frame_stations ?? [];
      const oldIndexById = new Map(oldFrames.map((f, i) => [f.id, i]));
      const {nextRows, deltaLengthM} = insertFramesShift(oldFrames, afterIndex, {
        count,
        spacingMode,
        customSpacingM,
        inheritGeometry,
      });

      const nextModel = structuredClone(model);
      nextModel.frame_stations = nextRows;

      // Mirror backend frame_ops.py: keep explicit cross-span stringer counts/lengths consistent.
      const staticAreaSegs = [];
      for (const seg of nextModel.segments ?? []) {
        const sIdx = oldIndexById.get(seg.bounds?.start_frame_id);
        const eIdx = oldIndexById.get(seg.bounds?.end_frame_id);
        if (sIdx == null || eIdx == null || !(sIdx <= afterIndex && afterIndex < eIdx)) continue;
        if (spacingMode === "insert_spacing" && deltaLengthM > 0 && seg.skin_area?.basis && seg.skin_area.basis !== "geometry") {
          staticAreaSegs.push(cleanText(seg.name) || seg.id);
        }
        for (const str of seg.stringers ?? []) {
          const sCount = Number.isInteger(str.count) ? str.count : 1;
          if (Number.isInteger(str.crossings)) {
            str.crossings += sCount * count;
          }
          if (spacingMode === "insert_spacing" && deltaLengthM > 0 && Number.isFinite(str.total_length_m)) {
            str.total_length_m = Math.round((str.total_length_m + sCount * deltaLengthM) * 1e6) / 1e6;
          }
        }
      }
      setDeleteError("");
      setInsertNotice(
        staticAreaSegs.length > 0
          ? `机身已加长 ${formatNum(deltaLengthM, 3)} m，请核对「${staticAreaSegs.join("、")}」的给定蒙皮面积`
          : "",
      );
      ctx.replaceModel(nextModel);
    },
    [model, ctx],
  );

  /** One-click equal-split insertion from polyline + hotspot without opening a popover. */
  const handleQuickSplitAfter = useCallback(
    (afterIndex) => {
      handleConfirmInsert({
        afterIndex,
        count: 1,
        spacingMode: "split_interval",
        customSpacingM: null,
        inheritGeometry: true,
      });
    },
    [handleConfirmInsert],
  );

  const toggleGroupExpand = useCallback((groupId) => {
    setExpandedGroupIds((prev) => {
      const next = new Set(prev);
      if (next.has(groupId)) next.delete(groupId);
      else next.add(groupId);
      return next;
    });
  }, []);

  /** Delete an unreferenced frame via shift-and-renumber transaction, surfacing clear inline feedback if blocked. */
  const handleDeleteFrame = useCallback(
    (index) => {
      const target = frames[index];
      if (!target) return;
      const result = deleteFrameShift(model, target.id);
      if (!result.ok) {
        setDeleteError(result.error || "无法删除该隔框");
        return;
      }
      setDeleteError("");
      ctx.replaceModel(result.nextModel);
    },
    [frames, model, ctx],
  );

  const handleSelectFrame = useCallback(
    (id, path) => {
      if (id) {
        setSelectionIds({startId: id, endId: id});
      }
      ctx.pickPart("frames", id, path);
    },
    [ctx],
  );

  /** Sync range selection from timeline or group table up to the top CAD blueprint (anchored by UUID). */
  const handleSelectRange = useCallback(
    (range) => {
      if (!range || !frames.length) {
        setSelectionIds(null);
        ctx.pickPart(null);
        return;
      }
      const startIndex = Math.max(0, Math.min(frames.length - 1, Math.min(range.startIndex, range.endIndex)));
      const endIndex = Math.max(0, Math.min(frames.length - 1, Math.max(range.startIndex, range.endIndex)));
      const slice = frames.slice(startIndex, endIndex + 1);
      const startFrame = slice[0];
      const endFrame = slice[slice.length - 1];
      if (!startFrame || !endFrame) return;
      setSelectionIds({startId: startFrame.id, endId: endFrame.id});
      if (startIndex === endIndex) {
        ctx.pickPart("frames", startFrame.id, `model.frame_stations.${startIndex}`);
      } else {
        ctx.pickPart(
          "frame_range",
          `${startFrame.id}..${endFrame.id}`,
          `model.frame_stations.${startIndex}`,
          {
            rangeStartId: startFrame.id,
            rangeEndId: endFrame.id,
            frameIds: slice.map((f) => f.id),
          },
        );
      }
    },
    [frames, ctx],
  );

  const handleClearSelection = useCallback(() => {
    setSelectionIds(null);
    ctx.pickPart(null);
  }, [ctx]);

  /** Apply uniform batch patch from contextual timeline bar across inclusive range. */
  const handleApplyUniformBatch = useCallback(
    (startIndex, endIndex, patch) => {
      const next = applyUniformPatchToRange(frames, startIndex, endIndex, patch);
      ctx.set("model.frame_stations", next);
    },
    [frames, ctx],
  );

  /** Apply linear loft interpolation across inclusive range weighted by axial station. */
  const handleApplyLoftBatch = useCallback(
    (startIndex, endIndex, loftSpec) => {
      const next = applyLinearLoftToRange(frames, startIndex, endIndex, resolved?.frames, loftSpec);
      ctx.set("model.frame_stations", next);
    },
    [frames, resolved?.frames, ctx],
  );

  /** Save a user-defined custom frame group spanning [startIndex..endIndex]. */
  const handleCreateCustomGroup = useCallback(
    (startIndex, endIndex) => {
      const nextGroups = upsertCustomFrameGroup(frames, model.frame_groups, startIndex, endIndex);
      ctx.set("model.frame_groups", nextGroups);
    },
    [frames, model.frame_groups, ctx],
  );

  /** Remove one custom frame group so its frames revert to automatic grouping. */
  const handleRemoveCustomGroup = useCallback(
    (customId) => {
      const nextGroups = removeCustomFrameGroup(model.frame_groups, customId);
      ctx.set("model.frame_groups", nextGroups.length ? nextGroups : undefined);
    },
    [model.frame_groups, ctx],
  );

  /** Merge two adjacent frame groups into a single custom frame group. */
  const handleMergeGroups = useCallback(
    (groupA, groupB) => {
      const nextGroups = mergeFrameGroups(frames, model.frame_groups, groupA, groupB);
      ctx.set("model.frame_groups", nextGroups);
    },
    [frames, model.frame_groups, ctx],
  );

  /** Clear all custom frame groups and restore automatic grouping. */
  const handleResetAutoGroups = useCallback(() => {
    ctx.set("model.frame_groups", undefined);
  }, [ctx]);

  /** Commit total frame count change on blur/Enter with reference protection and custom frame_groups sync. */
  function commitFrameCount() {
    if (countDraft === null) return;
    const target = Number(countDraft);
    setCountDraft(null);
    if (countDraft === "" || !Number.isSafeInteger(target) || target < 2 || target > 500) {
      setCountError("框数须为 2 至 500 的整数");
      return;
    }
    if (frames.slice(target).some((r) => rowReferenced(project, r))) {
      setCountError("末尾隔框已被引用，无法缩减");
      return;
    }
    setCountError("");
    const nextFrames = stations(frames, target, null, "frame_stations");
    if (Array.isArray(model.frame_groups) && model.frame_groups.length && target < frames.length) {
      const survivingIds = new Set(nextFrames.map((f) => f.id));
      const nextGroups = syncFrameGroups(frames, model.frame_groups, survivingIds);
      const nextModel = structuredClone(model);
      nextModel.frame_stations = nextFrames;
      if (nextGroups?.length) nextModel.frame_groups = nextGroups;
      else delete nextModel.frame_groups;
      ctx.replaceModel(nextModel);
      return;
    }
    ctx.set("model.frame_stations", nextFrames);
  }

  /** Apply RangeFill copying geometric fields from source frame across inclusive range. */
  function handleRangeFill() {
    const a = frames.findIndex((f) => f.id === rangeFrom);
    const b = frames.findIndex((f) => f.id === rangeTo);
    if (a < 0 || b <= a) return;
    const patch = Object.fromEntries(
      RANGE_COPY_KEYS.filter((key) => frames[a][key] !== undefined && frames[a][key] !== null).map((key) => [
        key,
        frames[a][key],
      ]),
    );
    ctx.set(
      "model.frame_stations",
      frames.map((row, idx) => (idx > a && idx <= b ? {...row, ...patch} : row)),
    );
  }

  /** Parse batch TSV/CSV paste into frame stations (mm columns converted to SI metres). */
  function handlePasteFrames(text) {
    const pasteCols = [
      {key: "label", label: "框号", text: true},
      {key: "spacing_to_next_m", label: "框间距", aliases: ["框间距(m)"]},
      {key: "height_m", label: "框高", aliases: ["框高(mm)"], scale: 1000},
      {key: "thickness_m", label: "框厚", aliases: ["框厚(mm)"], scale: 1000},
      {key: "perimeter_m", label: "周长", aliases: ["周长(m)"]},
      {key: "root_width_m", label: "根宽", aliases: ["根宽(mm)"], scale: 1000},
      {key: "material_id", label: "材料", options: materialOptions},
      {key: "perimeter_factor", label: "周长系数"},
      {key: "station_role", label: "隔框类型", aliases: ["站位角色"], options: STATION_ROLE_OPTIONS},
    ];
    try {
      const applied = applyGrid(frames, text, pasteCols, (i) => makeRow("frame_stations", i));
      ctx.set("model.frame_stations", stations(applied, applied.length, null, "frame_stations"));
      return "";
    } catch (err) {
      if (!(err instanceof RangeError || err instanceof TypeError || err instanceof SyntaxError)) throw err;
      return err.message;
    }
  }

  // RangeFill validity
  const rangeStartIdx = frames.findIndex((f) => f.id === rangeFrom);
  const rangeEndIdx = frames.findIndex((f) => f.id === rangeTo);
  const canRangeFill = rangeStartIdx >= 0 && rangeEndIdx > rangeStartIdx;

  // Visible virtualized frame slice
  const visibleFrames = frames.slice(virtual.startIndex, virtual.endIndex);

  // Precompute delete-blocked frame IDs once per model change instead of per-row on every render
  const blockedFrameIds = useMemo(() => {
    const blocked = new Set();
    if (frames.length <= 2) {
      for (const f of frames) blocked.add(f.id);
      return blocked;
    }
    for (const seg of model.segments ?? []) {
      if (seg.bounds?.start_frame_id) blocked.add(seg.bounds.start_frame_id);
      if (seg.bounds?.end_frame_id) blocked.add(seg.bounds.end_frame_id);
      if (seg.start_frame_id) blocked.add(seg.start_frame_id);
      if (seg.end_frame_id) blocked.add(seg.end_frame_id);
    }
    for (const p of model.partitions ?? []) {
      if (p.frame_id) blocked.add(p.frame_id);
    }
    for (const st of model.stringer_stations ?? []) {
      if (st.start_frame_id) blocked.add(st.start_frame_id);
      if (st.end_frame_id) blocked.add(st.end_frame_id);
    }
    const env = model.airframe_envelope;
    const collectEnvelopeRefs = (node) => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) {
        for (const item of node) collectEnvelopeRefs(item);
        return;
      }
      for (const [k, v] of Object.entries(node)) {
        if (typeof v === "string" && (k === "frame_id" || k.endsWith("_frame_id"))) {
          blocked.add(v);
        } else if (v && typeof v === "object") {
          collectEnvelopeRefs(v);
        }
      }
    };
    collectEnvelopeRefs(env);
    return blocked;
  }, [frames, model.segments, model.partitions, model.stringer_stations, model.airframe_envelope]);

  const errorsByRowIndex = useMemo(() => {
    const map = new Map();
    if (!ctx.errors?.size) return map;
    for (const [path, err] of ctx.errors.entries()) {
      const m = /^model\.frame_stations\.(\d+)\.(.+)$/.exec(path);
      if (!m) continue;
      const idx = Number(m[1]);
      if (!map.has(idx)) map.set(idx, {});
      map.get(idx)[m[2]] = err;
    }
    return map;
  }, [ctx.errors]);
  const emptyRowErrors = useMemo(() => ({}), []);

  // Typical stringer auto calculations and deviation tracking
  const autoMap = useMemo(() => computeSegmentStringerAuto(model), [model]);
  const visibleSegments = useMemo(() => {
    if (stringerSegFilter === "all") return model.segments.map((seg, idx) => ({seg, idx}));
    return model.segments
      .map((seg, idx) => ({seg, idx}))
      .filter(({seg}) => seg.id === stringerSegFilter);
  }, [model.segments, stringerSegFilter]);

  const deviatedCount = useMemo(() => {
    let count = 0;
    for (const {seg} of visibleSegments) {
      const info = autoMap.get(seg.id);
      if (!info) continue;
      for (const str of seg.stringers ?? []) {
        if (!Number.isInteger(str.count) || str.count <= 0) continue;
        const autoCross = str.count * info.ownedCount;
        const autoLen = info.spanLength != null ? Math.round(info.spanLength * str.count * 1e6) / 1e6 : null;
        const crossDev = str.crossings != null && str.crossings !== autoCross;
        const lenDev = autoLen != null && str.total_length_m != null && Math.abs(str.total_length_m - autoLen) > 1e-6;
        if (crossDev || lenDev) count += 1;
      }
    }
    return count;
  }, [visibleSegments, autoMap]);

  /** One-click recompute total_length_m & crossings for active segment filter (or entire aircraft). */
  function handleRecomputeStringers() {
    const targetSegId = stringerSegFilter === "all" ? null : stringerSegFilter;
    const {nextModel, updatedCount} = recomputeSegmentStringers(model, targetSegId);
    if (updatedCount > 0) {
      ctx.replaceModel(nextModel);
      setRecomputeNotice(`已重算 ${updatedCount} 条长桁`);
    } else {
      setRecomputeNotice("全部长桁均已与跨度同步");
    }
  }

  /** Paste typical stringers into the selected segment (or first visible segment). */
  function handlePasteStringers(text) {
    const target = visibleSegments[0];
    if (!target) return `请先在分舱总装中添加${terms.segment}`;
    const cols = [
      {key: "name", label: "名称", text: true},
      {key: "count", label: "根数"},
      {key: "height_m", label: "桁高", aliases: ["桁高(mm)"], scale: 1000},
      {key: "thickness_m", label: "桁厚", aliases: ["桁厚(mm)"], scale: 1000},
      {key: "root_width_m", label: "根宽", aliases: ["根宽(mm)"], scale: 1000},
      {key: "conductivity_w_m_k", label: "导热系数"},
      {key: "total_length_m", label: "有效总长"},
      {key: "crossings", label: "交叉数"},
    ];
    try {
      const currentRows = target.seg.stringers ?? [];
      const applied = applyGrid(currentRows, text, cols, (i) => makeRow("stringers", i));
      ctx.set(`model.segments.${target.idx}.stringers`, applied);
      return "";
    } catch (err) {
      if (!(err instanceof RangeError || err instanceof TypeError || err instanceof SyntaxError)) throw err;
      return err.message;
    }
  }

  const customGroups = model.frame_groups ?? [];
  const frameGroups = useMemo(
    () => resolveFrameGroups(frames, resolved?.frames, customGroups, errorsByRowIndex),
    [frames, resolved?.frames, customGroups, errorsByRowIndex],
  );

  // Prune stale expanded group IDs whenever groups are rebuilt (prevents ghost expansions).
  useEffect(() => {
    setExpandedGroupIds((prev) => {
      if (!prev.size) return prev;
      const validIds = new Set(frameGroups.map((g) => g.id));
      let changed = false;
      const next = new Set();
      for (const id of prev) {
        if (validIds.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [frameGroups]);

  const stringerFilterOptions = useMemo(
    () => [
      {value: "all", label: `全部${terms.segment}`},
      ...model.segments.map((seg, i) => ({
        value: seg.id,
        label: cleanText(seg.name) || `${terms.segment} ${i + 1}`,
      })),
    ],
    [model.segments, terms.segment],
  );

  const frameColCount = showMoreCols ? 11 : 8;
  const frameActiveColKeys = useMemo(
    () =>
      showMoreCols
        ? ["label", "spacing", "x_m", "height", "thickness", "perimeter", "root_width", "material", "perimeter_factor", "station_role", "actions"]
        : ["label", "spacing", "x_m", "height", "thickness", "perimeter", "material", "actions"],
    [showMoreCols],
  );
  const frameCols = useResizableColumns({
    storageKey: "wb:col-widths:frames-table:v1",
    columns: FRAME_TABLE_COLUMNS,
  });
  const groupCols = useResizableColumns({
    storageKey: "wb:col-widths:frame-groups-table:v1",
    columns: GROUP_TABLE_COLUMNS,
  });
  const stringerColCount = (stringerSegFilter === "all" ? 1 : 0) + (showMoreCols ? 9 : 6);

  return (
    <div className="ad-panel-stack" data-testid="panel-frames">
      {/* 1. Unified Modern Frame Stations Editor */}
      <DockSection
        title="隔框参数"
        badge={`共 ${frames.length} 框`}
        subtitle={
          viewMode === "grouped"
            ? `${frameGroups.length} 个等截面/渐变组，总长 ${formatNum(resolved.length_m, 3)} m`
            : `总长 ${formatNum(resolved.length_m, 3)} m`
        }
        path="model.frame_stations"
        actions={
          <div className="ad-section-actions">
            {customGroups.length > 0 && (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                data-testid="frames-reset-auto-groups"
                disabled={ctx.busy}
                onClick={handleResetAutoGroups}
              >
                恢复自动分组
              </Button>
            )}
            <SegmentedControl
              size="xs"
              data-testid="frames-view-mode"
              aria-label="隔框编辑视图模式"
              value={viewMode}
              onValueChange={setViewMode}
              options={FRAME_VIEW_MODE_OPTIONS}
            />
            <Button
              type="button"
              variant={showMoreCols ? "secondary" : "outline"}
              size="xs"
              className={`ad-more-cols-pill${showMoreCols ? " is-active" : ""}`}
              aria-pressed={showMoreCols}
              data-testid="frames-more-cols-toggle"
              onClick={() => setShowMoreCols((prev) => !prev)}
            >
              <Columns3 size={12} aria-hidden="true" />
              <span>更多列</span>
            </Button>
            <DockPasteDialog
              title="批量粘贴隔框参数"
              hint="列顺序：框号、框间距(m)、框高(mm)、框厚(mm)、周长(m)、根宽(mm)、材料、周长系数、隔框类型（支持带表头匹配）。"
              disabled={ctx.busy}
              onImport={handlePasteFrames}
            />
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={ctx.busy}
              onClick={() =>
                ctx.set(
                  "model.frame_stations",
                  stations([...frames, makeRow("frame_stations", frames.length)], frames.length + 1, null, "frame_stations"),
                )
              }
            >
              <Plus size={12} aria-hidden="true" />
              末尾增框
            </Button>
            {timelineInsertAfter != null && frames[timelineInsertAfter] && (
              <InsertFramesPopover
                rows={frames}
                afterIndex={timelineInsertAfter}
                disabled={ctx.busy}
                open={true}
                hideTrigger={true}
                onOpenChange={(nextOpen) => {
                  if (!nextOpen) setTimelineInsertAfter(null);
                }}
                onConfirm={(payload) => {
                  handleConfirmInsert(payload);
                  setTimelineInsertAfter(null);
                }}
              />
            )}
          </div>
        }
      >
        {/* Interactive Station Timeline, Profile Curve & Contextual Batch/Loft Strip */}
        <FrameTimelineStrip
          frames={frames}
          resolvedFrames={resolved?.frames ?? []}
          selection={selection}
          onSelectRange={handleSelectRange}
          onClearSelection={handleClearSelection}
          materialOptions={materialOptions}
          busy={ctx.busy}
          onApplyUniform={handleApplyUniformBatch}
          onApplyLoft={handleApplyLoftBatch}
          onInsertAfter={(idx) => setTimelineInsertAfter(idx)}
          onQuickSplitAfter={handleQuickSplitAfter}
          onCreateCustomGroup={handleCreateCustomGroup}
        />

        {/* Inline delete feedback or static-area notice */}
        {(deleteError || insertNotice) && (
          <div className="ad-frames-toolbar" role={deleteError ? "alert" : "status"} data-testid="frame-delete-error">
            <span className={deleteError ? "ad-error-text" : "ad-recompute-notice"}>{deleteError || insertNotice}</span>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => {
                setDeleteError("");
                setInsertNotice("");
              }}
            >
              关闭
            </Button>
          </div>
        )}

        {viewMode === "grouped" ? (
          /* Equal-Section & Taper Group Rules Table */
          <div className="ad-table-wrap ad-frame-groups-wrap" data-testid="frame-groups-table">
            <Table aria-label="等截面框组规则" className="ad-table ad-frame-groups-table wb-resizable-table">
              {groupCols.renderColGroup()}
              <TableHeader>
                <TableRow>
                  <TableHead>
                    <ParamColHeader icon={IconFrameRib} label="框段范围" />
                    {groupCols.renderResizeHandle("range", "框段范围")}
                  </TableHead>
                  <TableHead>
                    <ParamColHeader icon={IconTagNote} label="截面形态" />
                    {groupCols.renderResizeHandle("kind", "截面形态")}
                  </TableHead>
                  <TableHead>
                    <ParamColHeader icon={IconSpanCaliper} label="框间距" unit="m" />
                    {groupCols.renderResizeHandle("spacing", "框间距")}
                  </TableHead>
                  <TableHead>
                    <ParamColHeader icon={IconBeamHeight} label="框高" unit="mm" />
                    {groupCols.renderResizeHandle("height", "框高")}
                  </TableHead>
                  <TableHead>
                    <ParamColHeader icon={IconPlateThickness} label="框厚" unit="mm" />
                    {groupCols.renderResizeHandle("thickness", "框厚")}
                  </TableHead>
                  <TableHead>
                    <ParamColHeader icon={IconPerimeterArc} label="周长" unit="m" />
                    {groupCols.renderResizeHandle("perimeter", "周长")}
                  </TableHead>
                  <TableHead>
                    <ParamColHeader icon={IconTagNote} label="材料" />
                    {groupCols.renderResizeHandle("material", "材料")}
                  </TableHead>
                  <TableHead className="ad-sticky-right">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {!frameGroups.length && (
                  <TableRow>
                    <TableCell colSpan={8} className="ad-table-empty">
                      暂无隔框，请点击「末尾增框」或批量粘贴
                    </TableCell>
                  </TableRow>
                )}
                {frameGroups.map((group, groupIdx) => {
                  const isSelectedGroup = Boolean(
                    selection &&
                      selection.startIndex === group.startIndex &&
                      selection.endIndex === group.endIndex,
                  );
                  const isOnlyLastFrame =
                    group.startIndex === frames.length - 1 && group.endIndex === frames.length - 1;
                  const rangeLabel = group.count === 1
                    ? `${group.startLabel} 框`
                    : `${group.startLabel}–${group.endLabel} 框 (${group.count}框)`;
                  const spacingPlaceholder = isOnlyLastFrame
                    ? "末框"
                    : !group.spacingUniform
                      ? "多值"
                      : "未填";
                  const heightPlaceholder = !group.heightUniform && group.heightMin != null && group.heightMax != null
                    ? `${formatNum(group.heightMin * 1000, 1)}–${formatNum(group.heightMax * 1000, 1)}`
                    : "未填";
                  const thicknessPlaceholder = !group.thicknessUniform && group.thicknessMin != null && group.thicknessMax != null
                    ? `${formatNum(group.thicknessMin * 1000, 2)}–${formatNum(group.thicknessMax * 1000, 2)}`
                    : "未填";
                  const isTaperPerimeter = !group.perimeterUniform && group.count >= 2;
                  const hasNextGroup = groupIdx < frameGroups.length - 1;
                  const canExpand = group.count >= 2;
                  const isExpanded = canExpand && expandedGroupIds.has(group.id);

                  return (
                    <React.Fragment key={group.id}>
                      <TableRow
                        className={`ad-fg-row${isSelectedGroup ? " is-selected" : ""}${group.hasErrors ? " has-error" : ""}`}
                        data-group-id={group.id}
                        data-custom={group.isCustom ? "true" : undefined}
                        data-expanded={isExpanded ? "true" : undefined}
                        data-state={isSelectedGroup ? "selected" : undefined}
                        onClick={() => {
                          handleSelectRange({startIndex: group.startIndex, endIndex: group.endIndex});
                          if (canExpand) toggleGroupExpand(group.id);
                        }}
                      >
                        <TableCell className="ad-fg-range-cell">
                          <span className="ad-fg-range-wrap">
                            {canExpand && (
                              isExpanded
                                ? <ChevronDown size={12} className="ad-fg-expand-chevron" aria-hidden="true" />
                                : <ChevronRight size={12} className="ad-fg-expand-chevron" aria-hidden="true" />
                            )}
                            <span className="ad-fg-range-text">{rangeLabel}</span>
                            {group.isCustom && (
                              <Badge variant="outline" size="sm" className="ad-fg-custom-tag">
                                自定义
                              </Badge>
                            )}
                            {group.hasErrors && (
                              <AppTooltip label="该框组包含校验错误，点击行展开明细查看" side="top">
                                <CircleAlert size={12} className="ad-fg-err-icon" aria-label="包含错误" />
                              </AppTooltip>
                            )}
                          </span>
                        </TableCell>
                        <TableCell>
                          <span className={`ad-fg-kind-tag is-${group.kind}`}>{group.kindLabel}</span>
                        </TableCell>
                        <TableCell className="ad-fg-num-cell" onClick={(e) => e.stopPropagation()}>
                          <DraftCell
                            value={isOnlyLastFrame ? null : (group.spacingUniform ? group.spacingMin : null)}
                            min={0}
                            strictPositive
                            label={`${rangeLabel} 框间距`}
                            disabled={ctx.busy || isOnlyLastFrame}
                            placeholder={spacingPlaceholder}
                            onCommit={(v) => {
                              if (v != null && v > 0) {
                                handleApplyUniformBatch(group.startIndex, group.endIndex, {spacing_to_next_m: v});
                              }
                            }}
                          />
                        </TableCell>
                        <TableCell className="ad-fg-num-cell" onClick={(e) => e.stopPropagation()}>
                          <DraftCell
                            value={group.heightUniform ? group.heightMin : null}
                            scale={1000}
                            min={0}
                            strictPositive
                            label={`${rangeLabel} 框高`}
                            disabled={ctx.busy}
                            placeholder={heightPlaceholder}
                            onCommit={(v) => {
                              if (v != null && v > 0) {
                                handleApplyUniformBatch(group.startIndex, group.endIndex, {height_m: v});
                              }
                            }}
                          />
                        </TableCell>
                        <TableCell className="ad-fg-num-cell" onClick={(e) => e.stopPropagation()}>
                          <DraftCell
                            value={group.thicknessUniform ? group.thicknessMin : null}
                            scale={1000}
                            min={0}
                            strictPositive
                            label={`${rangeLabel} 框厚`}
                            disabled={ctx.busy}
                            placeholder={thicknessPlaceholder}
                            onCommit={(v) => {
                              if (v != null && v > 0) {
                                handleApplyUniformBatch(group.startIndex, group.endIndex, {thickness_m: v});
                              }
                            }}
                          />
                        </TableCell>
                        <TableCell className="ad-fg-num-cell" onClick={(e) => e.stopPropagation()}>
                          {isTaperPerimeter ? (
                            <div className="ad-fg-loft-cell">
                              <DraftCell
                                value={group.perimeterStart}
                                min={0}
                                strictPositive
                                label={`${rangeLabel} 首框周长`}
                                disabled={ctx.busy}
                                placeholder="首值"
                                onCommit={(v) => {
                                  if (v != null && v > 0) {
                                    const endVal = group.perimeterEnd != null && group.perimeterEnd > 0 ? group.perimeterEnd : v;
                                    handleApplyLoftBatch(group.startIndex, group.endIndex, {
                                      perimeterStart: v,
                                      perimeterEnd: endVal,
                                    });
                                  }
                                }}
                              />
                              <ArrowRight size={11} className="ad-fg-loft-arrow" aria-hidden="true" />
                              <DraftCell
                                value={group.perimeterEnd}
                                min={0}
                                strictPositive
                                label={`${rangeLabel} 末框周长`}
                                disabled={ctx.busy}
                                placeholder="末值"
                                onCommit={(v) => {
                                  if (v != null && v > 0) {
                                    const startVal = group.perimeterStart != null && group.perimeterStart > 0 ? group.perimeterStart : v;
                                    handleApplyLoftBatch(group.startIndex, group.endIndex, {
                                      perimeterStart: startVal,
                                      perimeterEnd: v,
                                    });
                                  }
                                }}
                              />
                            </div>
                          ) : (
                            <DraftCell
                              value={group.perimeterStart}
                              min={0}
                              strictPositive
                              label={`${rangeLabel} 周长`}
                              disabled={ctx.busy}
                              placeholder="未填"
                              onCommit={(v) => {
                                if (v != null && v > 0) {
                                  handleApplyUniformBatch(group.startIndex, group.endIndex, {perimeter_m: v});
                                }
                              }}
                            />
                          )}
                        </TableCell>
                        <TableCell className="ad-fg-mat-cell" onClick={(e) => e.stopPropagation()}>
                          <WorkflowSelect
                            compact
                            aria-label={`${rangeLabel} 材料`}
                            disabled={ctx.busy}
                            options={materialOptions}
                            value={group.material_id ?? ""}
                            placeholder={group.materialUniform === false ? "多值" : "待选"}
                            onChange={(v) => {
                              if (v) {
                                handleApplyUniformBatch(group.startIndex, group.endIndex, {material_id: v});
                              }
                            }}
                          />
                        </TableCell>
                        <TableCell className="ad-sticky-right" onClick={(e) => e.stopPropagation()}>
                          <div className="ad-row-tools">
                            <InsertFramesPopover
                              rows={frames}
                              afterIndex={group.endIndex}
                              disabled={ctx.busy}
                              onConfirm={handleConfirmInsert}
                            />
                            {hasNextGroup && (
                              <AppTooltip label="与下一框组合并" side="top">
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="xs"
                                  className="ad-fg-text-action"
                                  data-testid={`frame-group-merge-${groupIdx}`}
                                  disabled={ctx.busy}
                                  onClick={() => handleMergeGroups(group, frameGroups[groupIdx + 1])}
                                >
                                  合并
                                </Button>
                              </AppTooltip>
                            )}
                            {group.isCustom && (
                              <AppTooltip label="取消自定义分组，恢复自动分组" side="top">
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="xs"
                                  className="ad-fg-text-action"
                                  data-testid={`frame-group-unmerge-${group.customId}`}
                                  disabled={ctx.busy}
                                  onClick={() => handleRemoveCustomGroup(group.customId)}
                                >
                                  取消组
                                </Button>
                              </AppTooltip>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                      {isExpanded && (
                        <TableRow className="ad-fg-expanded-row" data-testid={`frame-group-expanded-${group.id}`}>
                          <TableCell colSpan={8} className="ad-fg-expanded-cell">
                            <div className="ad-fg-subtable-wrap">
                              <Table aria-label={`${rangeLabel} 逐框明细`} className="ad-table ad-fg-subtable">
                                <TableHeader>
                                  <TableRow>
                                    <TableHead>框号</TableHead>
                                    <TableHead><DockCaption label="框间距" unit="m" /></TableHead>
                                    <TableHead><DockCaption label="累计站位" unit="m" /></TableHead>
                                    <TableHead><DockCaption label="框高" unit="mm" /></TableHead>
                                    <TableHead><DockCaption label="框厚" unit="mm" /></TableHead>
                                    <TableHead><DockCaption label="周长" unit="m" /></TableHead>
                                    <TableHead>材料</TableHead>
                                    <TableHead className="ad-sticky-right">操作</TableHead>
                                  </TableRow>
                                </TableHeader>
                                <TableBody>
                                  {frames.slice(group.startIndex, group.endIndex + 1).map((subRow, offset) => {
                                    const frameIdx = group.startIndex + offset;
                                    const subBase = `model.frame_stations.${frameIdx}`;
                                    const subIsLast = frameIdx === frames.length - 1;
                                    const subErrs = errorsByRowIndex.get(frameIdx) ?? emptyRowErrors;
                                    const subBlocked = blockedFrameIds.has(subRow.id);
                                    const subSpacing = subRow.spacing_to_next_m
                                      ?? (subRow.spacing_source === "segment_length" ? subRow.interpolated_spacing_m : null);
                                    const subDelPreview = subBlocked ? null : previewDeleteFrameShift(model, subRow.id);
                                    const subDelTip = subBlocked
                                      ? (frames.length <= 2 ? "至少需保留 2 个隔框" : "该隔框被舱段、隔板、长桁或外形引用，无法删除")
                                      : subDelPreview?.renumbered?.length
                                        ? `删除隔框（后续 ${subDelPreview.renumbered.length} 框号自动前移）`
                                        : "删除隔框";
                                    return (
                                      <TableRow
                                        key={subRow.id ?? frameIdx}
                                        data-path={subBase}
                                        onClick={() => handleSelectFrame(subRow.id, subBase)}
                                      >
                                        <TableCell onClick={(e) => e.stopPropagation()}>
                                          <DraftCell
                                            text
                                            value={subRow.label}
                                            path={`${subBase}.label`}
                                            label="框号"
                                            disabled={ctx.busy}
                                            error={subErrs.label}
                                            onCommit={(v) => handlePatchFrame(frameIdx, "label", v)}
                                          />
                                        </TableCell>
                                        <TableCell onClick={(e) => e.stopPropagation()}>
                                          <DraftCell
                                            value={subIsLast ? null : subSpacing}
                                            min={0}
                                            strictPositive
                                            path={`${subBase}.spacing_to_next_m`}
                                            label="框间距"
                                            disabled={ctx.busy || subIsLast}
                                            placeholder={subIsLast ? "末框" : "未填"}
                                            error={subErrs.spacing_to_next_m}
                                            onCommit={(v) => handlePatchFrame(frameIdx, "spacing_to_next_m", v)}
                                          />
                                        </TableCell>
                                        <TableCell className="ad-derived-cell">
                                          {formatNum(resolved?.frames?.[frameIdx]?.x_m, 3)}
                                        </TableCell>
                                        <TableCell onClick={(e) => e.stopPropagation()}>
                                          <DraftCell
                                            value={subRow.height_m}
                                            scale={1000}
                                            min={0}
                                            strictPositive
                                            path={`${subBase}.height_m`}
                                            label="框高"
                                            disabled={ctx.busy}
                                            error={subErrs.height_m}
                                            onCommit={(v) => handlePatchFrame(frameIdx, "height_m", v)}
                                          />
                                        </TableCell>
                                        <TableCell onClick={(e) => e.stopPropagation()}>
                                          <DraftCell
                                            value={subRow.thickness_m}
                                            scale={1000}
                                            min={0}
                                            strictPositive
                                            path={`${subBase}.thickness_m`}
                                            label="框厚"
                                            disabled={ctx.busy}
                                            error={subErrs.thickness_m}
                                            onCommit={(v) => handlePatchFrame(frameIdx, "thickness_m", v)}
                                          />
                                        </TableCell>
                                        <TableCell onClick={(e) => e.stopPropagation()}>
                                          <DraftCell
                                            value={subRow.perimeter_m}
                                            min={0}
                                            strictPositive
                                            path={`${subBase}.perimeter_m`}
                                            label="周长"
                                            disabled={ctx.busy}
                                            error={subErrs.perimeter_m}
                                            onCommit={(v) => handlePatchFrame(frameIdx, "perimeter_m", v)}
                                          />
                                        </TableCell>
                                        <TableCell onClick={(e) => e.stopPropagation()}>
                                          <WorkflowSelect
                                            compact
                                            aria-label="框材料"
                                            disabled={ctx.busy}
                                            options={materialOptions}
                                            value={subRow.material_id ?? ""}
                                            placeholder="待选"
                                            onChange={(v) => handlePatchFrame(frameIdx, "material_id", v)}
                                          />
                                        </TableCell>
                                        <TableCell className="ad-sticky-right" onClick={(e) => e.stopPropagation()}>
                                          <div className="ad-row-tools">
                                            <InsertFramesPopover
                                              rows={frames}
                                              afterIndex={frameIdx}
                                              disabled={ctx.busy}
                                              onConfirm={handleConfirmInsert}
                                            />
                                            <AppTooltip label={subDelTip} side="top">
                                              <Button
                                                type="button"
                                                variant="ghost"
                                                size="xs"
                                                className="ad-delete-btn"
                                                disabled={ctx.busy || subBlocked}
                                                aria-label={`删除框 ${cleanText(subRow.label) || frameIdx + 1}`}
                                                onClick={() => handleDeleteFrame(frameIdx)}
                                              >
                                                <Trash2 size={12} aria-hidden="true" />
                                              </Button>
                                            </AppTooltip>
                                          </div>
                                        </TableCell>
                                      </TableRow>
                                    );
                                  })}
                                </TableBody>
                              </Table>
                            </div>
                          </TableCell>
                        </TableRow>
                      )}
                    </React.Fragment>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        ) : (
          <>
            {/* Frames Engineering Toolbar (detail mode) */}
            <div className="ad-frames-toolbar">
              <div className="ad-toolbar-group">
                <Label className="ad-inline-label" htmlFor="ad-frame-count-input">框总数</Label>
                <Input
                  id="ad-frame-count-input"
                  type="number"
                  min={2}
                  max={500}
                  step={1}
                  aria-label="隔框总数"
                  className="ad-toolbar-num"
                  disabled={ctx.busy}
                  value={countDraft ?? frames.length}
                  onChange={(e) => setCountDraft(e.target.value)}
                  onBlur={commitFrameCount}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") e.currentTarget.blur();
                  }}
                />
                {countError && <span role="alert" className="ad-error-text">{countError}</span>}
              </div>

              <div className="ad-toolbar-group">
                <DockNumberInput
                  aria-label="等距框间距"
                  className="ad-toolbar-num"
                  value={uniformSpacing}
                  placeholder="间距 m"
                  disabled={ctx.busy}
                  onChange={setUniformSpacing}
                />
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={ctx.busy || !(uniformSpacing > 0) || frames.length < 2}
                  onClick={() => ctx.set("model.frame_stations", stations(frames, frames.length, uniformSpacing, "frame_stations"))}
                >
                  等距填充
                </Button>
              </div>

              <div className="ad-toolbar-group ad-range-group">
                <WorkflowSelect
                  compact
                  aria-label="区间复制起框"
                  placeholder="起框"
                  options={frameOptions}
                  value={rangeFrom}
                  disabled={ctx.busy || frames.length < 2}
                  onChange={setRangeFrom}
                />
                <ArrowRight size={12} className="ad-muted" aria-hidden="true" />
                <WorkflowSelect
                  compact
                  aria-label="区间复制止框"
                  placeholder="止框"
                  options={frameOptions}
                  value={rangeTo}
                  disabled={ctx.busy || frames.length < 2}
                  onChange={setRangeTo}
                />
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={ctx.busy || !canRangeFill}
                  onClick={handleRangeFill}
                >
                  区间复制
                </Button>
              </div>
            </div>

            {/* 10-Column Sticky + Virtualized Detail Table */}
            <div
              ref={virtual.containerRef}
              onScroll={virtual.onScroll}
              className="ad-table-wrap ad-virtual-wrap"
              data-testid="frames-table-viewport"
              data-virtualized={virtual.virtualized ? "true" : "false"}
              data-total-rows={frames.length}
              data-rendered-rows={visibleFrames.length}
            >
              <Table aria-label="隔框参数" className="ad-table ad-frames-table wb-resizable-table">
                {frameCols.renderColGroup(frameActiveColKeys)}
                <TableHeader>
                  <TableRow>
                    <TableHead className="ad-sticky-left">
                      <ParamColHeader icon={IconFrameRib} label="框号" />
                      {frameCols.renderResizeHandle("label", "框号")}
                    </TableHead>
                    <TableHead>
                      <ParamColHeader icon={IconSpanCaliper} label="框间距" unit="m" />
                      {frameCols.renderResizeHandle("spacing", "框间距")}
                    </TableHead>
                    <TableHead>
                      <ParamColHeader icon={IconStationRuler} label="累计站位" unit="m" />
                      {frameCols.renderResizeHandle("x_m", "累计站位")}
                    </TableHead>
                    <TableHead>
                      <ParamColHeader icon={IconBeamHeight} label="框高" unit="mm" />
                      {frameCols.renderResizeHandle("height", "框高")}
                    </TableHead>
                    <TableHead>
                      <ParamColHeader icon={IconPlateThickness} label="框厚" unit="mm" />
                      {frameCols.renderResizeHandle("thickness", "框厚")}
                    </TableHead>
                    <TableHead>
                      <ParamColHeader icon={IconPerimeterArc} label="周长" unit="m" />
                      {frameCols.renderResizeHandle("perimeter", "周长")}
                    </TableHead>
                    {showMoreCols && (
                      <TableHead>
                        <ParamColHeader icon={IconPlateThickness} label="根宽" unit="mm" />
                        {frameCols.renderResizeHandle("root_width", "根宽")}
                      </TableHead>
                    )}
                    <TableHead>
                      <ParamColHeader icon={IconTagNote} label="材料" />
                      {frameCols.renderResizeHandle("material", "材料")}
                    </TableHead>
                    {showMoreCols && (
                      <TableHead>
                        <ParamColHeader icon={IconPerimeterArc} label="周长系数" />
                        {frameCols.renderResizeHandle("perimeter_factor", "周长系数")}
                      </TableHead>
                    )}
                    {showMoreCols && (
                      <TableHead>
                        <ParamColHeader icon={IconTagNote} label="隔框类型" />
                        {frameCols.renderResizeHandle("station_role", "隔框类型")}
                      </TableHead>
                    )}
                    <TableHead className="ad-sticky-right">操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {!frames.length && (
                    <TableRow>
                      <TableCell colSpan={frameColCount} className="ad-table-empty">暂无隔框，请点击「末尾增框」或批量粘贴</TableCell>
                    </TableRow>
                  )}

                  {virtual.virtualized && virtual.topSpacerPx > 0 && (
                    <TableRow className="ad-virtual-spacer" aria-hidden="true">
                      <TableCell colSpan={frameColCount} style={{height: `${virtual.topSpacerPx}px`}} />
                    </TableRow>
                  )}

                  {visibleFrames.map((row, offset) => {
                    const idx = virtual.startIndex + offset;
                    const rowErrors = errorsByRowIndex.get(idx) ?? emptyRowErrors;
                    return (
                      <FrameStationRow
                        key={row.id ?? idx}
                        row={row}
                        index={idx}
                        total={frames.length}
                        xM={resolved.frames?.[idx]?.x_m}
                        rows={frames}
                        materialOptions={materialOptions}
                        showMoreCols={showMoreCols}
                        busy={ctx.busy}
                        selected={ctx.activePartId === row.id}
                        blocked={blockedFrameIds.has(row.id)}
                        rowErrors={rowErrors}
                        onPatch={handlePatchFrame}
                        onInsert={handleConfirmInsert}
                        onDelete={handleDeleteFrame}
                        onSelect={handleSelectFrame}
                      />
                    );
                  })}

                  {virtual.virtualized && virtual.bottomSpacerPx > 0 && (
                    <TableRow className="ad-virtual-spacer" aria-hidden="true">
                      <TableCell colSpan={frameColCount} style={{height: `${virtual.bottomSpacerPx}px`}} />
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </div>
          </>
        )}
      </DockSection>

      {/* 2. Collapsible Fuselage Stringer Stations */}
      <DockCollapsible
        title={`机身长桁站位（${stringerStations.length} 桁位）`}
        badge="高级"
        forceOpen={stringerStationFocus}
        path="model.stringer_stations"
      >
        <div className="ad-frames-toolbar ad-sub-toolbar">
          <div className="ad-toolbar-group">
            <DockNumberInput
              aria-label="桁等距间距"
              className="ad-toolbar-num"
              value={strSpacing}
              placeholder="桁距 m"
              disabled={ctx.busy}
              onChange={setStrSpacing}
            />
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={ctx.busy || !(strSpacing > 0) || stringerStations.length < 2}
              onClick={() =>
                ctx.set("model.stringer_stations", stations(stringerStations, stringerStations.length, strSpacing, "stringer_stations"))
              }
            >
              等距填充
            </Button>
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={ctx.busy || !stringerStations.length}
              onClick={() =>
                ctx.set("model.stringer_stations", stations(stringerStations, stringerStations.length, strSpacing, "stringer_stations", true))
              }
            >
              对称生成
            </Button>
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={ctx.busy || !stringerStations.length}
              onClick={() =>
                ctx.set("model.stringer_stations", stringerStations.map((r, i) => ({...r, label: String(i + 1)})))
              }
            >
              连续编号
            </Button>
          </div>
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={ctx.busy}
            onClick={() =>
              ctx.set("model.stringer_stations", [...stringerStations, makeRow("stringer_stations", stringerStations.length)])
            }
          >
            <Plus size={12} aria-hidden="true" />
            新增桁位
          </Button>
        </div>

        <div className="ad-table-wrap">
          <Table aria-label="机身长桁站位表" className="ad-table">
            <TableHeader>
              <TableRow>
                <TableHead className="ad-sticky-left">桁号</TableHead>
                <TableHead><DockCaption label="桁间距" unit="m" /></TableHead>
                <TableHead>侧别</TableHead>
                <TableHead>起框</TableHead>
                <TableHead>止框</TableHead>
                <TableHead className="ad-sticky-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {!stringerStations.length && (
                <TableRow>
                  <TableCell colSpan={6} className="ad-table-empty">暂无长桁站位</TableCell>
                </TableRow>
              )}
              {stringerStations.map((st, i) => {
                const base = `model.stringer_stations.${i}`;
                const blocked = rowReferenced(project, st);
                return (
                  <TableRow key={st.id ?? i} data-path={base}>
                    <TableCell className="ad-sticky-left"><DockField ctx={ctx} cell path={`${base}.label`} label="桁号" text /></TableCell>
                    <TableCell><DockField ctx={ctx} cell optional min={0} path={`${base}.spacing_to_next_m`} label="桁间距" /></TableCell>
                    <TableCell><DockField ctx={ctx} cell path={`${base}.side`} label="侧别" options={sides} /></TableCell>
                    <TableCell><DockField ctx={ctx} cell path={`${base}.start_frame_id`} label="桁起框" options={frameOptions} /></TableCell>
                    <TableCell><DockField ctx={ctx} cell path={`${base}.end_frame_id`} label="桁止框" options={frameOptions} /></TableCell>
                    <TableCell className="ad-sticky-right">
                      <AppTooltip label={blocked ? "已被地板桁位引用，无法删除" : "删除桁位"} side="top">
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          className="ad-delete-btn"
                          disabled={ctx.busy || blocked}
                          aria-label={`删除桁位 ${cleanText(st.label) || i + 1}`}
                          onClick={() => ctx.set("model.stringer_stations", stringerStations.filter((_, idx) => idx !== i))}
                        >
                          <Trash2 size={12} aria-hidden="true" />
                        </Button>
                      </AppTooltip>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      </DockCollapsible>

      {/* 3. Integrated Typical Stringers Table */}
      <DockSection
        title="长桁参数"
        badge={deviatedCount > 0 ? `${deviatedCount} 项已手动修改` : "已同步"}
        actions={
          <div className="ad-section-actions">
            <Button
              type="button"
              variant={deviatedCount > 0 ? "default" : "outline"}
              size="xs"
              disabled={ctx.busy || !model.segments.length}
              data-testid="recompute-stringers-btn"
              onClick={handleRecomputeStringers}
            >
              <RefreshCw size={12} aria-hidden="true" />
              按框距重算
            </Button>
            <DockPasteDialog
              title="批量粘贴长桁参数"
              hint="列顺序：名称、根数、桁高(mm)、桁厚(mm)、根宽(mm)、导热系数、有效总长(m)、交叉数。"
              disabled={ctx.busy || !visibleSegments.length}
              onImport={handlePasteStringers}
            />
          </div>
        }
      >
        <div className="ad-stringer-filter-bar">
          <WorkflowSelect
            compact
            data-testid="stringer-segment-filter"
            aria-label={`按${terms.segment}筛选长桁`}
            value={stringerSegFilter}
            onChange={(nextVal) => {
              setStringerSegFilter(nextVal);
              if (nextVal !== "all") {
                const idx = model.segments.findIndex((s) => s.id === nextVal);
                if (idx >= 0) ctx.selectSegment(nextVal, `model.segments.${idx}.stringers`);
              }
              setRecomputeNotice("");
            }}
            options={stringerFilterOptions}
          />
          {recomputeNotice && <span className="ad-recompute-notice" role="status">{recomputeNotice}</span>}
        </div>

        <div className="ad-table-wrap">
          <Table aria-label={`各${terms.segment}长桁参数表`} className="ad-table">
            <TableHeader>
              <TableRow>
                {stringerSegFilter === "all" && <TableHead className="ad-sticky-left">所属{terms.segment}</TableHead>}
                <TableHead className={stringerSegFilter === "all" ? undefined : "ad-sticky-left"}>名称</TableHead>
                <TableHead>根数</TableHead>
                <TableHead><DockCaption label="桁高" unit="mm" /></TableHead>
                <TableHead><DockCaption label="桁厚" unit="mm" /></TableHead>
                {showMoreCols && <TableHead><DockCaption label="根宽" unit="mm" /></TableHead>}
                <TableHead><DockCaption label="导热系数" unit="W/(m K)" /></TableHead>
                {showMoreCols && <TableHead><DockCaption label="有效总长" unit="m" /></TableHead>}
                {showMoreCols && <TableHead>交叉数</TableHead>}
                <TableHead className="ad-sticky-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {visibleSegments.every(({seg}) => !(seg.stringers?.length)) && (
                <TableRow>
                  <TableCell colSpan={stringerColCount} className="ad-table-empty">
                    暂无长桁记录，请点击下方新增
                  </TableCell>
                </TableRow>
              )}
              {visibleSegments.map(({seg, idx: segIdx}) => {
                const info = autoMap.get(seg.id) ?? {spanLength: null, ownedCount: 0};
                return (seg.stringers ?? []).map((str, j) => {
                  const base = `model.segments.${segIdx}.stringers.${j}`;
                  const autoLen = info.spanLength != null && Number.isInteger(str.count)
                    ? Math.round(info.spanLength * str.count * 1e6) / 1e6
                    : null;
                  const autoCross = Number.isInteger(str.count) ? str.count * info.ownedCount : null;
                  const lenDeviated = autoLen != null && str.total_length_m != null && Math.abs(str.total_length_m - autoLen) > 1e-6;
                  const crossDeviated = autoCross != null && str.crossings != null && str.crossings !== autoCross;

                  return (
                    <TableRow
                      key={str.id ?? `${seg.id}-${j}`}
                      data-path={base}
                      onClick={() => ctx.pickPart("stringers", str.id, base)}
                    >
                      {stringerSegFilter === "all" && (
                        <TableCell className="ad-sticky-left ad-cell-label">
                          {cleanText(seg.name) || `${terms.segment} ${segIdx + 1}`}
                        </TableCell>
                      )}
                      <TableCell className={stringerSegFilter === "all" ? undefined : "ad-sticky-left"}>
                        <DockField ctx={ctx} cell path={`${base}.name`} label="长桁名称" text />
                      </TableCell>
                      <TableCell><DockField ctx={ctx} cell min={1} path={`${base}.count`} label="长桁根数" /></TableCell>
                      <TableCell><DockField ctx={ctx} cell min={0} path={`${base}.height_m`} label="桁高" scale={1000} /></TableCell>
                      <TableCell><DockField ctx={ctx} cell min={0} path={`${base}.thickness_m`} label="桁厚" scale={1000} /></TableCell>
                      {showMoreCols && (
                        <TableCell><DockField ctx={ctx} cell min={0} path={`${base}.root_width_m`} label="桁根宽" scale={1000} /></TableCell>
                      )}
                      <TableCell><DockField ctx={ctx} cell min={0} path={`${base}.conductivity_w_m_k`} label="长桁导热系数" /></TableCell>
                      {showMoreCols && (
                        <TableCell>
                          <div className="ad-deviation-cell">
                            <DockField
                              ctx={ctx}
                              cell
                              optional
                              min={0}
                              path={`${base}.total_length_m`}
                              label="有效总长"
                              placeholder={autoLen != null ? `自动 ${formatNum(autoLen, 2)}` : "自动"}
                            />
                            {lenDeviated && !ctx.errors.has(`${base}.total_length_m`) && (
                              <AppTooltip label={`已手动修改（自动值 ${formatNum(autoLen, 3)} m）`} side="top">
                                <span className="ad-deviation-dot" data-testid={`stringer-len-dev-${segIdx}-${j}`} aria-label="已手动修改" />
                              </AppTooltip>
                            )}
                          </div>
                        </TableCell>
                      )}
                      {showMoreCols && (
                        <TableCell>
                          <div className="ad-deviation-cell">
                            <DockField
                              ctx={ctx}
                              cell
                              optional
                              min={0}
                              path={`${base}.crossings`}
                              label="交叉数"
                              placeholder={autoCross != null ? `自动 ${autoCross}` : "自动"}
                            />
                            {crossDeviated && !ctx.errors.has(`${base}.crossings`) && (
                              <AppTooltip label={`已手动修改（自动值 ${autoCross}）`} side="top">
                                <span className="ad-deviation-dot" data-testid={`stringer-cross-dev-${segIdx}-${j}`} aria-label="已手动修改" />
                              </AppTooltip>
                            )}
                          </div>
                        </TableCell>
                      )}
                      <TableCell className="ad-sticky-right">
                        <AppTooltip label="删除长桁" side="top">
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            className="ad-delete-btn"
                            disabled={ctx.busy}
                            aria-label={`删除长桁 ${cleanText(str.name) || j + 1}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              ctx.set(
                                `model.segments.${segIdx}.stringers`,
                                (seg.stringers ?? []).filter((_, k) => k !== j),
                              );
                            }}
                          >
                            <Trash2 size={12} aria-hidden="true" />
                          </Button>
                        </AppTooltip>
                      </TableCell>
                    </TableRow>
                  );
                });
              })}
            </TableBody>
          </Table>
        </div>

        {visibleSegments.length > 0 && (
          <div className="ad-add-row-bar">
            {visibleSegments.map(({seg, idx: segIdx}) => (
              <Button
                key={seg.id}
                type="button"
                variant="outline"
                size="xs"
                disabled={ctx.busy}
                onClick={() =>
                  ctx.set(`model.segments.${segIdx}.stringers`, [
                    ...(seg.stringers ?? []),
                    makeRow("stringers", (seg.stringers ?? []).length),
                  ])
                }
              >
                <Plus size={12} aria-hidden="true" />
                新增 {cleanText(seg.name) || `${terms.segment} ${segIdx + 1}`} 长桁
              </Button>
            ))}
          </div>
        )}
      </DockSection>
    </div>
  );
}
