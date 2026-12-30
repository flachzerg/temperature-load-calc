/**
 * Prototype-faithful, zero-header 2D Aerospace CAD Blueprint Viewport powered by clean-room `cadEngine.js`.
 * - Zero top toolbar bar: floating `[侧视 | 剖面]` pill at top-left, floating layer/reset/expand controls at top-right.
 * - Strictly separates Side Elevation (`side`) and Cross-Section (`section`); zero 3D aircraft or Blender modes.
 * - Full bidirectional selection & hover sync with parameter tables below.
 */

import React, {memo, useCallback, useEffect, useId, useMemo, useRef, useState} from "react";
import {ChevronDown, ChevronUp, Flame, Layers, Maximize2} from "lucide-react";
import {
  AppTooltip,
  Button,
  Checkbox,
  Label,
  Popover,
  PopoverContent,
  PopoverTrigger,
  SegmentedControl,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/design-system/index.js";
import {buildCadBlueprint} from "../blueprint/cadEngine.js";
import "./blueprint-viewport.css";

const VIEW_MODE_OPTIONS = Object.freeze([
  {value: "side", label: "侧视"},
  {value: "section", label: "剖面"},
]);

const LAYER_DEFS = Object.freeze([
  {key: "oml", label: "气动外形"},
  {key: "radome", label: "雷达罩"},
  {key: "bulkheads", label: "气密隔框"},
  {key: "segments", label: "分舱区间"},
  {key: "frames", label: "隔框站位"},
  {key: "windows", label: "风挡与舷窗"},
  {key: "floor", label: "气密地板"},
  {key: "wing_box", label: "中央翼盒"},
  {key: "cargo_bay", label: "下方货舱"},
  {key: "ruler", label: "站位标尺"},
]);

const DEFAULT_LAYERS = Object.freeze(
  Object.fromEntries(LAYER_DEFS.map(item => [item.key, true])),
);

/** Normalize activePart / hoverPart shapes from workflow, design dock, or blueprint.
 * @param {string|object|null|undefined} part
 * @returns {{group: string|null, id: string|null}} */
function normalizePartRef(part) {
  if (!part) return {group: null, id: null};
  if (typeof part === "string") return {group: null, id: part};
  const group = part.group ?? part.kind ?? null;
  const id = part.id ?? part.frame_id ?? part.segment_id ?? part.part ?? null;
  return {group: group ? String(group) : null, id: id != null ? String(id) : null};
}

/** Map cadEngine pick.kind to canonical workflow part group. @param {string} kind @returns {string} */
function pickGroup(kind) {
  if (kind === "frame") return "frames";
  if (kind === "segment") return "segments";
  if (kind === "window") return "windows";
  if (kind === "bulkhead") return "bulkheads";
  if (kind === "floor") return "floor";
  return "frames";
}

/** Format compact signed thermal load for fuselage overlay pills. @param {number} watts @returns {string} */
function formatOverlayLoad(watts) {
  if (!Number.isFinite(watts)) return "";
  const sign = watts >= 0 ? "+" : "-";
  const abs = Math.abs(watts);
  if (abs >= 1000) return `${sign}${(abs / 1000).toFixed(2)} kW`;
  return `${sign}${Math.round(abs)} W`;
}

/** Map Sankey heat-path identifier to a blueprint physical layer key. @param {string} raw @returns {string|null} */
function mapHeatPathToLayer(raw) {
  const key = String(raw || "").toLowerCase();
  if (!key) return null;
  if (key.includes("wall") || key.includes("skin")) return "wall";
  if (key.includes("rib") || key.includes("frame") || key.includes("stringer") || key.includes("fin")) return "frames";
  if (key.includes("floor")) return "floor";
  if (key.includes("bulkhead") || key.includes("endwall") || key.includes("partition")) return "bulkheads";
  if (key.includes("glazing") || key.includes("window") || key.includes("solar")) return "windows";
  if (key.includes("internal") || key.includes("equip") || key.includes("person") || key.includes("occupant")) return "internal";
  return null;
}

/** Extract a finite thermal load (W) matching any candidate zone identifier from `sankey.targets`.
 * Supports object maps, `[key, val]` tuples, and target descriptor arrays matching `HeatBreakdown.jsx`.
 * @param {unknown} targets
 * @param {Set<string>} candidates
 * @returns {number|null}
 */
function extractTargetWatts(targets, candidates) {
  if (!targets || !candidates.size) return null;
  if (Array.isArray(targets)) {
    for (const item of targets) {
      if (Array.isArray(item)) {
        const key = String(item[0] ?? "").trim().toLowerCase();
        const val = Number(item[1]);
        if (key && candidates.has(key) && Number.isFinite(val)) return val;
      } else if (item && typeof item === "object") {
        const keys = [item.id, item.key, item.zone_id, item.label, item.title, item.name]
          .filter(v => v != null && String(v).trim() !== "")
          .map(v => String(v).trim().toLowerCase());
        if (keys.some(k => candidates.has(k))) {
          const direct = item.total_w ?? item.value_w ?? item.value ?? (item.key ? item[item.key] : undefined);
          if (Number.isFinite(direct)) return Number(direct);
          for (const cand of candidates) {
            if (Number.isFinite(item[cand])) return Number(item[cand]);
          }
        }
      }
    }
    return null;
  }
  if (typeof targets === "object") {
    for (const [k, raw] of Object.entries(targets)) {
      if (!candidates.has(String(k).trim().toLowerCase())) continue;
      const val = typeof raw === "number" ? raw : (raw?.total_w ?? raw?.value_w ?? raw?.value);
      if (Number.isFinite(val)) return Number(val);
    }
  }
  return null;
}

/** Resolve signed per-segment thermal loads and normalized heatmap intensities across all side segments.
 * @param {object} side
 * @param {Map<string, {index: number, seg: object, zone: object|undefined}>} segMetaById
 * @param {object|null} current
 * @returns {Map<string, {watts: number, intensity: number, tone: "hot"|"cold"|"neutral"}>}
 */
function buildSegmentThermalMap(side, segMetaById, current) {
  const result = new Map();
  if (!current || !side?.segments?.length) return result;

  const rawMap = new Map();
  if (Array.isArray(current.segment_loads)) {
    for (const row of current.segment_loads) {
      const id = String(row?.segment_id ?? row?.id ?? "");
      const w = row?.total_w ?? row?.net_w ?? row?.heat_w ?? row?.value_w ?? row?.value;
      if (id && Number.isFinite(w)) rawMap.set(id, Number(w));
    }
  } else if (current.segment_loads && typeof current.segment_loads === "object") {
    for (const [id, val] of Object.entries(current.segment_loads)) {
      const w = typeof val === "number" ? val : (val?.total_w ?? val?.net_w ?? val?.heat_w ?? val?.value_w ?? val?.value);
      if (Number.isFinite(w)) rawMap.set(String(id), Number(w));
    }
  }
  if (rawMap.size === 0 && current.final_totals?.by_segment && typeof current.final_totals.by_segment === "object") {
    for (const [id, val] of Object.entries(current.final_totals.by_segment)) {
      const w = typeof val === "number" ? val : (val?.total_w ?? val?.net_w ?? val?.heat_w);
      if (Number.isFinite(w)) rawMap.set(String(id), Number(w));
    }
  }

  // Group remaining segments by zone and distribute zone-level loads weighted by segment length
  const zoneBuckets = new Map();
  for (let idx = 0; idx < side.segments.length; idx++) {
    const seg = side.segments[idx];
    const segId = String(seg.id);
    if (rawMap.has(segId)) continue;
    const meta = segMetaById.get(segId);
    const zoneId = String(meta?.seg?.zone_id ?? seg.zone_id ?? "");
    const zoneGroup = String(meta?.zone?.group ?? "");
    const zoneName = String(meta?.zone?.name ?? "").trim();
    const bucketKey = zoneId || zoneGroup || `seg:${segId}`;
    const bucket = zoneBuckets.get(bucketKey) ?? {
      zoneId,
      zoneGroup,
      zoneName,
      segs: [],
      indices: [],
    };
    bucket.segs.push(seg);
    bucket.indices.push(idx);
    zoneBuckets.set(bucketKey, bucket);
  }

  const sankeyZones = Array.isArray(current?.sankey?.zones) ? current.sankey.zones : [];
  const targets = current?.sankey?.targets;

  for (const bucket of zoneBuckets.values()) {
    const candidates = new Set();
    const addCandidate = raw => {
      const s = String(raw ?? "").trim().toLowerCase();
      if (!s) return;
      candidates.add(s);
      const stripped = s.replace(/^zone:/, "").replace(/^.*:/, "");
      if (stripped) {
        candidates.add(stripped);
        candidates.add(`${stripped}_w`);
      }
      if (!s.endsWith("_w")) candidates.add(`${s}_w`);
    };
    addCandidate(bucket.zoneId);
    addCandidate(bucket.zoneGroup);
    addCandidate(bucket.zoneName);
    for (const z of sankeyZones) {
      if (Array.isArray(z)) {
        const k = String(z[0] ?? "").trim().toLowerCase();
        const l = String(z[1] ?? "").trim().toLowerCase();
        if (candidates.has(k) || (l && candidates.has(l))) {
          addCandidate(z[0]);
          addCandidate(z[1]);
        }
      } else if (z && typeof z === "object") {
        const keys = [z.id, z.key, z.label, z.title, z.name].map(v => String(v ?? "").trim().toLowerCase()).filter(Boolean);
        if (keys.some(k => candidates.has(k))) {
          for (const k of keys) addCandidate(k);
        }
      }
    }

    let zoneWatts = extractTargetWatts(targets, candidates);
    if (!Number.isFinite(zoneWatts) && sankeyZones.length) {
      zoneWatts = extractTargetWatts(sankeyZones, candidates);
    }
    if (!Number.isFinite(zoneWatts)) {
      for (const cand of candidates) {
        if (Number.isFinite(current[cand])) {
          zoneWatts = Number(current[cand]);
          break;
        }
      }
    }
    if (!Number.isFinite(zoneWatts)) {
      const lower = [bucket.zoneId, bucket.zoneGroup, bucket.zoneName, ...bucket.segs.map(s => `${s.id} ${s.name ?? ""}`)]
        .join(" ")
        .toLowerCase();
      if ((lower.includes("cockpit") || lower.includes("驾驶")) && Number.isFinite(current.cockpit_w)) {
        zoneWatts = Number(current.cockpit_w);
      } else if ((lower.includes("cabin") || lower.includes("客舱")) && Number.isFinite(current.cabin_w)) {
        zoneWatts = Number(current.cabin_w);
      } else if (bucket.indices.includes(0) && side.segments.length > 1 && Number.isFinite(current.cockpit_w) && !bucket.zoneId) {
        zoneWatts = Number(current.cockpit_w);
      } else if (!bucket.indices.includes(0) && Number.isFinite(current.cabin_w) && !bucket.zoneId) {
        zoneWatts = Number(current.cabin_w);
      }
    }

    if (Number.isFinite(zoneWatts)) {
      const lengths = bucket.segs.map(s => Math.max(1, Number(s.svgX1 - s.svgX0) || 1));
      const totalLen = lengths.reduce((sum, v) => sum + v, 0) || 1;
      bucket.segs.forEach((seg, i) => {
        rawMap.set(String(seg.id), zoneWatts * (lengths[i] / totalLen));
      });
    }
  }

  if (!rawMap.size) return result;
  const maxAbs = Math.max(1, ...Array.from(rawMap.values(), v => Math.abs(v)));
  for (const [segId, watts] of rawMap.entries()) {
    const intensity = Math.min(1, Math.abs(watts) / maxAbs);
    const tone = watts > 1e-6 ? "hot" : watts < -1e-6 ? "cold" : "neutral";
    result.set(segId, {watts, intensity, tone});
  }
  return result;
}

/** Resolve a synchronized frame-range highlight band in side-elevation SVG coordinates.
 * @param {object} side
 * @param {object|null|undefined} activePart
 * @returns {{x0: number, x1: number, yTop: number, yBot: number, frameIdSet: Set<string>, label: string}|null}
 */
function resolveActiveFrameRange(side, activePart) {
  if (!activePart || activePart.group !== "frame_range" || !side?.frames?.length) return null;
  const frames = side.frames;
  const matchFrame = token => {
    if (token == null) return null;
    const s = String(token);
    return frames.find(f => String(f.id) === s || String(f.label) === s) ?? null;
  };

  const rawIds = Array.isArray(activePart.frameIds) ? activePart.frameIds.map(String) : [];
  const rawIdSet = new Set(rawIds);
  let rangeStartFrame = matchFrame(activePart.rangeStartId);
  let rangeEndFrame = matchFrame(activePart.rangeEndId);

  let matchedFrames = rawIdSet.size > 0
    ? frames.filter(f => rawIdSet.has(String(f.id)) || rawIdSet.has(String(f.label)))
    : [];

  if (!rangeStartFrame && matchedFrames.length > 0) {
    rangeStartFrame = matchedFrames.reduce((best, f) => (f.svgX < best.svgX ? f : best), matchedFrames[0]);
  }
  if (!rangeEndFrame && matchedFrames.length > 0) {
    rangeEndFrame = matchedFrames.reduce((best, f) => (f.svgX > best.svgX ? f : best), matchedFrames[0]);
  }
  if (!rangeStartFrame && rangeEndFrame) rangeStartFrame = rangeEndFrame;
  if (!rangeEndFrame && rangeStartFrame) rangeEndFrame = rangeStartFrame;
  if (!rangeStartFrame || !rangeEndFrame) return null;

  const rawX0 = Math.min(rangeStartFrame.svgX, rangeEndFrame.svgX);
  const rawX1 = Math.max(rangeStartFrame.svgX, rangeEndFrame.svgX);
  if (!matchedFrames.length) {
    matchedFrames = frames.filter(f => f.svgX >= rawX0 - 1e-6 && f.svgX <= rawX1 + 1e-6);
  }

  const frameIdSet = new Set(matchedFrames.map(f => String(f.id)));
  frameIdSet.add(String(rangeStartFrame.id));
  frameIdSet.add(String(rangeEndFrame.id));

  let x0 = rawX0;
  let x1 = rawX1;
  if (x1 - x0 < 6) {
    const mid = (rawX0 + rawX1) / 2;
    x0 = mid - 3;
    x1 = mid + 3;
  }

  const yTop = Number.isFinite(side.yTop)
    ? side.yTop
    : Math.min(rangeStartFrame.yTop, rangeEndFrame.yTop, ...matchedFrames.map(f => f.yTop));
  const yBot = Number.isFinite(side.yBot)
    ? side.yBot
    : Math.max(rangeStartFrame.yBot, rangeEndFrame.yBot, ...matchedFrames.map(f => f.yBot));

  const startFrame = rangeStartFrame.svgX <= rangeEndFrame.svgX ? rangeStartFrame : rangeEndFrame;
  const endFrame = rangeStartFrame.svgX <= rangeEndFrame.svgX ? rangeEndFrame : rangeStartFrame;
  const label = startFrame.id === endFrame.id
    ? `第${startFrame.label}框`
    : `第${startFrame.label}-${endFrame.label}框`;

  return {x0, x1, yTop, yBot, frameIdSet, label};
}

/** Pure Side-Elevation CAD SVG driven exclusively by clean-room `cadEngine` paths. */
const SideElevationCanvas = memo(function SideElevationCanvas({
  cad,
  current,
  segMetaById,
  segmentThermalMap,
  layers,
  heatOverlay,
  heatHover,
  activePart,
  activeRef,
  hoverRef,
  zoom,
  pan,
  onPick,
  onHover,
}) {
  const uid = useId().replace(/:/g, "");
  const gridId = `bpv-grid-${uid}`;
  const radomeHatchId = `bpv-radome-${uid}`;
  const wingboxHatchId = `bpv-wingbox-${uid}`;
  const hullClipId = `bpv-hull-${uid}`;

  const side = cad.side;
  const [vbX, vbY, vbW, vbH] = useMemo(() => {
    const baseW = 960;
    const baseH = 320;
    const w = baseW / zoom;
    const h = baseH / zoom;
    const x = (baseW - w) / 2 - pan.x;
    const y = (baseH - h) / 2 - pan.y;
    return [x, y, w, h];
  }, [zoom, pan.x, pan.y]);

  const activeFrame = useMemo(() => {
    if (!activeRef.id) return null;
    if (activeRef.group && activeRef.group !== "frames" && activeRef.group !== "bulkheads") return null;
    return side.frames.find(f => String(f.id) === activeRef.id || String(f.label) === activeRef.id) ?? null;
  }, [side.frames, activeRef.group, activeRef.id]);

  const activeSegment = useMemo(() => {
    if (!activeRef.id) return null;
    if (activeRef.group && activeRef.group !== "segments" && activeRef.group !== "floor") return null;
    return side.segments.find(s => String(s.id) === activeRef.id) ?? null;
  }, [side.segments, activeRef.group, activeRef.id]);

  const activeFrameRange = useMemo(
    () => resolveActiveFrameRange(side, activePart),
    [side, activePart],
  );

  const omlItems = useMemo(() => side.oml.filter(item => {
    if (item.role === "radome" && !layers.radome) return false;
    if (item.role === "wing_box" && !layers.wing_box) return false;
    if (item.role === "cargo_bay" && !layers.cargo_bay) return false;
    return layers.oml || item.role === "wing_box" || item.role === "cargo_bay";
  }), [side.oml, layers.oml, layers.radome, layers.wing_box, layers.cargo_bay]);

  const visibleCallouts = useMemo(() => side.callouts.filter(c => {
    if (c.role === "radome") return layers.radome && layers.oml;
    if (c.role === "wing_box") return layers.wing_box;
    if (c.role === "cargo_bay") return layers.cargo_bay;
    return layers.oml;
  }), [side.callouts, layers.radome, layers.oml, layers.wing_box, layers.cargo_bay]);

  // Compute Sankey -> Blueprint highlighted layer key, sign & highlighted segment IDs
  const heatLink = useMemo(() => {
    if (!heatHover) return null;
    const sign = Number.isFinite(heatHover.power)
      ? (heatHover.power > 0 ? "hot" : heatHover.power < 0 ? "cold" : "neutral")
      : "neutral";
    const isZone = heatHover.group === "zones" || Boolean(heatHover.zoneId);
    if (isZone) {
      const targetZoneId = String(heatHover.zoneId ?? heatHover.id ?? "").toLowerCase();
      const targetLabel = String(heatHover.label ?? "").trim();
      const matchedSegIds = new Set();
      for (const seg of side.segments) {
        const meta = segMetaById.get(String(seg.id));
        const zid = String(meta?.seg?.zone_id ?? "").toLowerCase();
        const zgrp = String(meta?.zone?.group ?? "").toLowerCase();
        const zname = String(meta?.zone?.name ?? "").trim();
        const sname = String(seg.name ?? "").trim();
        if (
          (targetZoneId && (zid === targetZoneId || zgrp === targetZoneId || zgrp.endsWith(`:${targetZoneId}`))) ||
          (targetLabel && (zname === targetLabel || sname.includes(targetLabel) || targetLabel.includes(zname && zname.length >= 2 ? zname : "__none__")))
        ) {
          matchedSegIds.add(String(seg.id));
        }
      }
      if (!matchedSegIds.size && side.segments.length > 0) {
        if (targetZoneId.includes("cockpit") || targetLabel.includes("驾驶")) {
          matchedSegIds.add(String(side.segments[0].id));
        } else if (targetZoneId.includes("cabin") || targetLabel.includes("客舱")) {
          for (const seg of side.segments.slice(1)) matchedSegIds.add(String(seg.id));
        }
      }
      const matched = side.segments.filter(s => matchedSegIds.has(String(s.id)));
      const x0 = matched.length ? Math.min(...matched.map(s => s.svgX0)) : side.barrelStartX;
      const x1 = matched.length ? Math.max(...matched.map(s => s.svgX1)) : side.barrelEndX;
      const yTop = matched.length ? Math.min(...matched.map(s => s.yTop)) : 96;
      const cx = (x0 + x1) / 2;
      const wattsText = formatOverlayLoad(heatHover.power);
      return {
        kind: "zone",
        sign,
        layer: null,
        segmentIds: matchedSegIds,
        x0,
        x1,
        cx,
        yTop,
        text: `${targetLabel || targetZoneId}${wattsText ? ` ${wattsText}` : ""}`,
      };
    }
    const layerKey = mapHeatPathToLayer(heatHover.heatPath || heatHover.id || heatHover.part || heatHover.label);
    if (!layerKey) return null;
    const cx = (side.barrelStartX + side.barrelEndX) / 2;
    const yTop = side.segments.length ? Math.min(...side.segments.map(s => s.yTop)) : 96;
    const wattsText = formatOverlayLoad(heatHover.power);
    return {
      kind: "path",
      sign,
      layer: layerKey,
      segmentIds: layerKey === "wall" || layerKey === "internal"
        ? new Set(side.segments.map(s => String(s.id)))
        : new Set(),
      x0: side.barrelStartX,
      x1: side.barrelEndX,
      cx,
      yTop,
      text: `${heatHover.label || layerKey}${wattsText ? ` ${wattsText}` : ""}`,
    };
  }, [heatHover, side.segments, side.barrelStartX, side.barrelEndX, segMetaById]);

  // Build crisp per-zone / per-segment thermal load tags above the fuselage when heatOverlay is active
  const heatOverlayTags = useMemo(() => {
    if (!heatOverlay || !current || !side.segments.length) return [];
    const segLoadMap = new Map();
    if (Array.isArray(current.segment_loads)) {
      for (const row of current.segment_loads) {
        const id = String(row.segment_id ?? row.id ?? "");
        const w = row.total_w ?? row.net_w ?? row.heat_w ?? row.value_w ?? row.value;
        if (id && Number.isFinite(w)) segLoadMap.set(id, Number(w));
      }
    } else if (current.segment_loads && typeof current.segment_loads === "object") {
      for (const [id, val] of Object.entries(current.segment_loads)) {
        const w = typeof val === "number" ? val : (val?.total_w ?? val?.net_w ?? val?.heat_w ?? val?.value_w ?? val?.value);
        if (Number.isFinite(w)) segLoadMap.set(String(id), Number(w));
      }
    }

    // Prefer per-segment tags when <= 4 segments & data available; otherwise group cleanly by zone
    if (segLoadMap.size > 0 && side.segments.length <= 4) {
      return side.segments
        .map(seg => {
          const w = segLoadMap.get(String(seg.id));
          if (!Number.isFinite(w)) return null;
          const cx = (seg.svgX0 + seg.svgX1) / 2;
          return {
            key: `seg-${seg.id}`,
            segmentId: seg.id,
            path: seg.path,
            label: seg.label?.text || seg.name || seg.id,
            watts: w,
            cx,
            yTop: seg.yTop,
          };
        })
        .filter(Boolean);
    }

    // Group by zone using current.sankey.targets or zone_loads or cockpit_w/cabin_w
    const targets = current?.sankey?.targets ?? current?.sankey?.zones ?? [];
    const zoneBuckets = new Map();
    for (const seg of side.segments) {
      const meta = segMetaById.get(String(seg.id));
      const zKey = String(meta?.seg?.zone_id || seg.id);
      const bucket = zoneBuckets.get(zKey) ?? {
        key: zKey,
        zoneGroup: String(meta?.zone?.group ?? ""),
        segmentId: seg.id,
        path: seg.path,
        label: meta?.zone?.name || seg.label?.text || seg.name || zKey,
        x0: seg.svgX0,
        x1: seg.svgX1,
        yTop: seg.yTop,
        watts: 0,
        hasSegWatts: false,
      };
      bucket.x0 = Math.min(bucket.x0, seg.svgX0);
      bucket.x1 = Math.max(bucket.x1, seg.svgX1);
      bucket.yTop = Math.min(bucket.yTop, seg.yTop);
      const sw = segLoadMap.get(String(seg.id));
      if (Number.isFinite(sw)) {
        bucket.watts += sw;
        bucket.hasSegWatts = true;
      }
      zoneBuckets.set(zKey, bucket);
    }
    const result = [];
    for (const bucket of zoneBuckets.values()) {
      let w = bucket.hasSegWatts ? bucket.watts : null;
      if (!Number.isFinite(w)) {
        const candidates = new Set();
        for (const raw of [bucket.key, bucket.zoneGroup, bucket.label]) {
          const s = String(raw ?? "").trim().toLowerCase();
          if (!s) continue;
          candidates.add(s);
          const stripped = s.replace(/^zone:/, "").replace(/^.*:/, "");
          if (stripped) {
            candidates.add(stripped);
            candidates.add(`${stripped}_w`);
          }
          if (!s.endsWith("_w")) candidates.add(`${s}_w`);
        }
        w = extractTargetWatts(targets, candidates);
      }
      if (!Number.isFinite(w)) {
        const lower = (bucket.key + " " + bucket.zoneGroup + " " + bucket.label).toLowerCase();
        if ((lower.includes("cockpit") || lower.includes("驾驶")) && Number.isFinite(current.cockpit_w)) {
          w = current.cockpit_w;
        } else if ((lower.includes("cabin") || lower.includes("客舱")) && Number.isFinite(current.cabin_w)) {
          w = current.cabin_w;
        }
      }
      if (Number.isFinite(w)) {
        result.push({
          key: `zone-${bucket.key}`,
          segmentId: bucket.segmentId,
          path: bucket.path,
          label: bucket.label,
          watts: w,
          cx: (bucket.x0 + bucket.x1) / 2,
          yTop: bucket.yTop,
        });
      }
    }
    return result;
  }, [heatOverlay, current, side.segments, segMetaById]);

  // Compute callout pill anchor for synced frame/segment selection
  const selectionCallout = useMemo(() => {
    if (activeFrame) {
      const bandW = Math.max(18, Math.min(34, (side.barrelEndX - side.barrelStartX) / Math.max(6, side.frames.length)));
      const labelText = `第${activeFrame.label}框`;
      const pillX = Math.max(120, Math.min(820, activeFrame.svgX + 14));
      return {
        kind: "frame",
        x0: activeFrame.svgX - bandW / 2,
        w: bandW,
        cx: activeFrame.svgX,
        yTop: activeFrame.yTop,
        yBot: activeFrame.yBot,
        pillX,
        pillY: Math.max(46, activeFrame.yTop - 38),
        text: labelText,
      };
    }
    if (activeSegment) {
      const cx = (activeSegment.svgX0 + activeSegment.svgX1) / 2;
      const pillX = Math.max(120, Math.min(820, cx));
      return {
        kind: "segment",
        x0: activeSegment.svgX0,
        w: Math.max(12, activeSegment.svgX1 - activeSegment.svgX0),
        cx,
        yTop: activeSegment.yTop,
        yBot: activeSegment.yBot,
        pillX,
        pillY: Math.max(46, activeSegment.yTop - 38),
        text: `${activeSegment.label?.text || activeSegment.name}`,
      };
    }
    return null;
  }, [activeFrame, activeSegment, side.barrelStartX, side.barrelEndX, side.frames.length]);

  const heatmapActive = Boolean(heatOverlay && segmentThermalMap?.size > 0);

  return (
    <svg
      className="bpv-svg bpv-side-svg"
      viewBox={`${vbX} ${vbY} ${vbW} ${vbH}`}
      preserveAspectRatio="xMidYMid meet"
      role="img"
      data-heat-active={heatmapActive ? "true" : undefined}
      aria-label="机身正交侧视工程蓝图"
    >
      <defs>
        <pattern id={gridId} width="24" height="24" patternUnits="userSpaceOnUse">
          <path d="M 24 0 L 0 0 0 24" className="bpv-grid-line" />
        </pattern>
        <pattern id={radomeHatchId} width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <line x1="0" y1="0" x2="0" y2="7" className="bpv-hatch-radome" />
        </pattern>
        <pattern id={wingboxHatchId} width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)">
          <line x1="0" y1="0" x2="0" y2="7" className="bpv-hatch-wingbox" />
        </pattern>
        <clipPath id={hullClipId}>
          <path d={side.hullPath} />
        </clipPath>
      </defs>

      {/* Subtle architectural drafting grid */}
      <rect x={vbX - 400} y={vbY - 200} width={vbW + 800} height={vbH + 400} fill={`url(#${gridId})`} />

      {/* Synced full-height selection tint band behind aircraft (matching prototype) */}
      {selectionCallout && (
        <g className="bpv-sync-band" pointerEvents="none">
          <rect
            x={selectionCallout.x0}
            y={vbY - 120}
            width={selectionCallout.w}
            height={vbH + 240}
            className="bpv-sync-band-fill"
          />
          {selectionCallout.kind === "frame" && (
            <line
              x1={selectionCallout.cx}
              y1={vbY - 120}
              x2={selectionCallout.cx}
              y2={vbY + vbH + 120}
              className="bpv-sync-axis"
            />
          )}
        </g>
      )}

      {/* Clickable segment regions clipped cleanly inside OML hull (including translucent thermal heatmap fills) */}
      {layers.segments && (
        <g clipPath={`url(#${hullClipId})`}>
          {side.segments.map(seg => {
            const isSel = activeSegment?.id === seg.id;
            const isHov = hoverRef.id === String(seg.id) && (!hoverRef.group || hoverRef.group === "segments");
            const isHeatLit = Boolean(heatLink?.segmentIds?.has(String(seg.id)));
            const thermal = heatOverlay ? segmentThermalMap?.get(String(seg.id)) : null;
            const heatAlpha = thermal ? Math.round(14 + thermal.intensity * 26) : undefined;
            return (
              <path
                key={seg.id}
                d={seg.d}
                className={`bpv-seg-band${isSel ? " is-active" : ""}${isHov ? " is-hover" : ""}${isHeatLit ? " is-heat-highlight" : ""}`}
                data-pick-group="segments"
                data-pick-id={seg.id}
                data-heat-tone={thermal?.tone}
                data-heat-lit={isHeatLit ? "true" : undefined}
                data-heat-sign={isHeatLit ? heatLink?.sign : undefined}
                style={heatAlpha != null ? {"--bpv-heat-alpha": `${heatAlpha}%`} : undefined}
                onClick={e => {
                  e.stopPropagation();
                  onPick("segments", seg.id, {path: seg.path, label: seg.name});
                }}
                onMouseEnter={() => onHover("segments", seg.id, {label: seg.name})}
                onMouseLeave={() => onHover(null, null)}
              />
            );
          })}
        </g>
      )}

      {/* OML fuselage hull, radome hatch, wingbox, cargo bay, wings, tail, nacelles */}
      <g
        className={`bpv-oml-layer${heatLink?.layer === "wall" ? " is-heat-highlight" : ""}`}
        data-heat-sign={heatLink?.layer === "wall" ? heatLink.sign : undefined}
      >
        {omlItems.map((item, idx) => {
          const fillUrl = item.hatch === "radome"
            ? `url(#${radomeHatchId})`
            : item.hatch === "wing_box"
              ? `url(#${wingboxHatchId})`
              : undefined;
          return (
            <path
              key={`${item.role}-${idx}`}
              d={item.d}
              className={`bpv-oml bpv-role-${item.role}`}
              fill={fillUrl}
              pointerEvents="none"
            />
          );
        })}
      </g>

      {/* Synchronized frame-range selection band clipped cleanly inside OML hull */}
      {activeFrameRange && (
        <g clipPath={`url(#${hullClipId})`} className="bpv-frame-range-layer" pointerEvents="none">
          <rect
            x={activeFrameRange.x0}
            y={activeFrameRange.yTop}
            width={Math.max(6, activeFrameRange.x1 - activeFrameRange.x0)}
            height={Math.max(10, activeFrameRange.yBot - activeFrameRange.yTop)}
            className="bpv-frame-range-band"
            data-testid="blueprint-frame-range-highlight"
            data-range-label={activeFrameRange.label}
          />
          <line
            x1={activeFrameRange.x0}
            y1={activeFrameRange.yTop}
            x2={activeFrameRange.x0}
            y2={activeFrameRange.yBot}
            className="bpv-frame-range-edge"
          />
          <line
            x1={activeFrameRange.x1}
            y1={activeFrameRange.yTop}
            x2={activeFrameRange.x1}
            y2={activeFrameRange.yBot}
            className="bpv-frame-range-edge"
          />
        </g>
      )}

      {/* Cabin floor deck line */}
      {layers.floor && (
        <g
          className={`bpv-floor-layer${heatLink?.layer === "floor" ? " is-heat-highlight" : ""}`}
          data-heat-sign={heatLink?.layer === "floor" ? heatLink.sign : undefined}
        >
          {side.floor.map((fl, idx) => (
            <path
              key={`${fl.id}-${idx}`}
              d={fl.d}
              className="bpv-floor-line"
              data-pick-group="floor"
              data-pick-id={fl.id}
              onClick={e => {
                e.stopPropagation();
                onPick("floor", fl.id, {path: fl.path, label: "气密地板"});
              }}
              onMouseEnter={() => onHover("floor", fl.id, {label: "气密地板"})}
              onMouseLeave={() => onHover(null, null)}
            />
          ))}
        </g>
      )}

      {/* Frame station hairlines + generous transparent click targets */}
      {layers.frames && (
        <g
          className={`bpv-frames-layer${heatLink?.layer === "frames" ? " is-heat-highlight" : ""}`}
          data-heat-sign={heatLink?.layer === "frames" ? heatLink.sign : undefined}
        >
          {side.frames.map(fr => {
            const isSel = activeFrame?.id === fr.id;
            const isInRange = Boolean(activeFrameRange?.frameIdSet?.has(String(fr.id)));
            const isHov = hoverRef.id === String(fr.id) && (!hoverRef.group || hoverRef.group === "frames");
            return (
              <g
                key={fr.id}
                className={`bpv-frame-group${isSel ? " is-active" : ""}${isInRange ? " is-in-range" : ""}${isHov ? " is-hover" : ""}`}
                data-pick-group="frames"
                data-pick-id={fr.id}
                onClick={e => {
                  e.stopPropagation();
                  onPick("frames", fr.id, {path: fr.path, label: `第${fr.label}框`});
                }}
                onMouseEnter={() => onHover("frames", fr.id, {label: `第${fr.label}框 (${fr.x_m.toFixed(2)} m)`})}
                onMouseLeave={() => onHover(null, null)}
              >
                <path d={fr.d} className="bpv-frame-line" />
                <rect
                  x={fr.svgX - 5}
                  y={fr.yTop - 4}
                  width={10}
                  height={Math.max(12, fr.yBot - fr.yTop + 8)}
                  className="bpv-hit-target"
                />
              </g>
            );
          })}
        </g>
      )}

      {/* Cockpit windshield & cabin oval windows */}
      {layers.windows && (
        <g
          className={`bpv-windows-layer${heatLink?.layer === "windows" ? " is-heat-highlight" : ""}`}
          data-heat-sign={heatLink?.layer === "windows" ? heatLink.sign : undefined}
        >
          {side.windows.map((win, idx) => {
            const isHov = win.window_id && hoverRef.id === String(win.window_id);
            return (
              <path
                key={win.id || `win-${idx}`}
                d={win.d}
                className={`bpv-window bpv-role-${win.role}${isHov ? " is-hover" : ""}`}
                data-pick-group={win.pick ? "windows" : undefined}
                data-pick-id={win.window_id || win.id}
                onClick={win.pick ? e => {
                  e.stopPropagation();
                  onPick("windows", win.window_id || win.id, {
                    path: win.path,
                    segmentId: win.segment_id,
                    label: win.name || "舷窗与风挡",
                  });
                } : undefined}
                onMouseEnter={win.pick ? () => onHover("windows", win.window_id || win.id, {label: win.name || "舷窗与风挡"}) : undefined}
                onMouseLeave={win.pick ? () => onHover(null, null) : undefined}
              />
            );
          })}
        </g>
      )}

      {/* Forward & aft pressure bulkhead dashed lines + red annotations */}
      {layers.bulkheads && (
        <g
          className={`bpv-bulkheads-layer${heatLink?.layer === "bulkheads" ? " is-heat-highlight" : ""}`}
          data-heat-sign={heatLink?.layer === "bulkheads" ? heatLink.sign : undefined}
        >
          {side.bulkheads.map(bh => (
            <g
              key={bh.role}
              className="bpv-bulkhead"
              data-pick-group="bulkheads"
              data-pick-id={bh.id}
              onClick={e => {
                e.stopPropagation();
                onPick("frames", bh.id, {path: bh.path, label: bh.label});
              }}
              onMouseEnter={() => onHover("bulkheads", bh.id, {label: bh.label})}
              onMouseLeave={() => onHover(null, null)}
            >
              <path d={bh.d} className="bpv-bulkhead-line" strokeDasharray={bh.dash} />
              <text
                x={bh.labelX}
                y={bh.labelY}
                textAnchor="middle"
                className="bpv-bulkhead-label"
              >
                {bh.label}
              </text>
            </g>
          ))}
        </g>
      )}

      {/* Per-segment / per-zone thermal load overlay tags above fuselage */}
      {heatOverlay && !heatLink && !selectionCallout && heatOverlayTags.length > 0 && (
        <g className="bpv-heat-overlay-layer" data-testid="blueprint-heat-tags">
          {heatOverlayTags.map((tag, idx) => {
            const text = `${tag.label} ${formatOverlayLoad(tag.watts)}`;
            const pillW = Math.max(82, text.length * 6.8 + 16);
            const pillX = Math.max(52, Math.min(908 - pillW, tag.cx - pillW / 2));
            const pillY = Math.max(42, tag.yTop - 30 - (idx % 2) * 20);
            const isWarm = tag.watts >= 0;
            return (
              <g
                key={tag.key}
                className={`bpv-heat-tag ${isWarm ? "is-warm" : "is-cool"}`}
                onClick={e => {
                  e.stopPropagation();
                  onPick("segments", tag.segmentId, {path: tag.path, label: tag.label});
                }}
              >
                <line x1={tag.cx} y1={tag.yTop - 2} x2={tag.cx} y2={pillY + 18} className="bpv-heat-tag-leader" />
                <rect x={pillX} y={pillY} width={pillW} height={18} rx={4} className="bpv-heat-tag-bg" />
                <text x={pillX + pillW / 2} y={pillY + 12.5} textAnchor="middle" className="bpv-heat-tag-text">
                  {text}
                </text>
              </g>
            );
          })}
        </g>
      )}

      {/* Live Sankey hover linkage callout pill */}
      {heatLink && (
        <g
          className="bpv-heat-callout"
          data-heat-sign={heatLink.sign}
          pointerEvents="none"
          data-testid="blueprint-heat-callout"
        >
          {(() => {
            const pillW = Math.max(118, heatLink.text.length * 7.8 + 20);
            const pillX = Math.max(48, Math.min(912 - pillW, heatLink.cx - pillW / 2));
            const pillY = Math.max(42, heatLink.yTop - 36);
            return (
              <>
                <line x1={heatLink.cx} y1={heatLink.yTop - 2} x2={heatLink.cx} y2={pillY + 21} className="bpv-heat-callout-leader" />
                <rect x={pillX} y={pillY} width={pillW} height={21} rx={6} className="bpv-heat-callout-bg" />
                <text x={pillX + pillW / 2} y={pillY + 14} textAnchor="middle" className="bpv-heat-callout-text">
                  {heatLink.text}
                </text>
              </>
            );
          })()}
        </g>
      )}

      {/* Synced selection callout frame box + pill (matching prototype) */}
      {selectionCallout && !heatLink && (
        <g className="bpv-sync-callout" pointerEvents="none" data-testid="blueprint-sync-callout">
          <rect
            x={selectionCallout.x0}
            y={selectionCallout.yTop}
            width={selectionCallout.w}
            height={Math.max(10, selectionCallout.yBot - selectionCallout.yTop)}
            className="bpv-sync-box"
          />
          <circle cx={selectionCallout.cx} cy={selectionCallout.yTop} r={3.2} className="bpv-sync-node" />
          <circle cx={selectionCallout.cx} cy={selectionCallout.yBot} r={3.2} className="bpv-sync-node" />
          <path
            d={`M ${selectionCallout.cx} ${selectionCallout.yTop - 3} V ${selectionCallout.pillY + 10} H ${selectionCallout.pillX}`}
            className="bpv-sync-leader"
          />
          <rect
            x={selectionCallout.pillX}
            y={selectionCallout.pillY - 1}
            width={Math.max(92, selectionCallout.text.length * 8.6 + 18)}
            height={21}
            rx={6}
            className="bpv-sync-pill-bg"
          />
          <text
            x={selectionCallout.pillX + 9}
            y={selectionCallout.pillY + 13}
            className="bpv-sync-pill-text"
          >
            {selectionCallout.text}
          </text>
        </g>
      )}

      {/* Engineering callouts (雷达罩 / 中央翼盒 / 下方货舱) */}
      <g className="bpv-callouts-layer" pointerEvents="none">
        {visibleCallouts.map((c, idx) => (
          <g key={`${c.role}-${idx}`} className={`bpv-callout bpv-callout-${c.role}`}>
            <path d={c.d} className="bpv-callout-leader" />
            <text x={c.x} y={c.y} textAnchor="middle" className="bpv-callout-text">
              {c.text}
            </text>
          </g>
        ))}
      </g>

      {/* Architectural bottom station ruler */}
      {layers.ruler && (
        <g className="bpv-ruler-layer" pointerEvents="none">
          <path d={side.ruler.d} className="bpv-ruler-base" />
          {side.ruler.ticks.map((tk, idx) => (
            <g key={`tk-${idx}`}>
              <path d={tk.d} className={tk.major ? "bpv-ruler-major" : "bpv-ruler-minor"} />
              {tk.major && tk.label && (
                <text x={tk.x} y={tk.y} textAnchor="middle" className="bpv-ruler-num">
                  {tk.label}
                </text>
              )}
            </g>
          ))}
          <path d={side.ruler.dimensionPath} className="bpv-ruler-dim" />
          <text x={side.ruler.labelX} y={side.ruler.labelY} textAnchor="middle" className="bpv-ruler-len">
            {side.ruler.label}
          </text>
        </g>
      )}
    </svg>
  );
});

/** Pure Standalone Cross-Section CAD SVG powered by clean-room `cadEngine`. */
const CrossSectionCanvas = memo(function CrossSectionCanvas({cad, layers}) {
  const uid = useId().replace(/:/g, "");
  const gridId = `bpv-sec-grid-${uid}`;
  const wingHatchId = `bpv-sec-wing-${uid}`;
  const sec = cad.section;

  return (
    <svg
      className="bpv-svg bpv-section-svg"
      viewBox={sec.viewBox}
      preserveAspectRatio="xMidYMid meet"
      role="img"
      aria-label={`隔框横剖面${sec.label ? ` 第${sec.label}框` : ""}`}
    >
      <defs>
        <pattern id={gridId} width="20" height="20" patternUnits="userSpaceOnUse">
          <path d="M 20 0 L 0 0 0 20" className="bpv-grid-line" />
        </pattern>
        <pattern id={wingHatchId} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)">
          <line x1="0" y1="0" x2="0" y2="6" className="bpv-hatch-wingbox" />
        </pattern>
      </defs>

      <rect x="0" y="0" width="520" height="340" fill={`url(#${gridId})`} />

      {/* Centerline axes */}
      <g className="bpv-sec-axes" pointerEvents="none">
        {sec.axes.map((ax, i) => (
          <path key={i} d={ax.d} className="bpv-sec-axis" />
        ))}
      </g>

      {/* Structural contours: insulation ring, outer skin, inner lining, frame flange, stringers, deck, bay */}
      <g className="bpv-sec-structure">
        {sec.paths
          .filter(p => p.role !== "axis_vertical" && p.role !== "axis_horizontal")
          .filter(p => !(p.role === "deck_beam" && !layers.floor))
          .filter(p => !(p.role === "wing_box" && !layers.wing_box))
          .filter(p => !(p.role === "cargo_bay" && !layers.cargo_bay))
          .map((item, i) => (
            <path
              key={`${item.role}-${i}`}
              d={item.d}
              fillRule={item.fillRule}
              fill={item.role === "wing_box" ? `url(#${wingHatchId})` : undefined}
              className={`bpv-sec bpv-sec-${item.role}`}
            />
          ))}
      </g>

      {/* Engineering dimensions */}
      {layers.ruler && (
        <g className="bpv-sec-dims" pointerEvents="none">
          {sec.dimensions.map(dim => (
            <g key={dim.role} className="bpv-sec-dim">
              <path d={dim.d} className="bpv-callout-leader" />
              <text x={dim.x} y={dim.y} textAnchor="middle" className="bpv-sec-dim-text">
                {dim.text}
              </text>
            </g>
          ))}
        </g>
      )}
    </svg>
  );
});

/**
 * Headerless, 2-mode (`侧视` | `剖面`) interactive aerospace CAD viewport.
 * Floating micro-controls maximize pure drawing area and sync bidirectionally with design tables.
 */
export const BlueprintViewport = memo(function BlueprintViewport({
  project,
  current = null,
  calcStale = false,
  activePart = null,
  hoverPart = null,
  onPickPart,
  onHoverPart,
  collapsed = false,
  onToggleCollapse,
  primaryActionSlot = null,
  extraHeaderActions = null,
}) {
  const [mode, setMode] = useState("side");
  const [layers, setLayers] = useState(DEFAULT_LAYERS);
  const [heatOverlay, setHeatOverlay] = useState(true);
  const [localFrameId, setLocalFrameId] = useState(null);
  const [localHover, setLocalHover] = useState(null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({x: 0, y: 0});
  const dragRef = useRef(null);

  const heatHover = hoverPart?.source === "heat" ? hoverPart : null;
  const activeRef = useMemo(() => normalizePartRef(activePart), [activePart]);
  const externalHoverRef = useMemo(() => normalizePartRef(hoverPart), [hoverPart]);
  const hoverRef = externalHoverRef.id ? externalHoverRef : normalizePartRef(localHover);

  const selectedFrameId = useMemo(() => {
    if (activeRef.id && (!activeRef.group || activeRef.group === "frames" || activeRef.group === "bulkheads")) {
      return activeRef.id;
    }
    if (activePart?.group === "frame_range" && activePart.rangeStartId != null) {
      return String(activePart.rangeStartId);
    }
    return localFrameId ?? undefined;
  }, [activePart, activeRef.group, activeRef.id, localFrameId]);

  const selectedSegmentId = useMemo(() => {
    if (activeRef.id && (activeRef.group === "segments" || activeRef.group === "floor")) {
      return activeRef.id;
    }
    return undefined;
  }, [activeRef.group, activeRef.id]);

  const cad = useMemo(
    () => buildCadBlueprint(project, {selectedFrameId, selectedSegmentId}),
    [project, selectedFrameId, selectedSegmentId],
  );

  const modelSegments = project?.model?.segments ?? [];
  const modelZones = project?.model?.zones ?? [];
  const segMetaById = useMemo(() => {
    const map = new Map();
    for (let i = 0; i < modelSegments.length; i++) {
      const s = modelSegments[i];
      const z = modelZones.find(item => String(item.id) === String(s.zone_id));
      map.set(String(s.id), {index: i, seg: s, zone: z});
    }
    return map;
  }, [modelSegments, modelZones]);

  const segmentThermalMap = useMemo(
    () => buildSegmentThermalMap(cad.side, segMetaById, current),
    [cad.side, segMetaById, current],
  );
  const showHeatLegend = mode === "side" && heatOverlay && segmentThermalMap.size > 0;

  useEffect(() => {
    setLocalHover(null);
  }, [cad.digest, mode, layers, collapsed]);

  const handlePick = useCallback((group, id, meta) => {
    const mappedGroup = group === "frames" || group === "segments" || group === "windows" || group === "bulkheads" || group === "floor"
      ? group
      : pickGroup(group);
    if (mappedGroup === "frames") setLocalFrameId(id);
    onPickPart?.(mappedGroup, id, meta);
  }, [onPickPart]);

  const handleHover = useCallback((group, id, meta) => {
    setLocalHover(id ? {group, id, label: meta?.label ?? id} : null);
    onHoverPart?.(group, id, meta);
  }, [onHoverPart]);

  const toggleLayer = useCallback(key => {
    setLayers(prev => ({...prev, [key]: !prev[key]}));
  }, []);

  const resetAllLayers = useCallback(() => {
    setLayers({...DEFAULT_LAYERS});
  }, []);

  const resetView = useCallback(() => {
    setZoom(1);
    setPan({x: 0, y: 0});
  }, []);

  const handleWheel = useCallback(event => {
    if (mode !== "side") return;
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    const factor = event.deltaY < 0 ? 1.12 : 0.89;
    setZoom(prev => Math.max(0.75, Math.min(3.5, Math.round(prev * factor * 100) / 100)));
  }, [mode]);

  const handlePointerDown = useCallback(event => {
    if (mode !== "side" || event.button !== 0 || zoom <= 1.01) return;
    if (event.target.closest("[data-pick-group], button")) return;
    dragRef.current = {x: event.clientX, y: event.clientY, panX: pan.x, panY: pan.y};
  }, [mode, zoom, pan.x, pan.y]);

  const handlePointerMove = useCallback(event => {
    const start = dragRef.current;
    if (!start) return;
    setPan({
      x: start.panX + (event.clientX - start.x) / zoom,
      y: start.panY + (event.clientY - start.y) / zoom,
    });
  }, [zoom]);

  const handlePointerUp = useCallback(() => {
    dragRef.current = null;
  }, []);

  const activeLayerCount = useMemo(
    () => Object.values(layers).filter(Boolean).length,
    [layers],
  );
  const isEmpty = !cad.side.frames.length && !cad.side.segments.length;

  const heatLinkTag = heatHover
    ? (heatHover.group === "zones" || heatHover.zoneId
      ? `zone:${heatHover.zoneId || heatHover.id || ""}`
      : `path:${mapHeatPathToLayer(heatHover.heatPath || heatHover.id || heatHover.label) || "other"}`)
    : undefined;

  return (
    <section
      className="bpv-root"
      data-testid="blueprint-viewport"
      data-mode={mode}
      data-collapsed={String(Boolean(collapsed))}
      data-stale={calcStale ? "true" : undefined}
      data-heat-overlay={heatOverlay ? "true" : "false"}
      data-heat-link={heatLinkTag}
      data-digest={cad.digest}
      aria-label="工程蓝图"
    >
      {collapsed ? (
        <div className="bpv-collapsed-bar">
          <span className="bpv-collapsed-title">机身蓝图</span>
          <div className="bpv-collapsed-tools">
            {primaryActionSlot && <span className="bpv-float-primary">{primaryActionSlot}</span>}
            {onToggleCollapse && (
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="bpv-icon-btn"
                data-testid="blueprint-collapse-btn"
                aria-label="展开机身蓝图"
                aria-expanded={false}
                onClick={onToggleCollapse}
              >
                <ChevronDown size={13} />
              </Button>
            )}
          </div>
        </div>
      ) : (
        <div
          className="bpv-canvas-stage"
          onWheel={handleWheel}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerLeave={handlePointerUp}
        >
          {/* Floating Top-Left View Toggle Pill: ONLY 侧视 | 剖面 (zero header bar, zero 3D/Blender) */}
          <div className="bpv-float-tl" data-testid="blueprint-float-controls">
            <SegmentedControl
              size="xs"
              value={mode}
              onValueChange={setMode}
              options={VIEW_MODE_OPTIONS}
              className="bpv-mode-tabs bpv-float-pill"
              aria-label="蓝图视图模式"
            />
            {calcStale && Number.isFinite(current?.total_w) && (
              <span className="bpv-stale-readout" data-stale="true">
                {`上次 ${current.total_w >= 0 ? "+" : ""}${Math.round(current.total_w)} W`}
              </span>
            )}
            {mode === "section" && cad.side.frames.length > 0 && (
              <Select
                value={cad.section.frame_id ?? ""}
                onValueChange={val => {
                  setLocalFrameId(val);
                  const fr = cad.side.frames.find(f => f.id === val);
                  onPickPart?.("frames", val, {path: fr?.path, label: `第${fr?.label ?? val}框`});
                }}
              >
                <SelectTrigger size="sm" className="bpv-frame-select bpv-float-pill" aria-label="切换隔框">
                  <SelectValue placeholder="选择隔框" />
                </SelectTrigger>
                <SelectContent>
                  {cad.side.frames.map(fr => (
                    <SelectItem key={fr.id} value={fr.id}>
                      {`${fr.label} 框 (${fr.x_m.toFixed(2)} m)`}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>

          {/* Floating Top-Right Micro-Controls: Heat Map + Layers (10/10) + Fit/Reset + Expand + Collapse */}
          <div className="bpv-float-tr">
            {mode === "side" && current && (
              <AppTooltip label={heatOverlay ? "隐藏各舱段热负荷热图" : "显示各舱段热负荷热图"} side="bottom">
                <Button
                  type="button"
                  variant={heatOverlay ? "secondary" : "outline"}
                  size="xs"
                  className={`bpv-float-btn bpv-heat-toggle${heatOverlay ? " is-active" : ""}`}
                  data-testid="blueprint-heat-overlay-toggle"
                  aria-pressed={heatOverlay}
                  onClick={() => setHeatOverlay(prev => !prev)}
                >
                  <Flame size={12} aria-hidden="true" />
                  <span>热图</span>
                </Button>
              </AppTooltip>
            )}

            <Popover>
              <PopoverTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  className="bpv-float-btn"
                  data-testid="blueprint-layers-trigger"
                  aria-label="图层开关"
                >
                  <Layers size={12} />
                  <span>{`${activeLayerCount}/${LAYER_DEFS.length}`}</span>
                </Button>
              </PopoverTrigger>
              <PopoverContent align="end" sideOffset={6} className="bpv-layers-popover">
                <div className="bpv-layers-head">
                  <span>图层显示</span>
                  <Button type="button" variant="ghost" size="xs" className="bpv-tool-btn" onClick={resetAllLayers}>
                    全部开启
                  </Button>
                </div>
                <div className="bpv-layers-grid">
                  {LAYER_DEFS.map(item => (
                    <Label key={item.key} className="bpv-layer-item">
                      <Checkbox
                        checked={Boolean(layers[item.key])}
                        onCheckedChange={() => toggleLayer(item.key)}
                        aria-label={item.label}
                      />
                      <span>{item.label}</span>
                    </Label>
                  ))}
                </div>
              </PopoverContent>
            </Popover>

            {mode === "side" && (zoom !== 1 || pan.x !== 0 || pan.y !== 0) && (
              <AppTooltip label="重置缩放与视角" side="bottom">
                <Button
                  type="button"
                  variant="outline"
                  size="icon-xs"
                  className="bpv-float-icon-btn"
                  data-testid="blueprint-reset-view"
                  aria-label="重置缩放"
                  onClick={resetView}
                >
                  <Maximize2 size={12} />
                </Button>
              </AppTooltip>
            )}

            {extraHeaderActions && <span className="bpv-float-extra">{extraHeaderActions}</span>}

            {primaryActionSlot && <span className="bpv-float-primary" data-testid="blueprint-primary-action">{primaryActionSlot}</span>}

            {onToggleCollapse && (
              <AppTooltip label="折叠蓝图视口" side="bottom">
                <Button
                  type="button"
                  variant="outline"
                  size="icon-xs"
                  className="bpv-float-icon-btn"
                  data-testid="blueprint-collapse-btn"
                  aria-label="折叠蓝图视口"
                  aria-expanded={true}
                  onClick={onToggleCollapse}
                >
                  <ChevronUp size={12} />
                </Button>
              </AppTooltip>
            )}
          </div>

          {/* Pure Drawing Canvas (Side Elevation ONLY or Cross-Section ONLY) */}
          {isEmpty ? (
            <div className="bpv-empty" role="status">请先配置隔框站位与舱段几何数据</div>
          ) : mode === "side" ? (
            <SideElevationCanvas
              cad={cad}
              current={current}
              segMetaById={segMetaById}
              segmentThermalMap={segmentThermalMap}
              layers={layers}
              heatOverlay={heatOverlay}
              heatHover={heatHover}
              activePart={activePart}
              activeRef={activeRef}
              hoverRef={hoverRef}
              zoom={zoom}
              pan={pan}
              onPick={handlePick}
              onHover={handleHover}
            />
          ) : (
            <CrossSectionCanvas cad={cad} layers={layers} />
          )}

          {/* Bottom-left thermal scale legend & hover coordinate status chip */}
          {(showHeatLegend || localHover?.label) && (
            <div className="bpv-float-bl">
              {showHeatLegend && (
                <div className="bpv-heat-legend" data-testid="blueprint-heat-legend" aria-label="热负荷热图图例">
                  <span className="bpv-heat-legend-label is-cold">散热</span>
                  <span className="bpv-heat-legend-bar" aria-hidden="true" />
                  <span className="bpv-heat-legend-label is-hot">得热</span>
                </div>
              )}
              {localHover?.label && (
                <div className="bpv-status-bar" role="status">{localHover.label}</div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
});
