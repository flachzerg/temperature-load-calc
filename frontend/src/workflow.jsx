import {Button} from "@/components/ui/button";
import {Popover, PopoverTrigger, PopoverContent} from "@/components/ui/popover";
import {getDomainUI} from "./workbench/domainUI";
import {FleetRail, TnoProductionRail} from "./workbench/production";
import {useResolvedModel} from "./workbench/state/usePreview";
import {ResizableWorkbenchPane} from "./workbench/layout/ResizableWorkbenchPane";
import {compactWorkspace, usePaneResize} from "./workbench/layout/usePaneResize";
import {ScenarioPackPicker, UnifiedCaseList} from "./workbench/views/UnifiedCaseList";
import {AppTooltip} from "./workbench/ui/AppTooltip";
import {GenericEnvelope, joinResults} from "./workbench/views/GenericDomainPanels";
import {UnifiedModelParameters} from "./workbench/views/UnifiedModelParameters";
import {WorkflowSelect} from "./workflow/Select";
import {HeatBreakdown as SharedHeatBreakdown} from "./workflow/HeatBreakdown";
import {strategyFieldSpecs} from "./workflow/strategy/strategyModel";
import {BlueprintMini} from "./workflow/Blueprint";
import React, {useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState} from "react";
import {AlertTriangle, ChevronDown, BookOpen, Check, ChartBar, GitCompare, LoaderCircle, PanelRightClose,
  PanelRightOpen, Play, Save, Table2} from "lucide-react";
import {request, saveFile} from "./model";
import {Canvas} from "./workflow/Canvas";
import {SlidingTabContainer} from "./workflow/TabsBar";
import {adaptParameterCatalog, collectPendingChanges} from "./workflow/parameterDiff";
import {categoryForModule, moduleForNode, projectModules} from "./workflow/pipelineModel";
import {defaultCamera, envelopeExtremes, extremeLabels, joinScenarios} from "./workflow/envelopeModel";
import {EnvelopeMatrix, EnvelopeStage, EnvelopeView as BuiltinEnvelopeView, useEnvelopeController} from "./workflow/Envelope";
import {ParameterPanel} from "./workflow/ParameterPanel";


import {Inspector} from "./workflow/Inspector";
import {displayText, InputGroups, TraceDetail} from "./workflow/Formula";
import {ExportPopover, formats} from "./workflow/Delivery";
import {arrange, calculationInput, catalogFor, nameOf, normalizeEdges} from "./workflow/graph";

import {formatValue, formatWatts, traceFor} from "./workflow/values";
import "./workflow/workbench.css";
import "./workflow/canvas.css";
import "./workflow/panels.css";
import "./workflow/parameter-panel.css";
import "./workflow/heat-breakdown.css";
import "./workflow/strategy/strategy.css";

/** Record whole edit transactions. Calculation snapshots exclude camera and card positions. @param {object} state @param {object} action */
function historyReducer(state, action) {
  const {past, present, future} = state;
  if (action.type === "undo") return past.length ? {past: past.slice(0, -1), present: past.at(-1), future: [present, ...future]} : state;
  if (action.type === "redo") return future.length ? {past: [...past, present], present: future[0], future: future.slice(1)} : state;
  const {project, scenarioSetId, compare} = action;
  const next = {project, scenarioSetId, compare};
  return {past: [...past.slice(-99), present], present: next, future: []};
}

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
      const data = await request("/api/workflow/trace", {run_id: run.run_id, scenario_id: current.scenario_id, node_id: id});
      const row = data.cases?.find(item => item.scenario_id === current.scenario_id);
      const trace = traceFor(row?.node_traces, node) || (row?.trace?.node_id === id ? row.trace : null);
      if (!trace) throw new Error("未返回当前工况的节点记录");
      setCache(old => ({...old, [key]: {...initial, ...old[key], ...row.node_traces, [id]: trace}}));
    } catch (cause) { setErrors(old => ({...old, [token]: cause.message})); }
    finally { pending.current.delete(token); }
  }, [current, draft, errors, initial, key, run, traces]);
  return {traces, getTrace, traceError: id => errors[key + "/" + id]};
}

/** Show strategy A/B comparison when strategy slots exist, or operating-condition envelope comparison otherwise. @param {object} props */
function Comparison({run, current, cases = [], draft, view, stale, busy, recalculate, configure}) {
  const ab = run?.ab_comparison;
  const hasStrategySlots = Boolean(draft?.nodes?.some(node => node.strategy_slots?.length));
  const matches = run?.active_case_id === current?.scenario_id;
  const source = run?.cases?.find(row => row.scenario_id === run.active_case_id);
  const ua = ab?.interface_id === "ua.definition";
  const metric = view?.metrics?.[0];
  const metricKey = metric?.key || "total_w";
  const delta = ua ? ab?.delta_ua_w_k : (ab?.delta_total_w ?? (ab?.strategy_b && ab?.strategy_a
    ? (ab.strategy_b[metricKey] ?? 0) - (ab.strategy_a[metricKey] ?? 0) : null));
  const solvedCases = useMemo(() => (cases || []).filter(row => !row.pending && Number.isFinite(row[metricKey])), [cases, metricKey]);
  const [refId, setRefId] = useState("");
  const defaultRef = useMemo(() => {
    if (!solvedCases.length) return null;
    const hottest = solvedCases.reduce((best, item) => item[metricKey] > best[metricKey] ? item : best, solvedCases[0]);
    if (hottest.scenario_id !== current?.scenario_id) return hottest;
    return solvedCases.reduce((best, item) => item[metricKey] < best[metricKey] ? item : best, solvedCases[0]);
  }, [solvedCases, current, metricKey]);
  const refCase = solvedCases.find(row => row.scenario_id === refId) ?? defaultRef;

  if (!hasStrategySlots && !ab) {
    const curVal = current?.[metricKey];
    const refVal = refCase?.[metricKey];
    const diff = Number.isFinite(curVal) && Number.isFinite(refVal) ? curVal - refVal : null;
    return <section className="dock-comparison" data-testid="workflow-ab-comparison" data-comparison-kind="scenario">
      <header>
        <b>工况热负荷对比</b>
        {stale && <span>配置已变更，以下为上次计算结果</span>}
        {solvedCases.length > 1 && <WorkflowSelect
          aria-label="选择参考工况"
          value={refCase?.scenario_id || ""}
          disabled={busy}
          options={solvedCases.map(row => ({value: row.scenario_id, label: displayText(row.short_label || row.label || "工况")}))}
          onChange={setRefId}
        />}
      </header>
      <div className="comparison-values">
        <div>
          <span>当前工况 {displayText(current?.short_label || current?.label || "—")}</span>
          <strong>{formatWatts(curVal)}</strong>
        </div>
        <div>
          <span>参考工况 {displayText(refCase?.short_label || refCase?.label || "—")}</span>
          <strong>{formatWatts(refVal)}</strong>
        </div>
        <div>
          <span>负荷差值（当前 − 参考）</span>
          <strong>{diff == null ? "—" : formatWatts(diff)}</strong>
        </div>
      </div>
    </section>;
  }

  return <section className="dock-comparison" data-testid="workflow-ab-comparison" data-comparison-kind="strategy">
    <header>
      <b>{!ab ? "暂无策略对比" : matches ? displayText(current?.label)
        : "上次计算工况 " + displayText(source?.label || "")}</b>
      {stale && <span>配置已变更，以下为上次计算结果</span>}
      {(!matches || stale || !ab) && <Button variant="ghost" size="sm" type="button" className="button button-primary" disabled={busy}
        onClick={recalculate}>重算当前工况对比</Button>}
      <Button variant="ghost" size="sm" type="button" className="button" disabled={busy} onClick={configure}>设置对比策略</Button>
    </header>
    {ab && <div className="comparison-values">
      {[ab.strategy_a, ab.strategy_b].map((strategy, index) => <div key={index}>
        <span>{index ? "方案 B" : "方案 A"} {strategy.title || strategy.id}</span>
        <strong>{ua ? strategy.ua_total_w_k == null ? "UA 无定义" : formatValue(strategy.ua_total_w_k, 2) + " W/K"
          : formatWatts(strategy[metricKey] ?? strategy.total_w)}</strong>
      </div>)}
      <div><span>{ua ? "UA 变化（B − A）" : "总载荷变化（B − A）"}</span>
        <strong>{delta == null ? "不可用" : ua ? (delta > 0 ? "+" : "") + formatValue(delta, 2) + " W/K" : formatWatts(delta)}</strong></div>
    </div>}
  </section>;
}

const dockTabs = [["params", "参数", Table2], ["trace", "公式过程", BookOpen], ["breakdown", "热流构成", ChartBar], ["compare", "策略对比", GitCompare]];
/** Keep independent scroll containers alive even while the dock is collapsed. @param {object} props */
function Dock({active = true, domainUI, tab, setTab, lastTab, run, current, cases, view, generic, selectedNode, trace, traceError, stale, busy, draft, catalog, parameters, select, recalculate, configure, onHoverHeat}) {
  const HeatBreakdown = domainUI.contributionView || SharedHeatBreakdown;
  const TransientView = domainUI.transientView;
  const expanded = !!tab;
  const label = displayText(current?.label);
  const status = busy ? "计算中" : stale ? "结果已过期" : !current ? "未计算" : current.status === "passed" || generic ? "通过" : "需复核";
  const openTab = id => setTab(id);
  const siblingSteps = useMemo(() => {
    if (!selectedNode || !draft || generic) return [];
    const stages = projectModules(draft, catalog);
    const mod = stages.flatMap(stage => stage.modules).find(item => item.nodeIds.includes(selectedNode.id));
    if (!mod || mod.nodeIds.length <= 1) return [];
    return mod.nodeIds.map(id => {
      const node = draft.nodes.find(item => item.id === id);
      return node ? {id: node.id, title: displayText(nameOf(node))} : null;
    }).filter(Boolean);
  }, [selectedNode, draft, catalog, generic]);
  const summaryItems = useMemo(() => {
    if (!generic && domainUI.handoffSummary) return domainUI.handoffSummary(current);
    const targets = current?.sankey?.targets ?? current?.sankey?.zones;
    if (Array.isArray(targets) && targets.length > 0) {
      const total = current?.total_w ?? targets.reduce((acc, z) => acc + (Number(z.total_w) || 0), 0);
      const items = [{key: "total", label: "总计", value: formatWatts(total), primary: true}];
      if (targets.length === 1 && view?.metrics?.length > 1) {
        for (const metric of view.metrics.slice(1, 4)) {
          const val = current?.[metric.key];
          items.push({key: metric.key, label: metric.label, value: metric.unit === "W" ? formatWatts(val) : `${formatValue(val, 2)}${metric.unit ? " " + metric.unit : ""}`});
        }
      } else {
        for (const zone of targets) {
          items.push({key: zone.id || zone.label, label: displayText(zone.label), value: formatWatts(zone.total_w)});
        }
      }
      return items;
    }
    return (view?.metrics ?? []).slice(0, 4).map((metric, idx) => ({
      key: metric.key,
      label: metric.label,
      primary: idx === 0,
      value: metric.unit === "W" ? formatWatts(current?.[metric.key]) : `${formatValue(current?.[metric.key], 2)}${metric.unit ? " " + metric.unit : ""}`,
    }));
  }, [generic, current, view, domainUI]);
  return <aside id={active ? "workflow-sidebar-pane" : undefined} className="workflow-dock" data-testid="workflow-dock" aria-label="工况计算结果" data-expanded={expanded}>
    {!expanded && <div className="dock-rail">
      <AppTooltip label="展开右侧结果栏" shortcut="]"><Button variant="ghost" size="sm" type="button" className="dock-rail-toggle" data-testid="toggle-right-sidebar" aria-expanded={false}
        aria-label="展开右侧结果栏" onClick={() => setTab(lastTab || "params")}>
        <PanelRightOpen size={16}/>
      </Button></AppTooltip>
      <div className="dock-rail-tabs">{dockTabs.map(([id, title, Icon]) => <AppTooltip key={id} label={title} side="left"><Button variant="ghost" size="sm" type="button"
        aria-expanded={false} aria-label={title} data-dock-tab={id} onClick={() => openTab(id)}>
        <Icon size={16}/></Button></AppTooltip>)}</div>
    </div>}
      {expanded && <header className="dock-header">
        <div className="dock-title-row">
          <AppTooltip label={label}><b>{label || "暂无工况"}</b></AppTooltip>
          <small data-ok={status === "通过"}>{status}</small>
          <AppTooltip label="收起右侧结果栏" shortcut="]"><Button variant="ghost" size="sm" type="button" className="dock-collapse" data-testid="toggle-right-sidebar" aria-expanded={true}
            aria-label="收起右侧结果栏" onClick={() => setTab(null)}>
            <PanelRightClose size={16}/>
          </Button></AppTooltip>
        </div>
        <div className="dock-summary" data-testid="dock-summary">
          {summaryItems.map(item => <div key={item.key}>
            <span>{item.label}</span>{item.primary ? <strong>{item.value}</strong> : <b>{item.value}</b>}
          </div>)}
        </div>
        <SlidingTabContainer activeKey={tab} variant="underline" className="dock-tabs" role="tablist" aria-label="右侧分析面板">
          {dockTabs.map(([id, title, Icon]) => <Button variant="ghost" size="sm" key={id} type="button" role="tab" aria-selected={tab === id}
            aria-expanded={tab === id} data-dock-tab={id} onClick={() => openTab(id)}>
            <Icon size={14}/><span>{title}</span></Button>)}
        </SlidingTabContainer>
      </header>}
      <div className="dock-content" data-dock-content="params" hidden={tab !== "params"}>{parameters}</div>
      <div className="dock-content" data-dock-content="trace" hidden={tab !== "trace"} key={selectedNode?.id}>
        {siblingSteps.length > 1 && <div className="dock-substeps" role="group" aria-label="模块内步骤切换">
          {siblingSteps.map(step => <Button variant="ghost" size="sm" key={step.id} type="button" data-substep-id={step.id}
            aria-pressed={step.id === selectedNode?.id} onClick={() => select(step.id)}>{step.title}</Button>)}
        </div>}
        {selectedNode ? <section className="wf-trace" id="workflow-formula-trace">
          <aside><h3>{displayText(nameOf(selectedNode))}</h3>{stale && <span className="dock-trace-stale">上次结果</span>}<InputGroups {...{trace, current}}/></aside>
          <TraceDetail trace={trace} error={traceError} expression={selectedNode.config?.expression}/>
        </section> : <p className="empty-state">未选择节点</p>}
      </div>
      <div className="dock-content" data-dock-content="breakdown" hidden={tab !== "breakdown"}>
        {TransientView && tab === "breakdown" && <TransientView current={current} stale={stale}/>}
        {HeatBreakdown && <HeatBreakdown caseResult={current} draft={draft} onSelectNode={select} onHoverHeat={onHoverHeat}/>}
      </div>
      <div className="dock-content" data-dock-content="compare" hidden={tab !== "compare"}>
        <Comparison {...{run, current, cases, draft, view, stale, busy, recalculate, configure}}/>
      </div>
  </aside>;
}

/** Bind registry ports to editable instances and fill in only missing positions. @param {object} graph @param {object[]} entries */
function prepareDraft(graph, entries) {
  const nodes = graph.nodes.map(node => ({enabled: true, ...node, ...entries.find(item => item.type === node.type)}));
  const edges = normalizeEdges(graph.edges || []);
  const draft = {solver: {}, strategies: {}, ...graph, nodes, edges};
  if (nodes.every(node => Number.isFinite(node.position?.x) && Number.isFinite(node.position?.y))) return draft;
  const positions = new Map(arrange(draft).nodes.map(node => [node.id, node.position]));
  return {...draft, nodes: nodes.map(node => Number.isFinite(node.position?.x) && Number.isFinite(node.position?.y)
    ? node : {...node, position: positions.get(node.id)})};
}

/** Mount one editor and retain its document and calculation baseline by instance. @param {object} props */
export function WorkflowWorkbench({active, initialProject, projectTools, preset, sessionKey, sessions, fleetCatalog,
  railTab: controlledRailTab, onRailTabChange, sharedScenarioLibraries, onSummaryChange}) {
  const metadata = useMemo(() => ({...preset, parameter_catalog: adaptParameterCatalog(preset.parameter_catalog)}), [preset]);
  const ui = getDomainUI(preset.domain_id);
  const generic = !metadata.parameter_catalog;
  const projection = metadata.view_projection;
  const Overview = ui.overview;
  const EnvelopeView = ui.envelopeView;
  const [mode, setMode] = useState("studio");
  const [localRailTab, setLocalRailTab] = useState("lines");
  const railTab = controlledRailTab ?? localRailTab;
  const setRailTab = onRailTabChange ?? setLocalRailTab;
  const [editMode, setEditMode] = useState("engineering");
  const [navigation, setNavigation] = useState(null);
  const [modifiedNodeIds, setModifiedNodeIds] = useState(() => new Set());
  const [envelopeCamera, setEnvelopeCamera] = useState(defaultCamera);
  const [blueprintHover, setBlueprintHover] = useState(null);
  const [selectedPort, setSelectedPort] = useState("");
  const [sidebarTab, setSidebarTab] = useState(() => compactWorkspace() ? null : "params");
  const [lastSidebarTab, setLastSidebarTab] = useState("params");
  const [envelopeRightOpen, setEnvelopeRightOpen] = useState(() => !compactWorkspace());
  const [envelopeFull, setEnvelopeFull] = useState(false);
  const envelope = mode === "envelope";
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
    return entries.map(entry => !entry.strategy_slots?.length ? entry : {...entry,
      strategy_slots: entry.strategy_slots.map(slot => ({...slot, workflow_id: workflowId}))});
  }, [metadata, generic, initialProject, preset]);
  const [opened] = useState(() => {
    const cached = sessions.get(sessionKey);
    if (cached) return cached;
    const source = initialProject || preset.default_project;
    const scenarioSetId = initialProject ? source.scenario_sets[0].id : preset.default_scenario_set_id;
    const project = {...source, workflow: prepareDraft(source.workflow, catalog)};
    return {baseline: project, history: {past: [], present: {project, scenarioSetId, compare: null}, future: []}};
  });
  const [history, dispatch] = useReducer(historyReducer, opened.history);
  const {project, scenarioSetId, compare} = history.present;
  const draft = project?.workflow;
  const resolveProject = useMemo(() => project?.schema_version === 3 ? {...project, workflow: calculationInput(draft)} : null, [project, draft]);
  const {resolved, error: resolveError} = useResolvedModel(resolveProject);
  const requestSeq = useRef(0);
  const currentDocument = useRef(null);
  useLayoutEffect(() => { currentDocument.current = history.present; }, [history.present]);
  const [run, setRun] = useState(opened.run ?? null);
  const [lastRunSnapshot, setLastRunSnapshot] = useState(opened.lastRunSnapshot ?? null);
  const [caseId, setCaseId] = useState(opened.caseId ?? "");
  const [selected, setSelected] = useState("");
  const select = useCallback((id, port = "") => { setSelected(id || ""); setSelectedPort(id ? port || "" : ""); }, []);
  const [editor, setEditor] = useState(null);
  const [busy, setBusy] = useState(!opened.run);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [pendingOpen, setPendingOpen] = useState(false);
  const selectedScenarioSet = project?.scenario_sets.find(set => set.id === scenarioSetId);
  const isSplitEnvelope = preset.domain_id === "thermal_cabin" && EnvelopeView === BuiltinEnvelopeView && Boolean(selectedScenarioSet);
  const hideRightPane = envelope && (!isSplitEnvelope || envelopeFull);
  const {workspaceRef, collapsed, autoCollapsedLeft, toggleLeft, leftPane, rightPane, dragging, style} =
    usePaneResize({
      active,
      envelope: hideRightPane,
      rightOpen: envelope ? envelopeRightOpen : !!sidebarTab,
      closeRight: envelope ? () => setEnvelopeRightOpen(false) : () => setSidebarTab(null),
      notify: setNotice,
    });

  useLayoutEffect(() => {
    sessions.set(sessionKey, {baseline: opened.baseline, history, run, lastRunSnapshot, caseId});
  }, [sessions, sessionKey, opened, history, run, lastRunSnapshot, caseId]);
  const stale = useMemo(() => !!run && run.signature !== signature(project, scenarioSetId, compare, preset?.physics_options_schema),
    [run, project, scenarioSetId, compare, preset]);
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

  /** Accept only the newest result for the current document. @param {object} source @param {string} setId @param {object|null} comparison @param {string} focus */
  async function calculate(source, setId, comparison, focus) {
    const seq = ++requestSeq.current;
    setBusy(true); setError(""); setNotice("");
    try {
      const validFocus = focus && source.scenario_sets.find(set => set.id === setId)?.scenarios.some(row => row.id === focus);
      const payload = serializePayload(source, setId, comparison, validFocus ? {scenario_id: focus, single_case_only: false} : {});
      const response = await request("/api/workflow/calculate", payload);
      if (seq !== requestSeq.current) return;
      if (!response.run_id || !response.cases?.length) throw new Error("计算响应缺少运行编号或工况");
      setIssues({});
      setRun({...response, signature: signature(source, setId, comparison, preset?.physics_options_schema)});
      setLastRunSnapshot({project: structuredClone(source), scenarioSetId: setId, compare: comparison ? structuredClone(comparison) : null});
      setCaseId(old => validFocus && response.cases.some(item => item.scenario_id === old) ? old : response.active_case_id || response.cases[0].scenario_id);
    } catch (cause) {
      if (seq !== requestSeq.current) return;
      reportIssue(cause);
      if (cause.nodeId) select(cause.nodeId);
      setError("计算失败：" + cause.message);
    }
    finally { if (seq === requestSeq.current) setBusy(false); }
  }

  useEffect(() => {
    const document = opened.history.present;
    if (!opened.run) calculate(document.project, document.scenarioSetId, document.compare, opened.caseId);
    return () => { requestSeq.current++; };
  }, [opened]);

  /** Clear transient messages on any undoable document operation. @param {object} action */
  function edit(action) {
    const target = action.project ?? (action.type === "undo" ? history.past.at(-1) : history.future[0])?.project;
    if (!target) return;
    requestSeq.current++;
    setBusy(false);
    const next = target.workflow;
    if (Object.keys(issues).length) {
      const edited = new Set(draft.nodes.filter(n => !next.nodes.some(v => v.id === n.id && v.config === n.config && v.enabled === n.enabled)).map(n => n.id));
      if (project.model !== target.model || project.aircraft !== target.aircraft || draft.edges !== next.edges || draft.strategies !== next.strategies) setIssues({});
      else for (const id of edited) clearIssue(id);
    }
    setError(""); setNotice(""); setEditor(null); setBlueprintHover(null); dispatch(action);
  }
  /** Commit a staged document and preserve active comparison unless explicitly changed. @param {object} next @param {object} comparison */
  function commitProject(next, comparison = compare) {
    edit({type: "edit", project: next, scenarioSetId, compare: comparison});
  }
  /** Open the selected node without changing the viewport, carrying any unsaved quick-editor draft.
   * @param {string} id @param {string} [slot] @param {object|null} [initialDraft] */
  function open(id, slot, initialDraft = null) {
    if (busy || !id) return;
    setBlueprintHover(null);
    select(id); setEditor({id, slot, initialDraft});
  }
  /** Preserve the search and mode filters when pivoting from the envelope. @param {string} id */
  function chooseCase(id) {
    if (cases.some(row => row.scenario_id === id)) setCaseId(id);
    setMode("studio");
  }

  /** Replace only the selected set and reject late imports targeting a superseded revision. @param {object[]} scenarios */
  function commitScenarios(scenarios) {
    if (!scenarios.length) { setNotice("请至少保留一个工况"); return; }
    if (currentDocument.current !== history.present) { setNotice("工程已变更，请重新导入工况"); return; }
    commitProject({...project, scenario_sets: project.scenario_sets.map(set =>
      set.id === scenarioSetId ? {...set, scenarios} : set)});
  }

  /** Keep a comparison aligned with its active strategy, including parameterized transactions. @param {object} workflow */
  function commitWorkflow(workflow) {
    const slot = compare?.interface_id;
    const strategy = workflow.strategies?.[slot];
    let next = compare;
    if (slot && strategy && strategy !== draft.strategies?.[slot]) {
      next = {...compare, strategy_a: strategy, strategy_b: compare.strategy_b === strategy ? compare.strategy_a : compare.strategy_b};
    }
    commitProject({...project, workflow}, next);
  }

  /** Sync selected node and quiet parameter anchor without forcing a tab switch away from trace/breakdown/compare. @param {string} id @param {string} [port] @param {string} [part] */
  function selectNode(id, port = "", part) {
    select(id, port);
    if (!id) return;
    const node = draft?.nodes.find(n => n.id === id);
    if (!node) return;
    if (generic) {
      const editorSection = ui.editorSection?.(node.type, part);
      if (editorSection) {
        setNavigation({editorSection, nodeId: id, part, ts: Date.now()});
        setSidebarTab("params");
      } else if (!sidebarTab) {
        setSidebarTab(lastSidebarTab || "trace");
      }
      return;
    }
    const category = categoryForModule(moduleForNode(node.type, port));
    if (category) {
      const group = ui.parameterGroup?.(node.type, port) ?? "solver";
      setNavigation({category, group, nodeId: id, part});
    }
    if (!sidebarTab) setSidebarTab(lastSidebarTab || "params");
  }

  /** Open a formula without disturbing parameter filters. @param {string} id @param {string} port */
  function selectStep(id, port = "") {
    select(id, port); setSidebarTab("trace");
  }

  const undo = history.past.length ? () => edit({type: "undo"}) : undefined;
  const redo = history.future.length ? () => edit({type: "redo"}) : undefined;
  useEffect(() => {
    if (!active || !draft) return;
    /** Respect native text editing, IME composition and every open modal. @param {KeyboardEvent} event */
    function keyboard(event) {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.metaKey ||
        event.target.isContentEditable || event.target.closest?.("input,textarea,select") ||
        document.querySelector('dialog[open], [aria-modal="true"], [data-testid="strategy-quick-editor"]')) return;
      const key = event.key.toLowerCase();
      if (event.ctrlKey && !event.altKey) {
        if (key === "z" && !event.shiftKey && envelope && !busy) undo?.();
        else if (envelope && !busy && (key === "z" || key === "y" && !event.shiftKey)) redo?.();
        else if (!event.shiftKey && ["1", "2"].includes(key)) setMode(key === "1" ? "studio" : "envelope");
        else return;
      } else if (event.altKey && !event.ctrlKey && !event.shiftKey && /^[1-4]$/.test(key)) {
        setMode("studio"); setSidebarTab(dockTabs[Number(key) - 1][0]);
      } else if (!event.ctrlKey && !event.altKey && !event.shiftKey) {
        if (key === "[") toggleLeft();
        else if (key === "]") {
          if (!envelope) setSidebarTab(sidebarTab ? null : lastSidebarTab);
          else if (isSplitEnvelope && !envelopeFull) setEnvelopeRightOpen(open => !open);
          else return;
        }
        else return;
      } else return;
      event.preventDefault();
    }
    window.addEventListener("keydown", keyboard);
    return () => window.removeEventListener("keydown", keyboard);
  });

  /** Export one case or the envelope with its own worked example. @param {string} format @param {object} options */
  async function download(format, options) {
    if (!run || stale || busy) return;
    const seq = requestSeq.current;
    try {
      const payload = {run_id: run.run_id, format, scope: options?.scope || "envelope",
        representative_scenario_id: options?.representativeScenarioId};
      if (payload.scope === "case") payload.scenario_id = current.scenario_id;
      const file = await request("/api/workflow/export", payload, true);
      if (seq !== requestSeq.current) return;
      saveFile(file, generic ? draft.id + "." + format : formats.find(item => item[0] === format)[3]);
      setNotice("已导出 " + format.toUpperCase());
    } catch (cause) { if (seq === requestSeq.current) setError("导出失败：" + cause.message); }
  }
  /** Save the editable input independently of result freshness or server redaction. */
  function saveProject() {
    const input = serializePayload(project, scenarioSetId, compare).project;
    saveFile(JSON.stringify(input, null, 2) + "\n", project.schema_version === 2 ? "thermal-load-project-v2.json" : draft.id + "-v3.json");
    setNotice("已保存可编辑工程 JSON");
  }

  /** Re-run the envelope with the latest committed document and active comparison focus. */
  function recalculate() {
    setPendingOpen(false);
    const latest = currentDocument.current?.project ? currentDocument.current : {project, scenarioSetId, compare};
    calculate(latest.project, latest.scenarioSetId, latest.compare, caseId);
  }

  /** Open the interface responsible for the current comparison. */
  function configure() {
    const slot = compare?.interface_id || run?.ab_comparison?.interface_id || ui.defaultComparison;
    const owner = draft.nodes.find(node => node.strategy_slots?.some(item => item.interface_id === slot));
    if (owner) open(owner.id, slot);
    else setNotice("当前工作流中没有对应的策略节点");
  }

  // Avoid re-rendering every editable cell on pointer movement over the drawing or a module.
  const parameters = useMemo(() => {
    if (!project) return null;
    if (generic) {
      return <UnifiedModelParameters
        project={project}
        catalog={metadata}
        resolved={resolved}
        current={drawingCase}
        busy={busy}
        editors={ui.entityEditors}
        navigation={navigation}
        onChange={commitProject}
      />;
    }
    return <ParameterPanel catalog={metadata.parameter_catalog} project={project}
      baselineProject={preset.default_project} initialProject={opened.baseline} {...{busy, navigation}}
      onHover={setBlueprintHover} onModifiedNodes={setModifiedNodeIds} onEditProject={next => commitProject(next)}
      onImportResult={(updatedProject, updatedWorkflow) => {
        if (currentDocument.current !== history.present) {
          setNotice("工程已变更，请重新导入参数");
          return;
        }
        commitProject({...updatedProject, workflow: prepareDraft(updatedWorkflow, catalog)});
      }} onOpenFormula={selectStep} notify={setNotice}/>;
  }, [generic, metadata, preset, history.present, resolved, drawingCase, busy, navigation, catalog, issues, ui.entityEditors]);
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
    blueprintHover?.nodeId && ["param", "blueprint", "heat"].includes(blueprintHover.source) ? [blueprintHover.nodeId] : []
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
      setMode("envelope");
      if (isSplitEnvelope) setEnvelopeRightOpen(true);
      return;
    }
    if (item.kind === "strategy" && item.nodeId) {
      open(item.nodeId, item.slotId);
      return;
    }
    if (item.kind === "param") {
      if (item.nodeId) select(item.nodeId);
      setSidebarTab("params");
      if (item.category && item.group) {
        setNavigation({category: item.category, group: item.group, nodeId: item.nodeId, ts: Date.now()});
      }
      return;
    }
    if (item.nodeId) selectNode(item.nodeId);
  }

  const state = error || (!busy && !run) ? "error" : busy ? "normal" : stale ? "dirty" : "ok";
  const status = error ? "操作失败" : busy ? "运行中" : !run ? "尚无结果" : stale ? "待重算" : `${count} 工况完成`;
  const blueprintElement = project && Overview && <Overview resolved={resolved}
    target={blueprintHover || (selected ? {source: "node", nodeId: selected, port: selectedPort} : null)}
    current={drawingCase} {...{project, stale}}
    onSelectNode={(id, port, part) => selectNode(id, port, part)}
    onHoverPart={setBlueprintHover}/>;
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
      cold: solved.reduce((best, row) => row[metricKey] < best[metricKey] ? row : best, solved[0]),
      hot: solved.reduce((best, row) => row[metricKey] > best[metricKey] ? row : best, solved[0]),
      count: solved.length,
    } : null;
    onSummaryChange(sessionKey, {
      current: drawingCase,
      stale,
      badgeText,
      expectedCount: cases.length,
      envelopeRange,
    });
  }, [onSummaryChange, sessionKey, drawingCase, stale, projection, cases]);
  const railExtremes = useMemo(() => !generic ? envelopeExtremes(cases) : run?.envelope_summary?.extremes || {}, [generic, cases, run]);
  const railExtremeLabels = useMemo(() => !generic ? extremeLabels
    : Object.fromEntries((projection?.extremes || []).map(item => [item.id, item.label])), [generic, projection]);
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
      edit({type: "edit", project, scenarioSetId: targetId, compare});
      calculate(project, targetId, compare);
      return;
    }
    const external = domainLibraries.find(set => set.id === targetId);
    if (!external) return;
    const cleanSet = {id: external.id, name: external.name, scenarios: structuredClone(external.scenarios)};
    const nextProject = {...project, scenario_sets: [...project.scenario_sets, cleanSet]};
    edit({type: "edit", project: nextProject, scenarioSetId: targetId, compare});
    calculate(nextProject, targetId, compare);
  }

  const packProps = {libraries: domainLibraries, scenarioSetId, busy, onSwitch: selectScenarioLibrary};
  const activeTitle = displayText(fleetCatalog?.files?.[fleetCatalog?.selectedId]?.label?.replace(/\s*\|\s*v\d+$/i, "")
    || preset.title || project?.name || "当前机型");
  const fleetCount = fleetCatalog ? (fleetCatalog.presets?.length ?? 0) + Object.keys(fleetCatalog.files ?? {}).length : 1;
  const fleetContent = fleetCatalog ? <FleetRail {...fleetCatalog}/> : blueprintElement;
  const casesContent = <UnifiedCaseList key={scenarioSetId} view={projection} {...packProps}
    {...{cases, current, collapsed, stale}} extremes={railExtremes} extremeLabels={railExtremeLabels}
    onChoose={chooseCase} notify={setNotice}/>;
  const hudNavigation = <div className="workflow-nav-cluster">
        <SlidingTabContainer as="nav" activeKey={mode} variant="underline" className="workflow-mode-pills" aria-label="工作台视图">
          <Button variant="ghost" size="sm" type="button" data-workflow-mode="studio" aria-pressed={!envelope} onClick={() => setMode("studio")}>计算流程</Button>
          <Button variant="ghost" size="sm" type="button" data-workflow-mode="envelope" aria-pressed={envelope} onClick={() => setMode("envelope")} disabled={!draft}>
            <span>包线分析</span>{Number.isFinite(count) && <span className="wf-count-badge">{count}</span>}</Button>
        </SlidingTabContainer>
        {!generic && !envelope && <SlidingTabContainer activeKey={editMode} variant="pill" className="workflow-edit-toggle" role="group" aria-label="流程操作模式">
          <Button variant="ghost" size="sm" type="button" data-workflow-edit-mode="engineering" aria-pressed={!canEditTopology} onClick={() => setEditMode("engineering")}>工程模式</Button>
          <Button variant="ghost" size="sm" type="button" data-workflow-edit-mode="orchestration" aria-pressed={canEditTopology} onClick={() => setEditMode("orchestration")}>编排模式</Button>
        </SlidingTabContainer>}
        {!envelope && ui.physicsOptions?.({project, preset, current: drawingCase, busy,
          onChangeOptions: options => commitProject({...project, workflow: {...draft, options}})})}
      </div>;
  const actions = <div className="workflow-actions">
        <div className="workflow-status-anchor"><Popover open={pendingOpen} onOpenChange={setPendingOpen}>
          {stale && pendingChanges.length > 0 && !busy && !error ? <PopoverTrigger asChild><Button variant="ghost" size="sm" id="status" type="button" role="status"
            className="workflow-status-strip is-clickable" data-state={state}
            aria-expanded={pendingOpen} aria-haspopup="dialog"
            aria-label="待重算修改项">
            <AlertTriangle size={14}/>
            <span>{status}</span>
            <span className="wf-count-badge is-amber">{pendingChanges.length}</span>
            <ChevronDown size={13} className={pendingOpen ? "is-flipped" : ""}/>
          </Button></PopoverTrigger> : <div id="status" role="status" className="workflow-status-strip" data-state={state}
            aria-label={error || (stale ? "配置已变更" : status)}>
            {busy ? <LoaderCircle className="spin" size={14}/> : error || stale ? <AlertTriangle size={14}/> : <Check size={14}/>}
            <span>{status}</span>
          </div>}
          {pendingOpen && stale && pendingChanges.length > 0 && <PopoverContent align="end" className="workflow-pending-popover"
            data-testid="pending-changes-banner" role="dialog" aria-label="待重算修改列表">
            <header>
              <strong>待重算修改</strong>
              <span className="wf-count-badge is-amber">{pendingChanges.length}</span>
              <Button variant="ghost" size="sm" type="button" className="wf-pending-run" disabled={busy} onClick={recalculate}>
                <Play size={12} fill="currentColor"/>立即重算
              </Button>
            </header>
            <div className="wf-pending-rows">
              {pendingChanges.map(item => <Button variant="ghost" size="sm" key={item.id} type="button" className="wf-pending-row"
                data-pending-change={item.id} onClick={() => inspectPendingChange(item)}>
                <span className="wf-pending-name">{item.label}</span>
                <span className="wf-pending-val">{item.beforeText} → {item.afterText}{item.unit ? " " + item.unit : ""}</span>
              </Button>)}
            </div>
          </PopoverContent>}
        </Popover></div>
        <AppTooltip label="保存工程 JSON">
          <Button variant="ghost" size="sm" id="save-project" type="button" className="button" aria-label="保存工程 JSON"
            disabled={!draft} onClick={saveProject}><Save size={15}/><span>保存</span></Button>
        </AppTooltip>
        <ExportPopover exportFormats={projection?.export_formats} {...{run, current, stale, busy, download, generic}}/>
      </div>;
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
    stale: stale || !run,
    busy,
    onCommitScenarios: commitScenarios,
    onRecalculate: recalculate,
    onPivot: chooseCase,
    onUndo: undo,
    onRedo: redo,
    showUndoRedo: true,
    full: envelopeFull,
    onFullChange: setEnvelopeFull,
  });
  return <section ref={workspaceRef} className="project-workspace workflow-workbench"
    data-active={active} data-testid="workflow-workbench" data-domain-id={preset.domain_id}
    data-left-collapsed={collapsed} data-resizing={dragging || undefined} style={style} hidden={!active}>
    {active && <ResizableWorkbenchPane pane={leftPane}>
      <TnoProductionRail collapsed={collapsed} onToggle={toggleLeft} railTab={railTab} onRailTabChange={setRailTab}
      cases={cases} current={drawingCase} view={projection} generic={generic} stale={stale} busy={busy}
      onChooseCase={chooseCase} extremes={railExtremes} extremeLabels={railExtremeLabels}
      fleetCount={fleetCount} activeTitle={activeTitle} activeId={fleetCatalog?.selectedId}
      showActiveCaseBar={false}
      fleetContent={fleetContent} casesContent={casesContent}/>
    </ResizableWorkbenchPane>}
    <div className="workflow-stage">
      {active && hudNavigation}
      {active && actions}
      {(error || notice || resolveError) && <div className={`project-message ${error ? "is-error" : ""} ${error && !draft ? "bootstrap-error" : ""}`} role={error ? "alert" : "status"}>
        {generic ? error || notice || resolveError : displayText(error || notice || resolveError)}{draft && !resolveError && <Button variant="ghost" size="sm" type="button" onClick={() => { setError(""); setNotice(""); }}>关闭</Button>}</div>}
      {draft && <div className="workflow-studio" hidden={envelope}
        data-auto-collapsed-left={autoCollapsedLeft} data-sidebar-expanded={!!sidebarTab}>
        <div id="workflow-canvas-pane" className="workflow-execution" data-collapsed={collapsed} data-testid="workflow-execution">
          <div className="workflow-main" role={active ? "main" : undefined} data-selected-node={selected} data-selected-port={selectedPort}>
            <Canvas
              projection={projection} generic={generic} moduleIcon={ui.moduleIcon || BlueprintMini} isBranchOff={ui.isBranchOff}
              blueprint={railTab === "cases" ? blueprintElement : null}
              {...{project, scenarioSetId, compare, serializePayload, draft, core, catalog, current: drawingCase, traces,
                selected, selectedPort, open, history, undo: () => undo?.(), redo: () => redo?.(),
                active: active && !envelope, modal: !!editing, locked: busy, busy, stale, getTrace, notify: setNotice,
                issues, tracked, canEditTopology, customized, highlightedNodeIds, recalculate}}
              modifiedNodeIds={effectiveModifiedNodeIds}
              pendingCount={pendingChanges.length}
              select={selectNode}
              commit={commitWorkflow}
              commitProject={commitProject}
              enterDeveloper={() => setEditMode("orchestration")}
              onHoverNode={id => setBlueprintHover(id ? {source: "node", nodeId: id} : null)}
              onNavigateParamGroup={(category, group, nodeId) => {
                if (nodeId) select(nodeId);
                setSidebarTab("params");
                setNavigation({category, group, nodeId, ts: Date.now()});
              }}
            />
          </div>
        </div>
      </div>}
      {selectedScenarioSet && <div className="envelope-scroll" hidden={!envelope}>
        {isSplitEnvelope ? <EnvelopeStage controller={envelopeController} packPicker={packPicker} hudInStage/>
          : generic || !EnvelopeView ? <GenericEnvelope hudInStage packPicker={packPicker} {...{cases, current, run, busy, stale}} view={projection}
            onPivot={chooseCase} onRecalculate={recalculate}/>
          : <EnvelopeView packPicker={packPicker} scenarioSet={selectedScenarioSet} result={run} currentCaseId={current?.scenario_id}
            camera={envelopeCamera} onCameraChange={setEnvelopeCamera} stale={stale || !run} busy={busy}
            onCommitScenarios={commitScenarios} onRecalculate={recalculate} onPivot={chooseCase} onUndo={undo} onRedo={redo}/>}
      </div>}
    </div>
    {draft && <ResizableWorkbenchPane pane={rightPane} hidden={hideRightPane}>
      <div className="workflow-pane-slot" hidden={envelope}>
        <Dock active={!envelope} domainUI={ui} tab={sidebarTab} setTab={setSidebarTab} lastTab={lastSidebarTab}
          {...{run, current: drawingCase, cases, view: projection, generic, selectedNode, trace, stale, busy, draft, catalog, recalculate, configure}}
          select={selectNode} onHoverHeat={setBlueprintHover} traceError={traceError(selected) || issues[selected]}
          parameters={parameters}/>
      </div>
      {envelope && isSplitEnvelope && !envelopeFull && <EnvelopeMatrix
        controller={envelopeController}
        inSidebar
        collapsed={!envelopeRightOpen}
        onToggleCollapse={() => setEnvelopeRightOpen(open => !open)}
        onExpandAndFull={() => { setEnvelopeRightOpen(true); setEnvelopeFull(true); }}
      />}
    </ResizableWorkbenchPane>}
    {editing && <Inspector nodeDiagram={ui.nodeDiagram} generic={generic} key={editing.id} node={editing} initialSlot={editor.slot} initialDraft={editor.initialDraft} {...{project, scenarioSetId, serializePayload, current, trace, stale, canEditTopology}}
      onNavigate={id => open(id)}
      traceError={traceError(editing.id)} comparison={compare} onIssue={reportIssue} clearIssue={clearIssue}
      onClose={() => { clearIssue(editing.id); setEditor(null); }}
      onApply={(next, comparison) => {
        if (currentDocument.current !== history.present) return;
        clearIssue(editing.id);
        commitProject(next, comparison);
      }}/>}
  </section>;
}
