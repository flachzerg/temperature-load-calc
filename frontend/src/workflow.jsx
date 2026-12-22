import React, {useCallback, useEffect, useMemo, useReducer, useRef, useState} from "react";
import {AlertTriangle, BookOpen, Check, Download, GitCompare, LoaderCircle, PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen, Play, Save, Search, Waypoints} from "lucide-react";
import {request, saveFile} from "./model";
import {Canvas} from "./workflow/Canvas";
import {EnvelopeView, HeatFlowSankey} from "./workflow/Envelope";
import {Inspector} from "./workflow/Inspector";
import {InputGroups, TraceDetail} from "./workflow/Formula";
import {Delivery, ExportMenu, formats} from "./workflow/Delivery";
import {arrange, calculationInput, catalogFor, nameOf} from "./workflow/graph";
import {formatValue, formatWatts, traceFor} from "./workflow/values";
import "./workflow/workbench.css";
import "./workflow/canvas.css";
import "./workflow/panels.css";

/** Record whole edit transactions. Calculation snapshots exclude camera and card positions. @param {object} state @param {object} action */
function historyReducer(state, action) {
  const {past, present, future} = state;
  if (action.type === "undo") return past.length ? {past: past.slice(0, -1), present: past.at(-1), future: [present, ...future]} : state;
  if (action.type === "redo") return future.length ? {past: [...past, present], present: future[0], future: future.slice(1)} : state;
  const next = {draft: action.draft, compare: action.compare};
  return {past: action.type === "reset" ? [] : [...past.slice(-99), present], present: next, future: []};
}

/** Fingerprint the submitted engineering inputs, excluding canvas-only coordinates. @param {object} preset @param {object} draft @param {object} compare */
function signature(preset, draft, compare) {
  const {default_project: project, default_scenario_set_id: scenarioSetId} = preset;
  const input = calculationInput(draft);
  const workflow = {...input, nodes: input.nodes.map(({position, ...node}) => node)};
  return JSON.stringify([project.aircraft, scenarioSetId, project.scenario_sets.find(set => set.id === scenarioSetId), workflow, compare]);
}

const extremeKeys = [["ground_hot", "地面最热"], ["air_hot", "空中最热"], ["cold_extreme", "冷天最冷"]];

/** Keep the selected case visible without scrolling the document or changing the camera. @param {object} props */
function Cases({cases, extremes, current, onChoose, collapsed, onToggle, filter, setFilter}) {
  const active = useRef(null);
  const query = filter.trim().toLowerCase();
  const rows = cases.filter(row => [row.label, row.scenario_id, row.altitude_m].join(" ").toLowerCase().includes(query));
  useEffect(() => {
    const element = active.current;
    if (!element || collapsed) return;
    const list = element.parentElement;
    if (element.offsetTop < list.scrollTop || element.offsetTop + element.clientHeight > list.scrollTop + list.clientHeight) {
      list.scrollTop = element.offsetTop - list.clientHeight / 2;
    }
  }, [current, filter, collapsed]);
  const toggle = collapsed ? "展开工况栏" : "收起工况栏";
  return <aside className="workflow-case-list" aria-label="工况记录">
    <header>
      {!collapsed && <><b>工况记录</b><span>{rows.length} / {cases.length}</span></>}
      <button type="button" data-testid="toggle-case-rail" aria-expanded={!collapsed} aria-label={toggle} title={toggle} onClick={onToggle}>
        {collapsed ? <PanelLeftOpen size={16}/> : <PanelLeftClose size={16}/>}
      </button>
    </header>
    {!collapsed && <>
      <div className="case-extremes">{extremeKeys.map(([key, label]) => {
        const item = extremes?.[key];
        return <button type="button" key={key} data-case-extreme={key} disabled={!item?.scenario_id}
          title={item ? item.label + " / " + formatWatts(item.total_w) : "无对应工况"}
          aria-pressed={!!item && item.scenario_id === current?.scenario_id}
          onClick={() => { setFilter(""); onChoose(item.scenario_id); }}>{label}</button>;
      })}</div>
      <label><Search size={14}/><input type="search" aria-label="搜索工况" placeholder="搜索工况或高度" value={filter}
        onChange={event => setFilter(event.target.value)}/></label>
      <div className="case-scroll">{rows.map(row => <button type="button" key={row.scenario_id} ref={row === current ? active : null}
        data-workflow-case={row.scenario_id} aria-current={row === current ? "true" : undefined}
        className={`workflow-case-row ${row === current ? "selected" : ""}`} onClick={() => onChoose(row.scenario_id)}>
        <b title={row.label || row.scenario_id}>{row.label || row.scenario_id}</b>
        <small>{formatValue(row.t_skin_c, 1)} °C / {row.altitude_m ?? "—"} m</small><strong>{formatWatts(row.total_w)}</strong>
      </button>)}{!rows.length && <p className="empty-state">{cases.length ? "没有匹配的工况" : "暂无工况结果"}</p>}</div>
    </>}
  </aside>;
}

/** Cache traces by run and case. A delayed response can never replace a different selection. @param {object} run @param {object} current @param {object} draft */
function useTraces(run, current, draft) {
  const [cache, setCache] = useState({});
  const [errors, setErrors] = useState({});
  const pending = useRef(new Set());
  const key = run?.run_id + "/" + current?.scenario_id;
  const detail = run?.active_case_detail;
  const initial = detail?.scenario_id === current?.scenario_id ? detail?.node_traces : current?.node_traces;
  const traces = cache[key] || initial;
  useEffect(() => { setCache({}); setErrors({}); }, [run]);
  const getTrace = useCallback(async id => {
    const node = draft?.nodes.find(item => item.id === id);
    const token = key + "/" + id;
    if (!node || !current || traceFor(traces, node) || pending.current.has(token) || errors[token]) return;
    const overlay = current.graph_overlay?.nodes?.[id];
    if (!overlay) return;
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
        : "当前对比结果属于工况 " + (source?.label || run.active_case_id)}</b>
      {stale && <span>配置已变更，以下为上次计算结果</span>}
      {(!matches || stale || !ab) && <button type="button" className="button button-primary" disabled={busy}
        onClick={recalculate}>重算当前工况对比</button>}
      <button type="button" className="button" disabled={busy} onClick={configure}>设置对比策略</button>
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

const dockTabs = [["trace", "计算书", BookOpen], ["sankey", "热流 Sankey", Waypoints], ["compare", "策略 A/B", GitCompare], ["export", "导出中心", Download]];
const SIDEBAR_MIN = 280;
const SIDEBAR_DEFAULT = 380;
const SIDEBAR_COLLAPSE_THRESHOLD = 140;
const SIDEBAR_STORAGE_KEY = "temperature-load:workflow-sidebar-width";

/** Read the persisted right sidebar width without failing in restricted storage contexts. */
function initialSidebarWidth() {
  try {
    const saved = Number(window.localStorage.getItem(SIDEBAR_STORAGE_KEY));
    if (Number.isFinite(saved) && saved >= SIDEBAR_MIN && saved <= 900) return Math.round(saved);
  } catch { /* ignore storage restrictions */ }
  return SIDEBAR_DEFAULT;
}

/** Render a collapsible right-hand result sidebar paired with a Limix-style drag splitter. @param {object} props */
function Dock({tab, setTab, lastTab, run, current, selectedNode, trace, traceError, stale, busy, download, select, recalculate, configure}) {
  const expanded = !!tab;
  const label = current?.label || current?.scenario_id;
  const status = busy ? "计算中" : stale ? "结果已过期" : !current ? "未计算" : current.status === "passed" ? "通过" : "需复核";
  const openTab = id => setTab(old => old === id ? null : id);
  return <aside id="workflow-sidebar-pane" className="workflow-dock" data-testid="workflow-dock" aria-label="工况计算结果" data-expanded={expanded}>
    {!expanded ? <div className="dock-rail">
      <button type="button" className="dock-rail-toggle" data-testid="toggle-right-sidebar" aria-expanded={false}
        aria-label="展开右侧结果栏" title="展开右侧结果栏" onClick={() => setTab(lastTab || "trace")}>
        <PanelRightOpen size={16}/>
      </button>
      <div className="dock-rail-tabs">{dockTabs.map(([id, title, Icon]) => <button key={id} type="button"
        aria-expanded={false} aria-label={title} title={title} data-dock-tab={id} onClick={() => openTab(id)}>
        <Icon size={16}/></button>)}</div>
    </div> : <>
      <header className="dock-header">
        <div className="dock-title-row">
          <b title={label}>{label || "暂无工况"}</b>
          <small data-ok={status === "通过"}>{status}</small>
          <button type="button" className="dock-collapse" data-testid="toggle-right-sidebar" aria-expanded={true}
            aria-label="收起右侧结果栏" title="收起右侧结果栏" onClick={() => setTab(null)}>
            <PanelRightClose size={16}/>
          </button>
        </div>
        <div className="dock-summary">
          <div><span>总载荷</span><strong>{formatWatts(current?.total_w)}</strong></div>
          <div><span>驾驶舱</span><b>{formatWatts(current?.cockpit_w)}</b></div>
          <div><span>客舱</span><b>{formatWatts(current?.cabin_w)}</b></div>
          <div><span>UA</span><b>{formatValue(current?.ua_total_w_k, 2)} W/K</b></div>
        </div>
        {selectedNode && <button type="button" className="dock-node" onClick={() => setTab("trace")}
          title={"查看计算书 / " + nameOf(selectedNode)}>当前节点 / {nameOf(selectedNode)}</button>}
        <div className="dock-tabs">{dockTabs.map(([id, title, Icon]) => <button key={id} type="button"
          aria-expanded={tab === id} data-dock-tab={id} onClick={() => openTab(id)}>
          <Icon size={14}/><span>{title}</span></button>)}</div>
      </header>
      <div key={tab === "trace" ? tab + selectedNode?.id + current?.scenario_id : tab} className="dock-content">
        {tab === "trace" && (selectedNode ? <section className="wf-trace" id="workflow-formula-trace">
          <aside><h3>{nameOf(selectedNode)} / {stale ? "上次结果" : "执行过程"}</h3><InputGroups {...{trace, current}}/></aside>
          <TraceDetail trace={trace} error={traceError} expression={selectedNode.config?.expression}/>
        </section> : <p className="empty-state">在画布中选择节点，查看输入、公式和迭代记录。</p>)}
        {tab === "sankey" && <HeatFlowSankey caseResult={current} onSelect={row => select(row.node_id)}/>}
        {tab === "compare" && <Comparison {...{run, current, stale, busy, recalculate, configure}}/>}
        {tab === "export" && <Delivery {...{run, current, stale, busy, download}}/>}
      </div>
    </>}
  </aside>;
}

/** Bind registry ports to editable instances and fill in only missing positions. @param {object} graph @param {object[]} entries */
function prepareDraft(graph, entries) {
  const nodes = graph.nodes.map(node => ({enabled: true, ...node, ...entries.find(item => item.type === node.type)}));
  const draft = {solver: {}, strategies: {}, ...graph, nodes};
  if (nodes.every(node => Number.isFinite(node.position?.x) && Number.isFinite(node.position?.y))) return draft;
  const positions = new Map(arrange(draft).nodes.map(node => [node.id, node.position]));
  return {...draft, nodes: nodes.map(node => Number.isFinite(node.position?.x) && Number.isFinite(node.position?.y)
    ? node : {...node, position: positions.get(node.id)})};
}

/** Maintain a single editor and independent v2 document for the lifetime of the project. @param {object} props */
export function WorkflowWorkbench({active, initialProject, projectTools}) {
  const [metadata, setMetadata] = useState(null);
  const [mode, setMode] = useState("studio");
  const [collapsed, setCollapsed] = useState(() => window.matchMedia("(max-width: 840px)").matches);
  const [sidebarTab, setSidebarTabState] = useState(() => window.matchMedia("(max-width: 960px)").matches ? null : "trace");
  const [lastSidebarTab, setLastSidebarTab] = useState("trace");
  const [sidebarWidth, setSidebarWidth] = useState(initialSidebarWidth);
  const [resizingSidebar, setResizingSidebar] = useState(false);
  const studioRef = useRef(null);
  const lastReadableWidth = useRef(sidebarWidth);
  const setSidebarTab = useCallback(action => {
    setSidebarTabState(prev => {
      const next = typeof action === "function" ? action(prev) : action;
      if (next) setLastSidebarTab(next);
      return next;
    });
  }, []);
  const maxSidebarWidth = useCallback(() => {
    const width = studioRef.current?.getBoundingClientRect().width || window.innerWidth;
    return Math.max(SIDEBAR_MIN, Math.round(width * 0.65));
  }, []);
  const persistSidebarWidth = useCallback(value => {
    lastReadableWidth.current = value;
    try { window.localStorage.setItem(SIDEBAR_STORAGE_KEY, String(value)); } catch { /* ignore */ }
  }, []);
  const resizeSidebar = useCallback((value, remember = true) => {
    const next = Math.max(SIDEBAR_MIN, Math.min(maxSidebarWidth(), Math.round(value)));
    lastReadableWidth.current = next;
    setSidebarWidth(next);
    if (remember) persistSidebarWidth(next);
  }, [maxSidebarWidth, persistSidebarWidth]);
  const envelope = mode === "envelope";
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
  const [preset, setPreset] = useState(null);
  const [history, dispatch] = useReducer(historyReducer, {past: [], present: {}, future: []});
  const {draft, compare} = history.present;
  const [run, setRun] = useState(null);
  const [caseId, setCaseId] = useState("");
  const [filter, setFilter] = useState("");
  const [selected, select] = useState("");
  const [editor, setEditor] = useState(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const catalog = useMemo(() => catalogFor(metadata?.node_catalog || []), [metadata]);
  const core = useMemo(() => new Set(preset?.workflow.nodes.map(n => n.id)), [preset]);
  const stale = useMemo(() => !!run && run.signature !== signature(preset, draft, compare), [run, preset, draft, compare]);
  const current = run?.cases.find(item => item.scenario_id === caseId) || run?.cases[0];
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

  /** Fit the first preset once. Keep the last good result mounted across recalculations and failures. @param {object} source @param {object} workflow @param {object} comparison */
  async function calculate(source, workflow, comparison) {
    setBusy(true); setError(""); setNotice("");
    try {
      const payload = {project: source.default_project, workflow: calculationInput(workflow), scenario_set_id: source.default_scenario_set_id};
      if (comparison) payload.compare_strategies = comparison;
      if (caseId) Object.assign(payload, {scenario_id: caseId, single_case_only: false});
      const response = await request("/api/workflow/calculate", payload);
      if (!response.run_id || !response.cases?.length) throw new Error("计算响应缺少运行编号或工况");
      setIssues({});
      setRun({...response, signature: signature(source, workflow, comparison)});
      setCaseId(old => response.cases.some(item => item.scenario_id === old) ? old : response.active_case_id || response.cases[0].scenario_id);
    } catch (cause) {
      reportIssue(cause);
      if (cause.nodeId) select(cause.nodeId);
      setError("计算失败 / " + cause.message);
    }
    finally { setBusy(false); }
  }

  useEffect(() => {
    let live = true;
    /** Fetch the actual registry; no legacy batch is substituted on errors. */
    async function start() {
      try {
        const response = await request("/api/workflows");
        if (!response.presets?.length || !response.node_catalog?.length) throw new Error("缺少预设或节点目录");
        if (!live) return;
        setMetadata(response);
        const base = response.presets.find(item => item.id === "handoff-cabin-20261220");
        if (!base) throw new Error("缺少座舱结构预设");
        const source = initialProject ? {...base, default_project: initialProject,
          default_scenario_set_id: initialProject.scenario_sets[0].id} : base;
        const workflow = prepareDraft(source.default_project.workflow, catalogFor(response.node_catalog));
        setPreset(source);
        dispatch({type: "reset", draft: workflow, compare: null});
        calculate(source, workflow, null);
      } catch (cause) { if (live) { setBusy(false); setError("工作流目录加载失败 / " + cause.message); } }
    }
    start();
    return () => { live = false; };
  }, [initialProject]);

  /** Clear transient messages on any undoable document operation. @param {object} action */
  function edit(action) {
    const next = action.draft ?? (action.type === "undo" ? history.past.at(-1) : history.future[0])?.draft;
    if (next && Object.keys(issues).length) {
      const edited = new Set(draft.nodes.filter(n => !next.nodes.some(v => v.id === n.id && v.config === n.config && v.enabled === n.enabled)).map(n => n.id));
      if (draft.edges !== next.edges || draft.strategies !== next.strategies) setIssues({});
      else for (const id of edited) clearIssue(id);
    }
    setError(""); setNotice(""); dispatch(action);
  }
  /** Commit a staged document and preserve active comparison unless explicitly changed. @param {object} next @param {object} comparison */
  function commit(next, comparison = compare) {
    edit({type: "edit", draft: next, compare: comparison});
  }
  /** Open the selected node without changing the viewport. @param {string} id @param {string} slot */
  function open(id, slot) {
    if (busy || !id) return;
    select(id); setEditor({id, slot});
  }
  /** Pivot back to the graph, preserving all edits. @param {string} id */
  function chooseCase(id) {
    setCaseId(id);
    if (envelope) setFilter("");
    setMode("studio");
  }
  /** Use an explicit scope for both the toolbar and dock. @param {string} format @param {boolean} single */
  async function download(format, single = false) {
    if (!run || stale || busy) return;
    try {
      const payload = {run_id: run.run_id, format};
      if (single) payload.scenario_id = current.scenario_id;
      const file = await request("/api/workflow/export", payload, true);
      saveFile(file, formats.find(item => item[0] === format)[3]);
      setNotice("已导出 " + format.toUpperCase());
    } catch (cause) { setError("导出失败 / " + cause.message); }
  }
  /** Save the editable input independently of result freshness or server redaction. */
  function saveProject() {
    const activeProject = preset.default_project;
    const input = {...activeProject, workflow: calculationInput(draft)};
    saveFile(JSON.stringify(input, null, 2) + "\n", "thermal-load-project-v2.json");
    setNotice("已保存可编辑工程 JSON");
  }

  /** Re-run the envelope with the currently selected comparison focus. */
  function recalculate() {
    calculate(preset, draft, compare);
  }

  /** Open the interface responsible for the current comparison. */
  function configure() {
    const slot = compare?.interface_id || run?.ab_comparison?.interface_id || "solar.effective_area";
    const owner = draft.nodes.find(node => node.strategy_slots?.some(item => item.interface_id === slot));
    if (owner) open(owner.id, slot);
    else setNotice("当前工作流中没有对应的策略节点");
  }

  const count = run?.cases?.length ?? preset?.default_project?.scenario_sets?.[0]?.scenarios?.length;
  const state = error || (!busy && !run) ? "error" : busy ? "normal" : stale ? "dirty" : "ok";
  const status = error ? "操作失败" : busy ? "运行中" : !run ? "尚无结果" : stale ? "待重算" : `${count} 工况完成`;
  return <section className="project-workspace workflow-workbench" data-active={active} data-testid="workflow-workbench" hidden={!active}>
    {active && <header className="project-header">
      {projectTools}
      <nav className="workflow-mode-pills" aria-label="工作台视图">
        <button type="button" data-workflow-mode="studio" aria-pressed={!envelope} onClick={() => setMode("studio")}>工作流画布</button>
        <button type="button" data-workflow-mode="envelope" aria-pressed={envelope} onClick={() => setMode("envelope")} disabled={!run}>
          包线分析 ({count ?? "…"})</button>
      </nav>
      <div className="workflow-actions">
        <div id="status" role="status" className="workflow-status-strip" data-state={state}
          title={error || (stale ? "配置已变更，重算后解锁导出" : status)}>
          {busy ? <LoaderCircle className="spin" size={14}/> : error || stale ? <AlertTriangle size={14}/> : <Check size={14}/>}
          <span>{status}</span>
        </div>
        <button id="save-project" type="button" className="button" aria-label="保存工程 JSON" title="保存工程 JSON"
          disabled={!draft} onClick={saveProject}><Save size={15}/><span>保存工程 JSON</span></button>
        <ExportMenu disabled={!run || stale || busy} single={!envelope} download={download}/>
        <button type="button" className="button button-primary" data-workflow-action="run" aria-label="运行工作流"
          onClick={recalculate} disabled={busy || !draft}><Play size={14}/><span>{busy ? "运行中…" : "运行工作流"}</span></button>
      </div>
    </header>}
    <div className="workflow-stage">
      {(error || notice) && <div className={`project-message ${error ? "is-error" : ""}`} role={error ? "alert" : "status"}>
        {error || notice}{draft && <button type="button" onClick={() => { setError(""); setNotice(""); }}>关闭</button>}</div>}
      {draft && <div ref={studioRef} className="workflow-studio" hidden={envelope}
        data-resizing={resizingSidebar || undefined}
        data-sidebar-expanded={!!sidebarTab}
        style={{"--workflow-sidebar-width": `${sidebarWidth}px`}}>
        <div id="workflow-canvas-pane" className="workflow-execution" data-collapsed={collapsed} data-testid="workflow-execution">
          <Cases {...{filter, setFilter}} cases={run?.cases || []} extremes={run?.envelope_summary?.extremes} current={current} onChoose={chooseCase}
            collapsed={collapsed} onToggle={() => setCollapsed(!collapsed)}/>
          <Canvas {...{active: active && !envelope, draft, core, catalog, current, traces, issues, selected, select, open, commit, history,
            busy, stale, getTrace, modal: !!editor, locked: busy, notify: setNotice}}
            undo={() => edit({type: "undo"})} redo={() => edit({type: "redo"})}/>
        </div>
        {sidebarTab && <div
          className="workflow-sidebar-resize"
          data-testid="workflow-sidebar-resize"
          role="separator"
          tabIndex={0}
          aria-label="调整右侧结果栏宽度"
          aria-orientation="vertical"
          aria-valuemin={SIDEBAR_MIN}
          aria-valuemax={maxSidebarWidth()}
          aria-valuenow={Math.round(sidebarWidth)}
          aria-controls="workflow-canvas-pane workflow-sidebar-pane"
          onPointerDown={event => {
            if (event.button !== 0) return;
            event.preventDefault();
            if (!document.activeElement?.closest('iframe, input, textarea, [contenteditable="true"]')) {
              event.currentTarget.focus();
            }
            event.currentTarget.setPointerCapture(event.pointerId);
            setResizingSidebar(true);
          }}
          onPointerMove={event => {
            if (!event.currentTarget.hasPointerCapture(event.pointerId) || !studioRef.current) return;
            const box = studioRef.current.getBoundingClientRect();
            if (box.width <= 0) return;
            const rawWidth = box.right - event.clientX;
            if (rawWidth < SIDEBAR_COLLAPSE_THRESHOLD) {
              setSidebarWidth(lastReadableWidth.current);
              setSidebarTab(null);
              if (event.currentTarget.hasPointerCapture(event.pointerId)) {
                event.currentTarget.releasePointerCapture(event.pointerId);
              }
              setResizingSidebar(false);
              return;
            }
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
              resizeSidebar(sidebarWidth + (event.key === "ArrowLeft" ? 24 : -24));
            } else if (event.key === "Home") {
              event.preventDefault();
              resizeSidebar(maxSidebarWidth());
            } else if (event.key === "End") {
              event.preventDefault();
              resizeSidebar(SIDEBAR_MIN);
            }
          }}
        />}
        <Dock tab={sidebarTab} setTab={setSidebarTab} lastTab={lastSidebarTab}
          {...{run, current, selectedNode, trace, stale, busy, download, select, recalculate, configure}} traceError={traceError(selected)}/>
      </div>}
      {envelope && run && <div className="envelope-scroll">
        <EnvelopeView result={run} currentCaseId={current?.scenario_id} onPivot={chooseCase}/>
      </div>}
    </div>
    {editing && <Inspector key={editing.id} node={editing} initialSlot={editor.slot} {...{draft, preset, current, trace, stale}}
      onNavigate={id => open(id)}
      traceError={traceError(editing.id)} comparison={compare} onIssue={reportIssue} clearIssue={clearIssue}
      onClose={() => { clearIssue(editing.id); setEditor(null); }}
      onApply={(next, comparison) => { clearIssue(editing.id); commit(next, comparison); setEditor(null); }}/>}
  </section>;
}
