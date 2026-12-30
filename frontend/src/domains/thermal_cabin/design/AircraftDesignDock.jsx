import React, {useCallback, useDeferredValue, useEffect, useMemo, useRef, useState} from "react";
import {AlertTriangle, CheckCircle2, Circle, FolderCog, ListFilter, Maximize2, Minimize2, Plus, RotateCcw, Search, Wrench, X} from "lucide-react";
import {
  AppTooltip,
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Input,
  Popover,
  PopoverContent,
  PopoverTrigger,
  SegmentedControl,
  Separator,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/design-system/index.js";
import {blankProject, makeRow, put, resolveEditor} from "../editor/editorModel.js";
import {indexVNextParameters, searchVNextParameters} from "./designIndex.js";
import {BodySkeletonPanel, cleanText, getDomainTerms} from "./BodySkeletonPanel.jsx";
import {SegmentAssemblyPanel} from "./SegmentAssemblyPanel.jsx";
import {FramesStringersPanel} from "./FramesStringersPanel.jsx";
import {WallPropertiesPanel} from "./WallPropertiesPanel.jsx";
import {FloorGlazingLoadsPanel} from "./FloorGlazingLoadsPanel.jsx";
import {
  IconAxisSkeleton,
  IconCompartmentPlanform,
  IconFrameRib,
  IconWallStack,
} from "./ThermalIcons.jsx";
import "./design-dock.css";

export const DESIGN_TABS = Object.freeze([
  {id: "assembly", num: "①", label: "分舱总装", Icon: IconAxisSkeleton},
  {id: "frames", num: "②", label: "隔框与长桁", Icon: IconFrameRib},
  {id: "materials", num: "③", label: "壁板与材料", Icon: IconWallStack},
]);

const TAB_LABEL_BY_ID = Object.freeze({
  assembly: "分舱总装",
  frames: "隔框与长桁",
  materials: "壁板与材料",
  skeleton: "温区与隔板",
  wall: "壁板与材料",
  floor_glazing: "壁板与材料",
});

/** Strip parenthetical suffixes (e.g. `(4-11 框)` or `（16–23 框，气密地板）`) for clean icon-rail hovers and titles. */
function stripParenthetical(raw) {
  return cleanText(raw)
    .replace(/\s*[（(][^）)]*[）)]\s*/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Build parenthesis-free display names for segments, disambiguating identical base names with numeric suffixes. */
function buildCleanSegmentLabels(segments, segmentTerm) {
  const bases = (segments ?? []).map((seg, idx) => stripParenthetical(seg?.name) || `${segmentTerm} ${idx + 1}`);
  const totals = new Map();
  for (const name of bases) totals.set(name, (totals.get(name) ?? 0) + 1);
  const seen = new Map();
  return bases.map((name) => {
    if ((totals.get(name) ?? 0) <= 1) return name;
    const count = (seen.get(name) ?? 0) + 1;
    seen.set(name, count);
    return `${name} ${count}`;
  });
}

/**
 * Compute normalized axial [u0, u1] coordinates in [0, 1] for each compartment segment.
 * Prefers resolved axial x_m from `local.frames`, falls back to `frame_stations` index span,
 * and finally distributes cleanly as `[idx / total, (idx + 1) / total]` when bounds are missing or identical.
 *
 * @param {object[]} segments
 * @param {object[]} frameStations
 * @param {object[]} localFrames
 * @returns {Array<[number, number]>}
 */
export function computeSegmentPlanformBounds(segments, frameStations = [], localFrames = []) {
  const list = Array.isArray(segments) ? segments : [];
  const total = Math.max(1, list.length);
  const stations = Array.isArray(frameStations) ? frameStations : [];
  const resolvedFrames = Array.isArray(localFrames) ? localFrames : [];

  const xById = new Map();
  let xMin = Infinity;
  let xMax = -Infinity;
  for (const f of resolvedFrames) {
    if (f?.id != null && Number.isFinite(f.x_m)) {
      xById.set(f.id, f.x_m);
      if (f.x_m < xMin) xMin = f.x_m;
      if (f.x_m > xMax) xMax = f.x_m;
    }
  }
  const xSpan = Number.isFinite(xMin) && Number.isFinite(xMax) ? xMax - xMin : 0;

  const idxById = new Map();
  stations.forEach((f, idx) => {
    if (f?.id != null) idxById.set(f.id, idx);
  });
  const stationCount = stations.length;

  return list.map((seg, idx) => {
    const startId = seg?.bounds?.start_frame_id;
    const endId = seg?.bounds?.end_frame_id;

    if (xSpan > 1e-9 && startId != null && endId != null && xById.has(startId) && xById.has(endId)) {
      const x0 = xById.get(startId);
      const x1 = xById.get(endId);
      if (Math.abs(x1 - x0) > 1e-9) {
        const u0 = Math.max(0, Math.min(1, (Math.min(x0, x1) - xMin) / xSpan));
        const u1 = Math.max(0, Math.min(1, (Math.max(x0, x1) - xMin) / xSpan));
        return [u0, u1];
      }
    }

    if (stationCount > 1 && startId != null && endId != null && idxById.has(startId) && idxById.has(endId)) {
      const i0 = idxById.get(startId);
      const i1 = idxById.get(endId);
      if (i0 !== i1) {
        return [Math.min(i0, i1) / (stationCount - 1), Math.max(i0, i1) / (stationCount - 1)];
      }
    }

    return [idx / total, (idx + 1) / total];
  });
}

/** Normalize legacy 4-tab ids into the 3 spatial-first modes while preserving sub-view hints. */
function normalizeDesignTab(rawTab) {
  if (rawTab === "frames") return {tab: "frames", materialsSub: "wall", showDefaults: false};
  if (rawTab === "materials" || rawTab === "wall") return {tab: "materials", materialsSub: "wall", showDefaults: false};
  if (rawTab === "floor_glazing") return {tab: "materials", materialsSub: "floor_glazing", showDefaults: false};
  if (rawTab === "skeleton") return {tab: "assembly", materialsSub: "wall", showDefaults: true};
  return {tab: "assembly", materialsSub: "wall", showDefaults: false};
}

/**
 * Normalize bracket-indexed field paths (`model.segments[0].wall`) into dot notation (`model.segments.0.wall`).
 * @param {string|object|null|undefined} raw
 * @returns {string}
 */
export function normalizeFocusPath(raw) {
  const text = typeof raw === "string" ? raw : (raw?.path ?? "");
  return String(text).trim().replace(/\[(\d+)\]/g, ".$1").replace(/^\.+/, "");
}

/**
 * Route any canonical aircraft diagnostic or focus path to its owning spatial design mode.
 * @param {string} rawPath
 * @param {number} [legacyStep]
 * @returns {"assembly"|"frames"|"materials"}
 */
export function resolvePanelForPath(rawPath, legacyStep = 1) {
  const path = normalizeFocusPath(rawPath);
  if (
    /^model\.(frame_stations|stringer_stations)\b/.test(path) ||
    /^model\.segments\.\d+\.stringers\b/.test(path)
  ) {
    return "frames";
  }
  if (
    /^model\.(thermal_defaults|materials|solar_policy|internal_radiations|deicing_systems|leakage_paths|floor_enabled)\b/.test(path) ||
    /^model\.segments\.\d+\.wall\.rib\b/.test(path) ||
    /^model\.segments\.\d+\.wall\.net_skin\.(outer_gap|inner_gap)\.(cavity_height_m|mode|equivalent_r_m2_k_w)\b/.test(path) ||
    /^model\.segments\.\d+\.floor\.wingbox\b/.test(path) ||
    /^model\.segments\.\d+\.windows\.\d+\.(normal|secondary_inward_fraction|layers)\b/.test(path)
  ) {
    return "materials";
  }
  if (/^model\.(name|reference_datum_m|airframe_envelope|zones|partitions|segments|internal_loads)\b/.test(path)) {
    return "assembly";
  }
  if (legacyStep === 2) return "frames";
  if (legacyStep === 3 || legacyStep === 4 || legacyStep === 5) return "materials";
  return "assembly";
}

/** Pick the right detail sub-view inside the `materials` tab for deep diagnostic jumps. */
function resolveMaterialsSubForPath(rawPath) {
  const path = normalizeFocusPath(rawPath);
  if (
    /^model\.(floor_enabled|solar_policy|internal_loads|internal_radiations|deicing_systems|leakage_paths)\b/.test(path) ||
    /^model\.segments\.\d+\.(floor|windows)\b/.test(path)
  ) {
    return "floor_glazing";
  }
  if (/^model\.(name|reference_datum_m|airframe_envelope|zones|partitions)\b/.test(path)) {
    return "skeleton";
  }
  return "wall";
}

/** Format a compact Chinese location tag from a normalized diagnostic path. @param {string} path @param {string} segTerm @returns {string} */
function formatLocation(path, segTerm) {
  const labels = {
    frame_stations: "框",
    stringer_stations: "桁",
    zones: "温区",
    segments: segTerm,
    partitions: "隔板",
    windows: "窗组",
    stringers: "典型桁",
    bands: "分带",
    materials: "材料",
    internal_loads: "内热源",
  };
  return Array.from(path.matchAll(/([a-z_]+)\.(\d+)/g), ([, key, idx]) =>
    labels[key] ? `${labels[key]} ${Number(idx) + 1}` : "",
  )
    .filter(Boolean)
    .join(" ");
}

/** Resolve a precise Chinese section badge for a diagnostic path. */
function diagnosticSectionLabel(path, tabId) {
  if (/^model\.segments\.\d+\.windows\b|^model\.solar_policy\b/.test(path)) return "舷窗与日照";
  if (/^model\.segments\.\d+\.floor\b|^model\.floor_enabled\b/.test(path)) return "气密地板";
  if (/^model\.internal_loads\b/.test(path)) return "内部热源";
  if (/^model\.(internal_radiations|deicing_systems|leakage_paths)\b/.test(path)) return "附加传热项";
  return TAB_LABEL_BY_ID[tabId] || "机体建模";
}

/**
 * Normalize diagnostic entries from either remote resolver output or local `resolveEditor`.
 * Excludes scenario-pack issues owned by the separate Scenarios dock.
 */
function normalizeDesignIssues(rawList, segTerm) {
  return (rawList ?? [])
    .map((item) => {
      const path = normalizeFocusPath(item.path);
      const tabId = resolvePanelForPath(path, Number(item.step) || 1);
      return {
        ...item,
        path,
        tabId,
        sectionLabel: diagnosticSectionLabel(path, tabId),
        location: formatLocation(path, segTerm),
        message: cleanText(item.message),
      };
    })
    .filter((item) => !/^scenario_sets(?:\.|$)/.test(item.path));
}

/** Extract entity identifier from `activePart` (either string id or `{group, id}`). */
function extractPartId(activePart) {
  if (!activePart) return null;
  if (typeof activePart === "string") return activePart;
  return activePart.id ?? activePart.part ?? null;
}

/**
 * Lightweight safe compatibility shell shown when a legacy (v2/v3) or uninitialized project is passed.
 * Never crashes and offers a one-click guidance action.
 */
function LegacyCompatShell({project, busy, onChangeProject, onConvertToVNext, legacyContent}) {
  const model = project?.model ?? project?.aircraft ?? null;
  const modeTag = project?.schema_version === 2
    ? "旧版格式"
    : model?.model_version === "vnext-1"
      ? "分舱建模"
      : project?.schema_version
        ? "标准格式"
        : "未初始化";
  const name = cleanText(model?.name || project?.name || "未命名机型");
  const segCount = Array.isArray(model?.segments) ? model.segments.length : 0;
  const frameCount = Array.isArray(model?.frame_stations)
    ? model.frame_stations.length
    : (Array.isArray(model?.frames) ? model.frames.length : 0);

  function handleUpgrade() {
    if (onConvertToVNext) {
      onConvertToVNext(project);
      return;
    }
    if (!onChangeProject) return;
    const fresh = blankProject();
    if (name && name !== "未命名机型") fresh.model.name = name;
    if (Array.isArray(project?.scenario_sets) && project.scenario_sets.length) {
      fresh.scenario_sets = structuredClone(project.scenario_sets);
    }
    onChangeProject(fresh);
  }

  if (legacyContent) {
    return (
      <div className="ad-dock ad-legacy-hybrid" data-testid="aircraft-design-dock" data-compat="legacy-hybrid">
        <div className="ad-legacy-banner">
          <div className="ad-legacy-banner-info">
            <Wrench size={13} aria-hidden="true" />
            <span>基准参数模式</span>
            <Badge variant="outline" size="sm">{modeTag}</Badge>
          </div>
          {(onConvertToVNext || onChangeProject) && (
            <Button
              type="button"
              variant="default"
              size="xs"
              disabled={busy}
              data-testid="legacy-upgrade-btn"
              onClick={handleUpgrade}
            >
              切换到分舱编辑
            </Button>
          )}
        </div>
        <div className="ad-legacy-content">{legacyContent}</div>
      </div>
    );
  }

  return (
    <div className="ad-dock ad-legacy-shell" data-testid="aircraft-design-dock" data-compat="legacy">
      <Card className="ad-legacy-card">
        <CardHeader className="ad-legacy-head">
          <div className="ad-legacy-title-row">
            <Wrench size={15} aria-hidden="true" />
            <CardTitle className="ad-legacy-title">切换到分舱编辑</CardTitle>
            <Badge variant="outline" size="sm">{modeTag}</Badge>
          </div>
        </CardHeader>
        <CardContent className="ad-legacy-body">
          <p className="ad-legacy-desc">
            当前工程「{name}」为旧版结构（{frameCount} 框、{segCount} 舱段），暂不支持直接按舱段编辑。请先转换为可编辑机型后再进行调整。
          </p>
          {(onConvertToVNext || onChangeProject) && (
            <div className="ad-legacy-actions">
              <Button
                type="button"
                variant="default"
                size="sm"
                disabled={busy}
                data-testid="legacy-upgrade-btn"
                onClick={handleUpgrade}
              >
                {onConvertToVNext ? "切换到分舱编辑" : "新建空白分舱机体模型"}
              </Button>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

/**
 * Unified Right-Pane Structural Aircraft Design Workbench (`AircraftDesignDock`).
 * Reorganizes aircraft authoring into 4 physical-structure sub-panels:
 *   1. Skeleton & Compartment Partitioning (`BodySkeletonPanel`)
 *   2. Merged Frames & Stringers (`FramesStringersPanel`)
 *   3. Wall Envelope & Properties (`WallPropertiesPanel`)
 *   4. Airtight Floor, Glazing & Internal Heat Loads (`FloorGlazingLoadsPanel`)
 *
 * @param {{
 *   project?: object | null,
 *   resolved?: object | null,
 *   busy?: boolean,
 *   onChangeProject?: (nextProject: object) => void,
 *   onSelectPart?: (part: {group: string, id: string, path?: string}) => void,
 *   activePart?: string | {group?: string, id?: string} | null,
 *   focusPath?: string | {path: string, nonce?: number} | null,
 *   wide?: boolean,
 *   onToggleWide?: (nextWide: boolean) => void,
 *   initialTab?: "skeleton" | "frames" | "wall" | "floor_glazing",
 *   onConvertToVNext?: (project: object) => void,
 * }} props
 * @returns {React.JSX.Element}
 */
export function AircraftDesignDock({
  project,
  savedModel = null,
  resolved,
  busy = false,
  onChangeProject,
  onSelectPart,
  activePart = null,
  focusPath = null,
  wide = false,
  onToggleWide,
  initialTab = "assembly",
  onConvertToVNext,
  legacyContent = null,
  projectPopoverOpen = false,
  onProjectPopoverChange,
  projectPopoverContent = null,
}) {
  const isVNext = project?.model?.model_version === "vnext-1";
  const bodyRef = useRef(null);
  const initialFocusNorm = normalizeFocusPath(focusPath);
  const initRoute = normalizeDesignTab(initialTab);

  const [activeTab, setActiveTab] = useState(() => {
    if (initialFocusNorm) return resolvePanelForPath(initialFocusNorm);
    return initRoute.tab;
  });
  const [assemblyShowDefaults, setAssemblyShowDefaults] = useState(() => {
    if (initialFocusNorm) return /^model\.(name|reference_datum_m|airframe_envelope|partitions|zones)\b/.test(initialFocusNorm);
    return initRoute.showDefaults;
  });
  const [materialsSubTab, setMaterialsSubTab] = useState(() => {
    if (initialFocusNorm) return resolveMaterialsSubForPath(initialFocusNorm);
    return initRoute.materialsSub;
  });
  const [selectedSegmentId, setSelectedSegmentId] = useState(() => {
    const segMatch = /^model\.segments\.(\d+)/.exec(initialFocusNorm);
    if (segMatch && Array.isArray(project?.model?.segments)) {
      return project.model.segments[Number(segMatch[1])]?.id ?? null;
    }
    return null;
  });
  const [wallRegion, setWallRegion] = useState(() =>
    initialFocusNorm.includes(".net_skin.") ? "net_skin" : "rib",
  );
  const [finIndex, setFinIndex] = useState(0);
  const focusSeqRef = useRef(initialFocusNorm ? 1 : 0);
  const [focusReq, setFocusReq] = useState(() =>
    initialFocusNorm ? {path: initialFocusNorm, seq: 1} : null,
  );
  const [diagOpen, setDiagOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [diffOnly, setDiffOnly] = useState(false);

  const terms = useMemo(() => getDomainTerms(project), [project]);
  const local = useMemo(() => (isVNext ? resolveEditor(project) : null), [isVNext, project]);

  const model = isVNext ? project.model : null;
  const deferredModel = useDeferredValue(model);
  const deferredQuery = useDeferredValue(searchQuery);
  const paramIndex = useMemo(
    () => (isVNext ? indexVNextParameters(deferredModel, savedModel) : {entries: [], changedEntries: [], countsByTab: {}}),
    [isVNext, deferredModel, savedModel],
  );
  const searchMatches = useMemo(
    () => (deferredQuery.trim() ? searchVNextParameters(paramIndex.entries, deferredQuery, 20) : []),
    [paramIndex.entries, deferredQuery],
  );
  useEffect(() => {
    if (!paramIndex.changedEntries.length && diffOnly) setDiffOnly(false);
  }, [paramIndex.changedEntries.length, diffOnly]);
  const segments = model?.segments ?? [];
  const segmentIndex = useMemo(() => {
    if (!segments.length) return 0;
    const idx = segments.findIndex((s) => s.id === selectedSegmentId);
    return idx >= 0 ? idx : 0;
  }, [segments, selectedSegmentId]);
  const segment = segments[segmentIndex];
  const segmentBase = `model.segments.${segmentIndex}`;

  const mergedResolved = useMemo(() => {
    if (!isVNext || !local) return null;
    const remoteResolved = resolved?.resolved ?? resolved;
    if (!remoteResolved || !Array.isArray(remoteResolved.segments)) return local;
    return {
      ...local,
      ...remoteResolved,
      segments: local.segments.map((s) => ({
        ...s,
        ...(remoteResolved.segments.find((r) => r.id === s.id) ?? {}),
      })),
    };
  }, [isVNext, local, resolved]);

  const issues = useMemo(() => {
    if (!isVNext || !local) return [];
    const source = Array.isArray(resolved?.diagnostics) ? resolved.diagnostics : local.diagnostics;
    return normalizeDesignIssues(source, terms.segment);
  }, [isVNext, local, resolved, terms.segment]);

  const errors = useMemo(
    () => new Map(issues.filter((d) => d.severity === "error").map((d) => [d.path, d])),
    [issues],
  );

  const errorCount = useMemo(() => issues.filter((d) => d.severity === "error").length, [issues]);
  const warnCount = issues.length - errorCount;
  const diagState = errorCount > 0 ? "fail" : warnCount > 0 ? "warn" : "pass";

  const segmentsRef = useRef(segments);
  segmentsRef.current = segments;
  const selectedSegmentIdRef = useRef(selectedSegmentId);
  selectedSegmentIdRef.current = selectedSegmentId;
  const lastConsumedFocusKey = useRef("");

  /** Jump cleanly to a structural tab + segment + collapsible + control `[data-path]`. */
  const jump = useCallback((tabId, rawPath = "") => {
    const normalized = normalizeFocusPath(rawPath);
    const route = normalizeDesignTab(tabId || resolvePanelForPath(normalized));
    const nextTab = route.tab;
    if (normalized) {
      const segMatch = /^model\.segments\.(\d+)/.exec(normalized);
      if (segMatch) {
        const targetSeg = segmentsRef.current[Number(segMatch[1])];
        if (targetSeg) {
          if (targetSeg.id !== selectedSegmentIdRef.current) setFinIndex(0);
          setSelectedSegmentId(targetSeg.id);
          setAssemblyShowDefaults(false);
        }
      } else if (/^model\.(name|reference_datum_m|airframe_envelope|partitions|zones)\b/.test(normalized)) {
        setAssemblyShowDefaults(true);
      }
      if (normalized.includes(".net_skin.")) setWallRegion("net_skin");
      else if (normalized.includes(".rib.")) setWallRegion("rib");
      if (nextTab === "materials") {
        setMaterialsSubTab(resolveMaterialsSubForPath(normalized));
      }
    } else if (tabId) {
      if (nextTab === "materials") setMaterialsSubTab(route.materialsSub);
      if (tabId === "skeleton") setAssemblyShowDefaults(true);
    }
    setActiveTab(nextTab);
    focusSeqRef.current += 1;
    setFocusReq({path: normalized, seq: focusSeqRef.current});
  }, []);

  // Sync active segment selection from BlueprintViewport segment clicks (unless caller explicitly stays in overview)
  useEffect(() => {
    if (!isVNext || !activePart || typeof activePart !== "object") return;
    if (activePart.group === "segments" && activePart.id) {
      const targetSeg = segmentsRef.current.find((s) => String(s.id) === String(activePart.id));
      if (targetSeg) {
        setSelectedSegmentId(targetSeg.id);
        if (!activePart.stayInOverview) {
          setAssemblyShowDefaults(false);
        }
      }
    }
  }, [isVNext, activePart]);

  // Consume external focusPath strictly once per (nonce | path) so manual segment/tab edits never bounce back.
  const focusNonce = focusPath && typeof focusPath === "object" ? focusPath.nonce : undefined;
  const focusPathText = normalizeFocusPath(focusPath);
  useEffect(() => {
    if (!isVNext || !focusPathText) return;
    const token = focusNonce != null ? `${focusNonce}:${focusPathText}` : focusPathText;
    if (token === lastConsumedFocusKey.current) return;
    lastConsumedFocusKey.current = token;
    jump(resolvePanelForPath(focusPathText), focusPathText);
  }, [isVNext, focusNonce, focusPathText, jump]);

  // Reset scroll position to top when manually switching design modes or material sub-tabs
  useEffect(() => {
    if (bodyRef.current && !focusReq?.path) {
      bodyRef.current.scrollTop = 0;
    }
  }, [activeTab, materialsSubTab]);

  // Scroll & focus target `[data-path]` element after tab / segment / collapsible mounts.
  useEffect(() => {
    if (!focusReq?.path || !bodyRef.current) return;
    const root = bodyRef.current;
    const run = () => {
      const nodes = [...root.querySelectorAll("[data-path]")];
      let probe = focusReq.path;
      let target = null;
      while (probe && !target) {
        target =
          nodes.find((el) => el.dataset.path === probe) ??
          nodes.find((el) => el.dataset.path?.startsWith(`${probe}.`));
        probe = probe.split(".").slice(0, -1).join(".");
      }
      if (target) {
        target.scrollIntoView?.({block: "center", inline: "nearest"});
        if (typeof target.focus === "function") target.focus({preventScroll: true});
      }
    };
    if (typeof requestAnimationFrame === "function") {
      const raf = requestAnimationFrame(run);
      return () => cancelAnimationFrame(raf);
    }
    run();
  }, [focusReq, activeTab, segmentIndex, wallRegion]);

  /** Publish an immutable dot-path update up to the parent workbench state. */
  const setField = useCallback(
    (path, value) => {
      if (!project || !onChangeProject) return;
      onChangeProject(put(project, path, value));
    },
    [project, onChangeProject],
  );

  /** Publish a full model replacement atomically (used by InsertFrames & RecomputeStringers). */
  const replaceModel = useCallback(
    (nextModel) => {
      if (!project || !onChangeProject) return;
      onChangeProject({...project, model: nextModel});
    },
    [project, onChangeProject],
  );

  /** Notify parent blueprint of entity pick (including frame_range selections) while updating active segment when relevant. */
  const pickPart = useCallback(
    (group, id, path, extra = null) => {
      if (group === null) {
        onSelectPart?.(null);
        return;
      }
      if (id || extra) {
        onSelectPart?.({
          group,
          id,
          path,
          ...(extra && typeof extra === "object" ? extra : {}),
        });
      }
    },
    [onSelectPart],
  );

  const selectSegment = useCallback(
    (id, path) => {
      if (id && id !== selectedSegmentId) {
        setSelectedSegmentId(id);
        setFinIndex(0);
      }
      if (id) onSelectPart?.({group: "segments", id, path});
    },
    [selectedSegmentId, onSelectPart],
  );

  const handleAddSegment = useCallback(() => {
    if (!model || !onChangeProject) return;
    const firstId = model.frame_stations?.[0]?.id ?? "";
    const lastId = model.frame_stations?.at(-1)?.id ?? firstId;
    const row = makeRow("segments", segments.length);
    row.name = `新${terms.segment} ${segments.length + 1}`;
    row.zone_id = model.zones?.[0]?.id ?? "";
    row.bounds = {start_frame_id: firstId, end_frame_id: lastId, coverage: "full"};
    const next = [...segments, row];
    setField("model.segments", next);
    setDiffOnly(false);
    setFocusReq(null);
    setAssemblyShowDefaults(false);
    setActiveTab("assembly");
    setSelectedSegmentId(row.id);
    setFinIndex(0);
    pickPart("segments", row.id, {path: `model.segments.${next.length - 1}`, label: cleanText(row.name)});
  }, [model, onChangeProject, segments, terms.segment, setField, pickPart]);

  const segmentPlanformBounds = useMemo(
    () => computeSegmentPlanformBounds(segments, model?.frame_stations, local?.frames),
    [segments, model?.frame_stations, local?.frames],
  );

  if (!isVNext) {
    return (
      <LegacyCompatShell
        project={project}
        busy={busy}
        onChangeProject={onChangeProject}
        onConvertToVNext={onConvertToVNext}
        legacyContent={legacyContent}
      />
    );
  }

  const activePartId = extractPartId(activePart);
  const ctx = {
    project,
    model,
    local,
    resolved: mergedResolved,
    busy,
    wide,
    terms,
    issues,
    errors,
    segment,
    segmentIndex,
    segmentBase,
    wallRegion,
    setWallRegion,
    finIndex,
    setFinIndex,
    activePartId,
    focusTarget: focusReq?.path ?? "",
    focusSeq: focusReq?.seq ?? 0,
    set: setField,
    replaceModel,
    pickPart,
    selectSegment,
    jump,
  };

  const materialsIssues = issues.filter((d) => d.tabId === "materials");
  const framesIssues = issues.filter((d) => d.tabId === "frames");
  const skeletonIssues = issues.filter(
    (d) => d.tabId === "assembly" && !/^model\.segments\.\d+/.test(d.path),
  );
  const frameCount = model.frame_stations?.length ?? 0;

  const segmentDisplayNames = useMemo(
    () => buildCleanSegmentLabels(segments, terms.segment),
    [segments, terms.segment],
  );

  let paneTitle = "整机总览";
  let paneBadge = null;
  if (diffOnly && paramIndex.changedEntries.length > 0) {
    paneTitle = "已修改参数";
    paneBadge = String(paramIndex.changedEntries.length);
  } else if (activeTab === "frames") {
    paneTitle = "隔框与长桁";
  } else if (activeTab === "materials") {
    paneTitle = "壁板与材料";
  } else if (!assemblyShowDefaults && segment) {
    paneTitle = segmentDisplayNames[segmentIndex] || `${terms.segment} ${segmentIndex + 1}`;
  }

  return (
    <section
      className="ad-dock"
      data-testid="aircraft-design-dock"
      data-slot="aircraft-design-dock"
      data-active-tab={activeTab}
      data-wide={wide ? "true" : "false"}
      aria-label="机体设计工作台"
    >
      <div className="ad-shell">
        {/* Left-Docked Slim Pure-Icon Hover Menu Rail */}
        <nav className="ad-icon-rail" data-testid="design-icon-rail" aria-label="机体结构导航">
          <div className="ad-rail-group" role="group" aria-label="整机全局配置">
            <span className="ad-rail-section-tag" aria-hidden="true">整机</span>
            <AppTooltip label="整机总览" side="right">
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className={`ad-rail-btn${!diffOnly && activeTab === "assembly" && assemblyShowDefaults ? " is-active" : ""}`}
                data-testid="design-tab-skeleton"
                aria-label="整机总览"
                aria-pressed={!diffOnly && activeTab === "assembly" && assemblyShowDefaults}
                onClick={() => {
                  setDiffOnly(false);
                  setFocusReq(null);
                  setAssemblyShowDefaults(true);
                  setActiveTab("assembly");
                }}
              >
                <IconAxisSkeleton size={17} />
                {skeletonIssues.length > 0 && (
                  <span
                    className={`ad-rail-dot ${skeletonIssues.some((d) => d.severity === "error") ? "is-fail" : "is-warn"}`}
                    aria-hidden="true"
                  />
                )}
              </Button>
            </AppTooltip>

            <AppTooltip label="隔框与长桁" side="right">
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className={`ad-rail-btn${!diffOnly && activeTab === "frames" ? " is-active" : ""}`}
                data-testid="design-tab-frames"
                aria-label="隔框与长桁"
                aria-pressed={!diffOnly && activeTab === "frames"}
                onClick={() => {
                  setDiffOnly(false);
                  setFocusReq(null);
                  setActiveTab("frames");
                }}
              >
                <IconFrameRib size={17} />
                {framesIssues.length > 0 && (
                  <span
                    className={`ad-rail-dot ${framesIssues.some((d) => d.severity === "error") ? "is-fail" : "is-warn"}`}
                    aria-hidden="true"
                  />
                )}
              </Button>
            </AppTooltip>

            <AppTooltip label="壁板与材料" side="right">
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className={`ad-rail-btn${!diffOnly && activeTab === "materials" ? " is-active" : ""}`}
                data-testid="design-tab-materials"
                aria-label="壁板与材料"
                aria-pressed={!diffOnly && activeTab === "materials"}
                onClick={() => {
                  setDiffOnly(false);
                  setFocusReq(null);
                  setActiveTab("materials");
                }}
              >
                <IconWallStack size={17} />
                {materialsIssues.length > 0 && (
                  <span
                    className={`ad-rail-dot ${materialsIssues.some((d) => d.severity === "error") ? "is-fail" : "is-warn"}`}
                    aria-hidden="true"
                  />
                )}
              </Button>
            </AppTooltip>
          </div>

          <Separator className="ad-rail-sep" />

          {/* Dynamic Compartment Planform Icons */}
          <div className="ad-rail-segments" data-testid="design-rail-segments" role="group" aria-label="分舱参数">
            <span className="ad-rail-section-tag" aria-hidden="true">{terms.segment}</span>
            {segments.map((seg, idx) => {
              const [u0, u1] = segmentPlanformBounds[idx] ?? [0, 1];
              const segLabel = segmentDisplayNames[idx] || `${terms.segment} ${idx + 1}`;
              const isSegActive = !diffOnly && activeTab === "assembly" && !assemblyShowDefaults && idx === segmentIndex;
              const segPrefix = `model.segments.${idx}`;
              const segIssues = issues.filter(
                (d) => d.path === segPrefix || d.path.startsWith(`${segPrefix}.`),
              );
              const segHasErr = segIssues.some((d) => d.severity === "error");

              return (
                <AppTooltip
                  key={seg.id ?? idx}
                  label={segLabel}
                  side="right"
                >
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className={`ad-rail-btn ad-rail-seg-btn${isSegActive ? " is-active" : ""}`}
                    data-testid={`design-rail-seg-${seg.id ?? idx}`}
                    aria-label={segLabel}
                    aria-pressed={isSegActive}
                    onClick={() => {
                      setDiffOnly(false);
                      setFocusReq(null);
                      setAssemblyShowDefaults(false);
                      setActiveTab("assembly");
                      selectSegment(seg.id, idx);
                      pickPart("segments", seg.id, {path: segPrefix, label: segLabel});
                    }}
                  >
                    <IconCompartmentPlanform u0={u0} u1={u1} size={22} active={isSegActive} />
                    {segIssues.length > 0 && (
                      <span
                        className={`ad-rail-dot ${segHasErr ? "is-fail" : "is-warn"}`}
                        aria-hidden="true"
                      />
                    )}
                  </Button>
                </AppTooltip>
              );
            })}

            <AppTooltip label="新增舱段" side="right">
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="ad-rail-btn ad-rail-add-btn"
                data-testid="design-rail-add-seg"
                aria-label="新增舱段"
                disabled={busy}
                onClick={handleAddSegment}
              >
                <Plus size={15} aria-hidden="true" />
              </Button>
            </AppTooltip>
          </div>

          {projectPopoverContent && (
            <div className="ad-rail-bottom" role="group" aria-label="机型管理">
              <Separator className="ad-rail-sep" />
              <Popover
                open={onProjectPopoverChange ? projectPopoverOpen : undefined}
                onOpenChange={onProjectPopoverChange}
              >
                <AppTooltip label="机型管理" side="right">
                  <PopoverTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="ad-rail-btn"
                      data-testid="project-actions-trigger"
                      aria-label="机型管理"
                      disabled={busy}
                    >
                      <FolderCog size={16} aria-hidden="true" />
                    </Button>
                  </PopoverTrigger>
                </AppTooltip>
                {projectPopoverContent}
              </Popover>
            </div>
          )}
        </nav>

        {/* Right Main Pane: Compact 36px Header Bar + Scrollable Active Structural View */}
        <div className="ad-main-pane">
          <header className="ad-pane-bar" data-testid="design-pane-bar">
            <div className="ad-pane-title-wrap">
              <h2 className="ad-pane-title" data-testid="design-pane-title">{paneTitle}</h2>
              {paneBadge && (
                <Badge variant="secondary" size="sm">{paneBadge}</Badge>
              )}
            </div>

            <div className="ad-pane-actions">
              {/* Global Parameter Search across all structural panels */}
              <div className="ad-param-search-wrap">
                <Search size={12} className="ad-param-search-icon" aria-hidden="true" />
                <Input
                  type="search"
                  value={searchQuery}
                  data-testid="design-param-search"
                  className="ad-param-search-input"
                  placeholder="搜索参数名 / 符号…"
                  aria-label="全局搜索机体参数"
                  onFocus={() => setSearchOpen(true)}
                  onBlur={() => setTimeout(() => setSearchOpen(false), 160)}
                  onChange={(event) => {
                    setSearchQuery(event.target.value);
                    setSearchOpen(true);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") {
                      setSearchQuery("");
                      setSearchOpen(false);
                    } else if (event.key === "Enter" && searchMatches[0]) {
                      event.preventDefault();
                      const hit = searchMatches[0];
                      setSearchOpen(false);
                      setDiffOnly(false);
                      jump(hit.tabId, hit.path);
                    }
                  }}
                />
                {searchQuery && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    className="ad-param-search-clear"
                    aria-label="清除搜索"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => {
                      setSearchQuery("");
                      setSearchOpen(false);
                    }}
                  >
                    <X size={11} aria-hidden="true" />
                  </Button>
                )}
                {searchOpen && searchQuery.trim().length > 0 && (
                  <div className="ad-search-results" data-testid="design-search-results" role="listbox" aria-label="参数搜索结果">
                    {searchMatches.length > 0 ? searchMatches.map((item) => (
                      <Button
                        key={item.id}
                        type="button"
                        variant="ghost"
                        size="xs"
                        className="ad-search-hit"
                        data-search-path={item.path}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => {
                          setSearchOpen(false);
                          setDiffOnly(false);
                          jump(item.tabId, item.path);
                        }}
                      >
                        <Badge variant="outline" size="sm" className="ad-search-tab-badge">
                          {item.tabLabel}
                        </Badge>
                        <span className="ad-search-hit-label">
                          {item.label}
                          {item.symbol && <small className="ad-search-hit-sym">{item.symbol}</small>}
                        </span>
                        <span className="ad-search-hit-val">
                          {item.currentText}
                          {item.unit ? ` ${item.unit}` : ""}
                        </span>
                      </Button>
                    )) : (
                      <div className="ad-search-empty">未找到匹配参数</div>
                    )}
                  </div>
                )}
              </div>

              {/* Modified-Only Diff Toggle */}
              <AppTooltip label={paramIndex.changedEntries.length ? "查看或撤销未保存的修改" : "当前无未保存修改"} side="bottom">
                <Button
                  type="button"
                  variant={diffOnly ? "secondary" : "outline"}
                  size="xs"
                  className={`ad-diff-toggle ${paramIndex.changedEntries.length ? "has-changes" : ""}`}
                  data-testid="design-diff-toggle"
                  aria-pressed={diffOnly}
                  disabled={!paramIndex.changedEntries.length}
                  onClick={() => setDiffOnly((prev) => !prev)}
                >
                  <ListFilter size={12} aria-hidden="true" />
                  <span>仅看已修改</span>
                  {paramIndex.changedEntries.length > 0 && (
                    <Badge variant="secondary" size="sm" className="ad-diff-count">
                      {paramIndex.changedEntries.length}
                    </Badge>
                  )}
                </Button>
              </AppTooltip>

              {/* Diagnostics Status Badge + Clickable Jump Popover */}
              <Popover open={diagOpen} onOpenChange={setDiagOpen}>
                <PopoverTrigger asChild>
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    className={`ad-diag-btn is-${diagState}`}
                    disabled={!issues.length}
                    data-testid="design-diagnostics-badge"
                    data-state={diagState}
                    aria-label="机体设计诊断状态"
                  >
                    {diagState === "pass" && (
                      <>
                        <CheckCircle2 size={12} aria-hidden="true" />
                        <span>参数正常</span>
                      </>
                    )}
                    {errorCount > 0 && (
                      <span className="ad-diag-err-chip">
                        <Circle size={7} fill="currentColor" aria-hidden="true" />
                        {errorCount} 错误
                      </span>
                    )}
                    {warnCount > 0 && (
                      <span className="ad-diag-warn-chip">
                        <AlertTriangle size={11} aria-hidden="true" />
                        {warnCount} 项未填
                      </span>
                    )}
                  </Button>
                </PopoverTrigger>
                <PopoverContent align="end" className="ad-diag-popover" data-testid="design-diagnostics-list">
                  <div className="ad-diag-popover-head">
                    <strong>参数检查（共 {issues.length} 项）</strong>
                    <span className="ad-muted">点击条目定位到对应参数</span>
                  </div>
                  <div className="ad-diag-items">
                    {issues.map((issue, i) => (
                      <Button
                        key={`${issue.path}-${i}`}
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="ad-diag-item"
                        data-severity={issue.severity}
                        onClick={() => {
                          setDiagOpen(false);
                          jump(issue.tabId, issue.path);
                        }}
                      >
                        <Badge
                          variant="outline"
                          size="sm"
                          className={`ad-status-badge ${issue.severity === "error" ? "is-fail" : "is-warn"}`}
                        >
                          {issue.sectionLabel || TAB_LABEL_BY_ID[issue.tabId]}
                        </Badge>
                        {issue.location && <span className="ad-diag-loc">{issue.location}</span>}
                        <span className="ad-diag-msg">{issue.message}</span>
                      </Button>
                    ))}
                  </div>
                </PopoverContent>
              </Popover>

              {/* Wide Table Expand / Collapse Toggle */}
              {onToggleWide && (
                <AppTooltip label={wide ? "恢复默认宽度" : "展开宽视图"} side="bottom">
                  <Button
                    type="button"
                    variant={wide ? "secondary" : "outline"}
                    size="xs"
                    aria-pressed={Boolean(wide)}
                    aria-label={wide ? "收窄宽表" : "展开宽表"}
                    data-testid="design-wide-toggle"
                    onClick={() => onToggleWide(!wide)}
                  >
                    {wide ? <Minimize2 size={12} aria-hidden="true" /> : <Maximize2 size={12} aria-hidden="true" />}
                    <span>{wide ? "收窄" : "宽表"}</span>
                  </Button>
                </AppTooltip>
              )}
            </div>
          </header>

          {/* Scrollable Active Structural Panel (or Inline Modified-Only Diff View) */}
          <div className="ad-body" ref={bodyRef}>
            {diffOnly && paramIndex.changedEntries.length > 0 && (
              <section className="ad-diff-panel" data-testid="design-diff-panel" aria-label="已修改参数清单">
                <header className="ad-diff-head">
                  <strong>已修改参数（共 {paramIndex.changedEntries.length} 项）</strong>
                  <Button type="button" variant="ghost" size="xs" onClick={() => setDiffOnly(false)}>
                    返回完整参数表
                  </Button>
                </header>
                <Table className="ad-diff-table">
                  <TableHeader>
                    <TableRow>
                      <TableHead>所属面板</TableHead>
                      <TableHead>参数</TableHead>
                      <TableHead>符号</TableHead>
                      <TableHead>原值</TableHead>
                      <TableHead>现值</TableHead>
                      <TableHead>操作</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {paramIndex.changedEntries.map((item) => (
                      <TableRow key={item.id} data-diff-path={item.path}>
                        <TableCell>
                          <Badge variant="outline" size="sm">{item.tabLabel}</Badge>
                        </TableCell>
                        <TableCell>{item.label}</TableCell>
                        <TableCell className="ad-mono">{item.symbol || "—"}</TableCell>
                        <TableCell className="ad-mono ad-muted">
                          {item.baseText}{item.unit ? ` ${item.unit}` : ""}
                        </TableCell>
                        <TableCell className="ad-mono ad-diff-after">
                          {item.currentText}{item.unit ? ` ${item.unit}` : ""}
                        </TableCell>
                        <TableCell>
                          <div className="ad-diff-row-actions">
                            <Button
                              type="button"
                              variant="ghost"
                              size="xs"
                              onClick={() => {
                                setDiffOnly(false);
                                jump(item.tabId, item.path);
                              }}
                            >
                              定位
                            </Button>
                            {item.canRevert && (
                              <Button
                                type="button"
                                variant="ghost"
                                size="xs"
                                disabled={busy}
                                data-revert-path={item.path}
                                onClick={() => setField(
                                  item.revertPath ?? item.path,
                                  item.revertPath ? structuredClone(item.revertValue) : item.baseValue,
                                )}
                              >
                                <RotateCcw size={11} aria-hidden="true" />
                                <span>恢复</span>
                              </Button>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </section>
            )}
            {!diffOnly && activeTab === "assembly" && (
              <SegmentAssemblyPanel
                ctx={ctx}
                showDefaults={assemblyShowDefaults}
                onSelectDefaults={setAssemblyShowDefaults}
                onOpenDetailedWall={() => {
                  setMaterialsSubTab("wall");
                  setActiveTab("materials");
                }}
              />
            )}
            {!diffOnly && activeTab === "frames" && <FramesStringersPanel ctx={ctx} />}
            {!diffOnly && activeTab === "materials" && (
              <div className="ad-materials-hub" data-testid="panel-materials" data-subtab={materialsSubTab}>
                <div className="ad-materials-subbar">
                  <SegmentedControl
                    size="xs"
                    data-testid="materials-subbar"
                    aria-label="壁板与材料子面板"
                    value={materialsSubTab}
                    onValueChange={setMaterialsSubTab}
                    options={[
                      {value: "wall", label: "壁板与材料", testId: "materials-sub-wall"},
                      {value: "floor_glazing", label: "地板、舷窗与内热源", testId: "materials-sub-floor"},
                      {value: "skeleton", label: "温区与隔板", testId: "materials-sub-skeleton"},
                    ]}
                  />
                </div>
                {materialsSubTab === "wall" && <WallPropertiesPanel ctx={ctx} />}
                {materialsSubTab === "floor_glazing" && <FloorGlazingLoadsPanel ctx={ctx} />}
                {materialsSubTab === "skeleton" && <BodySkeletonPanel ctx={ctx} />}
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
