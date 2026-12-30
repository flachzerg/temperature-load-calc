import React, {memo, useMemo, useState} from "react";
import {ArrowRight, BookOpen, ChevronDown, ChevronUp, GitBranch, SlidersHorizontal} from "lucide-react";
import {AppTooltip, Badge, Button, WorkflowSelect} from "../design-system/index.js";
import {Formula} from "./Formula.jsx";
import {
  categoryForModule,
  moduleContributions,
  projectModules,
  strategyFields,
  strategySlotsForModule,
  withStrategy,
} from "./pipelineModel.js";
import {formatValue} from "./values.js";
import "./static-flowchart.css";

/** Format a signed thermal load cleanly in kW (>= 1000 W) or W. @param {number|null|undefined} watts @returns {string} */
function formatSignedHeat(watts) {
  if (!Number.isFinite(watts)) return "—";
  const sign = watts > 0 ? "+" : watts < 0 ? "-" : "";
  const abs = Math.abs(watts);
  if (abs >= 1000) return `${sign}${formatValue(abs / 1000, 2)} kW`;
  return `${sign}${formatValue(abs, 0)} W`;
}

/** Return semantic thermal tone class for a signed heat load. @param {number|null|undefined} watts */
function heatTone(watts) {
  if (!Number.isFinite(watts) || watts === 0) return "neutral";
  return watts > 0 ? "hot" : "cold";
}

/** Map both legacy handoff (`mod_*`) and parametric v3/vNext (`geometry`, `wall`, ...) IDs to canonical slots. */
const CANONICAL_ID = Object.freeze({
  mod_geometry: "mod_geometry",
  geometry: "mod_geometry",
  mod_boundary: "mod_boundary",
  boundary: "mod_boundary",
  mod_wall: "mod_wall",
  wall: "mod_wall",
  mod_floor_endwall: "mod_floor_endwall",
  floor_bulkhead: "mod_floor_endwall",
  mod_glazing_solar: "mod_glazing_solar",
  glazing_solar: "mod_glazing_solar",
  mod_internal: "mod_internal",
  internal: "mod_internal",
  mod_balance: "mod_balance",
  balance: "mod_balance",
});

/** Clean module display number for the 7 core thermal_cabin modules. */
const MODULE_NUM = Object.freeze({
  mod_geometry: "01",
  mod_boundary: "02",
  mod_wall: "03",
  mod_floor_endwall: "04",
  mod_glazing_solar: "05",
  mod_internal: "06",
  mod_balance: "07",
});

/** Full descriptive Chinese labels for tooltips & expanded mode. */
const MODULE_SHORT_LABEL = Object.freeze({
  mod_geometry: "机体尺寸",
  mod_boundary: "环境工况",
  mod_wall: "壁板与隔框",
  mod_floor_endwall: "地板与隔板",
  mod_glazing_solar: "舷窗与日照",
  mod_internal: "人员与设备",
  mod_balance: "总热负荷",
});

/** Crisp 4-char labels for compact 2-line cards in the 45% top-right dual-pane slot. */
const MODULE_COMPACT_LABEL = Object.freeze({
  mod_geometry: "机体尺寸",
  mod_boundary: "环境工况",
  mod_wall: "壁板隔框",
  mod_floor_endwall: "地板隔板",
  mod_glazing_solar: "舷窗日照",
  mod_internal: "人员设备",
  mod_balance: "总热负荷",
});

/** Canonical vNext-1 design focus path for each thermal_cabin module. */
const DESIGN_FOCUS_BY_CANONICAL = Object.freeze({
  mod_geometry: "model.frame_stations",
  mod_boundary: "model.segments",
  mod_wall: "model.segments.0.wall",
  mod_floor_endwall: "model.segments.0.floor",
  mod_glazing_solar: "model.segments.0.windows",
  mod_internal: "model.internal_loads",
  mod_balance: "model.segments",
});

/** Primary workspace tab triggered by clicking each flowchart module. */
const TARGET_TAB_BY_CANONICAL = Object.freeze({
  mod_geometry: "design",
  mod_boundary: "scenarios",
  mod_wall: "design",
  mod_floor_endwall: "design",
  mod_glazing_solar: "design",
  mod_internal: "design",
  n13: "results",
  mod_balance: "results",
});

/** Extract live glazing conduction vs solar split from case sankey sources across v2 and parametric v3/vNext runs. */
function glazingSplit(current) {
  const rows = current?.sankey?.sources;
  if (!Array.isArray(rows)) return null;
  let cond = null;
  let solar = null;
  for (const row of rows) {
    const id = String(row.id || "");
    const val = Number(row.total_w ?? row.value);
    if (!Number.isFinite(val)) continue;
    if (id === "glazing" || id === "windows" || id === "glazing_conduction") cond = (cond ?? 0) + val;
    if (id === "solar" || id === "solar_radiation") solar = (solar ?? 0) + val;
  }
  if (cond === null && solar === null) return null;
  return {cond: cond ?? 0, solar: solar ?? 0};
}

/** Extract per-canonical-module thermal loads from both handoff `moduleContributions` and parametric v3/vNext case fields. */
function resolveThermalMetrics(current, contribs, gSplit) {
  const rows = Array.isArray(current?.sankey?.sources) ? current.sankey.sources : [];
  const sumSources = (matcher) => {
    let sum = 0;
    let found = false;
    for (const row of rows) {
      if (!matcher(row)) continue;
      const val = Number(row.total_w ?? row.value);
      if (Number.isFinite(val)) {
        sum += val;
        found = true;
      }
    }
    return found ? sum : null;
  };

  const wallW = Number.isFinite(current?.wall_w)
    ? current.wall_w
    : Number.isFinite(contribs?.mod_wall?.total_w)
      ? contribs.mod_wall.total_w
      : sumSources((r) => ["skin_band", "frame_stringer", "wall", "ribs"].includes(r.id));

  const floorW = Number.isFinite(current?.floor_bulkhead_w)
    ? current.floor_bulkhead_w
    : Number.isFinite(contribs?.mod_floor_endwall?.total_w)
      ? contribs.mod_floor_endwall.total_w
      : sumSources((r) => ["floor", "endwall", "bulkhead", "floor_bulkhead", "partition"].includes(r.id));

  const glazingTotalW = Number.isFinite(current?.glazing_solar_w)
    ? current.glazing_solar_w
    : gSplit
      ? gSplit.cond + gSplit.solar
      : Number.isFinite(contribs?.mod_glazing_solar?.total_w)
        ? contribs.mod_glazing_solar.total_w
        : null;

  const internalW = Number.isFinite(current?.internal_w)
    ? current.internal_w
    : Number.isFinite(contribs?.mod_internal?.total_w)
      ? contribs.mod_internal.total_w
      : sumSources((r) => ["personnel", "equipment", "internal", "internal_loads"].includes(r.id));

  let structW = null;
  if (Number.isFinite(current?.structural_w)) {
    structW = current.structural_w;
  } else if (Number.isFinite(wallW) || Number.isFinite(floorW)) {
    const glazingCondW = gSplit ? gSplit.cond : (Number.isFinite(glazingTotalW) ? glazingTotalW : 0);
    structW = (wallW ?? 0) + (floorW ?? 0) + glazingCondW;
  } else {
    structW = sumSources((r) => ["skin_band", "frame_stringer", "wall", "ribs", "floor", "endwall", "bulkhead", "glazing", "windows"].includes(r.id));
  }

  return {
    mod_wall: wallW,
    mod_floor_endwall: floorW,
    mod_glazing_solar: glazingTotalW,
    mod_internal: internalW,
    struct_w: structW,
  };
}

/** Crisp 16px Swiss drafting icons for each calculation flow node. @param {{kind: string, size?: number}} props */
function FlowModuleIcon({kind, size = 16}) {
  const common = {
    width: size,
    height: size,
    viewBox: "0 0 18 18",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.45,
    strokeLinecap: "round",
    strokeLinejoin: "round",
    className: "sf-node-icon",
    "aria-hidden": true,
  };
  switch (kind) {
    case "mod_geometry":
      return (
        <svg {...common}>
          <path d="M2.5 11.2C4.2 6.8 8.8 3.6 15.2 2.8c-.8 6.4-4 11-8.4 12.7-1.6.6-3.2.2-4-1-.7-1-.7-2.2-.3-3.3z" />
          <path d="M5.4 8.2l4.4 4.4M8.2 5.4l4.4 4.4M6 12l6-6" />
        </svg>
      );
    case "mod_boundary":
      return (
        <svg {...common}>
          <path d="M5.5 3v7.6a2.3 2.3 0 1 0 2.6 0V3a1.3 1.3 0 0 0-2.6 0z" />
          <path d="M10.5 6.5h4.2a1.3 1.3 0 1 0-1.3-1.3M10.5 9.6h5.2a1.3 1.3 0 1 1-1.3 1.3M10.5 12.6h3.4" />
        </svg>
      );
    case "mod_wall":
      return (
        <svg {...common}>
          <path d="M4.2 3.2l4.2-1.4v12.4l-4.2 1.4V3.2z" />
          <path d="M8.4 3.6l4.6-1.4v12.4l-4.6 1.4" />
          <path d="M10.6 5.2v9.2M6.2 5.4v8.8" strokeDasharray="1.8 1.6" />
        </svg>
      );
    case "mod_floor_endwall":
      return (
        <svg {...common}>
          <path d="M9 3.6L15.4 7.3 9 11 2.6 7.3 9 3.6z" />
          <path d="M2.6 9.8L9 13.5l6.4-3.7" />
          <path d="M5.6 8.2l3.4 2 3.4-2" />
        </svg>
      );
    case "mod_glazing_solar":
      return (
        <svg {...common}>
          <circle cx="5.2" cy="5.2" r="2" />
          <path d="M5.2 1.8v.8M1.8 5.2h.8M2.8 2.8l.6.6M7.6 2.8l-.6.6M2.8 7.6l.6-.6" />
          <path d="M9.4 6.2h5.8v8.4H9.4z" />
          <path d="M11 8.8l2.6-1.4M11 11.4l2.6-1.4" />
        </svg>
      );
    case "mod_internal":
      return (
        <svg {...common}>
          <circle cx="6.6" cy="5.6" r="2.2" />
          <path d="M2.8 14.4c.4-2.4 2-3.8 3.8-3.8 1 0 1.9.3 2.6 1" />
          <circle cx="12.8" cy="12.2" r="1.9" />
          <path d="M12.8 9.2v.9M12.8 14.3v.9M9.8 12.2h.9M14.9 12.2h.9M10.7 10.1l.6.6M14.3 13.7l.6.6M14.9 10.1l-.6.6M11.3 13.7l-.6.6" />
        </svg>
      );
    case "n13":
      return (
        <svg {...common}>
          <path d="M13.6 3.6H4.8l4.8 5.4-4.8 5.4h8.8" />
        </svg>
      );
    case "mod_balance":
      return (
        <svg {...common}>
          <path d="M9 3v11.6M5.8 14.6h6.4M3.4 5.6h11.2" />
          <path d="M5 5.6L3.2 10h3.6L5 5.6zM13 5.6L11.2 10h3.6L13 5.6z" />
        </svg>
      );
    default:
      return (
        <svg {...common}>
          <rect x="3.2" y="3.2" width="11.6" height="11.6" rx="1.8" />
          <path d="M6.2 9h5.6M9 6.2v5.6" />
        </svg>
      );
  }
}

/**
 * Interactive multi-row static calculation flowchart (3 stages x 4 parallel rows).
 * Supports `compact` mode inside the 45% top-right dual-pane slot (zero scrollbar, 2-line clickable
 * navigation tiles driving the 72%-tall main workbench below) as well as full-width mode with inline
 * formula & strategy audit panel.
 *
 * @param {{
 *   draft: object,
 *   catalog?: object|null,
 *   projection?: object|null,
 *   domainId?: string,
 *   generic?: boolean,
 *   compact?: boolean,
 *   current?: object|null,
 *   selected?: string|null,
 *   trace?: object|null,
 *   traceError?: string|null,
 *   stale?: boolean,
 *   busy?: boolean,
 *   collapsed?: boolean,
 *   onToggleCollapsed?: () => void,
 *   onSelectNode?: (nodeId: string) => void,
 *   onActivateModule?: (payload: {canonicalId: string, nodeId: string|null, category: string|null, focusPath: string|null, targetTab: string}) => void,
 *   onHoverNode?: (nodeId: string|null) => void,
 *   onCommitWorkflow?: (nextDraft: object, label?: string) => void,
 *   onOpenInspector?: (nodeId: string, slotId?: string) => void,
 *   onNavigateParamGroup?: (category: string|null, group: string|null, nodeId: string|null, focusPath?: string|null) => void,
 *   onOpenResultsTrace?: (nodeId: string|null) => void,
 *   onOpenOrchestration?: () => void,
 * }} props
 * @returns {React.JSX.Element}
 */
export const StaticFlowchartDock = memo(function StaticFlowchartDock({
  draft,
  catalog,
  projection,
  domainId = "",
  generic = false,
  compact = false,
  current = null,
  selected = null,
  trace = null,
  traceError = null,
  stale = false,
  busy = false,
  collapsed = false,
  onToggleCollapsed,
  onSelectNode,
  onActivateModule,
  onHoverNode,
  onCommitWorkflow,
  onOpenInspector,
  onNavigateParamGroup,
  onOpenResultsTrace,
  onOpenOrchestration,
  primaryActionSlot = null,
}) {
  const [structSelected, setStructSelected] = useState(false);

  const hasLegacyHandoffNodes = useMemo(
    () => Boolean(draft?.nodes?.some((n) => n.type === "structure.skin_band" || n.type === "geometry.layout")),
    [draft],
  );
  const hasParametricCabinNodes = useMemo(
    () => Boolean(draft?.nodes?.some((n) => String(n.type || "").startsWith("parametric."))),
    [draft],
  );
  const isThermalCabin = domainId === "thermal_cabin" || hasLegacyHandoffNodes || hasParametricCabinNodes;

  // Build normalized 3-stage module list for both v2 handoff (projectModules) and v3/vNext parametric_cabin_v1 (projection).
  const thermalStages = useMemo(() => {
    if (!isThermalCabin || !draft) return [];
    if (hasLegacyHandoffNodes) {
      return projectModules(draft, catalog).map((st) => ({
        stage: st.stage,
        title: st.title,
        modules: st.modules.map((m) => ({
          ...m,
          canonicalId: CANONICAL_ID[m.id] || m.id,
        })),
      }));
    }
    const projMods = projection?.modules ?? [];
    const byStage = new Map([[1, []], [2, []], [3, []]]);
    for (const m of projMods) {
      const nodeTypes = m.node_types ?? [];
      const matchedNodes = (draft.nodes ?? []).filter((n) => nodeTypes.includes(n.type));
      const primaryNode = matchedNodes.find((n) => n.type === m.primary) ?? matchedNodes[0] ?? null;
      const canonicalId = CANONICAL_ID[m.id] || m.id;
      const stageNum = Number(m.stage) || 1;
      if (!byStage.has(stageNum)) byStage.set(stageNum, []);
      byStage.get(stageNum).push({
        id: m.id,
        canonicalId,
        title: m.title || m.label || MODULE_SHORT_LABEL[canonicalId] || m.id,
        stage: stageNum,
        nodeId: primaryNode?.id ?? null,
        nodeIds: matchedNodes.map((n) => n.id),
        steps: matchedNodes.map((n) => ({type: n.type, title: n.title || m.title || n.type, nodeId: n.id, available: true})),
        fallbackMetric: m.fallback_metric ?? null,
        dynamic: false,
      });
    }
    return [1, 2, 3].map((stageNum) => ({
      stage: stageNum,
      title: projection?.stages?.find((s) => Number(s.id) === stageNum)?.title || "",
      modules: byStage.get(stageNum) ?? [],
    }));
  }, [isThermalCabin, hasLegacyHandoffNodes, draft, catalog, projection]);

  const contribs = useMemo(
    () => (draft && hasLegacyHandoffNodes ? moduleContributions(current, draft) : {}),
    [current, draft, hasLegacyHandoffNodes],
  );
  const gSplit = useMemo(() => glazingSplit(current), [current]);
  const thermalMetrics = useMemo(
    () => resolveThermalMetrics(current, contribs, gSplit),
    [current, contribs, gSplit],
  );

  const allModules = useMemo(() => thermalStages.flatMap((st) => st.modules), [thermalStages]);
  const structNodeId = useMemo(
    () => draft?.nodes?.find((n) => n.type === "loads.structure")?.id ?? null,
    [draft],
  );

  const activeModule = useMemo(() => {
    if (selected) {
      const hit = allModules.find((m) => m.nodeIds?.includes(selected) || m.nodeId === selected);
      if (hit) return hit;
    }
    return allModules.find((m) => m.canonicalId === "mod_wall") ?? allModules[0] ?? null;
  }, [allModules, selected]);

  const activeSlots = useMemo(() => {
    if (compact || !activeModule || !draft || !isThermalCabin) return [];
    return strategySlotsForModule(activeModule, draft, catalog);
  }, [compact, activeModule, draft, catalog, isThermalCabin]);

  const genericColumns = useMemo(() => {
    if (isThermalCabin) return [];
    const projStages = projection?.stages ?? [];
    const projMods = projection?.modules ?? [];
    if (projStages.length && projMods.length) {
      return projStages.map((st) => ({
        id: String(st.id),
        label: st.title || st.label || String(st.id),
        items: projMods
          .filter((m) => String(m.stage) === String(st.id))
          .map((m) => {
            const matchedNode = draft?.nodes?.find((n) => (m.node_types ?? []).includes(n.type));
            const fallbackKey = m.fallback_metric?.key;
            const rawVal = fallbackKey && current ? current[fallbackKey] : null;
            return {
              id: m.id,
              label: m.title || m.label || matchedNode?.title || m.id,
              nodeId: matchedNode?.id ?? null,
              stage: Number(st.id) || 1,
              metric: Number.isFinite(rawVal)
                ? (m.fallback_metric?.unit === "W" ? formatSignedHeat(rawVal) : `${formatValue(rawVal, 1)} ${m.fallback_metric?.unit || ""}`.trim())
                : "",
              tone: m.fallback_metric?.unit === "W" ? heatTone(rawVal) : "info",
            };
          }),
      }));
    }
    return [
      {
        id: "nodes",
        label: "计算节点",
        items: (draft?.nodes ?? []).map((n) => ({
          id: n.id,
          label: n.title || n.label || n.type,
          nodeId: n.id,
          stage: 1,
          metric: "",
          tone: "neutral",
        })),
      },
    ];
  }, [isThermalCabin, projection, draft, current]);

  const statusInfo = useMemo(() => {
    if (busy) return {label: "计算中", tone: "info"};
    if (stale) return {label: "待重算", tone: "warn"};
    if (!current) return {label: "未计算", tone: "neutral"};
    return {label: "已计算", tone: "pass"};
  }, [busy, stale, current]);

  const totalHeatW = current?.total_w;
  const uaTotal = current?.ua_total_w_k;
  const skinTempC = current?.t_skin_c ?? current?.skin_c ?? current?.outer_temp_c ?? current?.skin_temperature_c ?? current?.resolved?.skin_c;
  const netAreaM2 = current?.net_area_m2 ?? current?.net_skin_area_m2 ?? current?.geometry?.area_net_m2;
  const structHeatW = thermalMetrics.struct_w;

  function pickModule(mod) {
    setStructSelected(false);
    const cid = mod?.canonicalId || mod?.id || "";
    if (onActivateModule) {
      onActivateModule({
        canonicalId: cid,
        nodeId: mod?.nodeId ?? null,
        category: categoryForModule(cid),
        focusPath: DESIGN_FOCUS_BY_CANONICAL[cid] ?? null,
        targetTab: TARGET_TAB_BY_CANONICAL[cid] ?? "design",
      });
      return;
    }
    if (mod?.nodeId) onSelectNode?.(mod.nodeId);
  }

  function pickStructSummary() {
    setStructSelected(true);
    if (onActivateModule) {
      onActivateModule({
        canonicalId: "n13",
        nodeId: structNodeId,
        category: "solver_settings",
        focusPath: null,
        targetTab: "results",
      });
      return;
    }
    if (structNodeId) onSelectNode?.(structNodeId);
  }

  function handleStrategyChange(slot, strategyId) {
    if (!draft || !onCommitWorkflow) return;
    const fields = strategyFields(draft, slot, strategyId);
    if (fields.length > 0 && onOpenInspector) {
      onOpenInspector(slot.nodeId, slot.interface_id);
      return;
    }
    try {
      const next = withStrategy(draft, slot, strategyId, {});
      onCommitWorkflow(next, `切换 ${slot.label || slot.interface_id} 策略`);
    } catch {
      if (onOpenInspector) onOpenInspector(slot.nodeId, slot.interface_id);
    }
  }

  /** Format metric readout for each thermal_cabin module card. */
  function metricForModule(mod) {
    const cid = mod.canonicalId;
    if (cid === "mod_geometry") {
      return {
        text: Number.isFinite(netAreaM2) ? `${formatValue(netAreaM2, 1)} m²` : `${mod.steps?.length || 1} 步`,
        tone: "info",
      };
    }
    if (cid === "mod_boundary") {
      return {
        text: Number.isFinite(skinTempC) ? `${formatValue(skinTempC, 1)} °C` : `${mod.steps?.length || 1} 步`,
        tone: "info",
      };
    }
    if (cid === "mod_glazing_solar" && gSplit) {
      return {
        text: compact
          ? formatSignedHeat(gSplit.cond + gSplit.solar)
          : `${formatSignedHeat(gSplit.cond)} / ${formatSignedHeat(gSplit.solar)}`,
        tone: heatTone(gSplit.cond + gSplit.solar),
      };
    }
    const c = contribs[mod.id];
    if (c && "offset_k" in c) return {text: `${c.offset_k >= 0 ? "+" : ""}${formatValue(c.offset_k, 1)} K`, tone: "info"};
    if (c && "factor" in c) return {text: `×${formatValue(c.factor, 2)}`, tone: "info"};
    const val = cid === "mod_balance"
      ? totalHeatW
      : (thermalMetrics[cid] ?? c?.total_w ?? (mod.fallbackMetric?.key ? current?.[mod.fallbackMetric.key] : null));
    return {text: formatSignedHeat(val), tone: heatTone(val)};
  }

  const stage1Mods = thermalStages[0]?.modules ?? [];
  const stage2Mods = thermalStages[1]?.modules ?? [];
  const balanceMod = thermalStages[2]?.modules?.[0] ?? null;
  const activeModId = structSelected ? "n13" : (activeModule?.canonicalId || activeModule?.id);

  const activeFormulaSummary = useMemo(() => {
    if (compact) return "";
    if (traceError) return traceError;
    if (trace?.formula_text) return trace.formula_text;
    if (trace?.equation) return trace.equation;
    if (trace?.summary) return trace.summary;
    if (structSelected) {
      return Number.isFinite(structHeatW)
        ? `Q_struct = 壁板 + 地板 + 隔板 + 舷窗导热 = ${formatSignedHeat(structHeatW)}`
        : "运行计算后展示结构传热小计过程";
    }
    if (!activeModule) return "选择左侧计算模块查看公式与策略";
    const cid = activeModule.canonicalId;
    if (cid === "mod_geometry") {
      return Number.isFinite(netAreaM2)
        ? `A_net = A_gross − A_window − A_rib = ${formatValue(netAreaM2, 2)} m²`
        : "站位闭合计算蒙皮净面积与框桁截面";
    }
    if (cid === "mod_boundary") {
      return Number.isFinite(skinTempC)
        ? `T_skin = T_env × (1 + 0.2 × f × Ma²) = ${formatValue(skinTempC, 1)} °C`
        : "ISA 大气与气动恢复温度推导";
    }
    if (cid === "mod_balance" && Number.isFinite(totalHeatW)) {
      const uaText = Number.isFinite(uaTotal) ? `，UA = ${formatValue(uaTotal, 1)} W/K` : "";
      return `Q_total = ${formatSignedHeat(totalHeatW)}${uaText}`;
    }
    const val = thermalMetrics[cid] ?? contribs[activeModule.id]?.total_w;
    if (Number.isFinite(val)) {
      return `${MODULE_SHORT_LABEL[cid] || activeModule.title} = ${formatSignedHeat(val)}`;
    }
    return "运行计算后展示当前模块的代入数值与热平衡";
  }, [compact, trace, traceError, structSelected, structHeatW, activeModule, netAreaM2, skinTempC, totalHeatW, uaTotal, thermalMetrics, contribs]);

  const activeCategory = activeModule ? categoryForModule(activeModule.canonicalId || activeModule.id) : null;
  const activeFocusPath = activeModule ? (DESIGN_FOCUS_BY_CANONICAL[activeModule.canonicalId] ?? null) : null;
  const showThermalDag = isThermalCabin && stage1Mods.length > 0 && stage2Mods.length > 0;

  /** Render one thermal module tile (2-line compact tile in top-right dual-pane, 1-line bar in expanded mode). */
  function renderThermalNode(mod, extraClass = "") {
    const metric = metricForModule(mod);
    const cid = mod.canonicalId;
    const isSelected = activeModId === cid;
    const fullLabel = MODULE_SHORT_LABEL[cid] || mod.title;
    const displayLabel = compact ? (MODULE_COMPACT_LABEL[cid] || fullLabel) : fullLabel;
    const tooltipText = compact ? `${MODULE_NUM[cid] || ""} ${fullLabel}（点击直达参数或结果）`.trim() : null;
    const btn = (
      <Button
        key={mod.id}
        type="button"
        variant="ghost"
        size="sm"
        className={`sf-node${compact ? " is-compact" : ""}${isSelected ? " is-selected" : ""}${mod.dynamic ? " is-dynamic" : ""} ${extraClass}`.trim()}
        data-flow-module={cid}
        aria-pressed={isSelected}
        onClick={() => pickModule(mod)}
        onMouseEnter={() => mod.nodeId && onHoverNode?.(mod.nodeId)}
        onMouseLeave={() => onHoverNode?.(null)}
      >
        <FlowModuleIcon kind={cid} size={compact ? 16 : 15}/>
        <span className="sf-node-text">
          <span className="sf-node-head">
            <span className="sf-node-num">{MODULE_NUM[cid] || "+"}</span>
            <span className="sf-node-label">{displayLabel}</span>
          </span>
          <span className={`sf-node-val is-${metric.tone}`}>{metric.text}</span>
        </span>
      </Button>
    );
    return tooltipText ? <AppTooltip key={mod.id} label={tooltipText} side="bottom">{btn}</AppTooltip> : btn;
  }

  return (
    <section
      className={`sf-dock${compact ? " is-compact-pane" : ""}`}
      data-testid="static-flowchart-dock"
      data-compact={String(Boolean(compact))}
      data-collapsed={String(Boolean(collapsed))}
      aria-label="计算流程图"
    >
      <header className="sf-bar">
        <div className="sf-bar-left">
          <strong className="sf-bar-title">计算流程</strong>
          <Badge variant="outline" size="sm" className={`sf-status-badge is-${statusInfo.tone}`}>
            {statusInfo.label}
          </Badge>
          {collapsed && Number.isFinite(totalHeatW) && (
            <span className={`sf-collapsed-metric is-${heatTone(totalHeatW)}`}>
              {formatSignedHeat(totalHeatW)}
            </span>
          )}
        </div>

        <div className="sf-bar-right">
          {primaryActionSlot && <span className="sf-bar-primary">{primaryActionSlot}</span>}
          {!compact && onOpenOrchestration && (
            <AppTooltip label="打开计算流程编辑画布" side="bottom">
              <Button
                type="button"
                variant="outline"
                size="xs"
                className="sf-bar-btn"
                data-testid="open-orchestration-dialog"
                onClick={onOpenOrchestration}
              >
                <GitBranch size={12} aria-hidden="true"/>
                <span>编辑流程</span>
              </Button>
            </AppTooltip>
          )}
          {onToggleCollapsed && (
            <AppTooltip label={collapsed ? "展开计算流程" : "折叠计算流程"} side="bottom">
              <Button
                type="button"
                variant="ghost"
                size="xs"
                className="sf-bar-btn"
                data-testid="toggle-flowchart-dock"
                aria-expanded={!collapsed}
                onClick={onToggleCollapsed}
              >
                {collapsed ? <ChevronDown size={13} aria-hidden="true"/> : <ChevronUp size={13} aria-hidden="true"/>}
              </Button>
            </AppTooltip>
          )}
        </div>
      </header>

      {!collapsed && (
        <div className={`sf-body${compact ? " is-compact" : ""}`}>
          {/* Static Orthogonal Multi-Row DAG */}
          <div className="sf-dag-panel">
            {showThermalDag ? (
              <div className={`sf-dag-grid${compact ? " is-compact" : ""}`} data-testid="static-flowchart-dag">
                {/* Column 1: Stage 1 (2 stacked input tracks) */}
                <div className="sf-stage-col sf-col-s1">
                  {stage1Mods.map((mod) => renderThermalNode(mod))}
                </div>

                {/* Bus 1: Stage 1 -> Stage 2 orthogonal fan-out SVG */}
                <svg className="sf-bus" viewBox="0 0 24 164" preserveAspectRatio="none" aria-hidden="true">
                  <path
                    className={`sf-wire${activeModId === "mod_geometry" || ["mod_wall", "mod_floor_endwall", "mod_glazing_solar"].includes(activeModId) ? " is-hot" : ""}`}
                    d="M 0,54 H 8 V 20 H 24 M 8,54 V 62 H 24 M 8,62 V 102 H 24"
                  />
                  <path
                    className={`sf-wire is-env${activeModId === "mod_boundary" || ["mod_wall", "mod_floor_endwall", "mod_glazing_solar", "mod_internal"].includes(activeModId) ? " is-hot" : ""}`}
                    d="M 0,110 H 15 V 24 H 24 M 15,66 H 24 M 15,106 H 24 M 15,110 V 144 H 24"
                  />
                </svg>

                {/* Column 2: Stage 2 (4 parallel physical branches + dynamic extensions) */}
                <div className="sf-stage-col sf-col-s2">
                  {stage2Mods.map((mod) => renderThermalNode(mod))}
                </div>

                {/* Bus 2: Dual convergence (03+04+05a -> Struct; 05b+06 -> Total Balance) */}
                <svg className="sf-bus" viewBox="0 0 24 164" preserveAspectRatio="none" aria-hidden="true">
                  <path
                    className={`sf-wire is-struct${["mod_wall", "mod_floor_endwall", "mod_glazing_solar", "n13", "mod_balance"].includes(activeModId) ? " is-hot" : ""}`}
                    d="M 0,20 H 9 V 54 H 24 M 0,62 H 9 M 0,100 H 9 V 54"
                  />
                  <path
                    className={`sf-wire is-direct${["mod_glazing_solar", "mod_internal", "mod_balance"].includes(activeModId) ? " is-hot" : ""}`}
                    d="M 0,106 H 16 V 108 H 24 M 0,144 H 16 V 114 H 24"
                  />
                </svg>

                {/* Column 3: Stage 3 (Structural Subtotal -> Total Balance & UA) */}
                <div className="sf-stage-col sf-col-s3">
                  <AppTooltip label="结构传热小计（壁板 + 地板 + 隔板 + 舷窗导热）" side="bottom">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className={`sf-node${compact ? " is-compact" : ""}${activeModId === "n13" ? " is-selected" : ""}`}
                      data-flow-module="n13"
                      aria-pressed={activeModId === "n13"}
                      onClick={pickStructSummary}
                      onMouseEnter={() => structNodeId && onHoverNode?.(structNodeId)}
                      onMouseLeave={() => onHoverNode?.(null)}
                    >
                      <FlowModuleIcon kind="n13" size={compact ? 16 : 15}/>
                      <span className="sf-node-text">
                        <span className="sf-node-head">
                          <span className="sf-node-label">{compact ? "结构小计" : "结构传热小计"}</span>
                        </span>
                        <span className={`sf-node-val is-${heatTone(structHeatW)}`}>{formatSignedHeat(structHeatW)}</span>
                      </span>
                    </Button>
                  </AppTooltip>

                  <div className="sf-s3-connector" aria-hidden="true">
                    <span className="sf-s3-stem"/>
                  </div>

                  {balanceMod && renderThermalNode(balanceMod, "sf-node-total")}
                </div>
              </div>
            ) : (
              <div className="sf-generic-grid" data-testid="static-flowchart-generic">
                {genericColumns.map((col, idx) => (
                  <React.Fragment key={col.id}>
                    {idx > 0 && <ArrowRight size={14} className="sf-generic-arrow" aria-hidden="true"/>}
                    <div className="sf-stage-col">
                      {col.items.map((item) => {
                        const isSelected = Boolean(item.nodeId && item.nodeId === selected);
                        return (
                          <Button
                            key={item.id}
                            type="button"
                            variant="ghost"
                            size="sm"
                            className={`sf-node${isSelected ? " is-selected" : ""}`}
                            aria-pressed={isSelected}
                            onClick={() => {
                              if (onActivateModule) {
                                onActivateModule({
                                  canonicalId: item.id,
                                  nodeId: item.nodeId,
                                  category: null,
                                  focusPath: null,
                                  targetTab: item.stage === 3 ? "results" : item.id === "conditions" ? "scenarios" : "design",
                                });
                              } else if (item.nodeId) {
                                onSelectNode?.(item.nodeId);
                              }
                            }}
                          >
                            <FlowModuleIcon kind={item.id} size={14}/>
                            <span className="sf-node-text">
                              <span className="sf-node-head">
                                <span className="sf-node-label">{item.label}</span>
                              </span>
                              {item.metric && <span className={`sf-node-val is-${item.tone}`}>{item.metric}</span>}
                            </span>
                          </Button>
                        );
                      })}
                    </div>
                  </React.Fragment>
                ))}
              </div>
            )}
          </div>

          {/* Right audit inspector: rendered only in standalone full-width mode (formula details live in Results tab in compact dual-pane mode) */}
          {!compact && (
            <div className="sf-audit-panel" data-testid="flowchart-audit-panel">
              <div className="sf-audit-head">
                <strong className="sf-audit-title">
                  {structSelected
                    ? "结构传热小计"
                    : activeModule
                      ? `${MODULE_NUM[activeModule.canonicalId] ? `${MODULE_NUM[activeModule.canonicalId]} ` : ""}${MODULE_SHORT_LABEL[activeModule.canonicalId] || activeModule.title}`
                      : "计算节点"}
                </strong>
                {!structSelected && activeModule?.steps?.length > 1 && (
                  <span className="sf-audit-count">{activeModule.steps.length} 步</span>
                )}
              </div>

              <div className="sf-formula-box" data-testid="flowchart-formula-summary">
                {!structSelected && !traceError && (trace?.formula_mathml || trace?.formula_text)
                  ? <Formula source={trace}/>
                  : activeFormulaSummary}
              </div>

              {activeSlots.length > 0 && (
                <div className="sf-strat-grid">
                  {activeSlots.slice(0, 2).map((slot) => {
                    const currentVal = draft?.strategies?.[slot.interface_id] ?? slot.strategies?.[0]?.id ?? "";
                    return (
                      <div key={slot.interface_id} className="sf-strat-item">
                        <span className="sf-strat-label">{slot.label || slot.title || slot.interface_id}</span>
                        <WorkflowSelect
                          compact
                          aria-label={slot.label || slot.interface_id}
                          value={currentVal}
                          disabled={busy}
                          options={(slot.strategies ?? []).map((opt) => ({
                            value: opt.id,
                            label: opt.label || opt.title || opt.id,
                          }))}
                          onChange={(val) => handleStrategyChange(slot, val)}
                        />
                      </div>
                    );
                  })}
                </div>
              )}

              <div className="sf-audit-actions">
                {(activeCategory || activeFocusPath) && onNavigateParamGroup && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    className="sf-audit-link"
                    onClick={() => onNavigateParamGroup(activeCategory, null, activeModule?.nodeId ?? null, activeFocusPath)}
                  >
                    <SlidersHorizontal size={12} aria-hidden="true"/>
                    <span>定位参数</span>
                  </Button>
                )}
                {onOpenResultsTrace && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    className="sf-audit-link"
                    onClick={() => onOpenResultsTrace(structSelected ? structNodeId : activeModule?.nodeId ?? null)}
                  >
                    <BookOpen size={12} aria-hidden="true"/>
                    <span>公式详情</span>
                  </Button>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
});
