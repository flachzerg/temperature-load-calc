import {Button} from "@/components/ui/button";
import {Input} from "@/components/ui/input";
import {Label} from "@/components/ui/label";
import {Popover, PopoverTrigger, PopoverContent} from "@/components/ui/popover";
import {getDomainUI} from "./workbench/domainUI";
import {FleetRail, TnoProductionRail} from "./workbench/production";
import {useResolvedModel} from "./workbench/state/usePreview";
import {GenericDomainPanels, GenericCases, GenericEnvelope, joinResults} from "./workbench/views/GenericDomainPanels";
import {strategyFieldSpecs} from "./workflow/strategy/strategyModel";
import {BlueprintMini} from "./workflow/Blueprint";
import React, {useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState} from "react";
import {AlertTriangle, Bookmark, ChevronDown, BookOpen, Check, ChartBar, GitCompare, LoaderCircle, PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen, Play, Redo2, Undo2, Save, Search, Table2} from "lucide-react";
import {request, saveFile} from "./model";
import {Canvas} from "./workflow/Canvas";
import {SlidingTabContainer} from "./workflow/TabsBar";
import {ariaSort, nextSingleSort, SortButton, sortRows} from "./workflow/TableSort";
import {adaptParameterCatalog, collectPendingChanges} from "./workflow/parameterDiff";
import {categoryForModule, moduleForNode, projectModules} from "./workflow/pipelineModel";
import {defaultCamera, envelopeExtremes, extremeLabels, joinScenarios} from "./workflow/envelopeModel";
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

/** Ignore only presentation coordinates, default-equivalent strategy omissions and inactive strategy fields when comparing engineering inputs.
 * @param {object} project @param {string} scenarioSetId @param {object|null} compare */
function signature(project, scenarioSetId, compare) {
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
  const workflow = {...input, strategies: normalizedStrategies, nodes};
  return JSON.stringify([project.model ?? project.aircraft, project.scenario_sets, scenarioSetId, workflow, compare || null]);
}

/** Keep weather sections and user filters mounted across sidebar and workspace changes. @param {object} props */
function Cases({cases, current, onChoose, collapsed, onToggle, notify, blueprint, embedded = false}) {
  const [filter, setFilter] = useState("");
  const [scope, setScope] = useState("all");
  const [sort, setSort] = useState(null);
  const [folded, setFolded] = useState(new Set());
  const [bookmarks, setBookmarks] = useState(true);
  const active = useRef(null);
  const query = filter.trim().toLowerCase();
  const rows = cases.filter(row => (scope === "all" || row.mode === scope) &&
    [row.label, row.weather, row.scenario_id, row.altitude_m].join(" ").toLowerCase().includes(query));
  const groups = new Map();
  for (const row of rows) {
    const key = (row.mode === "ground" ? "地面 " : "空中 ") + row.weather;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  if (sort) {
    for (const [key, items] of groups) {
      groups.set(key, sortRows(items, sort, {
        altitude_m: row => row.altitude_m,
        t_skin_c: row => row.t_skin_c,
        total_w: row => (row.pending ? null : row.total_w),
      }));
    }
  }
  const caseColumns = [["altitude_m", "高度 m"], ["t_skin_c", "蒙皮温 °C"], ["total_w", "总载荷 W"]];
  const extremes = envelopeExtremes(cases);
  const toggle = collapsed ? "展开工况栏" : "收起工况栏";
  useLayoutEffect(() => {
    active.current?.scrollIntoView({block: "nearest"});
  }, [current?.scenario_id]);

  /** Reveal a bookmark even when the user reselects the same row. @param {object} item */
  function bookmark(item) {
    if (!rows.includes(item)) {
      setFilter(""); setScope("all");
      notify("已清除工况筛选，显示选中的极值工况");
    }
    const key = (item.mode === "ground" ? "地面 " : "空中 ") + item.weather;
    const next = new Set(folded);
    next.delete(key);
    setFolded(next);
    onChoose(item.scenario_id);
    requestAnimationFrame(() => active.current?.scrollIntoView({block: "nearest"}));
  }

  const tree = <div className="case-tree" hidden={collapsed}>
      <Label><Search size={14}/><Input type="search" aria-label="搜索工况" placeholder="筛选天气或高度" value={filter}
        onChange={event => setFilter(event.target.value)}/></Label>
      <SlidingTabContainer activeKey={scope} variant="pill" className="case-scopes" role="group" aria-label="工况模式">
        {Object.entries({all: "全部", flight: "空中", ground: "地面"}).map(([id, label]) =>
          <Button variant="ghost" size="sm" key={id} type="button" data-case-scope={id} aria-pressed={id === scope} onClick={() => setScope(id)}>{label}</Button>)}
      </SlidingTabContainer>
      <div className="case-extremes">
        <Button variant="ghost" size="sm" type="button" aria-expanded={bookmarks} onClick={() => setBookmarks(!bookmarks)}>
          <Bookmark size={14}/>环控选型极值<ChevronDown size={14}/></Button>
        {bookmarks && Object.entries(extremeLabels).map(([key, label]) => {
          const item = extremes[key];
          return <Button variant="ghost" size="sm" type="button" key={key} data-case-extreme={key} disabled={!item}
            title={item?.label || "无对应工况"} aria-pressed={!!item && item === current}
            onClick={() => bookmark(item)}><i/>{label}<strong>{formatWatts(item?.total_w)}</strong></Button>;
        })}
      </div>
      <div className="case-head" role="row">{caseColumns.map(([key, label]) => {
        const dir = sort?.key === key ? sort.direction : undefined;
        return <span key={key} role="columnheader" aria-sort={ariaSort(dir)}>
          <SortButton direction={dir} align="right" data-case-sort={key}
            onClick={() => setSort(prev => nextSingleSort(prev, key))}>{label}</SortButton>
        </span>;
      })}</div>
      <div className="case-scroll">{[...groups].map(([key, items]) => <section key={key}>
        <Button variant="ghost" size="sm" className="weather-group" type="button" aria-expanded={!folded.has(key)} onClick={() => setFolded(toggleSet(folded, key))}>
          <ChevronDown size={13}/><span>{key}</span><span className="wf-count-badge">{items.length}</span></Button>
        {!folded.has(key) && items.map(row => <Button variant="ghost" size="sm" type="button" key={row.scenario_id} ref={row === current ? active : null}
          data-workflow-case={row.scenario_id} aria-current={row === current ? "true" : undefined} title={row.label}
          className="workflow-case-row" onClick={() => onChoose(row.scenario_id)}>
          <span title={String(row.altitude_m)}>{formatValue(row.altitude_m, 4)}</span>
          <span>{formatValue(row.t_skin_c, 1)}</span>
          <strong>{row.pending ? "待算" : formatWatts(row.total_w).replace(" W", "")}</strong>
        </Button>)}
      </section>)}{!rows.length && <p className="empty-state">没有匹配的工况</p>}</div>
    </div>;
  if (embedded) return tree;
  return <aside className="workflow-case-list" aria-label="工况记录">
    <header>
      {!collapsed && <><b>工况</b><span>{rows.length !== cases.length && rows.length + " / "}{cases.length}</span></>}
      <Button variant="ghost" size="sm" type="button" data-testid="toggle-case-rail" aria-expanded={!collapsed} aria-label={toggle} title={toggle + "  ["} onClick={onToggle}>
        {collapsed ? <PanelLeftOpen size={16}/> : <PanelLeftClose size={16}/>}
      </Button>
    </header>
    {!collapsed && blueprint && <div className="left-rail-blueprint">{blueprint}</div>}
    {tree}
  </aside>;
}

/** Return a fresh disclosure set for one toggled key. @param {Set} previous @param {string} key */
function toggleSet(previous, key) {
  const next = new Set(previous);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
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

/** Show the actual comparison scope and never label another case's delta as current. @param {object} props */
function Comparison({run, current, stale, busy, recalculate, configure}) {
  const ab = run?.ab_comparison;
  const matches = run?.active_case_id === current?.scenario_id;
  const source = run?.cases.find(row => row.scenario_id === run.active_case_id);
  const ua = ab?.interface_id === "ua.definition";
  const delta = ua ? ab?.delta_ua_w_k : ab?.delta_total_w;
  return <section className="dock-comparison" data-testid="workflow-ab-comparison">
    <header>
      <b>{!ab ? "暂无 A/B 对比" : matches ? "当前工况 / " + current.label
        : "当前对比结果属于工况 " + (source?.label || "上次计算")}</b>
      {stale && <span>配置已变更，以下为上次计算结果</span>}
      {(!matches || stale || !ab) && <Button variant="ghost" size="sm" type="button" className="button button-primary" disabled={busy}
        onClick={recalculate}>重算当前工况对比</Button>}
      <Button variant="ghost" size="sm" type="button" className="button" disabled={busy} onClick={configure}>设置对比策略</Button>
    </header>
    {ab && <div className="comparison-values">
      {[ab.strategy_a, ab.strategy_b].map((strategy, index) => <div key={index}>
        <span>{index ? "B" : "A"} / {strategy.title || strategy.id}</span>
        <strong>{ua ? strategy.ua_total_w_k == null ? "UA 无定义" : formatValue(strategy.ua_total_w_k, 2) + " W/K"
          : formatWatts(strategy.total_w)}</strong>
      </div>)}
      <div><span>{ua ? "UA" : "总载荷"}变化 / B − A</span>
        <strong>{delta == null ? "不可用" : ua ? (delta > 0 ? "+" : "") + formatValue(delta, 2) + " W/K" : formatWatts(delta)}</strong></div>
    </div>}
  </section>;
}

const dockTabs = [["params", "参数", Table2], ["trace", "公式过程", BookOpen], ["breakdown", "热流构成", ChartBar], ["compare", "策略对比", GitCompare]];
const SIDEBAR_MIN = 360;
const SIDEBAR_DEFAULT = 440;
const SIDEBAR_MAX = 860;
const RAIL = 36;
const LEFT = 300;
const CENTER = 512;
const SIDEBAR_STORAGE_KEY = "temperature-load:workflow-sidebar-width";

/** Read the persisted right sidebar width without failing in restricted storage contexts. */
function initialSidebarWidth() {
  try {
    const saved = Number(window.localStorage.getItem(SIDEBAR_STORAGE_KEY));
    if (Number.isSafeInteger(saved) && saved >= SIDEBAR_MIN) return Math.min(saved, SIDEBAR_MAX);
  } catch (cause) {
    if (cause.name !== "SecurityError") throw cause;
  }
  return SIDEBAR_DEFAULT;
}

/** Keep independent scroll containers alive even while the dock is collapsed. @param {object} props */
function Dock({contributionView: HeatBreakdown, tab, setTab, lastTab, run, current, selectedNode, trace, traceError, stale, busy, draft, catalog, parameters, select, recalculate, configure, onHoverHeat}) {
  const expanded = !!tab;
  const label = displayText(current?.label);
  const status = busy ? "计算中" : stale ? "结果已过期" : !current ? "未计算" : current.status === "passed" ? "通过" : "需复核";
  const openTab = id => setTab(id);
  const siblingSteps = useMemo(() => {
    if (!selectedNode || !draft) return [];
    const stages = projectModules(draft, catalog);
    const mod = stages.flatMap(stage => stage.modules).find(item => item.nodeIds.includes(selectedNode.id));
    if (!mod || mod.nodeIds.length <= 1) return [];
    return mod.nodeIds.map(id => {
      const node = draft.nodes.find(item => item.id === id);
      return node ? {id: node.id, title: displayText(nameOf(node))} : null;
    }).filter(Boolean);
  }, [selectedNode, draft, catalog]);
  return <aside id="workflow-sidebar-pane" className="workflow-dock" data-testid="workflow-dock" aria-label="工况计算结果" data-expanded={expanded}>
    {!expanded && <div className="dock-rail">
      <Button variant="ghost" size="sm" type="button" className="dock-rail-toggle" data-testid="toggle-right-sidebar" aria-expanded={false}
        aria-label="展开右侧结果栏" title="展开右侧结果栏  ]" onClick={() => setTab(lastTab || "params")}>
        <PanelRightOpen size={16}/>
      </Button>
      <div className="dock-rail-tabs">{dockTabs.map(([id, title, Icon]) => <Button variant="ghost" size="sm" key={id} type="button"
        aria-expanded={false} aria-label={title} title={title} data-dock-tab={id} onClick={() => openTab(id)}>
        <Icon size={16}/></Button>)}</div>
    </div>}
      {expanded && <header className="dock-header">
        <div className="dock-title-row">
          <b title={label}>{label || "暂无工况"}</b>
          <small data-ok={status === "通过"}>{status}</small>
          <Button variant="ghost" size="sm" type="button" className="dock-collapse" data-testid="toggle-right-sidebar" aria-expanded={true}
            aria-label="收起右侧结果栏" title="收起右侧结果栏  ]" onClick={() => setTab(null)}>
            <PanelRightClose size={16}/>
          </Button>
        </div>
        <div className="dock-summary">
          <div><span>总计</span><strong>{formatWatts(current?.total_w)}</strong></div>
          <div><span>驾</span><b>{formatWatts(current?.cockpit_w)}</b></div>
          <div><span>客</span><b>{formatWatts(current?.cabin_w)}</b></div>
          <div><span>UA</span><b>{formatValue(current?.ua_total_w_k, 2)}</b></div>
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
          <aside><h3>{displayText(nameOf(selectedNode))} / {stale ? "上次结果" : "公式过程"}</h3><InputGroups {...{trace, current}}/></aside>
          <TraceDetail trace={trace} error={traceError} expression={selectedNode.config?.expression}/>
        </section> : <p className="empty-state">在画布中选择模块或节点，即可在此查看输入、公式推导与迭代过程。</p>}
      </div>
      <div className="dock-content" data-dock-content="breakdown" hidden={tab !== "breakdown"}>
        {HeatBreakdown && <HeatBreakdown caseResult={current} draft={draft} onSelectNode={select} onHoverHeat={onHoverHeat}/>}
      </div>
      <div className="dock-content" data-dock-content="compare" hidden={tab !== "compare"}>
        <Comparison {...{run, current, stale, busy, recalculate, configure}}/>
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
export function WorkflowWorkbench({active, initialProject, projectTools, preset, sessionKey, sessions, fleetCatalog, onSummaryChange}) {
  const metadata = useMemo(() => ({...preset, parameter_catalog: adaptParameterCatalog(preset.parameter_catalog)}), [preset]);
  const ui = getDomainUI(preset.domain_id);
  const generic = !metadata.parameter_catalog;
  const projection = metadata.view_projection;
  const Overview = ui.overview;
  const EnvelopeView = ui.envelopeView;
  const CaseList = generic ? GenericCases : Cases;
  const [mode, setMode] = useState("studio");
  const [railTab, setRailTab] = useState("lines");
  const [editMode, setEditMode] = useState("engineering");
  const [navigation, setNavigation] = useState(null);
  const [modifiedNodeIds, setModifiedNodeIds] = useState(() => new Set());
  const [envelopeCamera, setEnvelopeCamera] = useState(defaultCamera);
  const [blueprintHover, setBlueprintHover] = useState(null);
  const [selectedPort, setSelectedPort] = useState("");
  const [sidebarTab, setSidebarTab] = useState(() => window.innerWidth < CENTER + RAIL + SIDEBAR_MIN ? null : "params");
  const [lastSidebarTab, setLastSidebarTab] = useState("params");
  const [requestedWidth, setRequestedWidth] = useState(initialSidebarWidth);
  const [studioW, setStudioW] = useState(window.innerWidth);
  const [manualCollapsed, setManualCollapsed] = useState(() => window.innerWidth < CENTER + RAIL + SIDEBAR_MIN);
  const [resizingSidebar, setResizingSidebar] = useState(false);
  const studioRef = useRef(null);
  const lastReadableWidth = useRef(requestedWidth);
  const envelope = mode === "envelope";
  const overlay = studioW < CENTER + RAIL + SIDEBAR_MIN;
  const rightMax = overlay ? Math.min(SIDEBAR_DEFAULT, studioW) : Math.min(SIDEBAR_MAX, studioW - CENTER - RAIL);
  const sidebarWidth = Math.min(requestedWidth, rightMax);
  const leftWidth = LEFT;
  const rightOccupied = overlay ? RAIL : (sidebarTab ? sidebarWidth : RAIL);
  const narrowLeftOverlay = studioW < CENTER + leftWidth + RAIL;
  const autoCollapsedLeft = (!!sidebarTab && sidebarWidth >= 680) || (!narrowLeftOverlay && studioW < CENTER + leftWidth + rightOccupied);
  const collapsed = manualCollapsed || autoCollapsedLeft;
  useLayoutEffect(() => {
    if (sidebarTab) setLastSidebarTab(sidebarTab);
    setBlueprintHover(null);
  }, [sidebarTab, mode]);
  useLayoutEffect(() => {
    if (!studioRef.current || !active || envelope) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width) setStudioW(Math.floor(entry.contentRect.width));
    });
    observer.observe(studioRef.current);
    return () => observer.disconnect();
  }, [active, envelope, metadata]);

  /** Make room before expanding the left rail. */
  function toggleLeft() {
    if (autoCollapsedLeft && sidebarTab) {
      if (studioW < CENTER + leftWidth + SIDEBAR_MIN) setSidebarTab(null);
      else resizeSidebar(Math.min(SIDEBAR_DEFAULT, studioW - CENTER - leftWidth));
    }
    setManualCollapsed(!collapsed);
  }

  /** Store the actual readable width when the drag finishes. @param {number} value */
  function persistSidebarWidth(value) {
    try { window.localStorage.setItem(SIDEBAR_STORAGE_KEY, String(value)); }
    catch (cause) { setNotice("侧栏宽度未保存 / " + cause.message); }
  }

  /** Resolve the rail transition from the raw pointer or keyboard target. @param {number} value @param {boolean} remember */
  function resizeSidebar(value, remember = true) {
    const next = Math.max(SIDEBAR_MIN, Math.min(rightMax, Math.round(value)));
    lastReadableWidth.current = next;
    setRequestedWidth(next);
    if (remember) persistSidebarWidth(next);
  }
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

  useLayoutEffect(() => {
    sessions.set(sessionKey, {baseline: opened.baseline, history, run, lastRunSnapshot, caseId});
  }, [sessions, sessionKey, opened, history, run, lastRunSnapshot, caseId]);
  const stale = useMemo(() => !!run && run.signature !== signature(project, scenarioSetId, compare),
    [run, project, scenarioSetId, compare]);
  const selectedScenarioSet = project?.scenario_sets.find(set => set.id === scenarioSetId);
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
      setRun({...response, signature: signature(source, setId, comparison)});
      setLastRunSnapshot({project: structuredClone(source), scenarioSetId: setId, compare: comparison ? structuredClone(comparison) : null});
      setCaseId(old => validFocus && response.cases.some(item => item.scenario_id === old) ? old : response.active_case_id || response.cases[0].scenario_id);
    } catch (cause) {
      if (seq !== requestSeq.current) return;
      reportIssue(cause);
      if (cause.nodeId) select(cause.nodeId);
      setError("计算失败 / " + cause.message);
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
      if (ui.entityEditors) {
        const editorByType = {
          "parametric.geometry": "geometry",
          "parametric.glazing_solar": "geometry",
          "parametric.wall": "layer_stack",
          "parametric.floor_bulkhead": "floor",
        };
        setSidebarTab(part ? "geometry" : editorByType[node.type] || "trace");
      } else {
        setSidebarTab("trace");
      }
      return;
    }
    const category = categoryForModule(moduleForNode(node.type, port));
    if (category) {
      const group = {
        "partition.endwall": "bulkheads", "floor.solve": "floor", "geometry.layout": "segments",
        "structure.fin_region": "frames", "structure.skin_band": "wall", "environment.skin_solar": "boundary",
        "glazing.solve": port === "solar_heat" ? "glazing_optical" : "glazing_conduction",
        "loads.equipment": "equipment", "loads.personnel": "personnel", "surface.net_area": "stringer",
      }[node.type] || "solver";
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
        if (key === "z" && !event.shiftKey) undo?.();
        else if (key === "z" || key === "y" && !event.shiftKey) redo?.();
        else if (!event.shiftKey && ["1", "2"].includes(key)) setMode(key === "1" ? "studio" : "envelope");
        else return;
      } else if (event.altKey && !event.ctrlKey && !event.shiftKey && /^[1-4]$/.test(key)) {
        setMode("studio"); setSidebarTab(dockTabs[Number(key) - 1][0]);
      } else if (!event.ctrlKey && !event.altKey && !event.shiftKey && !envelope) {
        if (key === "[") toggleLeft();
        else if (key === "]") setSidebarTab(sidebarTab ? null : lastSidebarTab);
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
    } catch (cause) { if (seq === requestSeq.current) setError("导出失败 / " + cause.message); }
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
    const slot = compare?.interface_id || run?.ab_comparison?.interface_id || "solar.effective_area";
    const owner = draft.nodes.find(node => node.strategy_slots?.some(item => item.interface_id === slot));
    if (owner) open(owner.id, slot);
    else setNotice("当前工作流中没有对应的策略节点");
  }

  // Avoid re-rendering every editable cell on pointer movement over the drawing or a module.
  const parameters = useMemo(() => !generic && project && <ParameterPanel catalog={metadata.parameter_catalog} project={project}
    baselineProject={preset.default_project} initialProject={opened.baseline} {...{busy, navigation}}
    onHover={setBlueprintHover} onModifiedNodes={setModifiedNodeIds} onEditProject={next => commitProject(next)}
    onImportResult={(updatedProject, updatedWorkflow) => {
      if (currentDocument.current !== history.present) {
        setNotice("工程已变更，请重新导入参数");
        return;
      }
      commitProject({...updatedProject, workflow: prepareDraft(updatedWorkflow, catalog)});
    }} onOpenFormula={selectStep} notify={setNotice}/>,
  [metadata, preset, history.present, busy, navigation, catalog, issues]);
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
    const rawVal = metric ? drawingCase?.[metric.key] : drawingCase?.total_w;
    const badgeText = Number.isFinite(rawVal)
      ? (!metric || metric.unit === "W" ? formatWatts(rawVal) : formatValue(rawVal, 2) + (metric.unit ? " " + metric.unit : ""))
      : "";
    onSummaryChange(sessionKey, {current: drawingCase, stale, badgeText});
  }, [onSummaryChange, sessionKey, drawingCase, stale, projection]);
  const railExtremes = useMemo(() => !generic ? envelopeExtremes(cases) : run?.envelope_summary?.extremes || {}, [generic, cases, run]);
  const railExtremeLabels = useMemo(() => !generic ? extremeLabels
    : Object.fromEntries((projection?.extremes || []).map(item => [item.id, item.label])), [generic, projection]);
  const fleetContent = fleetCatalog ? <FleetRail {...fleetCatalog} activeOverview={blueprintElement}/>
    : blueprintElement;
  const casesContent = <CaseList embedded view={projection} {...{cases, current, collapsed, project, scenarioSetId, busy}}
    onSwitch={id => { edit({type: "edit", project, scenarioSetId: id, compare}); calculate(project, id, compare); }}
    onChoose={chooseCase} onToggle={toggleLeft} notify={setNotice}/>;
  return <section className="project-workspace workflow-workbench" data-active={active} data-testid="workflow-workbench" data-domain-id={preset.domain_id} hidden={!active}>
    {active && <header className="project-header">
      {projectTools}
      <div className="workflow-nav-cluster">
        <SlidingTabContainer as="nav" activeKey={mode} variant="underline" className="workflow-mode-pills" aria-label="工作台视图">
          <Button variant="ghost" size="sm" type="button" data-workflow-mode="studio" aria-pressed={!envelope} onClick={() => setMode("studio")}>计算流程</Button>
          <Button variant="ghost" size="sm" type="button" data-workflow-mode="envelope" aria-pressed={envelope} onClick={() => setMode("envelope")} disabled={!draft}>
            <span>包线分析</span>{Number.isFinite(count) && <span className="wf-count-badge">{count}</span>}</Button>
        </SlidingTabContainer>
        {!generic && !envelope && <SlidingTabContainer activeKey={editMode} variant="pill" className="workflow-edit-toggle" role="group" aria-label="流程操作模式">
          <Button variant="ghost" size="sm" type="button" data-workflow-edit-mode="engineering" aria-pressed={!canEditTopology} onClick={() => setEditMode("engineering")}>工程模式</Button>
          <Button variant="ghost" size="sm" type="button" data-workflow-edit-mode="orchestration" aria-pressed={canEditTopology} onClick={() => setEditMode("orchestration")}>编排模式</Button>
        </SlidingTabContainer>}
      </div>
      <div className="workflow-actions">
        <div className="workflow-status-anchor"><Popover open={pendingOpen} onOpenChange={setPendingOpen}>
          {stale && pendingChanges.length > 0 && !busy && !error ? <PopoverTrigger asChild><Button variant="ghost" size="sm" id="status" type="button" role="status"
            className="workflow-status-strip is-clickable" data-state={state}
            aria-expanded={pendingOpen} aria-haspopup="dialog"
            title="点击查看待重算修改项">
            <AlertTriangle size={14}/>
            <span>{status}</span>
            <span className="wf-count-badge is-amber">{pendingChanges.length}</span>
            <ChevronDown size={13} className={pendingOpen ? "is-flipped" : ""}/>
          </Button></PopoverTrigger> : <div id="status" role="status" className="workflow-status-strip" data-state={state}
            title={error || (stale ? "配置已变更，重算后解锁导出" : status)}>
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
        <div className="history-actions" hidden={envelope}>
          <Button variant="ghost" size="sm" type="button" disabled={!undo || busy} aria-label="撤销" title="撤销 Ctrl+Z" onClick={undo}><Undo2 size={15}/></Button>
          <Button variant="ghost" size="sm" type="button" disabled={!redo || busy} aria-label="重做" title="重做 Ctrl+Y" onClick={redo}><Redo2 size={15}/></Button>
        </div>
        <Button variant="ghost" size="sm" id="save-project" type="button" className="button" aria-label="保存工程 JSON" title="保存工程 JSON"
          disabled={!draft} onClick={saveProject}><Save size={15}/><span>保存工程</span></Button>
        <ExportPopover exportFormats={projection?.export_formats} {...{run, current, stale, busy, download, generic}}/>
      </div>
    </header>}
    <div className="workflow-stage">
      {(error || notice || resolveError) && <div className={`project-message ${error ? "is-error" : ""} ${error && !draft ? "bootstrap-error" : ""}`} role={error ? "alert" : "status"}>
        {generic ? error || notice || resolveError : displayText(error || notice || resolveError)}{draft && !resolveError && <Button variant="ghost" size="sm" type="button" onClick={() => { setError(""); setNotice(""); }}>关闭</Button>}</div>}
      {draft && <div ref={studioRef} className="workflow-studio" hidden={envelope}
        data-auto-collapsed-left={autoCollapsedLeft} data-overlay={overlay}
        data-resizing={resizingSidebar || undefined}
        data-sidebar-expanded={!!sidebarTab}
        style={{"--workflow-sidebar-width": `${sidebarWidth}px`}}>
        <div id="workflow-canvas-pane" className="workflow-execution" data-collapsed={collapsed} data-has-blueprint={!!blueprintElement || undefined} data-testid="workflow-execution">
          <TnoProductionRail collapsed={collapsed} onToggle={toggleLeft} railTab={railTab} onRailTabChange={setRailTab}
            cases={cases} current={drawingCase} view={projection} generic={generic} stale={stale} busy={busy}
            onChooseCase={chooseCase} extremes={railExtremes} extremeLabels={railExtremeLabels}
            fleetContent={fleetContent} casesContent={casesContent}/>
          <div className="workflow-main" role={active ? "main" : undefined} data-selected-node={selected} data-selected-port={selectedPort}>
            <Canvas projection={projection} generic={generic} moduleIcon={ui.moduleIcon || (!generic ? BlueprintMini : undefined)}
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
        {sidebarTab && <div
          className="workflow-sidebar-resize"
          data-testid="workflow-sidebar-resize"
          role="separator"
          tabIndex={0}
          aria-label="调整右侧结果栏宽度"
          aria-orientation="vertical"
          aria-valuemin={SIDEBAR_MIN}
          aria-valuemax={rightMax}
          aria-valuenow={Math.round(sidebarWidth)}
          aria-controls="workflow-canvas-pane workflow-sidebar-pane"
          onPointerDown={event => {
            if (event.button !== 0) return;
            event.preventDefault();
            event.currentTarget.focus();
            lastReadableWidth.current = sidebarWidth;
            event.currentTarget.setPointerCapture(event.pointerId);
            setResizingSidebar(true);
          }}
          onPointerMove={event => {
            if (!event.currentTarget.hasPointerCapture(event.pointerId) || !studioRef.current) return;
            const box = studioRef.current.getBoundingClientRect();
            if (box.width <= 0) return;
            const rawWidth = box.right - event.clientX;
            resizeSidebar(rawWidth, false);
          }}
          onPointerUp={event => {
            if (event.currentTarget.hasPointerCapture(event.pointerId)) {
              persistSidebarWidth(lastReadableWidth.current);
              event.currentTarget.releasePointerCapture(event.pointerId);
            }
            setResizingSidebar(false);
          }}
          onLostPointerCapture={() => setResizingSidebar(false)}
          onPointerCancel={() => setResizingSidebar(false)}
          onDoubleClick={() => resizeSidebar(SIDEBAR_DEFAULT)}
          onKeyDown={event => {
            if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
              event.preventDefault();
              const widen = event.key === "ArrowLeft";
              resizeSidebar(sidebarWidth + (widen ? 24 : -24));
            } else if (event.key === "Home") {
              event.preventDefault();
              resizeSidebar(rightMax);
            } else if (event.key === "End") {
              event.preventDefault();
              resizeSidebar(SIDEBAR_MIN);
            }
          }}
        />}
        {generic ? <GenericDomainPanels tab={sidebarTab} setTab={setSidebarTab} lastTab={lastSidebarTab}
          catalog={metadata} editors={ui.entityEditors} onChange={commitProject} traceError={traceError(selected) || issues[selected]}
          {...{project, resolved, current, scenarioSetId, busy, stale, trace, selectedNode, run}}/>
          : <Dock contributionView={ui.contributionView} tab={sidebarTab} setTab={setSidebarTab} lastTab={lastSidebarTab}
          {...{run, current, selectedNode, trace, stale, busy, draft, catalog, recalculate, configure}} select={selectNode} onHoverHeat={setBlueprintHover} traceError={traceError(selected) || issues[selected]}
          parameters={parameters}/>}
      </div>}
      {selectedScenarioSet && <div className="envelope-scroll" hidden={!envelope}>
        {generic || !EnvelopeView ? <GenericEnvelope {...{cases, current, run, busy, stale}} view={projection}
          onPivot={chooseCase} onRecalculate={recalculate}/> : <EnvelopeView scenarioSet={selectedScenarioSet} result={run} currentCaseId={current?.scenario_id}
          camera={envelopeCamera} onCameraChange={setEnvelopeCamera} stale={stale || !run} busy={busy}
          onCommitScenarios={commitScenarios} onRecalculate={recalculate} onPivot={chooseCase} onUndo={undo} onRedo={redo}/>}
      </div>}
    </div>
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
