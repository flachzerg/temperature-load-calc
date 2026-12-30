import React, {useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState} from "react";
import {
  AlertTriangle, ArrowLeft, BookOpen, Bot, ChartBar, CopyPlus, Download,
  GitBranch, Info, Layers, LoaderCircle, Maximize2, Minimize2,
  Play, RotateCcw, Save,
  SlidersHorizontal, Table2, Trash2,
} from "lucide-react";
import {
  Button, Dialog, DialogContent, DialogTitle, PopoverContent,
  SegmentedControl,
} from "./design-system/index.js";
import {getDomainUI} from "./workbench/domainUI";
import {AgentDock, executeAgentPlanApply} from "./workbench/agent/index.js";
import {FleetRail} from "./workbench/production";
import {useResolvedModel} from "./workbench/state/usePreview";
import {
  canUndoTx, canonicalModelSignature, computeDirtyFlags, createHistoryState, extractProjectModel, historyReducer,
  isCurrentTx, isTxCommitted,
} from "./workbench/state/workbenchHistory";
import {HorizontalSplitter} from "./workbench/layout/HorizontalSplitter";
import {LeftSidebarDock} from "./workbench/layout/LeftSidebarDock";
import {VerticalUtilityRail} from "./workbench/layout/VerticalUtilityRail";
import {usePaneResize} from "./workbench/layout/usePaneResize";
import {canSolveLocally, getLocalNodeTrace, solveWorkflowLocally} from "./workbench/engine/solverRuntime.js";
import {ScenarioPackPicker, UnifiedCaseList} from "./workbench/views/UnifiedCaseList";
import {SaveBeforeCalculateDialog} from "./workbench/views/SaveBeforeCalculateDialog";
import {AppTooltip} from "./workbench/ui/AppTooltip";
import {GenericEnvelope, joinResults} from "./workbench/views/GenericDomainPanels";
import {UnifiedModelParameters} from "./workbench/views/UnifiedModelParameters";
import {exportProject, prepareProject, put, resolveEditor} from "./domains/thermal_cabin/editor/editorModel";
import {ExteriorEnvelopeSection, getDomainTerms, suggestVariantName, summarizeDesignChanges} from "./domains/thermal_cabin/design/index.js";
import {WorkflowSelect} from "./workflow/Select";
import {HeatBreakdown as SharedHeatBreakdown} from "./workflow/HeatBreakdown";
import {strategyFieldSpecs} from "./workflow/strategy/strategyModel";
import {BlueprintMini} from "./workflow/Blueprint";
import {request, saveFile} from "./model";
import {Canvas} from "./workflow/Canvas";
import {StaticFlowchartDock} from "./workflow/StaticFlowchartDock";
import {SlidingTabContainer} from "./workflow/TabsBar";
import {adaptParameterCatalog, collectPendingChanges} from "./workflow/parameterDiff";
import {categoryForModule, moduleForNode, projectModules} from "./workflow/pipelineModel";
import {defaultCamera, envelopeExtremes, extremeLabels, joinScenarios} from "./workflow/envelopeModel";
import {EnvelopeMatrix, EnvelopeStage, EnvelopeView as BuiltinEnvelopeView, useEnvelopeController} from "./workflow/Envelope";
import {ParameterPanel} from "./workflow/ParameterPanel";
import {Inspector} from "./workflow/Inspector";
import {displayText} from "./workflow/Formula";
import {CalculationBook} from "./workflow/CalculationBook";
import {formats} from "./workflow/Delivery";
import {arrange, calculationInput, catalogFor, nameOf, normalizeEdges} from "./workflow/graph";
import {formatValue, formatWatts, traceFor} from "./workflow/values";
import "./workflow/workbench.css";
import "./workflow/canvas.css";
import "./workflow/panels.css";
import "./workflow/parameter-panel.css";
import "./workflow/heat-breakdown.css";
import "./workflow/strategy/strategy.css";

/** Serialize one snapshot for the solver, preview, plan and editable JSON. @param {object} project @param {string} scenarioSetId @param {object|null} compare @param {object} extra */
function serializePayload(project, scenarioSetId, compare, extra = {}) {
  const workflow = calculationInput(project.workflow);
  return {
    ...extra,
    project: {...project, workflow},
    workflow,
    scenario_set_id: scenarioSetId,
    comparison_enabled: Boolean(compare),
    ...(compare ? {compare_strategies: compare} : {}),
  };
}

const PHYSICS_SWITCH_DEFAULTS = {
  wall: true, floor: true, partitions: true, glazing_conduction: true, solar_radiation: true,
  internal_radiation: false, personnel: true, equipment: true, anti_icing: false,
  leakage: false, ventilated_gap: false, transient: false,
};
const PHYSICS_METHOD_DEFAULTS = {
  skin_boundary: "handoff_table", exterior_h: "none", interior_h: "direct", air_gap: "handoff_legacy",
  partition: "simple_1d", glazing_optics: "single_transmittance", transient_solver: "lumped_bi_lt_01",
};
const PHYSICS_TRANSIENT_DEFAULTS = {duration_s: 3600, dt_s: 60, spatial_nodes: 12, initial_temp_mode: "steady_start"};

/** Resolve one descriptor entry from either a keyed object or an array schema. @param {object|Array|undefined} entries @param {string} key */
function optionDescriptor(entries, key) {
  return Array.isArray(entries) ? entries.find(item => (item.key ?? item.id ?? item.value) === key) : entries?.[key];
}

/** Expand workflow physics options to their deterministic effective values so round-trip toggles clear stale status.
 * @param {object|undefined} raw @param {object|undefined} schema @param {object[]} [nodes] */
function canonicalWorkflowOptions(raw, schema = {}, nodes = []) {
  const source = raw && typeof raw === "object" ? raw : {};
  const profile = source.profile ?? (source.switches || source.methods || source.transient_config ? "custom" : "handoff_compat");
  const full = profile === "ch3_steady_full" || profile === "ch3_transient";
  const base = full ? profile : "handoff_compat";
  const entry = optionDescriptor(schema?.profiles, base);
  const defaults = entry?.options ?? entry?.defaults ?? schema?.profile_defaults?.[base] ?? entry;
  const switches = Object.fromEntries(Object.keys(PHYSICS_SWITCH_DEFAULTS).map(key => [
    key,
    full ? key !== "transient" || profile === "ch3_transient"
      : optionDescriptor(schema?.switches, key)?.default ?? PHYSICS_SWITCH_DEFAULTS[key],
  ]));
  const methods = Object.fromEntries(Object.keys(PHYSICS_METHOD_DEFAULTS).map(key => [
    key,
    optionDescriptor(schema?.methods, key)?.default ?? PHYSICS_METHOD_DEFAULTS[key],
  ]));
  if (full) {
    Object.assign(methods, {
      skin_boundary: "coupled_balance_3_67",
      exterior_h: "turbulent_plate_3_76p",
      interior_h: "density_corrected_3_71",
      air_gap: profile === "ch3_transient" ? "ventilated_gap_3_36_39" : "textbook_cavity_3_15_20",
      partition: "textbook_edge_fin_3_43",
      glazing_optics: "multilayer_reflection_3_41",
      transient_solver: profile === "ch3_transient" ? "implicit_fdm_profile" : "lumped_bi_lt_01",
    });
  }
  const mergedSwitches = {...switches, ...defaults?.switches, ...source.switches};
  const equipmentNode = nodes.find(node => node.id === "n22" && node.type === "loads.equipment");
  if (equipmentNode && source.switches?.equipment == null) {
    mergedSwitches.equipment = equipmentNode.enabled !== false;
  }
  return {
    switches: mergedSwitches,
    methods: {...methods, ...defaults?.methods, ...source.methods},
    transient_config: {...PHYSICS_TRANSIENT_DEFAULTS, ...defaults?.transient_config, ...source.transient_config},
  };
}

/** Recursively canonicalize plain engineering objects, dropping implicit defaults and disabled wall air-gap placeholders.
 * @param {unknown} value @param {string} [parentKey] */
function canonicalizeEngineering(value, parentKey = "") {
  if (Array.isArray(value)) {
    const items = parentKey === "layers"
      ? value.filter(item => !(item && typeof item === "object" && item.kind === "air_gap" && item.enabled === false))
      : value;
    return items.map(item => canonicalizeEngineering(item));
  }
  if (!value || typeof value !== "object") return value;
  const result = {};
  for (const key of Object.keys(value).sort()) {
    const entry = value[key];
    if (entry === undefined) continue;
    if ((key === "enabled" || key === "project_floor_enabled") && entry === true) continue;
    result[key] = canonicalizeEngineering(entry, key);
  }
  return result;
}

/** Ignore only presentation coordinates, default-equivalent strategy/option omissions and inactive strategy fields when comparing engineering inputs.
 * @param {object} project @param {string} scenarioSetId @param {object|null} compare @param {object} [physicsSchema] */
function signature(project, scenarioSetId, compare, physicsSchema = {}) {
  const input = calculationInput(project.workflow);
  const strategies = {...(input.strategies || {})};
  for (const node of project.workflow?.nodes || []) {
    for (const slot of node.strategy_slots || []) {
      if (!strategies[slot.interface_id] && slot.default_strategy_id) {
        strategies[slot.interface_id] = slot.default_strategy_id;
      }
    }
  }
  const fields = new Map();
  for (const node of project.workflow.nodes) for (const slot of node.strategy_slots || []) {
    for (const option of slot.strategies) for (const {binding} of strategyFieldSpecs(slot, option.id)) {
      if (binding.scope !== "node_config") continue;
      const key = binding.owner_type + "/" + binding.field;
      const active = strategies[slot.interface_id] === option.id ||
        (compare?.interface_id === slot.interface_id && compare.strategy_b === option.id);
      fields.set(key, fields.get(key) || active);
    }
  }
  const normalizedStrategies = Object.fromEntries(Object.keys(strategies).sort().map(key => [key, strategies[key]]));
  const nodes = input.nodes.map(({position, ...node}) => {
    if (!node.config) return node;
    const config = Object.fromEntries(Object.entries(node.config).filter(([key]) => fields.get(node.type + "/" + key) !== false));
    return {...node, config};
  });
  const workflow = {
    ...input,
    strategies: normalizedStrategies,
    nodes,
    options: canonicalWorkflowOptions(input.options, physicsSchema, nodes),
  };
  return JSON.stringify(canonicalizeEngineering([
    project.model ?? project.aircraft,
    project.scenario_sets,
    scenarioSetId,
    workflow,
    compare || null,
  ]));
}

/** Normalize diagnostic field paths so `[0]` subscripts align with `data-path` dot notation. @param {string} raw @returns {string} */
function normalizeDiagnosticPath(raw) {
  return String(raw ?? "").replace(/\[(\d+)\]/g, ".$1");
}

/** Map singular/plural entity types from Agent or Design panels into BlueprintViewport pick groups.
 * @param {string|null|undefined} kind @returns {string|null} */
function mapEntityKindToBlueprintGroup(kind) {
  if (!kind) return null;
  const key = String(kind).toLowerCase();
  const table = {
    frame: "frames",
    frames: "frames",
    segment: "segments",
    segments: "segments",
    bulkhead: "bulkheads",
    bulkheads: "bulkheads",
    partition: "bulkheads",
    partitions: "bulkheads",
    floor: "floors",
    floors: "floors",
    window: "windows",
    windows: "windows",
    stringer: "stringers",
    stringers: "stringers",
    wingbox: "wingbox",
    wing_box: "wingbox",
    cargo: "cargo",
    nonpressurized: "nonpressurized",
    empennage: "empennage",
  };
  return table[key] ?? null;
}

/** Derive a canonical vnext-1 design focus path from a BlueprintViewport or Agent entity selection.
 * @param {object|null|undefined} project @param {string|null} group @param {string|null} id @param {object|null} [meta]
 * @returns {string} */
function resolveFocusPathForPart(project, group, id, meta = null) {
  const model = project?.model;
  if (!model || model.model_version !== "vnext-1") return "";
  const frames = Array.isArray(model.frame_stations) ? model.frame_stations : [];
  const segments = Array.isArray(model.segments) ? model.segments : [];
  const partitions = Array.isArray(model.partitions) ? model.partitions : [];
  const stringerStations = Array.isArray(model.stringer_stations) ? model.stringer_stations : [];
  const targetId = id != null ? String(id) : "";

  if (group === "frames") {
    const idx = frames.findIndex(f => String(f.id) === targetId || String(f.label) === targetId);
    return idx >= 0 ? `model.frame_stations.${idx}` : "model.frame_stations";
  }
  if (group === "segments") {
    const idx = segments.findIndex(s => String(s.id) === targetId);
    return idx >= 0 ? `model.segments.${idx}` : "model.segments";
  }
  if (group === "bulkheads") {
    const idx = partitions.findIndex(p => String(p.id) === targetId);
    return idx >= 0 ? `model.partitions.${idx}` : "model.partitions";
  }
  if (group === "floors") {
    const segId = meta?.segmentId ?? meta?.segment_id ?? "";
    let segIdx = segId ? segments.findIndex(s => String(s.id) === String(segId)) : -1;
    if (segIdx < 0 && targetId) {
      segIdx = segments.findIndex((s, i) => (
        String(s.id) === targetId
        || String(s.floor?.id ?? "") === targetId
        || `floor:${s.id}` === targetId
        || `floor-${s.id}` === targetId
        || `floor-${i}` === targetId
      ));
    }
    if (segIdx < 0) segIdx = segments.findIndex(s => s.floor?.enabled);
    return segIdx >= 0 ? `model.segments.${segIdx}.floor` : "model.floor_enabled";
  }
  if (group === "windows") {
    for (let si = 0; si < segments.length; si++) {
      const wins = segments[si]?.windows ?? [];
      const wi = wins.findIndex(w => String(w.id) === targetId);
      if (wi >= 0) return `model.segments.${si}.windows.${wi}`;
    }
    const segId = meta?.segmentId ?? meta?.segment_id ?? "";
    const segIdx = segId ? segments.findIndex(s => String(s.id) === String(segId)) : 0;
    return segments.length ? `model.segments.${Math.max(0, segIdx)}.windows` : "model.solar_policy";
  }
  if (group === "stringers") {
    const stIdx = stringerStations.findIndex(st => String(st.id) === targetId);
    if (stIdx >= 0) return `model.stringer_stations.${stIdx}`;
    for (let si = 0; si < segments.length; si++) {
      const strs = segments[si]?.stringers ?? [];
      const ji = strs.findIndex(st => String(st.id) === targetId);
      if (ji >= 0) return `model.segments.${si}.stringers.${ji}`;
    }
    return "model.stringer_stations";
  }
  if (group === "wingbox") {
    const segIdx = segments.findIndex(s => s.underfloor_feature === "wingbox_carrythrough" || s.floor?.method === "handoff_wingbox" || s.floor?.enabled);
    return segIdx >= 0 ? `model.segments.${segIdx}.floor.wingbox` : "model.floor_enabled";
  }
  if (group === "cargo") {
    const stripped = targetId.replace(/^cargo:/, "");
    const segId = meta?.segmentId ?? meta?.segment_id ?? stripped;
    const segIdx = segments.findIndex(s => String(s.id) === String(segId));
    return segIdx >= 0 ? `model.segments.${segIdx}` : "model.segments";
  }
  if (group === "nonpressurized") {
    return targetId.includes("nose") ? "model.airframe_envelope.nose_section" : "model.airframe_envelope.tail_section";
  }
  if (group === "empennage") {
    return "model.airframe_envelope.vertical_tail_ref";
  }
  return "";
}

/** Map a workflow graph node type to its primary vnext-1 design path when navigating from the flow canvas.
 * @param {string} nodeType @returns {string} */
function focusPathForWorkflowNode(nodeType) {
  return ({
    "parametric.geometry": "model.frame_stations",
    "geometry.layout": "model.segments",
    "surface.net_area": "model.frame_stations",
    "structure.fin_region": "model.frame_stations",
    "parametric.wall": "model.segments.0.wall",
    "structure.skin_band": "model.segments.0.wall",
    "parametric.floor_bulkhead": "model.segments.0.floor",
    "floor.solve": "model.segments.0.floor",
    "partition.endwall": "model.partitions",
    "parametric.glazing_solar": "model.segments.0.windows",
    "glazing.solve": "model.segments.0.windows",
    "loads.equipment": "model.internal_loads",
    "loads.personnel": "model.internal_loads",
  })[nodeType] || "";
}

/** Increment `model.revision` only on schemas that define a revision property (vNext-1), keeping strict v2/v3 schemas valid.
 * @param {object} sourceProject @param {number} targetRevision @returns {object} */
function bumpProjectRevision(sourceProject, targetRevision) {
  if (!sourceProject || typeof sourceProject !== "object") return sourceProject;
  if (sourceProject.model && (sourceProject.model.model_version === "vnext-1" || Number.isInteger(sourceProject.model.revision))) {
    return {
      ...sourceProject,
      model: {
        ...structuredClone(sourceProject.model),
        revision: targetRevision,
      },
    };
  }
  return structuredClone(sourceProject);
}

/** Cache traces by run and case. A delayed response can never replace a different selection. @param {object} run @param {object} current @param {object} draft */
function useTraces(run, current, draft) {
  const [cache, setCache] = useState({});
  const [errors, setErrors] = useState({});
  const pending = useRef(new Set());
  const key = run?.run_id + "/" + current?.scenario_id;
  const detail = run?.active_case_detail;
  const initial = detail?.scenario_id === current?.scenario_id ? detail?.node_traces : current?.node_traces;
  const traces = current?.pending ? null : cache[key] || initial;
  useEffect(() => { setCache({}); setErrors({}); }, [run]);
  const getTrace = useCallback(async id => {
    const node = draft?.nodes.find(item => item.id === id);
    const token = key + "/" + id;
    if (!node || !current || traceFor(traces, node) || pending.current.has(token) || errors[token]) return;
    if (!run?.run_id || current.pending || (current.graph_overlay && !current.graph_overlay.nodes?.[id])) return;
    pending.current.add(token);
    try {
      if (run?.engine === "thermal-core-ts") {
        const trace = await getLocalNodeTrace(run, current.scenario_id, id);
        if (!trace) throw new Error("未返回当前工况的节点记录");
        setCache(old => ({...old, [key]: {...initial, ...old[key], [id]: trace}}));
      } else {
        const data = await request("/api/workflow/trace", {run_id: run.run_id, scenario_id: current.scenario_id, node_id: id});
        const row = data.cases?.find(item => item.scenario_id === current.scenario_id);
        const trace = traceFor(row?.node_traces, node) || (row?.trace?.node_id === id ? row.trace : null);
        if (!trace) throw new Error("未返回当前工况的节点记录");
        setCache(old => ({...old, [key]: {...initial, ...old[key], ...row.node_traces, [id]: trace}}));
      }
    } catch (cause) { setErrors(old => ({...old, [token]: cause.message})); }
    finally { pending.current.delete(token); }
  }, [current, draft, errors, initial, key, run, traces]);
  return {traces, getTrace, traceError: id => errors[key + "/" + id]};
}

/** Bottom main workbench dock with single-row segmented pill slider (`[机体建模 | 工况包线 | 结果分析 | 计算书]`) and unified CSS Grid results.
 * @param {object} props */
function Dock({
  active = true, domainUI, designLabel, tab, setTab,
  expandedResultCard = null, onToggleResultCard, envelopeContent = null, caseSelectorSlot = null,
  calcbookContent = null,
  rightWide, current, cases,
  stale, draft, designContent, scenariosContent,
  validationErrors, onFocusPath, onFocusDiagnostic, onDismissValidation, select, onHoverHeat,
}) {
  const HeatBreakdown = domainUI.contributionView || SharedHeatBreakdown;
  const TransientView = domainUI.transientView;
  const expanded = Boolean(tab);

  const topTabs = useMemo(() => [
    ["design", designLabel, SlidersHorizontal],
    ["scenarios", "工况包线", Table2],
    ["results", "结果分析", ChartBar],
    ["calcbook", "计算书", BookOpen],
  ], [designLabel]);

  const gridMode = !envelopeContent
    ? "sankey"
    : expandedResultCard === "sankey"
      ? "sankey"
      : expandedResultCard === "envelope"
        ? "envelope"
        : "split";

  return (
    <section
      id={active ? "workflow-sidebar-pane" : undefined}
      className="workflow-dock wb-hero-dock"
      data-testid="workflow-dock"
      aria-label="建模、工况、结果分析与计算书"
      data-expanded={expanded}
      data-wide={rightWide}
    >
      <header className="dock-header dock-header-inline">
        <SlidingTabContainer
          activeKey={tab}
          variant="pill"
          className="dock-tabs dock-tabs-slider"
          role="tablist"
          aria-label="主工作区切换"
        >
          {topTabs.map(([id, title, Icon]) => (
            <Button
              variant="ghost"
              size="sm"
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              aria-expanded={tab === id}
              data-dock-tab={id}
              onClick={() => setTab(id)}
            >
              <Icon size={13}/>
              <span>{title}</span>
              {id === "scenarios" && cases?.length > 0 && (
                <span className="wf-count-badge">{cases.length}</span>
              )}
            </Button>
          ))}
        </SlidingTabContainer>
      </header>

      <div className="dock-content" data-dock-content="design" hidden={tab !== "design"}>
        {validationErrors?.length > 0 && (
          <div className="wb-validation-banner" data-testid="save-validation-banner" role="alert">
            <div className="wb-validation-head">
              <AlertTriangle size={14}/>
              <strong>发现 {validationErrors.length} 项错误，未通过校验，暂不能计算</strong>
              <Button variant="ghost" size="xs" type="button" onClick={onDismissValidation}>忽略提示</Button>
            </div>
            <div className="wb-validation-list">
              {validationErrors.map((item, index) => (
                <Button
                  key={`${item.path || "err"}-${index}`}
                  variant="ghost"
                  size="xs"
                  type="button"
                  className="wb-validation-item"
                  data-validation-path={item.path || ""}
                  onClick={() => (onFocusDiagnostic ? onFocusDiagnostic(item) : onFocusPath?.(item.path))}
                >
                  <span className="wb-validation-path" data-technical="true">{item.path || "model"}</span>
                  <span>{displayText(item.message)}</span>
                </Button>
              ))}
            </div>
          </div>
        )}
        {designContent}
      </div>

      <div className="dock-content" data-dock-content="scenarios" hidden={tab !== "scenarios"}>
        {tab === "scenarios" && validationErrors?.some(item => /^scenario_sets(?:\.|$)/.test(normalizeDiagnosticPath(item.path))) && (
          <div className="wb-validation-banner" data-testid="scenario-validation-banner" role="alert">
            <div className="wb-validation-head">
              <AlertTriangle size={14}/>
              <strong>发现 {validationErrors.length} 项错误，未通过校验，暂不能计算</strong>
              <Button variant="ghost" size="xs" type="button" onClick={onDismissValidation}>忽略提示</Button>
            </div>
            <div className="wb-validation-list">
              {validationErrors.map((item, index) => (
                <Button
                  key={`${item.path || "err"}-${index}`}
                  variant="ghost"
                  size="xs"
                  type="button"
                  className="wb-validation-item"
                  data-validation-path={item.path || ""}
                  onClick={() => (onFocusDiagnostic ? onFocusDiagnostic(item) : onFocusPath?.(item.path))}
                >
                  <span className="wb-validation-path" data-technical="true">{item.path || "scenario_sets"}</span>
                  <span>{displayText(item.message)}</span>
                </Button>
              ))}
            </div>
          </div>
        )}
        {tab === "scenarios" ? scenariosContent : null}
      </div>

      <div className="dock-content wb-results-pane" data-dock-content="results" hidden={tab !== "results"}>
        {tab === "results" && (
          <div className="wb-results-scroll wb-results-grid-wrap" data-results-panel="breakdown" data-viz-mode={gridMode}>
            <div className="wb-results-grid" data-testid="results-grid" data-viz-mode={gridMode}>
              {gridMode !== "envelope" && (
                <div className="wb-results-grid-card wb-results-sankey-card" data-testid="results-sankey-card">
                  {TransientView && <TransientView current={current} stale={stale}/>}
                  {HeatBreakdown && (
                    <HeatBreakdown
                      caseResult={current}
                      draft={draft}
                      caseSelectorSlot={caseSelectorSlot}
                      expanded={expandedResultCard === "sankey"}
                      onToggleExpand={envelopeContent ? () => onToggleResultCard?.("sankey") : null}
                      onSelectNode={(nodeId, port) => {
                        select(nodeId, port);
                        setTab("calcbook");
                      }}
                      onHoverHeat={onHoverHeat}
                    />
                  )}
                </div>
              )}
              {envelopeContent && gridMode !== "sankey" && (
                <div className="wb-results-grid-card wb-results-envelope-card" data-testid="results-envelope-pane">
                  {envelopeContent}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      <div className="dock-content wb-calcbook-pane" data-dock-content="calcbook" hidden={tab !== "calcbook"}>
        {tab === "calcbook" ? calcbookContent : null}
      </div>
    </section>
  );
}

/** Bind registry ports to editable instances and fill in only missing positions. @param {object} graph @param {object[]} entries */
function prepareDraft(graph, entries) {
  const nodes = graph.nodes.map(node => ({enabled: true, ...node, ...entries.find(item => item.type === node.type)}));
  const edges = normalizeEdges(graph.edges || []);
  const draft = {solver: {}, strategies: {}, ...graph, nodes, edges};
  if (nodes.every(node => Number.isFinite(node.position?.x) && Number.isFinite(node.position?.y))) return draft;
  const positions = new Map(arrange(draft).nodes.map(node => [node.id, node.position]));
  return {
    ...draft,
    nodes: nodes.map(node => (
      Number.isFinite(node.position?.x) && Number.isFinite(node.position?.y)
        ? node
        : {...node, position: positions.get(node.id)}
    )),
  };
}

/** Mount one 4-zone flat Bauhaus workbench and retain its unified history, dual dirty flags, and calculation baseline.
 * @param {object} props */
export function WorkflowWorkbench({
  active,
  initialProject,
  preset,
  sessionKey,
  sessions,
  fleetCatalog,
  sharedScenarioLibraries,
  onSummaryChange,
  savedRevision: initialSavedRevision,
  isBuiltInPreset = false,
  onSaveAircraft,
  onSaveAsAircraft,
  onDeleteAircraft = null,
  onPersistScenarioPack = null,
  onDeriveToVNext = null,
  focusRightTab = null,
  agentDock = null,
}) {
  const metadata = useMemo(() => ({...preset, parameter_catalog: adaptParameterCatalog(preset.parameter_catalog)}), [preset]);
  const ui = getDomainUI(preset.domain_id);
  const generic = !metadata.parameter_catalog;
  const projection = metadata.view_projection;
  const Overview = ui.overview;
  const BlueprintViewportSlot = ui.blueprintViewport || null;
  const DesignWorkspaceSlot = ui.designWorkspace || null;
  const ScenarioWorkspaceSlot = ui.scenarioWorkspace || null;
  const EnvelopeView = ui.envelopeView;
  const hasBlueprint = Boolean(BlueprintViewportSlot || Overview || ui.supportsBlueprint);
  const designTabLabel = ui.designTabLabel === "机体设计" || (!ui.designTabLabel && preset.domain_id === "thermal_cabin")
    ? "机体建模"
    : (ui.designTabLabel || "模型建模");

  const [mode, setMode] = useState("studio");
  const [editMode, setEditMode] = useState("engineering");
  const [navigation, setNavigation] = useState(null);
  const [modifiedNodeIds, setModifiedNodeIds] = useState(() => new Set());
  const [envelopeCamera, setEnvelopeCamera] = useState(defaultCamera);
  const [blueprintHover, setBlueprintHover] = useState(null);
  const [activePart, setActivePart] = useState(null);
  const [designFocusPath, setDesignFocusPath] = useState(null);
  const [scenarioFocusDiagnostic, setScenarioFocusDiagnostic] = useState(null);
  const focusPathSeq = useRef(0);
  const [hoverCaseId, setHoverCaseId] = useState(null);
  const [deriving, setDeriving] = useState(false);
  const derivingRef = useRef(false);
  const deriveTokenRef = useRef(0);
  const [selectedPort, setSelectedPort] = useState("");
  const [sidebarTab, setSidebarTab] = useState(() => (
    focusRightTab?.tab === "results" && focusRightTab?.subTab === "trace"
      ? "calcbook"
      : (focusRightTab?.tab ?? "design")
  ));
  const [lastSidebarTab, setLastSidebarTab] = useState("design");
  const [expandedResultCard, setExpandedResultCard] = useState(null);
  const [blueprintExpanded, setBlueprintExpanded] = useState(false);
  const [topSplitPct, setTopSplitPct] = useState(() => {
    try {
      const saved = Number(window.localStorage.getItem("temperature-load:top-dual-ratio"));
      if (Number.isFinite(saved) && saved >= 36 && saved <= 72) return saved;
    } catch {}
    return 55;
  });
  const [topSplitDragging, setTopSplitDragging] = useState(false);
  const topDualRef = useRef(null);
  const [flowchartCollapsed, setFlowchartCollapsed] = useState(false);
  const [orchestrationOpen, setOrchestrationOpen] = useState(false);
  const [focusHero, setFocusHero] = useState(false);
  const [validationDiagnostics, setValidationDiagnostics] = useState([]);
  const [projectMenuOpen, setProjectMenuOpen] = useState(false);
  const [secondaryMenuOpen, setSecondaryMenuOpen] = useState(false);
  const [saveDialogOpen, setSaveDialogOpen] = useState(false);
  const [saveDialogError, setSaveDialogError] = useState("");
  const [trialDraft, setTrialDraft] = useState(false);
  const [exportScope, setExportScope] = useState("envelope");
  const [exportRepCaseId, setExportRepCaseId] = useState("");
  const [solveMeta, setSolveMeta] = useState({elapsedMs: null, engine: null});

  useEffect(() => {
    if (focusRightTab?.tab) {
      const nextTab = focusRightTab.tab === "results" && focusRightTab.subTab === "trace"
        ? "calcbook"
        : focusRightTab.tab;
      setSidebarTab(nextTab);
      setLastSidebarTab(nextTab);
    }
  }, [focusRightTab?.seq, focusRightTab?.tab, focusRightTab?.subTab]);

  useLayoutEffect(() => {
    if (sidebarTab) setLastSidebarTab(sidebarTab);
    setBlueprintHover(null);
  }, [sidebarTab, mode]);

  const [issues, setIssues] = useState({});
  const reportIssue = useCallback(cause => {
    if (cause.nodeId) setIssues(old => ({...old, [cause.nodeId]: cause.message}));
  }, []);
  const clearIssue = useCallback(id => {
    setIssues(old => {
      if (!old[id]) return old;
      const next = {...old};
      delete next[id];
      return next;
    });
  }, []);

  const catalog = useMemo(() => {
    const entries = generic ? metadata.node_catalog : catalogFor(metadata.node_catalog);
    const workflowId = (initialProject ?? preset.default_project).workflow.id;
    return entries.map(entry => (!entry.strategy_slots?.length ? entry : {
      ...entry,
      strategy_slots: entry.strategy_slots.map(slot => ({...slot, workflow_id: workflowId})),
    }));
  }, [metadata, generic, initialProject, preset]);

  const [opened] = useState(() => {
    const cached = sessions.get(sessionKey);
    if (cached?.history?.present) return cached;
    const source = initialProject || preset.default_project;
    const scenarioSetId = initialProject
      ? (source.scenario_sets?.[0]?.id ?? preset.default_scenario_set_id)
      : preset.default_scenario_set_id;
    const project = {...source, workflow: prepareDraft(source.workflow, catalog)};
    const initialHistory = createHistoryState({
      project,
      scenarioSetId,
      compare: null,
      savedModel: structuredClone(extractProjectModel(project)),
      savedRevision: initialSavedRevision ?? project.model?.revision ?? 1,
      label: "载入工程",
    });
    return {baseline: project, history: initialHistory};
  });

  const [history, dispatch] = useReducer(historyReducer, opened.history);
  const {project, scenarioSetId, compare} = history.present;
  const savedModel = history.savedModel;
  const savedRevision = history.savedRevision || 1;
  const nextRevision = savedRevision + 1;
  const draft = project?.workflow;

  const resolveProject = useMemo(
    () => (project?.schema_version === 3 ? {...project, workflow: calculationInput(draft)} : null),
    [project, draft],
  );
  const {resolved, error: resolveError} = useResolvedModel(resolveProject);

  const requestSeq = useRef(0);
  const saveSeqRef = useRef(0);
  const historyRef = useRef(history);
  const currentDocument = useRef(null);
  // Synchronously advance historyRef & currentDocument before React commits batched reducer updates
  // so same-tick compound actions (e.g. onCommitProject -> onSaveAndCalculate) observe the committed txId.
  const dispatchHistory = useCallback((action) => {
    const nextState = historyReducer(historyRef.current, action);
    historyRef.current = nextState;
    currentDocument.current = nextState.present;
    const pinnedAction = (
      action?.type === "push"
      || action?.type === "edit"
      || action?.type === "commit"
      || action?.type === "mark_saved"
      || action?.type === "discard_model_draft"
      || action?.type === "reset"
    )
      ? {...action, txId: action.txId ?? nextState.present?.txId}
      : action;
    dispatch(pinnedAction);
    return nextState;
  }, []);
  useLayoutEffect(() => {
    historyRef.current = history;
    currentDocument.current = history.present;
  }, [history]);

  const [run, setRun] = useState(opened.run ?? null);
  const [lastRunSnapshot, setLastRunSnapshot] = useState(opened.lastRunSnapshot ?? null);
  const [caseId, setCaseId] = useState(opened.caseId ?? "");
  const [selected, setSelected] = useState("");
  const select = useCallback((id, port = "") => { setSelected(id || ""); setSelectedPort(id ? port || "" : ""); }, []);
  const [editor, setEditor] = useState(null);
  const [busy, setBusy] = useState(!opened.run);
  const locked = busy || deriving;
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [pendingOpen, setPendingOpen] = useState(false);

  const selectedScenarioSet = project?.scenario_sets?.find(set => set.id === scenarioSetId) ?? project?.scenario_sets?.[0] ?? null;
  const isSplitEnvelope = preset.domain_id === "thermal_cabin" && EnvelopeView === BuiltinEnvelopeView && Boolean(selectedScenarioSet);

  const {
    workspaceRef, centerRef, collapsed, toggleAgent, toggleFleet,
    centerSplit, agentPane, fleetPane, dragging, style,
  } = usePaneResize({
    active,
    envelope: true,
    rightOpen: false,
    closeRight: () => {},
    hasBlueprint,
    initialTopRatio: 0.29,
    notify: setNotice,
  });

  /** Switch Band 2 workspace tab cleanly without hijacking the top-left aircraft blueprint. */
  const selectWorkspaceTab = useCallback((nextTab) => {
    setSidebarTab(nextTab || "design");
  }, []);

  const viewportCollapsed = centerSplit.splitPreset === "top-collapsed" || centerSplit.splitPreset === "bottom-max";

  useEffect(() => {
    if (hasBlueprint && !viewportCollapsed && focusHero) {
      setFocusHero(false);
    }
  }, [hasBlueprint, viewportCollapsed, focusHero]);

  /** Collapse or restore the top observation strip (dual-pane blueprint+flowchart or generic flowchart) cleanly. */
  const toggleFocusHero = useCallback(() => {
    const next = !(hasBlueprint ? (focusHero || viewportCollapsed) : focusHero);
    setFocusHero(next);
    centerSplit.setSplitPreset(next ? "top-collapsed" : "balanced");
    setFlowchartCollapsed(next);
  }, [hasBlueprint, focusHero, viewportCollapsed, centerSplit]);

  /** Persist top dual-pane horizontal ratio (default 55% Blueprint / 45% Flowchart). */
  const commitTopSplitPct = useCallback((pct, persist = true) => {
    const clamped = Math.round(Math.max(36, Math.min(72, pct)) * 10) / 10;
    setTopSplitPct(clamped);
    if (persist) {
      try {
        window.localStorage.setItem("temperature-load:top-dual-ratio", String(clamped));
      } catch {}
    }
  }, []);

  useLayoutEffect(() => {
    sessions.set(sessionKey, {baseline: opened.baseline, history, run, lastRunSnapshot, caseId});
  }, [sessions, sessionKey, opened, history, run, lastRunSnapshot, caseId]);

  const currentSignature = useMemo(
    () => (project ? signature(project, scenarioSetId, compare, preset?.physics_options_schema) : ""),
    [project, scenarioSetId, compare, preset],
  );
  const dirtyFlags = useMemo(() => computeDirtyFlags({
    project,
    savedModel,
    runSignature: run?.signature ?? null,
    currentSignature,
  }), [project, savedModel, run, currentSignature]);
  const {designDirty, calcStale} = dirtyFlags;
  const stale = Boolean(run) && calcStale;

  const cases = useMemo(() => {
    const inputs = selectedScenarioSet?.scenarios ?? [];
    const rows = run?.scenario_set_id && run.scenario_set_id !== scenarioSetId ? [] : run?.cases ?? [];
    if (!generic) return joinScenarios(inputs, rows);
    const prior = lastRunSnapshot?.project.scenario_sets.find(set => set.id === scenarioSetId)?.scenarios ?? [];
    return joinResults(inputs, prior, rows);
  }, [selectedScenarioSet, scenarioSetId, run, generic, lastRunSnapshot]);

  const current = cases.find(item => item.scenario_id === caseId) ?? cases[0];
  useLayoutEffect(() => {
    if (caseId !== (current?.scenario_id ?? "")) setCaseId(current?.scenario_id ?? "");
  }, [current, caseId]);

  const drawingCase = current && !current.pending && current.scenario_id === run?.active_case_detail?.scenario_id
    ? run.active_case_detail : current;
  const selectedNode = draft?.nodes.find(node => node.id === selected);
  const editing = draft?.nodes.find(node => node.id === editor?.id);
  const {traces, getTrace, traceError} = useTraces(run, current, draft);
  const trace = traceFor(traces, selectedNode);

  useEffect(() => { if (selected) getTrace(selected); }, [selected, getTrace]);
  useEffect(() => { if (selected && !selectedNode) select(""); }, [selected, selectedNode]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 3400);
    return () => clearTimeout(timer);
  }, [notice]);

  /** Focus the first matching `[data-path]` element inside the right design workspace and sync AircraftDesignDock routing.
   * @param {string} rawPath */
  const focusDesignPath = useCallback((rawPath) => {
    setSidebarTab("design");
    const clean = normalizeDiagnosticPath(rawPath);
    if (!clean) return;
    focusPathSeq.current += 1;
    setDesignFocusPath({path: clean, nonce: focusPathSeq.current});
    const locate = () => {
      const pane = document.getElementById("workflow-sidebar-pane");
      if (!pane) return false;
      const items = [...pane.querySelectorAll("[data-path]")];
      let probe = clean;
      let target = null;
      while (probe && !target) {
        target = items.find(el => el.dataset.path === probe)
          ?? items.find(el => el.dataset.path?.startsWith(probe + "."));
        probe = probe.split(".").slice(0, -1).join(".");
      }
      if (!target) return false;
      target.scrollIntoView({block: "center", inline: "nearest"});
      target.focus?.({preventScroll: true});
      return true;
    };
    requestAnimationFrame(() => {
      if (!locate()) {
        setTimeout(() => { locate(); }, 60);
      }
    });
  }, []);

  /** Route any blocking validation diagnostic either to ScenarioWorkbench (`scenario_sets.*`) or AircraftDesignDock.
   * @param {object|string|null|undefined} diagnosticOrPath */
  const focusValidationDiagnostic = useCallback((diagnosticOrPath) => {
    const diag = typeof diagnosticOrPath === "string"
      ? {path: diagnosticOrPath, message: "", severity: "error"}
      : (diagnosticOrPath || null);
    const clean = normalizeDiagnosticPath(diag?.path);
    if (/^scenario_sets(?:\.|$)/.test(clean)) {
      setSidebarTab("scenarios");
      const latestDoc = currentDocument.current?.project
        ? currentDocument.current
        : {project, scenarioSetId, compare};
      const match = /^scenario_sets\.(\d+)(?:\.scenarios\.(\d+))?/.exec(clean);
      if (match && Array.isArray(latestDoc.project?.scenario_sets)) {
        const setIdx = Number(match[1]);
        const targetSet = latestDoc.project.scenario_sets[setIdx];
        if (targetSet?.id && targetSet.id !== latestDoc.scenarioSetId) {
          dispatchHistory({
            type: "push",
            domain: "scenarios",
            label: "定位待修复工况包",
            project: latestDoc.project,
            scenarioSetId: targetSet.id,
            compare: latestDoc.compare,
            uiAnchor: {rightTab: "scenarios", mode},
          });
        }
        if (match[2] != null && Array.isArray(targetSet?.scenarios)) {
          const targetCase = targetSet.scenarios[Number(match[2])];
          if (targetCase?.id) setCaseId(targetCase.id);
        }
      }
      focusPathSeq.current += 1;
      setScenarioFocusDiagnostic({
        ...(diag || {}),
        path: clean,
        nonce: focusPathSeq.current,
      });
      return;
    }
    setScenarioFocusDiagnostic(null);
    focusDesignPath(clean);
  }, [project, scenarioSetId, compare, mode, focusDesignPath]);

  /** Accept only the newest result for the current document. @param {object} source @param {string} setId @param {object|null} comparison @param {string} focus
   * @returns {Promise<{ok: boolean, reason?: string}>} */
  async function calculate(source, setId, comparison, focus) {
    const seq = ++requestSeq.current;
    const saveSeq = saveSeqRef.current;
    setBusy(true); setError(""); setNotice("");
    try {
      const validFocus = focus && source.scenario_sets.find(set => set.id === setId)?.scenarios.some(row => row.id === focus);
      const calcSig = signature(source, setId, comparison, preset?.physics_options_schema);
      let response = null;
      let elapsedMs = null;
      if (!comparison && canSolveLocally(source)) {
        try {
          const t0 = performance.now();
          response = await solveWorkflowLocally(source, {
            scenarioSetId: setId,
            activeCaseId: validFocus ? focus : undefined,
            signature: calcSig,
          });
          elapsedMs = performance.now() - t0;
        } catch {
          response = null;
        }
      }
      if (!response) {
        const t0 = performance.now();
        const payload = serializePayload(source, setId, comparison, validFocus ? {scenario_id: focus, single_case_only: false} : {});
        response = await request("/api/workflow/calculate", payload);
        elapsedMs = performance.now() - t0;
      }
      if (seq !== requestSeq.current || saveSeq !== saveSeqRef.current) {
        return {ok: false, reason: "计算请求已被新操作取代"};
      }
      if (!response.run_id || !response.cases?.length) throw new Error("计算响应缺少运行编号或工况");
      setIssues({});
      setSolveMeta({elapsedMs, engine: response.engine || "python-http"});
      setRun({...response, signature: calcSig});
      setLastRunSnapshot({project: structuredClone(source), scenarioSetId: setId, compare: comparison ? structuredClone(comparison) : null});
      setCaseId(old => (validFocus && response.cases.some(item => item.scenario_id === old) ? old : response.active_case_id || response.cases[0].scenario_id));
      setNotice("计算完成");
      return {ok: true};
    } catch (cause) {
      if (seq !== requestSeq.current || saveSeq !== saveSeqRef.current) {
        return {ok: false, reason: "计算请求已被新操作取代"};
      }
      reportIssue(cause);
      if (cause.nodeId) select(cause.nodeId);
      const reason = "计算失败：" + cause.message;
      setError(reason);
      return {ok: false, reason};
    } finally {
      if (seq === requestSeq.current && saveSeq === saveSeqRef.current) setBusy(false);
    }
  }

  useEffect(() => {
    const documentState = opened.history.present;
    const isIncompleteVnext = documentState.project?.model?.model_version === "vnext-1"
      && (!documentState.project.model.frame_stations?.length || !documentState.project.model.segments?.length);
    if (!opened.run && !isIncompleteVnext && documentState.project?.scenario_sets?.some(set => set.scenarios?.length)) {
      calculate(documentState.project, documentState.scenarioSetId, documentState.compare, opened.caseId);
    } else if (!opened.run) {
      setBusy(false);
    }
    return () => {
      requestSeq.current++;
      saveSeqRef.current++;
      deriveTokenRef.current++;
      derivingRef.current = false;
    };
  }, [opened]);

  /** Validate the current draft model locally and via server resolver before committing vN+1.
   * @param {object} sourceProject
   * @returns {Promise<{valid: boolean, diagnostics: object[], errors: object[]}>} */
  async function validateDraftModel(sourceProject) {
    if (!sourceProject) {
      return {valid: false, diagnostics: [{severity: "error", path: "model", message: "缺少当前工程数据"}], errors: [{severity: "error", path: "model", message: "缺少当前工程数据"}]};
    }

    if (sourceProject.model?.model_version === "vnext-1") {
      const local = resolveEditor(sourceProject);
      const localDiagnostics = (local.diagnostics || []).map(item => ({
        severity: item.severity || "error",
        path: normalizeDiagnosticPath(item.path),
        message: item.message,
        step: item.step,
      }));
      let remoteDiagnostics = null;
      try {
        const prepared = exportProject(sourceProject);
        const report = await request("/api/aircraft/resolve", {project: prepared});
        if (Array.isArray(report?.diagnostics)) {
          remoteDiagnostics = report.diagnostics.map(item => ({
            severity: item.severity || "error",
            path: normalizeDiagnosticPath(item.path),
            message: item.message || "模型字段校验未通过",
            step: item.step,
          }));
        }
        if (report?.valid === false && !(remoteDiagnostics?.some(d => d.severity === "error"))) {
          remoteDiagnostics = [
            ...(remoteDiagnostics || []),
            {severity: "error", path: "model", message: "服务端机体复核未通过"},
          ];
        }
      } catch (cause) {
        remoteDiagnostics = [
          ...localDiagnostics,
          {severity: "error", path: normalizeDiagnosticPath(cause.path || "model"), message: "复核失败：" + cause.message},
        ];
      }
      const merged = remoteDiagnostics ?? localDiagnostics;
      const errors = merged.filter(item => item.severity === "error");
      return {valid: errors.length === 0, diagnostics: merged, errors};
    }

    if (sourceProject.schema_version === 3) {
      try {
        const response = await request("/api/workflow/resolve", {
          project: {...sourceProject, workflow: calculationInput(sourceProject.workflow)},
        });
        if (response?.valid === false) {
          const diags = (response.diagnostics || []).map(item => (
            typeof item === "string"
              ? {severity: "error", path: "model", message: item}
              : {severity: item.severity || "error", path: normalizeDiagnosticPath(item.path || "model"), message: item.message || "模型校验未通过"}
          ));
          const errors = diags.filter(item => item.severity === "error");
          return {valid: errors.length === 0, diagnostics: diags, errors};
        }
      } catch (cause) {
        const err = {severity: "error", path: "model", message: "校验请求失败：" + cause.message};
        return {valid: false, diagnostics: [err], errors: [err]};
      }
    }

    return {valid: true, diagnostics: [], errors: []};
  }

  /** Run validation gate, persist via host callback FIRST, and only after success advance savedModel/savedRevision without clearing undo past.
   * Guarded by `saveSeqRef` so stale responses from superseded save/validate/calculate requests cannot mutate state.
   * @param {{andCalculate?: boolean, saveMode?: "update"|"variant"|"standalone", customName?: string}} [options]
   * @returns {Promise<{ok: boolean, reason?: string}>} */
  async function saveDraftAndMaybeCalculate({andCalculate = false, saveMode, customName} = {}) {
    const latest = currentDocument.current?.project ? currentDocument.current : {project, scenarioSetId, compare};
    if (!latest.project) return {ok: false, reason: "缺少当前工程数据"};
    if (busy) return {ok: false, reason: "当前正在执行保存或计算，请稍后再试"};
    const saveSeq = ++saveSeqRef.current;
    requestSeq.current += 1;
    setProjectMenuOpen(false);
    setSecondaryMenuOpen(false);
    setPendingOpen(false);
    setSaveDialogError("");
    setBusy(true);
    setError("");
    setNotice("");

    const check = await validateDraftModel(latest.project);
    if (saveSeq !== saveSeqRef.current) return {ok: false, reason: "保存请求已被新操作取代"};
    if (!check.valid) {
      setValidationDiagnostics(check.diagnostics);
      setBusy(false);
      setSaveDialogOpen(false);
      const firstError = check.errors[0];
      if (firstError) {
        focusValidationDiagnostic(firstError);
      } else {
        setSidebarTab("design");
      }
      const isScenarioErr = /^scenario_sets(?:\.|$)/.test(normalizeDiagnosticPath(firstError?.path));
      const reason = `发现 ${check.errors.length} 项错误，未通过校验，暂不能计算：`
        + displayText(firstError?.message || (isScenarioErr ? "请检查工况输入参数" : "请检查机体设计参数"));
      setError(reason);
      return {ok: false, reason};
    }

    const effectiveMode = saveMode || (isBuiltInPreset ? "variant" : "update");
    const baseRevision = historyRef.current?.savedRevision || savedRevision;
    const isFreshChild = effectiveMode === "variant" || effectiveMode === "standalone";
    const targetRevision = isFreshChild ? 1 : baseRevision + 1;
    const diffSummary = summarizeDesignChanges(extractProjectModel(latest.project), savedModel);
    const desiredName = customName || (isFreshChild ? suggestVariantName(activeTitle, extractProjectModel(latest.project), savedModel) : undefined);
    let savedProject = bumpProjectRevision(latest.project, targetRevision);
    if (desiredName && savedProject?.model) {
      savedProject = {...savedProject, model: {...savedProject.model, name: desiredName}};
    }

    let persistedRev = targetRevision;
    try {
      const saveResult = await onSaveAircraft?.(savedProject, {
        revision: targetRevision,
        sessionKey,
        isBuiltInPreset,
        mode: effectiveMode,
        name: desiredName,
        changeSummary: diffSummary.summaryText,
      });
      if (saveResult === false || saveResult?.ok === false) {
        throw new Error(saveResult?.error || saveResult?.reason || "保存操作未成功");
      }
      if (saveResult?.revision) persistedRev = saveResult.revision;
      if (saveResult?.project) {
        savedProject = {...saveResult.project, workflow: savedProject.workflow};
      }
    } catch (cause) {
      if (saveSeq !== saveSeqRef.current) return {ok: false, reason: "保存请求已被新操作取代"};
      setBusy(false);
      const reason = "保存机型失败：" + (cause?.message || String(cause));
      setSaveDialogError(reason);
      setError(reason);
      return {ok: false, reason};
    }

    if (saveSeq !== saveSeqRef.current) return {ok: false, reason: "保存请求已被新操作取代"};

    const nextSavedModel = structuredClone(extractProjectModel(savedProject));
    setSaveDialogOpen(false);
    setSaveDialogError("");
    setTrialDraft(false);
    setValidationDiagnostics([]);
    setScenarioFocusDiagnostic(null);
    dispatchHistory({
      type: "mark_saved",
      project: savedProject,
      savedModel: nextSavedModel,
      savedRevision: persistedRev,
    });

    if (andCalculate) {
      const calcRes = await calculate(savedProject, latest.scenarioSetId, latest.compare, caseId);
      if (calcRes && calcRes.ok === false) {
        return {ok: false, reason: calcRes.reason || "计算失败"};
      }
      return {ok: true};
    }

    setBusy(false);
    setNotice(isFreshChild ? `已保存「${desiredName || activeTitle}」` : "已保存");
    return {ok: true};
  }

  /** Run a trial-only calculation directly on the in-memory draft without saving to the aircraft library. */
  async function runTrialCalculationOnly() {
    const latest = currentDocument.current?.project ? currentDocument.current : {project, scenarioSetId, compare};
    if (!latest.project || busy || derivingRef.current) return;
    setSaveDialogOpen(false);
    setSaveDialogError("");
    setProjectMenuOpen(false);
    setSecondaryMenuOpen(false);
    setPendingOpen(false);
    setBusy(true);
    setError("");
    setNotice("");
    const check = await validateDraftModel(latest.project);
    if (!check.valid) {
      setValidationDiagnostics(check.diagnostics);
      setBusy(false);
      if (check.errors[0]) focusValidationDiagnostic(check.errors[0]);
      setError(`校验未通过（${check.errors.length} 项错误）：${displayText(check.errors[0]?.message || "请检查机体设计参数")}`);
      return;
    }
    setValidationDiagnostics([]);
    const calcRes = await calculate(latest.project, latest.scenarioSetId, latest.compare, caseId);
    if (calcRes?.ok !== false) {
      setTrialDraft(true);
      setNotice("计算完成（草稿试算，未写入机型库，可在「机型管理」保存）");
    }
  }

  /** Frictionless primary calculation: validates and runs TS solver directly without blocking modal.
   * Built-in baseline edits compute immediately as a live working draft; explicit save lives on the right utility rail. */
  function handlePrimaryCalculate() {
    if (busy || derivingRef.current) return;
    setPendingOpen(false);
    setProjectMenuOpen(false);
    setSecondaryMenuOpen(false);
    if (designDirty && isBuiltInPreset) {
      runTrialCalculationOnly();
      return;
    }
    if (designDirty && !isBuiltInPreset && onSaveAircraft) {
      saveDraftAndMaybeCalculate({andCalculate: true, saveMode: "update"});
      return;
    }
    const latest = currentDocument.current?.project ? currentDocument.current : {project, scenarioSetId, compare};
    calculate(latest.project, latest.scenarioSetId, latest.compare, caseId);
  }

  /** Explicit save trigger mounted on the right utility rail. */
  function handleExplicitSave() {
    if (busy || derivingRef.current || !designDirty) return;
    if (isBuiltInPreset && onSaveAircraft) {
      setSaveDialogError("");
      setSaveDialogOpen(true);
      return;
    }
    saveDraftAndMaybeCalculate({andCalculate: false, saveMode: "update"});
  }

  /** Clear transient messages on any undoable document operation. @param {object} action */
  function edit(action) {
    if (derivingRef.current) return;
    if (action.type === "undo_tx" && !canUndoTx(historyRef.current, action.txId)) return;
    const curHistory = historyRef.current || history;
    const target = action.project
      ?? (action.type === "undo" || action.type === "undo_tx" ? curHistory.past.at(-1) : action.type === "redo" ? curHistory.future[0] : null)?.project;
    if (action.type !== "discard_model_draft" && !target) return;
    requestSeq.current++;
    saveSeqRef.current++;
    setBusy(false);
    if (target && Object.keys(issues).length) {
      const next = target.workflow;
      const edited = new Set(draft.nodes.filter(n => !next.nodes.some(v => v.id === n.id && v.config === n.config && v.enabled === n.enabled)).map(n => n.id));
      if (project.model !== target.model || project.aircraft !== target.aircraft || draft.edges !== next.edges || draft.strategies !== next.strategies) {
        setIssues({});
      } else {
        for (const id of edited) clearIssue(id);
      }
    }
    setValidationDiagnostics([]);
    setScenarioFocusDiagnostic(null);
    setError("");
    setNotice("");
    setEditor(null);
    setBlueprintHover(null);
    dispatchHistory(action);
  }

  /** Commit a staged document with optional history metadata while preserving comparison unless changed.
   * @param {object} next @param {object|null} [comparison] @param {object} [meta] */
  function commitProject(next, comparison = compare, meta = {}) {
    edit({
      type: "push",
      project: next,
      scenarioSetId,
      compare: comparison,
      domain: meta.domain,
      label: meta.label,
      txId: meta.txId,
      uiAnchor: meta.uiAnchor ?? {rightTab: sidebarTab, mode},
    });
  }

  /** Discard unsaved model changes back to savedModel as an undoable history transaction. */
  function discardModelDraft() {
    setProjectMenuOpen(false);
    setSecondaryMenuOpen(false);
    if (!designDirty || busy || derivingRef.current) return;
    edit({type: "discard_model_draft", label: "放弃未保存修改"});
    setNotice("已恢复到上次保存的状态");
  }

  /** Clone the current draft as a new persisted user aircraft entry in the fleet library.
   * @param {"variant"|"standalone"} [saveMode] */
  async function handleSaveAsNewAircraft(saveMode = "standalone") {
    if (busy || derivingRef.current) return;
    setProjectMenuOpen(false);
    setSecondaryMenuOpen(false);
    const latest = currentDocument.current?.project ? currentDocument.current : {project};
    if (!latest.project) return;
    const diffSummary = summarizeDesignChanges(extractProjectModel(latest.project), savedModel);
    const suggested = suggestVariantName(activeTitle, extractProjectModel(latest.project), savedModel);
    if (onSaveAsAircraft) {
      try {
        await onSaveAsAircraft(structuredClone(latest.project), {
          sourceTitle: activeTitle,
          name: saveMode === "variant" ? suggested : undefined,
          mode: saveMode,
          changeSummary: diffSummary.summaryText,
        });
        setTrialDraft(false);
        setNotice(saveMode === "variant" ? "已保存为改型" : "已另存为独立新机型");
      } catch (cause) {
        setError("另存机型失败：" + (cause?.message || String(cause)));
      }
      return;
    }
    fleetCatalog?.onClone?.();
  }

  /** Open the selected node without changing the viewport, carrying any unsaved quick-editor draft.
   * @param {string} id @param {string} [slot] @param {object|null} [initialDraft] */
  function open(id, slot, initialDraft = null) {
    if (busy || derivingRef.current || !id) return;
    setBlueprintHover(null);
    select(id);
    setEditor({id, slot, initialDraft});
  }

  /** Upgrade a legacy v2 / non-vnext v3 baseline to a clean vnext-1 model via POST /api/aircraft/derive.
   * Resets history cleanly to the derived vnext-1 baseline (empty past/future) so Undo never creates a mixed-schema project.
   * Locks all document edits while deriving and validates source txId/saveSeq before committing (P0-01).
   * @param {object} [sourceOverride] */
  async function convertActiveProjectToVNext(sourceOverride = null) {
    if (busy || deriving || derivingRef.current) return;
    const baseProject = sourceOverride || currentDocument.current?.project || project;
    if (!baseProject) return;
    const saveSeq = ++saveSeqRef.current;
    const sourceTxId = historyRef.current?.present?.txId ?? null;
    const deriveToken = ++deriveTokenRef.current;
    const isSourceCurrent = () => (
      deriveToken === deriveTokenRef.current
      && saveSeq === saveSeqRef.current
      && (historyRef.current?.present?.txId ?? null) === sourceTxId
    );
    requestSeq.current += 1;
    derivingRef.current = true;
    setDeriving(true);
    setEditor(null);
    setError("");
    setNotice("");
    try {
      const cleanSource = {...baseProject, workflow: calculationInput(baseProject.workflow || draft)};
      let derived;
      let matchedPreset = preset;
      let switchedSession = false;
      if (onDeriveToVNext) {
        const upgraded = await onDeriveToVNext(cleanSource, {
          sessionKey,
          scenarioSetId,
          sourceTxId,
          isSourceCurrent,
        });
        if (!isSourceCurrent()) return;
        if (upgraded === null || upgraded?.aborted) return;
        derived = upgraded?.project;
        matchedPreset = upgraded?.preset || preset;
        switchedSession = Boolean(upgraded?.sessionKey && upgraded.sessionKey !== sessionKey);
      } else {
        const data = await request("/api/aircraft/derive", {source_project: cleanSource});
        if (!isSourceCurrent()) return;
        derived = prepareProject(data.project, data.materials);
      }
      if (!derived) throw new Error("服务端未返回转换后的工程");
      if (switchedSession) {
        // Parent switched to a brand-new vnext-1 sessionKey; new workbench mounts with clean baseline & auto-calculates.
        return;
      }
      const nextGeneric = !matchedPreset?.parameter_catalog;
      const rawEntries = matchedPreset?.node_catalog
        ? (nextGeneric ? matchedPreset.node_catalog : catalogFor(matchedPreset.node_catalog))
        : catalog;
      const workflowId = derived.workflow?.id;
      const nextCatalog = rawEntries.map(entry => (!entry.strategy_slots?.length ? entry : {
        ...entry,
        strategy_slots: entry.strategy_slots.map(slot => ({...slot, workflow_id: workflowId})),
      }));
      const preparedDerived = {
        ...derived,
        workflow: prepareDraft(derived.workflow, nextCatalog),
      };
      const nextScenarioSetId = preparedDerived.scenario_sets?.some(set => set.id === scenarioSetId)
        ? scenarioSetId
        : (preparedDerived.scenario_sets?.[0]?.id ?? matchedPreset?.default_scenario_set_id ?? scenarioSetId);
      const rev = Number.isInteger(preparedDerived.model?.revision) && preparedDerived.model.revision > 0
        ? preparedDerived.model.revision
        : 1;
      const derivedSavedModel = structuredClone(extractProjectModel(preparedDerived));
      setIssues({});
      setValidationDiagnostics([]);
      setScenarioFocusDiagnostic(null);
      setEditor(null);
      setBlueprintHover(null);
      setActivePart(null);
      setRun(null);
      setLastRunSnapshot(null);
      dispatchHistory({
        type: "reset",
        domain: "aircraft",
        label: "转换为可编辑机型",
        project: preparedDerived,
        scenarioSetId: nextScenarioSetId,
        compare: null,
        savedModel: derivedSavedModel,
        savedRevision: rev,
        past: [],
        future: [],
        uiAnchor: {rightTab: "design", mode},
      });
      setSidebarTab("design");
      setNotice("已切换到自由编辑模式");
      if (preparedDerived.scenario_sets?.some(set => set.scenarios?.length)) {
        await calculate(preparedDerived, nextScenarioSetId, null, caseId);
      }
    } catch (cause) {
      if (deriveToken === deriveTokenRef.current) {
        setError("转换为可编辑机型失败：" + (cause?.message || String(cause)));
      }
    } finally {
      if (deriveToken === deriveTokenRef.current) {
        derivingRef.current = false;
        setDeriving(false);
      }
    }
  }

  /** Activate a scenario row without forcing the center stage out of 3D envelope view. @param {string} id */
  function selectCase(id) {
    if (id) setCaseId(id);
  }

  /** Switch to a scenario case and pivot back to flow canvas when appropriate. @param {string} id */
  function chooseCase(id) {
    if (cases.some(row => row.scenario_id === id)) setCaseId(id);
    setMode("studio");
  }

  /** Append a new scenario pack and activate it without mutating the aircraft model (calcStale only).
   * @param {{id?: string, name?: string, scenarios: object[]}} newPack */
  function createScenarioPack(newPack) {
    if (!project || !newPack?.scenarios?.length) {
      setNotice("新建工况包至少需要一条工况");
      return;
    }
    const packId = newPack.id || `pack-${crypto.randomUUID().slice(0, 8)}`;
    const packName = String(newPack.name || `工况包 ${(project.scenario_sets?.length ?? 0) + 1}`).trim();
    const created = {id: packId, name: packName, scenarios: structuredClone(newPack.scenarios)};
    const nextProject = {
      ...project,
      scenario_sets: [...(project.scenario_sets ?? []), created],
    };
    edit({
      type: "push",
      domain: "scenarios",
      label: `新建工况包 ${packName}`,
      project: nextProject,
      scenarioSetId: packId,
      compare,
      uiAnchor: {rightTab: "scenarios", mode},
    });
    if (created.scenarios[0]?.id) setCaseId(created.scenarios[0].id);
    if (onPersistScenarioPack) {
      onPersistScenarioPack({
        ...created,
        domain_id: project.domain_id || preset.domain_id || "thermal_cabin",
      }).catch(() => {});
    }
    setNotice(`已新建并保存工况包「${packName}」（${created.scenarios.length} 条工况）`);
  }

  /** Replace only the selected scenario set and reject late imports targeting a superseded revision. @param {object[]} scenarios */
  function commitScenarios(scenarios) {
    if (!scenarios.length) { setNotice("请至少保留一个工况"); return; }
    if (currentDocument.current !== history.present) { setNotice("工程已变更，请重新导入工况"); return; }
    commitProject(
      {
        ...project,
        scenario_sets: project.scenario_sets.map(set => (set.id === scenarioSetId ? {...set, scenarios} : set)),
      },
      compare,
      {domain: "scenarios", label: "更新工况输入"},
    );
  }

  /** Keep a comparison aligned with its active strategy, including parameterized transactions. @param {object} workflow */
  function commitWorkflow(workflow) {
    const slot = compare?.interface_id;
    const strategy = workflow.strategies?.[slot];
    let next = compare;
    if (slot && strategy && strategy !== draft.strategies?.[slot]) {
      next = {...compare, strategy_a: strategy, strategy_b: compare.strategy_b === strategy ? compare.strategy_a : compare.strategy_b};
    }
    commitProject({...project, workflow}, next, {domain: "workflow", label: "编辑计算流程"});
  }

  /** Sync selected node and quiet parameter anchor without forcing a switch away from active analysis panels. @param {string} id @param {string} [port] @param {string} [part] */
  function selectNode(id, port = "", part) {
    select(id, port);
    if (!id) return;
    const node = draft?.nodes.find(n => n.id === id);
    if (!node) return;
    if (project?.model?.model_version === "vnext-1") {
      const nodePath = focusPathForWorkflowNode(node.type);
      if (part) setActivePart({id: part});
      if (nodePath) {
        focusPathSeq.current += 1;
        setDesignFocusPath({path: nodePath, nonce: focusPathSeq.current});
      }
      if (!sidebarTab) setSidebarTab(lastSidebarTab || "design");
      return;
    }
    if (generic) {
      const editorSection = ui.editorSection?.(node.type, part);
      if (editorSection) {
        setNavigation({editorSection, nodeId: id, part, ts: Date.now()});
        setSidebarTab("design");
      } else if (!sidebarTab) {
        setSidebarTab(lastSidebarTab || "results");
      }
      return;
    }
    const category = categoryForModule(moduleForNode(node.type, port));
    if (category) {
      const group = ui.parameterGroup?.(node.type, port) ?? "solver";
      setNavigation({category, group, nodeId: id, part});
    }
    if (!sidebarTab) setSidebarTab(lastSidebarTab || "design");
  }

  /** Open a formula trace in the standalone Calculation Book tab without disturbing parameter filters. @param {string} id @param {string} port */
  function selectStep(id, port = "") {
    select(id, port);
    setSidebarTab("calcbook");
  }

  const undo = history.past.length ? () => edit({type: "undo"}) : undefined;
  const redo = history.future.length ? () => edit({type: "redo"}) : undefined;

  // Global workbench shortcuts: Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y across all panes, respecting native text editing.
  useEffect(() => {
    if (!active || !draft) return;
    /** Respect native text editing, IME composition and open modals. @param {KeyboardEvent} event */
    function keyboard(event) {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.keyCode === 229 ||
        event.target.isContentEditable ||
        event.target.closest?.("input, textarea, select, [contenteditable='true']") ||
        document.querySelector('dialog[open], [aria-modal="true"], [data-testid="strategy-quick-editor"]')
      ) {
        return;
      }
      const key = event.key.toLowerCase();
      if ((event.ctrlKey || event.metaKey) && !event.altKey) {
        if (key === "z" && !event.shiftKey && !locked) {
          undo?.();
        } else if (!locked && ((key === "z" && event.shiftKey) || (key === "y" && !event.shiftKey))) {
          redo?.();
        } else if (!event.shiftKey && !event.metaKey && ["1", "2"].includes(key)) {
          setMode(key === "1" ? "studio" : "envelope");
        } else {
          return;
        }
      } else if (event.altKey && !event.ctrlKey && !event.shiftKey && /^[1-3]$/.test(key)) {
        const tabs = ["design", "scenarios", "results"];
        setSidebarTab(tabs[Number(key) - 1]);
      } else if (!event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
        if (key === "[") toggleFleet();
        else if (key === "]") setSidebarTab(sidebarTab ? null : (lastSidebarTab || "design"));
        else return;
      } else {
        return;
      }
      event.preventDefault();
    }
    window.addEventListener("keydown", keyboard);
    return () => window.removeEventListener("keydown", keyboard);
  });

  /** Export one case or the full envelope with its representative worked example. @param {string} format @param {object} options */
  async function download(format, options) {
    if (!run || calcStale || busy) return;
    const seq = requestSeq.current;
    try {
      let exportRunId = run.run_id;
      if (run.engine === "thermal-core-ts") {
        const latest = currentDocument.current?.project ? currentDocument.current : {project, scenarioSetId, compare};
        const calcPayload = serializePayload(latest.project, latest.scenarioSetId, latest.compare, {});
        const remoteRun = await request("/api/workflow/calculate", calcPayload);
        if (seq !== requestSeq.current) return;
        exportRunId = remoteRun.run_id;
      }
      const payload = {
        run_id: exportRunId,
        format,
        scope: options?.scope || "envelope",
        representative_scenario_id: options?.representativeScenarioId,
      };
      if (payload.scope === "case") payload.scenario_id = current?.scenario_id;
      const file = await request("/api/workflow/export", payload, true);
      if (seq !== requestSeq.current) return;
      saveFile(file, generic ? draft.id + "." + format : formats.find(item => item[0] === format)[3]);
      setNotice("已导出 " + format.toUpperCase());
    } catch (cause) {
      if (seq === requestSeq.current) setError("导出失败：" + cause.message);
    }
  }

  /** Download the editable project JSON independently of result freshness. */
  function saveProjectJson() {
    setProjectMenuOpen(false);
    setSecondaryMenuOpen(false);
    const input = serializePayload(project, scenarioSetId, compare).project;
    saveFile(
      JSON.stringify(input, null, 2) + "\n",
      project.schema_version === 2 ? "thermal-load-project-v2.json" : draft.id + "-v3.json",
    );
    setNotice("已导出可编辑工程 JSON");
  }

  /** Open the interface responsible for the current strategy comparison. */
  function configure() {
    const slot = compare?.interface_id || run?.ab_comparison?.interface_id || ui.defaultComparison;
    const owner = draft.nodes.find(node => node.strategy_slots?.some(item => item.interface_id === slot));
    if (owner) open(owner.id, slot);
    else setNotice("当前工作流中没有对应的策略节点");
  }

  const dockOwnsProjectPopover = Boolean(DesignWorkspaceSlot && project?.model?.model_version === "vnext-1");

  // Project & version actions popover: mounted at the bottom of AircraftDesignDock's left rail (thermal_cabin vnext-1)
  // or falls back to far-right VerticalUtilityRail for generic / legacy domains.
  const railProjectPopoverContent = useMemo(() => (
    <PopoverContent
      side={dockOwnsProjectPopover ? "right" : "left"}
      align={dockOwnsProjectPopover ? "end" : "start"}
      className="wb-secondary-popover"
      data-testid="project-actions-menu"
      aria-label="机型管理"
    >
      <div className="wb-menu-section">
        <div className="wb-menu-heading">
          <strong>机型管理</strong>
        </div>
        {!isBuiltInPreset && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="wb-menu-item"
            data-action="save-only"
            disabled={!designDirty || locked}
            onClick={() => saveDraftAndMaybeCalculate({andCalculate: false, saveMode: "update"})}
          >
            <Save size={14}/>
            <span>仅保存</span>
          </Button>
        )}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="wb-menu-item"
          data-action="save-as-variant"
          disabled={locked}
          onClick={() => handleSaveAsNewAircraft("variant")}
        >
          <GitBranch size={14}/>
          <span>另存为改型</span>
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="wb-menu-item"
          data-action="save-as-new"
          disabled={locked}
          onClick={() => handleSaveAsNewAircraft("standalone")}
        >
          <CopyPlus size={14}/>
          <span>另存为独立新机型</span>
        </Button>
        {designDirty && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="wb-menu-item"
            data-action="trial-only"
            disabled={locked}
            onClick={runTrialCalculationOnly}
          >
            <Play size={14}/>
            <span>仅试算（不保存）</span>
          </Button>
        )}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="wb-menu-item is-warn"
          data-action="discard-draft"
          disabled={!designDirty || locked}
          onClick={discardModelDraft}
        >
          <RotateCcw size={14}/>
          <span>放弃修改并恢复</span>
        </Button>
        {onDeleteAircraft && !isBuiltInPreset && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="wb-menu-item is-warn"
            data-action="delete-aircraft"
            disabled={locked}
            onClick={() => {
              setProjectMenuOpen(false);
              onDeleteAircraft();
            }}
          >
            <Trash2 size={14}/>
            <span>删除当前自定义机型</span>
          </Button>
        )}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          id="save-project"
          className="wb-menu-item"
          data-action="export-json"
          disabled={!draft}
          onClick={saveProjectJson}
        >
          <Download size={14}/>
          <span>导出工程 JSON</span>
        </Button>
      </div>
    </PopoverContent>
  ), [
    dockOwnsProjectPopover, isBuiltInPreset, designDirty, locked, onDeleteAircraft, draft,
    project, scenarioSetId, compare, savedModel, history.present, fleetCatalog, preset,
  ]);

  // Design workspace content: prefer domainUI.designWorkspace, fall back cleanly to UnifiedModelParameters / ParameterPanel.
  const designResolved = useMemo(() => (
    validationDiagnostics.length
      ? {...(resolved || {}), diagnostics: validationDiagnostics}
      : resolved
  ), [resolved, validationDiagnostics]);

  const designContent = useMemo(() => {
    if (!project) return null;
    const fallbackDesignContent = generic ? (
      <UnifiedModelParameters
        project={project}
        catalog={metadata}
        resolved={resolved}
        current={drawingCase}
        busy={locked}
        editors={ui.entityEditors}
        navigation={navigation}
        onChange={next => commitProject(next, compare, {domain: "aircraft", label: "编辑模型参数"})}
      />
    ) : (
      <ParameterPanel
        catalog={metadata.parameter_catalog}
        project={project}
        baselineProject={preset.default_project}
        initialProject={opened.baseline}
        {...{busy: locked, navigation}}
        onHover={setBlueprintHover}
        onModifiedNodes={setModifiedNodeIds}
        onEditProject={next => commitProject(next, compare, {domain: "aircraft", label: "编辑机体参数"})}
        onImportResult={(updatedProject, updatedWorkflow) => {
          if (currentDocument.current !== history.present) {
            setNotice("工程已变更，请重新导入参数");
            return;
          }
          commitProject(
            {...updatedProject, workflow: prepareDraft(updatedWorkflow, catalog)},
            compare,
            {domain: "aircraft", label: "导入机体参数"},
          );
        }}
        onOpenFormula={selectStep}
        notify={setNotice}
      />
    );
    if (DesignWorkspaceSlot) {
      const handleDesignChange = (next, meta) => commitProject(next, compare, {
        domain: "aircraft",
        label: meta?.label || "编辑机体设计",
        uiAnchor: meta?.uiAnchor,
      });
      return (
        <DesignWorkspaceSlot
          project={project}
          savedModel={savedModel}
          catalog={metadata}
          resolved={designResolved}
          current={drawingCase}
          busy={busy || deriving}
          diagnostics={validationDiagnostics}
          navigation={navigation}
          activePart={activePart}
          focusPath={designFocusPath}
          wide={true}
          projectPopoverOpen={projectMenuOpen}
          onProjectPopoverChange={setProjectMenuOpen}
          projectPopoverContent={railProjectPopoverContent}
          onChangeProject={handleDesignChange}
          onChange={handleDesignChange}
          onSelectPart={part => {
            if (!part) { setActivePart(null); return; }
            if (part?.id || part?.group === "frame_range") {
              setActivePart({
                group: part.group ?? null,
                id: part.id ?? null,
                path: part.path,
                ...(part.stayInOverview ? {stayInOverview: true} : {}),
                ...(part.rangeStartId != null ? {rangeStartId: part.rangeStartId} : {}),
                ...(part.rangeEndId != null ? {rangeEndId: part.rangeEndId} : {}),
                ...(Array.isArray(part.frameIds) ? {frameIds: part.frameIds} : {}),
              });
            }
          }}
          onConvertToVNext={convertActiveProjectToVNext}
          onFocusPath={focusDesignPath}
          legacyContent={fallbackDesignContent}
        />
      );
    }
    return fallbackDesignContent;
  }, [
    DesignWorkspaceSlot, generic, metadata, preset, history.present, designResolved, resolved, drawingCase,
    busy, deriving, navigation, catalog, issues, ui.entityEditors, validationDiagnostics, focusDesignPath,
    activePart, designFocusPath, toggleFocusHero, projectMenuOpen, railProjectPopoverContent,
  ]);

  const count = cases.length;
  const core = useMemo(() => new Set(preset?.default_project?.workflow?.nodes?.map(node => node.id) || []), [preset]);
  const canEditTopology = !generic && editMode === "orchestration";
  const customized = useMemo(() => {
    const base = preset?.default_project?.workflow;
    if (!draft || !base) return false;
    const baseNodes = new Set(base.nodes.map(node => node.id));
    const baseEdges = new Set(base.edges.map(edge => edge.from + "->" + edge.to));
    return draft.nodes.length !== base.nodes.length || draft.edges.length !== base.edges.length ||
      draft.nodes.some(node => !baseNodes.has(node.id)) || draft.edges.some(edge => !baseEdges.has(edge.from + "->" + edge.to));
  }, [draft, preset]);

  const highlightedNodeIds = useMemo(() => new Set(
    blueprintHover?.nodeId && ["param", "blueprint", "heat"].includes(blueprintHover.source) ? [blueprintHover.nodeId] : [],
  ), [blueprintHover]);

  const pendingChanges = useMemo(() => {
    if (!stale || !metadata?.parameter_catalog || !project) return [];
    const baseline = lastRunSnapshot?.project || preset?.default_project;
    return collectPendingChanges({
      catalog: metadata.parameter_catalog,
      nodeCatalog: catalog,
      project,
      baselineProject: baseline,
      scenarioSetId,
      baselineScenarioSetId: lastRunSnapshot?.scenarioSetId || scenarioSetId,
      compare,
      baselineCompare: lastRunSnapshot?.compare ?? null,
    });
  }, [stale, metadata, catalog, project, lastRunSnapshot, preset, scenarioSetId, compare]);

  const effectiveModifiedNodeIds = useMemo(() => {
    const ids = new Set(modifiedNodeIds);
    for (const change of pendingChanges) {
      if (change.nodeId) ids.add(change.nodeId);
      if (Array.isArray(change.nodeIds)) {
        for (const nid of change.nodeIds) ids.add(nid);
      }
    }
    return ids;
  }, [modifiedNodeIds, pendingChanges]);
  const tracked = useMemo(() => new Set([...highlightedNodeIds, ...effectiveModifiedNodeIds]), [highlightedNodeIds, effectiveModifiedNodeIds]);

  useEffect(() => {
    if (!stale || !pendingChanges.length) setPendingOpen(false);
  }, [stale, pendingChanges.length]);

  /** Jump directly to a pending parameter, strategy, node or scenario edit from the pending changes list. @param {object} item */
  function inspectPendingChange(item) {
    if (!item) return;
    setPendingOpen(false);
    if (item.kind === "scenario") {
      setSidebarTab("scenarios");
      return;
    }
    if (item.kind === "strategy" && item.nodeId) {
      open(item.nodeId, item.slotId);
      return;
    }
    if (item.kind === "param") {
      if (item.nodeId) select(item.nodeId);
      setSidebarTab("design");
      if (item.category && item.group) {
        setNavigation({category: item.category, group: item.group, nodeId: item.nodeId, ts: Date.now()});
      }
      return;
    }
    if (item.nodeId) selectNode(item.nodeId);
  }

  useEffect(() => {
    if (!onSummaryChange || !sessionKey) return;
    const metric = projection?.metrics?.[0];
    const metricKey = metric?.key || "total_w";
    const rawVal = drawingCase?.[metricKey];
    const badgeText = Number.isFinite(rawVal)
      ? (!metric || metric.unit === "W" ? formatWatts(rawVal) : formatValue(rawVal, 2) + (metric.unit ? " " + metric.unit : ""))
      : "";
    const solved = cases.filter(row => !row.pending && Number.isFinite(row[metricKey]));
    const envelopeRange = solved.length ? {
      cold: solved.reduce((best, row) => (row[metricKey] < best[metricKey] ? row : best), solved[0]),
      hot: solved.reduce((best, row) => (row[metricKey] > best[metricKey] ? row : best), solved[0]),
      count: solved.length,
    } : null;
    onSummaryChange(sessionKey, {
      current: drawingCase,
      stale,
      revision: savedRevision,
      designDirty,
      badgeText,
      expectedCount: cases.length,
      envelopeRange,
    });
  }, [onSummaryChange, sessionKey, drawingCase, stale, savedRevision, designDirty, projection, cases]);

  const railExtremes = useMemo(() => (!generic ? envelopeExtremes(cases) : run?.envelope_summary?.extremes || {}), [generic, cases, run]);
  const railExtremeLabels = useMemo(() => (
    !generic ? extremeLabels : Object.fromEntries((projection?.extremes || []).map(item => [item.id, item.label]))
  ), [generic, projection]);

  const domainLibraries = useMemo(() => {
    const domainId = project?.domain_id || preset.domain_id;
    const own = project?.scenario_sets ?? [];
    const ownIds = new Set(own.map(set => set.id));
    const shared = (sharedScenarioLibraries?.get(domainId) ?? []).filter(set => !ownIds.has(set.id));
    return [...own.map(set => ({...set, own: true})), ...shared.map(set => ({...set, own: false}))];
  }, [project, preset.domain_id, sharedScenarioLibraries]);

  /** Switch to a local or compatible cross-aircraft scenario package with strict domain compatibility. @param {string} targetId */
  function selectScenarioLibrary(targetId) {
    if (!project || targetId === scenarioSetId) return;
    const existing = project.scenario_sets.find(set => set.id === targetId);
    if (existing) {
      edit({type: "push", domain: "scenarios", label: "切换工况包", project, scenarioSetId: targetId, compare});
      if (!designDirty) calculate(project, targetId, compare);
      return;
    }
    const external = domainLibraries.find(set => set.id === targetId);
    if (!external) return;
    const cleanSet = {id: external.id, name: external.name, scenarios: structuredClone(external.scenarios)};
    const nextProject = {...project, scenario_sets: [...project.scenario_sets, cleanSet]};
    edit({type: "push", domain: "scenarios", label: "应用公共工况包", project: nextProject, scenarioSetId: targetId, compare});
    if (!designDirty) calculate(nextProject, targetId, compare);
  }

  const packProps = useMemo(
    () => ({libraries: domainLibraries, scenarioSetId, busy, onSwitch: selectScenarioLibrary}),
    [domainLibraries, scenarioSetId, busy],
  );
  const packPicker = <ScenarioPackPicker {...packProps}/>;

  const priorScenarios = useMemo(() => (
    generic ? lastRunSnapshot?.project.scenario_sets.find(set => set.id === scenarioSetId)?.scenarios ?? [] : null
  ), [generic, lastRunSnapshot, scenarioSetId]);

  const envelopeController = useEnvelopeController({
    scenarioSet: isSplitEnvelope ? selectedScenarioSet : null,
    result: isSplitEnvelope ? run : null,
    priorInputs: isSplitEnvelope ? priorScenarios : null,
    currentCaseId: current?.scenario_id,
    camera: envelopeCamera,
    onCameraChange: setEnvelopeCamera,
    stale: calcStale,
    busy: locked,
    onCommitScenarios: commitScenarios,
    onRecalculate: handlePrimaryCalculate,
    onPivot: selectCase,
    onUndo: undo,
    onRedo: redo,
    showUndoRedo: false,
    full: false,
    onFullChange: () => {},
  });

  const syncedEnvelopeController = useMemo(() => ({
    ...envelopeController,
    hover: hoverCaseId ?? envelopeController.hover,
    hoverPoint: id => {
      envelopeController.hoverPoint(id);
      setHoverCaseId(id);
    },
    setHover: id => {
      envelopeController.setHover(id);
      setHoverCaseId(id);
    },
  }), [envelopeController, hoverCaseId]);

  const needScenariosContent = sidebarTab === "scenarios" || !fleetCatalog;
  const scenariosContent = useMemo(() => {
    if (!needScenariosContent) return null;
    if (ScenarioWorkspaceSlot) {
      return (
        <ScenarioWorkspaceSlot
          project={project}
          scenarioSet={selectedScenarioSet}
          scenarioSetId={scenarioSetId}
          cases={cases}
          current={drawingCase}
          result={run}
          run={run}
          activeCaseId={current?.scenario_id ?? null}
          hoverCaseId={null}
          stale={calcStale}
          busy={locked}
          wide={true}
          libraries={domainLibraries}
          onSelectPack={selectScenarioLibrary}
          onSwitchLibrary={selectScenarioLibrary}
          onCommitScenarios={commitScenarios}
          onCreatePack={createScenarioPack}
          onSelectCase={selectCase}
          onChooseCase={chooseCase}
          onHoverCase={undefined}
          onRecalculate={handlePrimaryCalculate}
          focusDiagnostic={scenarioFocusDiagnostic}
        />
      );
    }
    if (isSplitEnvelope) {
      return <EnvelopeMatrix controller={syncedEnvelopeController}/>;
    }
    return (
      <UnifiedCaseList
        key={scenarioSetId}
        view={projection}
        {...packProps}
        cases={cases}
        current={current}
        collapsed={false}
        stale={stale}
        extremes={railExtremes}
        extremeLabels={railExtremeLabels}
        onChoose={chooseCase}
        notify={setNotice}
      />
    );
  }, [
    needScenariosContent, ScenarioWorkspaceSlot, isSplitEnvelope,
    isSplitEnvelope && !ScenarioWorkspaceSlot ? syncedEnvelopeController : null,
    project, selectedScenarioSet, scenarioSetId, cases, drawingCase, run, calcStale,
    locked, domainLibraries, projection, packProps, current, stale, railExtremes,
    railExtremeLabels, scenarioFocusDiagnostic,
  ]);

  const activeTitle = displayText(
    project?.model?.name ||
    fleetCatalog?.files?.[fleetCatalog?.selectedId]?.label?.replace(/\s*\|\s*v\d+$/i, "") ||
    preset.title ||
    project?.name ||
    "当前机型",
  );
  const validationErrors = useMemo(
    () => validationDiagnostics.filter(item => item.severity === "error"),
    [validationDiagnostics],
  );

  // Render Agent slot: prefer explicitly passed `agentDock` or `ui.agentDock`, otherwise mount AgentDock.
  const renderAgentSlot = () => {
    const slot = agentDock || ui.agentDock;
    const domainId = project?.domain_id || preset.domain_id;
    const schemaVersion = project?.schema_version ?? preset.schema_version;

    /** Check whether a proposed ChangePlan or commit meta matches the live transaction and session. */
    const checkPlanFreshness = (plan, meta = null) => {
      const currentTxId = historyRef.current?.present?.txId;
      const candidateSessionKey = plan?.sessionKey ?? meta?.sessionKey;
      if (candidateSessionKey && candidateSessionKey !== sessionKey) {
        return {ok: false, stale: true, reason: "工程在提案生成后已更新"};
      }
      if (meta?.changesCommitted || plan?.changesCommitted) {
        const committedTx = meta?.txId ?? plan?.appliedTxId;
        if (committedTx && !isCurrentTx(historyRef.current, committedTx)) {
          return {ok: false, stale: true, reason: "工程在提案生成后已更新"};
        }
        return {ok: true};
      }
      const candidateTxId = plan?.baseTxId ?? meta?.baseTxId;
      if (candidateTxId && candidateTxId !== currentTxId) {
        return {ok: false, stale: true, reason: "工程在提案生成后已更新"};
      }
      return {ok: true};
    };

    const handleFocusAgentEntity = (entity) => {
      if (!entity) return;
      const kind = entity.targetType || entity.type || entity.group || "";
      const normPath = entity.path ? normalizeDiagnosticPath(entity.path) : "";
      if (kind === "scenario" || kind === "case" || /^scenario_sets(?:\.|$)/.test(normPath)) {
        if (/^scenario_sets(?:\.|$)/.test(normPath)) {
          focusValidationDiagnostic({path: normPath, message: entity.label || "", severity: "info"});
          if (entity.id) selectCase(entity.id);
          return;
        }
        setSidebarTab("scenarios");
        if (entity.id) selectCase(entity.id);
        return;
      }
      if (entity.nodeId && !normPath && !entity.id) {
        selectNode(entity.nodeId);
        return;
      }
      const group = mapEntityKindToBlueprintGroup(kind);
      if (entity.id) {
        setActivePart({group, id: entity.id, path: normPath || undefined});
      }
      const resolvedPath = normPath || resolveFocusPathForPart(project, group, entity.id, entity);
      if (resolvedPath) {
        focusDesignPath(resolvedPath);
      } else {
        setSidebarTab("design");
      }
    };

    const handleUndoTx = (txId) => {
      const curHistory = historyRef.current;
      if (!canUndoTx(curHistory, txId)) {
        return {ok: false};
      }
      edit({type: "undo_tx", txId});
      return {ok: true};
    };

    const handleSaveAndCalculateAction = async (nextProject, meta = {}) => {
      if (derivingRef.current) return {ok: false, stale: false, reason: "正在转换机型，请稍候"};
      const freshness = checkPlanFreshness(meta?.plan, meta);
      if (!freshness.ok) return {...freshness, message: freshness.reason};
      const latestProj = nextProject || currentDocument.current?.project || project;
      const alreadyCommitted = Boolean(meta?.plan?.mutatedModel || meta?.plan?.mutatedScenarios);
      let pushedTxId = null;
      if (nextProject && nextProject !== currentDocument.current?.project && !alreadyCommitted) {
        const modelChanged = canonicalModelSignature(extractProjectModel(nextProject))
          !== canonicalModelSignature(extractProjectModel(project));
        const scenarioChanged = JSON.stringify(nextProject.scenario_sets) !== JSON.stringify(project?.scenario_sets);
        if (modelChanged || scenarioChanged) {
          pushedTxId = meta.txId || (typeof crypto?.randomUUID === "function" ? `tx-${crypto.randomUUID().slice(0, 12)}` : `tx-${Date.now().toString(36)}`);
          commitProject(nextProject, compare, {
            domain: meta.domain || "agent_batch",
            label: meta.label || "AI 保存并计算",
            txId: pushedTxId,
          });
          currentDocument.current = {...(currentDocument.current || {scenarioSetId, compare}), project: nextProject};
        }
      }
      const willBeDesignDirty = designDirty
        || canonicalModelSignature(extractProjectModel(latestProj)) !== canonicalModelSignature(savedModel);
      if (willBeDesignDirty) {
        const res = await saveDraftAndMaybeCalculate({andCalculate: true});
        if (!res?.ok) {
          return {
            ok: false,
            reason: res?.reason || "保存并计算失败",
            txId: pushedTxId,
            undoable: Boolean(pushedTxId),
          };
        }
        return {ok: true, txId: pushedTxId, undoable: Boolean(pushedTxId)};
      }
      const doc = currentDocument.current?.project
        ? currentDocument.current
        : {project: latestProj, scenarioSetId, compare};
      const calcRes = await calculate(doc.project, doc.scenarioSetId, doc.compare, caseId);
      if (calcRes && calcRes.ok === false) {
        return {
          ok: false,
          reason: calcRes.reason || "计算失败",
          txId: pushedTxId,
          undoable: Boolean(pushedTxId),
        };
      }
      return {ok: true, txId: pushedTxId, undoable: Boolean(pushedTxId)};
    };

    const handleCommitAgentProject = (nextProject, meta = {}) => {
      if (busy || derivingRef.current) {
        return {ok: false, stale: false, message: "当前工作台正在处理中，请稍后重试"};
      }
      if (meta?.plan?.gateStatus === "hard_fail") {
        return {ok: false, stale: false, message: "存在校验错误，无法应用"};
      }
      const freshness = checkPlanFreshness(meta?.plan, meta);
      if (!freshness.ok) return {...freshness, message: freshness.reason};
      const txId = meta.txId || (
        typeof crypto?.randomUUID === "function"
          ? `tx-${crypto.randomUUID().slice(0, 12)}`
          : `tx-${Date.now().toString(36)}`
      );
      commitProject(nextProject, compare, {
        domain: meta.domain || "agent_batch",
        label: meta.label || "应用 AI 提案",
        txId,
        uiAnchor: meta.uiAnchor,
      });
      currentDocument.current = {...(currentDocument.current || {scenarioSetId, compare}), project: nextProject};
      return {ok: true, txId, undoable: true};
    };

    const handleApplyAgentPlan = async (plan, meta = {}) => {
      const mutatesProject = Boolean((plan?.mutatedModel || plan?.mutatedScenarios) && plan?.stagedProject);
      const result = await executeAgentPlanApply(plan, {
        baseTxId: historyRef.current?.present?.txId ?? null,
        sessionKey,
        busy: busy || derivingRef.current,
        planning: false,
        nextTxId: () => meta.txId || plan?.txId || (
          typeof crypto?.randomUUID === "function"
            ? `tx-${crypto.randomUUID().slice(0, 12)}`
            : `tx-${Date.now().toString(36)}`
        ),
        isTxCommitted: (txId) => isTxCommitted(historyRef.current, txId),
        isCurrentTx: (txId) => isCurrentTx(historyRef.current, txId),
        onCommitProject: (stagedProject, commitMeta) => handleCommitAgentProject(stagedProject, {...meta, ...commitMeta}),
        onSaveAndCalculate: (stagedProject, saveMeta) => handleSaveAndCalculateAction(stagedProject, {...meta, ...saveMeta}),
      });
      if (result.ok && !mutatesProject && plan?.focusTarget) {
        handleFocusAgentEntity(plan.focusTarget);
      }
      return {
        ...result,
        stale: result.status === "stale",
        ...(result.status === "stale" && !result.reason ? {reason: "工程在提案生成后已更新"} : {}),
        undoable: Boolean(result.txId),
      };
    };

    const agentProps = {
      project,
      resolved,
      current: drawingCase,
      domainId,
      schemaVersion,
      baseTxId: history.present.txId,
      sessionKey,
      activeScenarioSetId: scenarioSetId,
      activeCaseId: current?.scenario_id ?? null,
      designDirty,
      calcStale,
      busy: locked,
      canUndoTx: (txId) => canUndoTx(historyRef.current, txId),
      isTxCommitted: (txId) => isTxCommitted(historyRef.current, txId),
      isCurrentTx: (txId) => isCurrentTx(historyRef.current, txId),
      onApplyAgentPlan: handleApplyAgentPlan,
      onUndoTx: handleUndoTx,
      onCommitProject: handleCommitAgentProject,
      onConvertToVNext: convertActiveProjectToVNext,
      onUndo: (txId) => {
        if (txId) {
          const res = handleUndoTx(txId);
          return res.ok ? res : {ok: false, reason: "后续已有新编辑，请使用右侧栏「撤销」"};
        }
        if (!historyRef.current?.past?.length) return {ok: false, reason: "无可撤销步骤"};
        edit({type: "undo"});
        return {ok: true};
      },
      onFocusEntity: handleFocusAgentEntity,
      onHoverEntity: (entity) => {
        if (!entity) {
          setBlueprintHover(null);
          setHoverCaseId(null);
          return;
        }
        const kind = entity.targetType || entity.type || entity.group || "";
        if (kind === "scenario" || kind === "case") {
          setHoverCaseId(entity.id ?? null);
          return;
        }
        const group = mapEntityKindToBlueprintGroup(kind);
        const id = entity.id ?? entity.part ?? null;
        setBlueprintHover(id ? {source: "agent", group, id, part: id, label: entity.label} : null);
      },
      onSaveAndCalculate: handleSaveAndCalculateAction,
      resolveRemote: proj => request("/api/aircraft/resolve", {project: proj}),
    };
    if (React.isValidElement(slot)) return React.cloneElement(slot, agentProps);
    if (typeof slot === "function") return React.createElement(slot, agentProps);
    return <AgentDock {...agentProps}/>;
  };

  const primaryCtaLabel = busy
    ? "计算中…"
    : deriving
      ? "准备中…"
      : designDirty && !isBuiltInPreset
        ? "保存并计算"
        : !run
          ? "运行计算"
          : calcStale
            ? "重新计算"
            : "运行计算";

  /** Primary calculation trigger embedded directly inside top Blueprint viewport (or flowchart header for generic domains). */
  const primaryCalculateSlot = draft ? (
    <span className="wb-inline-calc-group">
      {validationErrors.length > 0 && (
        <AppTooltip label={`存在 ${validationErrors.length} 项校验错误，点击定位`} side="bottom">
          <Button
            type="button"
            variant="outline"
            size="xs"
            className="wb-inline-err-btn"
            data-testid="solver-validation-trigger"
            onClick={() => focusValidationDiagnostic(validationErrors[0])}
          >
            <AlertTriangle size={12} aria-hidden="true"/>
            <span>{validationErrors.length}</span>
          </Button>
        </AppTooltip>
      )}
      <Button
        type="button"
        variant="default"
        size="xs"
        className="wb-inline-calc-cta"
        data-testid="workflow-calculate"
        data-cta-kind={dirtyFlags.ctaKind}
        disabled={locked || !draft}
        onClick={handlePrimaryCalculate}
      >
        {busy ? <LoaderCircle size={12} className="is-spinning" aria-hidden="true"/> : <Play size={11} fill="currentColor" aria-hidden="true"/>}
        <span>{primaryCtaLabel}</span>
      </Button>
    </span>
  ) : null;

  // Center-top blueprint viewport: prefer domainUI.blueprintViewport, then domainUI.overview, then BlueprintMini.
  const renderBlueprintViewport = () => {
    if (!hasBlueprint || !project) return null;
    if (BlueprintViewportSlot) {
      return (
        <BlueprintViewportSlot
          project={project}
          resolved={resolved}
          current={drawingCase}
          calcStale={stale}
          activePart={activePart}
          hoverPart={blueprintHover}
          onPickPart={(group, id, meta) => {
            if (id) setActivePart({group, id});
            if (meta?.nodeId) selectNode(meta.nodeId, meta.port, id);
            const path = resolveFocusPathForPart(project, group, id, meta);
            if (path) {
              focusDesignPath(path);
            } else if (id) {
              setSidebarTab("design");
              setNavigation({group, part: id, ts: Date.now()});
            }
          }}
          onHoverPart={(group, id, meta) => setBlueprintHover(id ? {source: "blueprint", group, id, part: id, label: meta?.label} : null)}
          collapsed={viewportCollapsed}
          primaryActionSlot={primaryCalculateSlot}
          extraHeaderActions={(
            <AppTooltip label={blueprintExpanded ? "恢复 55/45 双联视图" : "临时展宽蓝图（完整侧视/剖面）"} side="bottom">
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="bpv-icon-btn"
                data-testid="blueprint-expand-btn"
                aria-pressed={blueprintExpanded}
                aria-label={blueprintExpanded ? "恢复双联视图" : "临时展宽蓝图"}
                onClick={() => {
                  setBlueprintExpanded((prev) => !prev);
                  if (viewportCollapsed) {
                    centerSplit.setSplitPreset("balanced");
                    setFocusHero(false);
                  }
                }}
              >
                {blueprintExpanded ? <Minimize2 size={12}/> : <Maximize2 size={12}/>}
              </Button>
            </AppTooltip>
          )}
        />
      );
    }
    if (Overview) {
      return (
        <div className="wb-viewport-fallback">
          <div className="wb-viewport-bar">
            <span className="wb-viewport-title">机体蓝图</span>
            <span className="wb-viewport-readout">
              {Number.isFinite(drawingCase?.total_w)
                ? `${stale ? "上次 " : ""}${formatWatts(drawingCase.total_w)}`
                : activeTitle}
            </span>
            <div className="wb-viewport-actions">
              {primaryCalculateSlot}
              <Button
                type="button"
                variant="ghost"
                size="xs"
                aria-pressed={centerSplit.splitPreset === "balanced"}
                onClick={() => centerSplit.reset()}
              >
                34%
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                aria-pressed={centerSplit.splitPreset === "top-max"}
                onClick={() => centerSplit.setSplitPreset(centerSplit.splitPreset === "top-max" ? "balanced" : "top-max")}
              >
                放大
              </Button>
            </div>
          </div>
          {!viewportCollapsed && (
            <div className="wb-viewport-body">
              <Overview
                embedded
                expanded={centerSplit.splitPreset === "top-max"}
                resolved={resolved}
                target={blueprintHover || (selected ? {source: "node", nodeId: selected, port: selectedPort} : null)}
                current={drawingCase}
                project={project}
                stale={stale}
                onSelectNode={(id, port, part) => selectNode(id, port, part)}
                onHoverPart={setBlueprintHover}
              />
            </div>
          )}
        </div>
      );
    }
    return (
      <div className="wb-viewport-fallback wb-viewport-mini-fallback">
        <div className="wb-viewport-bar">
          <span className="wb-viewport-title">结构示意</span>
          <BlueprintMini node={selectedNode || draft?.nodes?.[0]} heatW={drawingCase?.total_w}/>
          <div className="wb-viewport-actions">{primaryCalculateSlot}</div>
        </div>
      </div>
    );
  };

  useEffect(() => {
    if (!designDirty && trialDraft) setTrialDraft(false);
  }, [designDirty, trialDraft]);

  const designDiffSummary = useMemo(
    () => (saveDialogOpen ? summarizeDesignChanges(extractProjectModel(project), savedModel) : {chips: [], summaryText: "", topologyChanged: false}),
    [saveDialogOpen, project, savedModel],
  );
  const suggestedVariantTitle = useMemo(
    () => (saveDialogOpen ? suggestVariantName(activeTitle, extractProjectModel(project), savedModel) : ""),
    [saveDialogOpen, activeTitle, project, savedModel],
  );

  // Report export helper values inside secondary actions popover
  const runCases = run?.cases || [];
  const preferredRepCase = !generic && runCases.find(item => item.scenario_id === "air-ISA-6000");
  const chosenRepCase = runCases.find(item => item.scenario_id === exportRepCaseId);
  const representativeScenarioId = exportScope === "case"
    ? current?.scenario_id
    : (chosenRepCase || preferredRepCase || current || runCases[0])?.scenario_id;
  const exportDisabledReason = busy
    ? "计算中，完成后可导出"
    : designDirty
      ? "当前修改尚未保存，请先保存并计算"
      : calcStale
        ? "结果已过期，请重新计算后导出"
        : !runCases.length || !representativeScenarioId
          ? "暂无计算结果"
          : "";
  const availableExportFormats = formats.filter(([id]) => !projection?.export_formats || projection.export_formats.includes(id));

  const leftSidebarSlots = useMemo(() => [
    {
      id: "agent",
      title: "AI 助手",
      icon: Bot,
      pane: agentPane,
      onToggle: toggleAgent,
      testId: "sidebar-slot-agent",
      toggleTestId: "toggle-agent-rail",
      resizeTestId: "workflow-agent-resize",
      ariaLabel: "AI 助手侧栏",
      collapseLabel: "收起 AI 助手",
      expandLabel: "展开 AI 助手",
      eagerMount: Boolean(agentDock || ui.agentDock),
      bodyTestId: !agentDock && !ui.agentDock ? "agent-dock-placeholder" : undefined,
      renderContent: renderAgentSlot,
    },
    {
      id: "fleet",
      title: fleetCatalog ? "机型库" : "工况列表",
      icon: Layers,
      pane: fleetPane,
      onToggle: toggleFleet,
      testId: "sidebar-slot-fleet",
      toggleTestId: "toggle-case-rail",
      resizeTestId: "workflow-left-resize",
      ariaLabel: fleetCatalog ? "机型库" : "工况列表",
      collapseLabel: fleetCatalog ? "收起机型库" : "收起工况列表",
      expandLabel: fleetCatalog ? "展开机型库" : "展开工况列表",
      shortcut: "[",
      bodyClassName: "wb-left-fleet-scroll",
      renderContent: () => (fleetCatalog ? (
        <FleetRail
          {...fleetCatalog}
          activeRevision={savedRevision}
          activeDesignDirty={designDirty}
        />
      ) : scenariosContent),
    },
  ], [agentPane, fleetPane, toggleAgent, toggleFleet, agentDock, ui.agentDock, renderAgentSlot, fleetCatalog, savedRevision, designDirty, scenariosContent]);

  const editModeOptions = useMemo(() => [
    {value: "engineering", label: "工程模式"},
    {value: "orchestration", label: "流程编辑"},
  ], []);

  /** Direct click-to-navigate from the top-right flowchart into the 72% bottom workbench (or sync in-place on Results / Calculation Book). */
  const handleFlowchartActivate = useCallback(({canonicalId, nodeId, category, focusPath, targetTab}) => {
    if (nodeId) select(nodeId);
    if (sidebarTab === "calcbook") {
      if (nodeId) return;
    }
    if (sidebarTab === "results") {
      if (canonicalId === "n13" || canonicalId === "mod_balance") {
        return;
      }
      if (nodeId) {
        setSidebarTab("calcbook");
        return;
      }
    }
    if (targetTab === "scenarios") {
      setSidebarTab("scenarios");
      return;
    }
    if (targetTab === "results") {
      setSidebarTab("results");
      return;
    }
    if (targetTab === "calcbook") {
      setSidebarTab("calcbook");
      return;
    }
    if (focusPath && project?.model?.model_version === "vnext-1") {
      focusDesignPath(focusPath);
      return;
    }
    setSidebarTab("design");
    if (category) {
      setNavigation({category, group: null, nodeId, ts: Date.now()});
    }
  }, [select, sidebarTab, project, focusDesignPath]);

  const handleFlowchartHoverNode = useCallback(
    (id) => setBlueprintHover(id ? {source: "node", nodeId: id} : null),
    [],
  );

  const handleOpenOrchestrationModal = useCallback(() => {
    setEditMode("orchestration");
    setOrchestrationOpen(true);
  }, []);

  const toggleResultCard = useCallback((cardKey) => {
    setExpandedResultCard(prev => (prev === cardKey ? null : cardKey));
  }, []);

  /** Inline active operating-condition selector mounted inside the Sankey card and Calculation Book headers. */
  const resultsCaseSelector = ((sidebarTab === "results" || sidebarTab === "calcbook") && cases.length > 1) ? (
    <WorkflowSelect
      aria-label="切换分析工况"
      compact
      className="wb-results-case-select"
      value={current?.scenario_id || ""}
      disabled={locked}
      options={cases.map(row => ({
        value: row.scenario_id,
        label: displayText(row.short_label || row.label || row.weather || row.scenario_id),
      }))}
      onChange={selectCase}
    />
  ) : null;

  /** Results-pane Envelope visualization card (unified CSS Grid card, zero KPI number strip). */
  const resultsEnvelopeContent = (sidebarTab === "results" && selectedScenarioSet) ? (
    <div className="wb-results-envelope-host">
      {isSplitEnvelope ? (
        <EnvelopeStage
          controller={syncedEnvelopeController}
          packPicker={packPicker}
          hudInStage={false}
          cardMode={true}
          expanded={expandedResultCard === "envelope"}
          onToggleExpand={() => toggleResultCard("envelope")}
        />
      ) : generic || !EnvelopeView ? (
        <GenericEnvelope
          hudInStage={false}
          packPicker={packPicker}
          {...{cases, current, run, busy: locked, stale}}
          view={projection}
          onPivot={selectCase}
          onRecalculate={handlePrimaryCalculate}
        />
      ) : (
        <EnvelopeView
          packPicker={packPicker}
          scenarioSet={selectedScenarioSet}
          result={run}
          currentCaseId={current?.scenario_id}
          camera={envelopeCamera}
          onCameraChange={setEnvelopeCamera}
          stale={calcStale}
          busy={locked}
          onCommitScenarios={commitScenarios}
          onRecalculate={handlePrimaryCalculate}
          onPivot={selectCase}
          onUndo={undo}
          onRedo={redo}
        />
      )}
    </div>
  ) : null;

  const calcbookContent = draft ? (
    <CalculationBook
      active={active && sidebarTab === "calcbook"}
      draft={draft}
      current={drawingCase}
      traces={traces}
      selectedNodeId={selected}
      stale={stale}
      busy={locked}
      onSelectNode={select}
      onRequestTrace={getTrace}
      traceError={(id) => traceError(id) || issues[id]}
      caseSelectorSlot={resultsCaseSelector}
      exportDisabledReason={exportDisabledReason}
      onExportDocx={availableExportFormats.some(([fmt]) => fmt === "docx")
        ? () => download("docx", {scope: exportScope, representativeScenarioId})
        : null}
      onExportHtml={availableExportFormats.some(([fmt]) => fmt === "html")
        ? () => download("html", {scope: exportScope, representativeScenarioId})
        : null}
      onNavigateParams={(node) => {
        selectNode(node.id);
        setSidebarTab("design");
      }}
    />
  ) : null;

  /** Shared compact interactive flowchart mounted in top-right dual-pane (cabin) or slim top strip (generic domains). */
  const renderTopFlowchart = () => draft ? (
    <StaticFlowchartDock
      draft={draft}
      catalog={catalog}
      projection={projection}
      domainId={preset.domain_id}
      generic={generic}
      compact={true}
      current={drawingCase}
      selected={selected}
      trace={trace}
      traceError={traceError(selected) || issues[selected]}
      stale={stale}
      busy={locked}
      collapsed={hasBlueprint ? viewportCollapsed : flowchartCollapsed}
      onSelectNode={selectNode}
      onActivateModule={handleFlowchartActivate}
      onHoverNode={handleFlowchartHoverNode}
      onCommitWorkflow={commitWorkflow}
      onOpenInspector={open}
      onOpenResultsTrace={(nodeId) => {
        if (nodeId) select(nodeId);
        setSidebarTab("calcbook");
      }}
      onOpenOrchestration={draft?.nodes?.length ? handleOpenOrchestrationModal : undefined}
      primaryActionSlot={!hasBlueprint ? primaryCalculateSlot : null}
    />
  ) : null;

  // Calculation report export popover mounted independently inside the far-right VerticalUtilityRail.
  const railReportPopoverContent = (
    <PopoverContent
      side="left"
      align="start"
      className="wb-secondary-popover"
      data-testid="secondary-actions-menu"
      aria-label="导出计算报告"
    >
      <div className="wb-menu-section wb-menu-export">
        <div className="wb-menu-heading">
          <strong>导出报告</strong>
          <SegmentedControl
            size="xs"
            value={exportScope}
            onValueChange={setExportScope}
            aria-label="报告导出范围"
            options={[
              {value: "envelope", label: `全包线 (${runCases.length})`},
              {value: "case", label: "当前工况"},
            ]}
          />
        </div>
        {exportDisabledReason ? (
          <p className="wb-menu-hint" role="status">{exportDisabledReason}</p>
        ) : (
          exportScope === "envelope" && runCases.length > 0 && (
            <WorkflowSelect
              aria-label="代表工况"
              compact
              className="wb-menu-case-select"
              value={representativeScenarioId || ""}
              options={runCases.map(item => ({
                value: item.scenario_id,
                label: (displayText(item.label) || item.weather || item.scenario_id)
                  + (item === preferredRepCase ? "（默认）" : ""),
              }))}
              onChange={setExportRepCaseId}
            />
          )
        )}
        <div className="wb-menu-export-grid">
          {availableExportFormats.map(([format, title, Icon]) => (
            <Button
              key={format}
              type="button"
              variant="outline"
              size="xs"
              className="wb-menu-export-btn"
              data-report-format={format}
              disabled={Boolean(exportDisabledReason)}
              onClick={() => {
                download(format, {scope: exportScope, representativeScenarioId});
                setSecondaryMenuOpen(false);
              }}
            >
              <Icon size={13}/>
              <span>{generic ? format.toUpperCase() : title}</span>
            </Button>
          ))}
        </div>
      </div>
    </PopoverContent>
  );

  // Exterior airframe contour popover content mounted in far-right rail (`外形`)
  const exteriorCtx = useMemo(() => {
    if (
      project?.model?.model_version !== "vnext-1"
      || !Array.isArray(project?.model?.frame_stations)
      || !Array.isArray(project?.model?.segments)
    ) {
      return null;
    }
    const localResolved = resolveEditor(project);
    return {
      project,
      model: project.model,
      resolved: resolved?.resolved ?? localResolved,
      busy: locked,
      terms: getDomainTerms(project),
      errors: new Map(),
      focusTarget: "",
      set: (path, value) => commitProject(put(project, path, value), compare, {domain: "aircraft", label: "编辑全机外轮廓"}),
    };
  }, [project, resolved, locked, compare]);

  return (
    <section
      ref={workspaceRef}
      className="project-workspace workflow-workbench"
      data-layout="4-zone-flat"
      data-shell="2-row-dual-top"
      data-active={active}
      data-testid="workflow-workbench"
      data-domain-id={preset.domain_id}
      data-left-collapsed={collapsed}
      data-right-wide={focusHero}
      data-design-dirty={designDirty}
      data-calc-stale={calcStale}
      data-run-state={error || (!busy && !run) ? "error" : busy ? "busy" : stale ? "dirty" : "ok"}
      data-case-count={count}
      data-resizing={dragging || (topSplitDragging ? "top-dual" : undefined)}
      style={style}
      hidden={!active}
    >
      {/* Left Dock Group: TWO independent, collapsible sidebars starting directly at y = 0 (AI 助手 | 机型库) */}
      {active && (
        <LeftSidebarDock
          slots={leftSidebarSlots}
          collapsed={collapsed}
        />
      )}

      {/* Main Full-Width 2-Row Workspace: Top Dual-Pane (55% Blueprint | 45% Clickable Flowchart) + Bottom 72% Full-Height Hero */}
      <div
        ref={centerRef}
        className="workflow-stage wb-center-col wb-stacked-main"
        role={active ? "main" : undefined}
        data-has-blueprint={hasBlueprint}
        data-visual-mode="blueprint"
        data-split-preset={centerSplit.splitPreset}
      >
        {(() => {
          const isVNextModel = project?.model?.model_version === "vnext-1";
          const topResolveError = isVNextModel ? "" : resolveError;
          const bannerText = error || notice || topResolveError;
          if (!bannerText) return null;
          return (
            <div
              className={`project-message ${error ? "is-error" : "is-info"} ${error && !draft ? "bootstrap-error" : ""}`}
              data-testid={error ? "workbench-error-banner" : "workbench-info-banner"}
              role={error ? "alert" : "status"}
            >
              {error ? <AlertTriangle size={14} aria-hidden="true"/> : <Info size={14} aria-hidden="true"/>}
              <span>{generic ? bannerText : displayText(bannerText)}</span>
              {draft && !topResolveError && (
                <Button variant="ghost" size="xs" type="button" onClick={() => { setError(""); setNotice(""); }}>
                  关闭
                </Button>
              )}
            </div>
          );
        })()}

        {/* TOP ROW: Dual-Pane Observation Strip (Left 55% Aircraft Blueprint | Right 45% Click-to-Navigate Flowchart) */}
        {hasBlueprint ? (
          <>
            <div
              ref={topDualRef}
              id="wb-center-top-viewport"
              className="wb-center-top-viewport wb-top-dual-band wb-band-surface"
              data-testid="center-top-viewport"
              data-collapsed={viewportCollapsed}
              data-blueprint-expanded={blueprintExpanded}
              style={{"--wb-top-left-pct": `${topSplitPct}%`}}
            >
              <div className="wb-top-blueprint-pane" data-testid="top-blueprint-pane">
                {renderBlueprintViewport()}
              </div>

              {!blueprintExpanded && draft && (
                <>
                  <div
                    className="wb-top-dual-splitter"
                    data-testid="top-dual-splitter"
                    role="separator"
                    tabIndex={0}
                    aria-orientation="vertical"
                    aria-valuemin={36}
                    aria-valuemax={72}
                    aria-valuenow={Math.round(topSplitPct)}
                    aria-label="调整蓝图与计算流程图左右比例"
                    onDoubleClick={() => commitTopSplitPct(55, true)}
                    onKeyDown={(event) => {
                      if (event.key === "ArrowLeft") { event.preventDefault(); commitTopSplitPct(topSplitPct - 3, true); }
                      else if (event.key === "ArrowRight") { event.preventDefault(); commitTopSplitPct(topSplitPct + 3, true); }
                      else if (event.key === "Home") { event.preventDefault(); commitTopSplitPct(55, true); }
                    }}
                    onPointerDown={(event) => {
                      if (event.button !== 0 || !event.isPrimary) return;
                      const host = topDualRef.current;
                      if (!host) return;
                      event.preventDefault();
                      const rect = host.getBoundingClientRect();
                      const startX = event.clientX;
                      const startPct = topSplitPct;
                      let livePct = startPct;
                      let rafId = 0;
                      setTopSplitDragging(true);
                      const onMove = (e) => {
                        if (rect.width <= 0) return;
                        livePct = Math.max(36, Math.min(72, startPct + ((e.clientX - startX) / rect.width) * 100));
                        if (!rafId) {
                          rafId = requestAnimationFrame(() => {
                            rafId = 0;
                            host.style.setProperty("--wb-top-left-pct", `${livePct.toFixed(2)}%`);
                          });
                        }
                      };
                      const onUp = (e) => {
                        window.removeEventListener("pointermove", onMove);
                        window.removeEventListener("pointerup", onUp);
                        window.removeEventListener("pointercancel", onUp);
                        if (rafId) cancelAnimationFrame(rafId);
                        setTopSplitDragging(false);
                        if (rect.width > 0) {
                          commitTopSplitPct(startPct + ((e.clientX - startX) / rect.width) * 100, true);
                        }
                      };
                      window.addEventListener("pointermove", onMove);
                      window.addEventListener("pointerup", onUp);
                      window.addEventListener("pointercancel", onUp);
                    }}
                  />
                  <div className="wb-top-flowchart-pane" data-testid="top-flowchart-pane">
                    {renderTopFlowchart()}
                  </div>
                </>
              )}
            </div>
            <HorizontalSplitter
              handle={centerSplit.splitHandle}
              controlsId="wb-center-top-viewport"
            />
          </>
        ) : draft && (
          <div className="wb-top-generic-flow wb-band-surface" data-testid="top-flowchart-strip" hidden={focusHero}>
            {renderTopFlowchart()}
          </div>
        )}

        {/* BOTTOM ROW (Full Height): Unified Full-Width Engineering Workspace (Modeling / Scenarios / Results Grid) */}
        <div className="wb-center-bottom-stage wb-hero-stage wb-band-surface" data-testid="center-bottom-stage">
          {draft && (
            <Dock
              active={active}
              domainUI={ui}
              designLabel={designTabLabel}
              tab={sidebarTab || "design"}
              setTab={selectWorkspaceTab}
              expandedResultCard={expandedResultCard}
              onToggleResultCard={toggleResultCard}
              envelopeContent={resultsEnvelopeContent}
              caseSelectorSlot={resultsCaseSelector}
              calcbookContent={calcbookContent}
              rightWide={focusHero}
              {...{current: drawingCase, cases, stale, draft}}
              select={selectNode}
              onHoverHeat={setBlueprintHover}
              designContent={designContent}
              scenariosContent={scenariosContent}
              validationErrors={validationErrors}
              onFocusPath={focusDesignPath}
              onFocusDiagnostic={focusValidationDiagnostic}
              onDismissValidation={() => { setValidationDiagnostics([]); setScenarioFocusDiagnostic(null); }}
            />
          )}
        </div>
      </div>

      {/* Far-Right 38px Vertical Icon Utility Rail (Options / Undo-Redo / Save / Export / Focus / Orchestrate / Exterior / Theme) */}
      {active && draft && (
        <VerticalUtilityRail
          physicsOptionsSlot={ui.physicsOptions?.({
            project,
            preset,
            current: drawingCase,
            busy: locked,
            iconOnly: true,
            onChangeOptions: options => commitProject(
              {...project, workflow: {...draft, options}},
              compare,
              {domain: "workflow", label: "更新物理求解选项"},
            ),
          })}
          canUndo={Boolean(undo)}
          canRedo={Boolean(redo)}
          undoLabel={history.present.label}
          redoLabel={history.future[0]?.label || ""}
          onUndo={() => undo?.()}
          onRedo={() => redo?.()}
          canSave={Boolean(designDirty)}
          saveLabel={isBuiltInPreset ? "另存为新机型" : "保存当前修改"}
          onSave={handleExplicitSave}
          projectPopoverOpen={dockOwnsProjectPopover ? undefined : projectMenuOpen}
          onProjectPopoverChange={dockOwnsProjectPopover ? undefined : setProjectMenuOpen}
          projectPopoverContent={dockOwnsProjectPopover ? null : railProjectPopoverContent}
          exportPopoverOpen={secondaryMenuOpen}
          onExportPopoverChange={setSecondaryMenuOpen}
          exportPopoverContent={railReportPopoverContent}
          hasBlueprint={hasBlueprint}
          focusHero={focusHero}
          onToggleFocusHero={toggleFocusHero}
          canOrchestrate={Boolean(draft?.nodes?.length)}
          onOpenOrchestration={handleOpenOrchestrationModal}
          exteriorPopoverContent={exteriorCtx ? <ExteriorEnvelopeSection ctx={exteriorCtx}/> : null}
          locked={locked}
        />
      )}

      {/* Low-Frequency Advanced Orchestration Modal (ReactFlow Canvas on demand) */}
      {orchestrationOpen && draft && (
        <Dialog open={orchestrationOpen} onOpenChange={(nextOpen) => {
          setOrchestrationOpen(nextOpen);
          if (!nextOpen) setEditMode("engineering");
        }}>
          <DialogContent className="wb-orchestration-dialog" aria-label="节点流程编辑视图">
            <header className="wb-orchestration-head">
              <DialogTitle className="wb-orchestration-title">节点流程编辑</DialogTitle>
              {!generic && (
                <SegmentedControl
                  size="xs"
                  variant="flat"
                  aria-label="流程操作模式"
                  value={editMode}
                  onValueChange={setEditMode}
                  options={editModeOptions}
                />
              )}
            </header>
            <div className="wb-orchestration-body" id="workflow-canvas-pane" data-selected-node={selected} data-selected-port={selectedPort}>
              <Canvas
                projection={projection}
                generic={generic}
                moduleIcon={ui.moduleIcon || BlueprintMini}
                isBranchOff={ui.isBranchOff}
                {...{
                  project, scenarioSetId, compare, serializePayload, draft, core, catalog,
                  current: drawingCase, traces, selected, selectedPort, open, history,
                  undo: () => undo?.(),
                  redo: () => redo?.(),
                  active: active && orchestrationOpen,
                  modal: Boolean(editing),
                  locked,
                  busy: locked,
                  stale,
                  getTrace,
                  notify: setNotice,
                  issues,
                  tracked,
                  canEditTopology,
                  customized,
                  highlightedNodeIds,
                }}
                recalculate={handlePrimaryCalculate}
                modifiedNodeIds={effectiveModifiedNodeIds}
                pendingCount={pendingChanges.length}
                select={selectNode}
                commit={commitWorkflow}
                commitProject={(next, comp) => commitProject(next, comp, {domain: "workflow", label: "更新策略配置"})}
                enterDeveloper={() => setEditMode("orchestration")}
                onHoverNode={id => setBlueprintHover(id ? {source: "node", nodeId: id} : null)}
                onNavigateParamGroup={(category, group, nodeId) => {
                  if (nodeId) select(nodeId);
                  setOrchestrationOpen(false);
                  selectWorkspaceTab("design");
                  setNavigation({category, group, nodeId, ts: Date.now()});
                }}
              />
            </div>
          </DialogContent>
        </Dialog>
      )}

      <SaveBeforeCalculateDialog
        open={saveDialogOpen}
        baseTitle={activeTitle}
        suggestedName={suggestedVariantTitle}
        summary={designDiffSummary}
        busy={locked}
        error={saveDialogError}
        onClose={() => setSaveDialogOpen(false)}
        onSaveVariant={(name) => saveDraftAndMaybeCalculate({andCalculate: true, saveMode: "variant", customName: name})}
        onTrialOnly={runTrialCalculationOnly}
        onSaveStandalone={(name) => saveDraftAndMaybeCalculate({andCalculate: true, saveMode: "standalone", customName: name})}
      />

      {editing && (
        <Inspector
          nodeDiagram={ui.nodeDiagram}
          generic={generic}
          key={editing.id}
          node={editing}
          initialSlot={editor.slot}
          initialDraft={editor.initialDraft}
          {...{project, scenarioSetId, serializePayload, current, trace, stale, canEditTopology}}
          onNavigate={id => open(id)}
          traceError={traceError(editing.id)}
          comparison={compare}
          onIssue={reportIssue}
          clearIssue={clearIssue}
          onClose={() => { clearIssue(editing.id); setEditor(null); }}
          onApply={(next, comparison) => {
            if (currentDocument.current !== history.present) return;
            clearIssue(editing.id);
            commitProject(next, comparison, {domain: "workflow", label: "更新节点配置"});
          }}
        />
      )}
    </section>
  );
}
