import {AppTooltip} from "../workbench/ui/AppTooltip";
import {
  Button, Checkbox, Input, Label, Popover, PopoverContent, PopoverTrigger,
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TooltipProvider,
} from "@/design-system/index.js";
import React, {Fragment, useLayoutEffect, useMemo, useRef, useState} from "react";
import {
  Columns3, ExternalLink, Maximize2, Minimize2, PanelRightClose, PanelRightOpen,
  Redo2, Search, SlidersHorizontal, Table2, Trash2, Undo2,
} from "lucide-react";
import {formatValue} from "./values";
import {Envelope3D} from "./Envelope3D";
import {WorkflowSelect} from "./Select";
import {SlidingTabContainer} from "./TabsBar";
import {ariaSort, nextMultiSort, SortButton, sortRows} from "./TableSort";
import {envelopeExtremes, extremeLabels, joinScenarios, uaNumerator} from "./envelopeModel";
import {editScenario, parseScenarioCsv, ranges, scenarioLabel, scenarioNumber, serializeScenarioCsv} from "./scenarioCsv";
import "./envelope.css";

export {HeatBreakdown as HeatFlowSankey} from "./HeatBreakdown";

const inputColumns = [
  ["label", "工况"], ["ambient_c", "环境", "°C"], ["altitude_m", "海拔", "m"], ["cabin_c", "舱温", "°C"],
  ["mach", "Ma"], ["mode", "模式"], ["weather", "天气"], ["cold", "冷天"], ["total_w", "总载荷", "W"],
];
const columns = [
  ["label", "工况"], ["weather", "天气"], ["altitude_m", "高度", "m"], ["t_skin_c", "蒙皮", "°C"],
  ["delta_t_k", "ΔT", "K"], ["structural_applied_w", "结构", "W"], ["solar_applied_w", "太阳", "W"],
  ["personnel_applied_w", "人员", "W"], ["equipment_applied_w", "设备", "W"],
  ["custom_applied_w", "调整", "W"], ["cockpit_w", "驾驶舱", "W"], ["cabin_w", "客舱", "W"],
  ["total_w", "总载荷", "W"], ["ua_total_w_k", "UA", "W/K"], ["status", "状态"],
];
const parametricColumns = [
  ["label", "工况"], ["altitude_m", "海拔", "m"], ["ambient_c", "环境", "°C"], ["t_skin_c", "蒙皮", "°C"],
  ["wall_w", "外壁与框桁", "W"], ["floor_bulkhead_w", "地板与隔板", "W"], ["glazing_solar_w", "舷窗与日照", "W"],
  ["internal_w", "内部热载荷", "W"], ["total_w", "总载荷", "W"], ["status", "状态"],
];
const fixed = new Set(["label", "total_w", "ua_total_w_k", "status"]);
const matrixMemory = new WeakMap();

/** Format signed loads while retaining small nonzero terms. @param {number} value @param {number} digits */
function signed(value, digits = 1) {
  return (value > 0 ? "+" : "") + formatValue(value, digits);
}

/** Present scenario identifiers without exposing backend separators in visible labels. @param {object} item @returns {string} */
function scenarioDisplayLabel(item) {
  return envelopeText(item?.label || item?.weather || String(item?.scenario_id || "").replace(/_/g, " ")) || "暂无工况";
}

/** Remove backend separators from visible envelope text. @param {unknown} value @returns {unknown} */
function envelopeText(value) {
  return typeof value === "string" ? value.replace(/[\u00b7_]|\s+[|/]\s+/g, " ") : value;
}

/** Display the reported UA, with a distinct undefined state at zero temperature difference. @param {object} item */
function uaValue(item) {
  return !item.zero_delta_t && Number.isFinite(item.ua_total_w_k) ? formatValue(item.ua_total_w_k, 2) : "—";
}

/** Render the physical numerator without substituting post-adjustment contributions. @param {object} props */
function Numerator({item}) {
  const breakdown = item.ua_numerator_breakdown;
  const sum = uaNumerator(item);
  return <div className="em-appendix">
    <strong>温差较小时的 UA 计算明细（ΔT = {signed(item.delta_t_k, 3)} K）</strong>
    {sum !== null ? <>
      <span>围护壁面 Φ<sub>wall</sub> = {signed(breakdown.wall_w, 2)} W</span> +
      <span>气密地板 Φ<sub>floor</sub> = {signed(breakdown.floor_w, 2)} W</span> +
      <span>端隔板 Φ<sub>partition</sub> = {signed(breakdown.partition_w, 2)} W</span> =
      <b>结构传热合计 {signed(sum, 2)} W</b>
      → <b>UA = {uaValue(item)} W/K</b>
    </> : "暂无分项数据"}
    <small>已计入结构热流 {signed(item.structural_applied_w, 2)} W。小温差会放大各传热边界的差异。</small>
  </div>;
}

/** Resolve a comparable cell value for envelope sorting across both input and result modes. @param {object} row @param {string} key */
function envelopeSortValue(row, key) {
  if (key === "mode") return row.mode === "ground" ? "地面" : "空中";
  if (key === "cold") return Boolean(row.cold);
  if (key === "mach" && row.mode === "ground") return null;
  return row[key];
}

/** Render one measurement or interactive status cell. @param {object} props */
const MatrixCell = React.memo(function MatrixCell({item, column, expanded}) {
  const [key, , unit] = column;
  const value = item[key];
  if (key === "label") return <b>{scenarioDisplayLabel(item)}</b>;
  if (key === "weather") return envelopeText(value) || "—";
  if (item.pending) return key === "status" || key === "total_w" ? "待计算" : "—";
  if (key === "status") {
    const ok = value === "passed" || value === "solved" || (!value && Number.isFinite(item.total_w));
    return <span className="em-status" data-ok={ok}>{ok ? "已收敛" : "未收敛"}</span>;
  }
  if (key === "ua_total_w_k") return <>{uaValue(item)}
    {item.zero_delta_t ? <span className="em-zero">零温差</span> : item.small_delta_t &&
      <Button variant="ghost" size="sm" type="button" className="em-small" aria-expanded={expanded}>小温差</Button>}</>;
  if (key === "total_w") return <strong style={{color: value < 0 ? "var(--wb-thermal-cold)" : value > 0 ? "var(--wb-thermal-hot)" : undefined}}>{signed(value)}</strong>;
  if (unit === "W") return signed(value);
  return key === "delta_t_k" ? signed(value, 2) : formatValue(value, 2);
});

/** Edit locally until blur so each complete field change occupies one history entry. @param {object} props */
function InputCell({item, column, disabled, update, onError}) {
  const [key, label] = column;
  const [draft, setDraft] = useState(null);
  const name = item.label + " " + label;
  const value = item[key];
  if (key === "label" || key === "total_w") return <MatrixCell {...{item, column}}/>;
  const common = {"aria-label": name, "data-field": key, disabled};
  if (key === "cold") return <Checkbox {...common} checked={!!value} onCheckedChange={checked => update(item.id, key, checked)}/>;
  if (key === "mode") return <WorkflowSelect {...common} compact className="ev-table-select"
    value={value} options={[{value: "ground", label: "地面"}, {value: "flight", label: "空中"}]}
    onChange={val => update(item.id, key, val)}/>;
  if (key === "mach" && item.mode === "ground") return "—";
  const [min, max] = ranges[key] ?? [];
  return <Input {...common} type={key === "weather" ? "text" : "number"} min={min} max={max}
    step={key === "weather" ? undefined : "any"} value={draft ?? value ?? ""}
    onChange={event => setDraft(event.target.value)}
    onKeyDown={event => {
      if (event.nativeEvent.isComposing) return;
      if (event.key === "Enter") event.currentTarget.blur();
      if (event.key === "Escape") {event.preventDefault(); setDraft(null);}
    }}
    onBlur={() => {
      if (draft === null) return;
      setDraft(null);
      let next;
      try {
        next = key === "weather" ? draft : scenarioNumber(key, draft);
        if (key === "weather" && !draft.trim()) throw new RangeError("天气不能为空");
      } catch (error) {
        if (!(error instanceof RangeError)) throw error;
        onError(item.label + "，" + error.message + "。已恢复原值");
        return;
      }
      if (value !== next) update(item.id, key, next);
    }}/>;
}

/** Download the unrounded project inputs, independent of sort, filters and results. @param {object[]} scenarios */
function downloadScenarios(scenarios) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([serializeScenarioCsv(scenarios)], {type: "text/csv;charset=utf-8"}));
  link.download = "scenarios.csv";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

/** Render the three governing design-envelope KPI buttons. @param {object} props */
function EnvelopeExtremes({winners, currentCaseId, onPivot}) {
  return <div className="ev-extremes" role="group" aria-label="设计控制包络">
    {Object.entries(extremeLabels).map(([key, label]) => {
      const item = winners[key];
      return <Button variant="ghost" size="sm" type="button" key={key} data-extreme={key} className="envelope-kpi"
        disabled={!item} aria-current={!!item && item.scenario_id === currentCaseId} onClick={() => onPivot(item.scenario_id)}>
        <span>{label}</span>
        <strong>{item ? signed(item.total_w) + " W" : "—"}</strong>
        <small>{scenarioDisplayLabel(item)}</small>
      </Button>;
    })}
  </div>;
}

/** Share envelope state, hover sync, sorting, filtering and editing between the 3D stage and right matrix sidebar.
 * @param {object} options @returns {object} */
export function useEnvelopeController({scenarioSet, result, priorInputs = null, currentCaseId, camera, onCameraChange, stale, busy,
  onCommitScenarios, onRecalculate, onPivot, onUndo, onRedo, showUndoRedo = false, full: controlledFull, onFullChange}) {
  const inputs = scenarioSet?.scenarios;
  const sameSet = !scenarioSet?.id || !result?.scenario_set_id || scenarioSet.id === result.scenario_set_id;
  const cases = useMemo(() => joinScenarios(inputs, sameSet ? result?.cases ?? [] : [], priorInputs), [inputs, result, sameSet, priorInputs]);
  const winners = useMemo(() => envelopeExtremes(cases), [cases]);
  const ids = useMemo(() => new Set(Object.values(winners).map(row => row?.scenario_id)), [winners]);
  const isParametric = useMemo(() => cases.some(row => !row.pending && Number.isFinite(row.wall_w) && !Number.isFinite(row.cockpit_w))
    || (Boolean(priorInputs) && !cases.some(row => row.weather)), [cases, priorInputs]);
  const scroll = useRef(null), file = useRef(null), added = useRef(null);
  const scrollPos = useRef({top: 0, left: 0});
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [hover, setHover] = useState(null);
  const [view, setView] = useState(() => matrixMemory.get(result)?.view ?? {
    editing: !!inputs, full: false, query: "", scope: "all", weather: "", sort: [], hidden: [], expanded: null,
  });
  const full = controlledFull ?? view.full;
  const {query, scope, weather, sort, hidden, expanded} = view;
  const editing = view.editing && !!inputs;
  const disabled = busy || loading || !onCommitScenarios;
  const hasWeather = useMemo(() => cases.some(row => Boolean(row.weather)), [cases]);
  const activeResultColumns = isParametric ? parametricColumns : columns;
  const activeInputColumns = isParametric && !hasWeather ? inputColumns.filter(([key]) => key !== "weather") : inputColumns;
  const visible = editing ? activeInputColumns : activeResultColumns.filter(([key]) => !hidden.includes(key));
  const passed = cases.filter(row => !row.pending && (row.status === "passed" || row.status === "solved" || (!row.status && Number.isFinite(row.total_w)))).length;
  const converged = cases.length > 0 && passed === cases.length && !stale && !busy;
  const convergence = busy ? "计算中" : stale ? "待更新" : converged ? "全部收敛" : passed + " 已收敛";
  const fullLabel = full ? "返回图表" : "全宽表格";

  useLayoutEffect(() => {
    const saved = matrixMemory.get(result);
    if (saved) {
      scrollPos.current = {top: saved.top, left: saved.left};
      if (scroll.current) {
        scroll.current.scrollTop = saved.top;
        scroll.current.scrollLeft = saved.left;
      }
    }
  }, [result]);
  useLayoutEffect(() => {
    const element = scroll.current;
    return () => {
      if (element) scrollPos.current = {top: element.scrollTop, left: element.scrollLeft};
      if (result) matrixMemory.set(result, {view: {...view, full}, ...scrollPos.current});
    };
  }, [result, view, full]);
  useLayoutEffect(() => {
    if (added.current && scroll.current) {
      const cell = scroll.current.querySelector("tbody tr:last-child input");
      cell?.scrollIntoView({block: "nearest", inline: "nearest"});
      cell?.focus({preventScroll: true});
      added.current = null;
    }
  }, [inputs]);

  /** Update full-width table state for both controlled workbench panes and standalone EnvelopeView. @param {boolean} next */
  function setFull(next) {
    if (scroll.current) scrollPos.current = {top: scroll.current.scrollTop, left: scroll.current.scrollLeft};
    if (onFullChange) onFullChange(next);
    setView(old => old.full === next ? old : {...old, full: next});
  }

  /** Toggle between split 3D + sidebar mode and full-width matrix mode. */
  function toggleFull() {
    setFull(!full);
  }

  /** Reset the visible range when changing queries or tabs. @param {object} patch */
  function filter(patch) {
    if (scroll.current) {
      scroll.current.scrollTop = 0;
      if ("editing" in patch) scroll.current.scrollLeft = 0;
    }
    scrollPos.current = {top: 0, left: "editing" in patch ? 0 : scrollPos.current.left};
    setHover(null);
    setView(old => ({...old, ...patch}));
  }

  /** Cycle asc -> desc -> none; Shift-click appends secondary sort keys. @param {string} key @param {boolean} multiple */
  function toggleSort(key, multiple) {
    const visibleKeys = new Set(visible.map(([colKey]) => colKey));
    const scoped = sort.filter(entry => visibleKeys.has(entry.key));
    filter({sort: nextMultiSort(scoped, key, multiple)});
  }

  /** Reveal a hovered point's row without moving the document or resetting the filters. @param {string|null} id */
  function hoverPoint(id) {
    setHover(id);
    if (id === null) return;
    const pane = scroll.current;
    if (!pane) return;
    const row = [...pane.querySelectorAll("tr[data-scenario-id]")].find(node => node.dataset.scenarioId === id);
    if (!row) return;
    const {top, bottom} = row.getBoundingClientRect();
    const bounds = pane.getBoundingClientRect();
    const edge = bounds.top + (pane.querySelector("thead")?.offsetHeight || 0);
    if (top < edge) pane.scrollTop += top - edge;
    else if (bottom > bounds.bottom) pane.scrollTop += bottom - bounds.bottom;
  }

  /** Publish one transaction and let the parent reconcile its active ID. @param {object[]} next */
  function commit(next) {
    if (!next.length) return;
    setError("");
    setHover(null);
    onCommitScenarios(next);
  }

  /** Replace only the changed input, preserving unmodeled project fields. @param {string} id @param {string} key @param {unknown} value */
  function update(id, key, value) {
    commit(inputs.map(row => {
      if (row.id !== id) return row;
      const next = editScenario(row, {[key]: value});
      if (isParametric && next.mode === "ground") next.mach = 0;
      if (isParametric && key === "ambient_c" && "skin_c" in row && row.mode === "ground") {
        delete next.skin_c;
      }
      return next;
    }));
  }

  /** Append an immediately editable, valid operating point with an independent ID. */
  function add() {
    let row;
    if (isParametric) {
      const template = inputs?.[0] ?? {};
      row = {
        id: crypto.randomUUID(),
        label: "自定义工况 " + ((inputs?.length ?? 0) + 1),
        mode: "ground",
        ambient_c: 15,
        altitude_m: 0,
        cabin_c: Number.isFinite(template.cabin_c) ? template.cabin_c : 24,
        mach: 0,
        cold: false,
        solar_irradiance_w_m2: Number.isFinite(template.solar_irradiance_w_m2) ? template.solar_irradiance_w_m2 : 350,
        cabin_pressure_pa: 101325,
        ground_wind_speed_m_s: 1.5,
      };
    } else {
      row = {id: crypto.randomUUID(), mode: "ground", weather: "自定义", ambient_c: 15,
        altitude_m: 0, cabin_c: 24, mach: null, cold: false};
      row.label = scenarioLabel(row);
    }
    added.current = row.id;
    filter({editing: true, scope: "all", query: "", weather: "", sort: [], expanded: null});
    commit([...inputs, row]);
  }

  /** Parse the entire file before submitting any changes. @param {File} selected */
  async function importFile(selected) {
    if (!selected) return;
    setLoading(true);
    let next;
    try {
      next = parseScenarioCsv(await selected.text());
    } catch (cause) {
      if (!(cause instanceof RangeError || cause instanceof SyntaxError || cause instanceof DOMException)) throw cause;
      setError("导入失败，原工况已保留。" + cause.message);
      return;
    } finally {
      setLoading(false);
    }
    filter({editing: true, scope: "all", query: "", weather: "", expanded: null});
    commit(next);
  }

  const term = query.trim().toLowerCase();
  const weathers = [...new Set(cases.map(row => row.weather).filter(Boolean))];
  const selectedWeather = weathers.includes(weather) ? weather : "";
  const matches = cases.filter(item => (!selectedWeather || item.weather === selectedWeather) &&
    [item.label, item.weather, item.altitude_m, item.scenario_id].join(" ").toLowerCase().includes(term));
  const allScopes = [
    ["all", "全部", matches], ["ground", "地面", matches.filter(item => item.mode === "ground")],
    ["flight", "空中", matches.filter(item => item.mode === "flight")],
    ["extreme", "极值", matches.filter(item => ids.has(item.scenario_id))],
    ["opposite", "冷热需求相反", matches.filter(item => item.opposite_sign_zones)],
    ["small-delta", "小温差", matches.filter(item => item.small_delta_t)],
    ["unconverged", "未收敛", matches.filter(item => !item.pending && item.status !== "passed" && item.status !== "solved" && !(item.status == null && Number.isFinite(item.total_w)))],
  ];
  const scopes = isParametric
    ? allScopes.filter(([id, , items]) => !["opposite", "small-delta"].includes(id) || items.length > 0)
    : allScopes;
  const activeKeys = new Set(visible.map(([colKey]) => colKey));
  const activeSort = sort.filter(entry => activeKeys.has(entry.key));
  const rawRows = (scopes.find(([id]) => id === scope) ?? scopes[0])[2];
  const rows = activeSort.length ? sortRows(rawRows, activeSort, envelopeSortValue) : rawRows;

  return {
    inputs, cases, winners, currentCaseId, camera, onCameraChange, stale, busy,
    onRecalculate, onPivot, onUndo, onRedo, showUndoRedo, isParametric, activeResultColumns,
    scroll, scrollPos, file, error, setError, loading, hover, setHover,
    view, setView, query, scope, weather, sort, hidden, expanded, full, fullLabel,
    editing, disabled, visible, converged, convergence,
    weathers, selectedWeather, scopes, activeSort, rows,
    filter, toggleSort, toggleFull, setFull, hoverPoint, commit, update, add, importFile,
  };
}

/** Render the scenario matrix inside either the resizable workbench right pane or full-width stage. @param {object} props */
export function EnvelopeMatrix({controller, inSidebar = false, collapsed = false, onToggleCollapse, onExpandAndFull}) {
  const {
    inputs, cases, currentCaseId, stale, busy, onRecalculate, onPivot, onUndo, onRedo, showUndoRedo,
    isParametric, activeResultColumns,
    scroll, scrollPos, file, error, setError, loading, hover, setHover,
    setView, query, scope, sort, hidden, expanded, full, fullLabel,
    editing, disabled, visible, weathers, selectedWeather, scopes, activeSort, rows,
    filter, toggleSort, toggleFull, commit, update, add, importFile,
  } = controller;
  const Expand = full ? Minimize2 : Maximize2;

  useLayoutEffect(() => {
    const pane = scroll.current;
    if (!pane || collapsed) return;
    pane.scrollTop = scrollPos.current.top;
    pane.scrollLeft = scrollPos.current.left;
    return () => {
      scrollPos.current = {top: pane.scrollTop, left: pane.scrollLeft};
    };
  }, [scroll, scrollPos, collapsed, inSidebar, full]);

  if (inSidebar && collapsed) {
    return <aside id="workflow-sidebar-pane" className="envelope-analysis envelope-matrix-pane"
      data-testid="envelope-sidebar" data-expanded={false} aria-label="工况矩阵">
      <div className="dock-rail">
        <AppTooltip label="展开右侧工况栏" shortcut="]" side="left">
          <Button variant="ghost" size="sm" type="button" className="dock-rail-toggle" data-testid="toggle-envelope-sidebar"
            aria-expanded={false} aria-label="展开右侧工况栏" onClick={onToggleCollapse}>
            <PanelRightOpen size={16}/>
          </Button>
        </AppTooltip>
        <div className="dock-rail-tabs">
          {inputs && <AppTooltip label="编辑工况输入" side="left">
            <Button variant="ghost" size="sm" type="button" aria-label="编辑工况输入"
              onClick={() => { filter({editing: true}); onToggleCollapse?.(); }}>
              <SlidersHorizontal size={16}/>
            </Button>
          </AppTooltip>}
          <AppTooltip label="结果明细" side="left">
            <Button variant="ghost" size="sm" type="button" aria-label="结果明细"
              onClick={() => { filter({editing: false}); onToggleCollapse?.(); }}>
              <Table2 size={16}/>
            </Button>
          </AppTooltip>
          <AppTooltip label="全宽表格" side="left">
            <Button variant="ghost" size="sm" type="button" aria-label="全宽表格"
              onClick={() => { if (onExpandAndFull) onExpandAndFull(); else { onToggleCollapse?.(); toggleFull(); } }}>
              <Maximize2 size={16}/>
            </Button>
          </AppTooltip>
        </div>
      </div>
    </aside>;
  }

  const card = <section className="matrix-card" aria-label="工况矩阵">
    <header className="matrix-header">
      {inputs && <SlidingTabContainer activeKey={editing ? "edit" : "results"} variant="pill" className="ev-segments">
        <Button variant="ghost" size="sm" type="button" aria-pressed={editing} onClick={() => filter({editing: true})}>编辑工况输入</Button>
        <Button variant="ghost" size="sm" type="button" aria-pressed={!editing} onClick={() => filter({editing: false})}>结果明细</Button>
      </SlidingTabContainer>}
      <Label className="matrix-search"><Search size={14}/><Input type="search" value={query}
        onChange={event => filter({query: event.target.value})} placeholder="筛选工况" aria-label="筛选工况"/></Label>
      <AppTooltip label={fullLabel}>
        <Button variant="ghost" size="sm" type="button" aria-label={fullLabel} aria-pressed={full} onClick={toggleFull}>
          <Expand size={14}/><span>{fullLabel}</span></Button>
      </AppTooltip>
      {inSidebar && onToggleCollapse && <AppTooltip label="收起右侧工况栏" shortcut="]">
        <Button variant="ghost" size="sm" type="button" className="dock-collapse" data-testid="toggle-envelope-sidebar"
          aria-expanded={true} aria-label="收起右侧工况栏" onClick={onToggleCollapse}>
          <PanelRightClose size={16}/>
        </Button>
      </AppTooltip>}
    </header>
    {inputs && <div className="ev-actions">
      <Button variant="secondary" size="sm" type="button" disabled={disabled} onClick={add}>+ 新增工况</Button>
      {!isParametric && <>
        <Button variant="outline" size="sm" type="button" disabled={disabled} onClick={() => file.current.click()}>导入 CSV</Button>
        <Input hidden type="file" accept=".csv,text/csv" ref={file} aria-label="工况 CSV 文件"
          onChange={e => {const selected = e.target.files[0]; e.target.value = ""; importFile(selected);}}/>
        <Button variant="outline" size="sm" type="button" disabled={!inputs.length} onClick={() => downloadScenarios(inputs)}>导出 CSV</Button>
      </>}
      <span className="ev-spacer"/>
      {showUndoRedo && <>
        <AppTooltip label="撤销" shortcut="Ctrl+Z">
          <Button variant="ghost" size="icon-sm" type="button" disabled={disabled || !onUndo} aria-label="撤销" onClick={onUndo}><Undo2 size={14}/></Button>
        </AppTooltip>
        <AppTooltip label="重做" shortcut="Ctrl+Y">
          <Button variant="ghost" size="icon-sm" type="button" disabled={disabled || !onRedo} aria-label="重做" onClick={onRedo}><Redo2 size={14}/></Button>
        </AppTooltip>
      </>}
    </div>}
    <div className="ev-filter-row">
      <div className="em-filters" role="group" aria-label="工况范围">
        {scopes.map(([id, label, items]) => <Button variant="ghost" size="sm" type="button" key={id} data-scope={id}
          aria-pressed={scope === id} onClick={() => filter({scope: id, ...(id === "small-delta" ? {editing: false} : {})})}>
          {label} <b>{items.length}</b></Button>)}
      </div>
      {weathers.length > 0 && <WorkflowSelect aria-label="天气" compact align="right" className="ev-weather-select"
        value={selectedWeather}
        options={[{value: "", label: "全部天气"}, ...weathers.map(name => ({value: name, label: envelopeText(name)}))]}
        onChange={val => filter({weather: val})}/>}
      {!editing && <Popover>
        <PopoverTrigger asChild><Button variant="ghost" size="sm" type="button"><Columns3 size={14}/>列配置</Button></PopoverTrigger>
        <PopoverContent className="ev-columns" align="end" aria-label="列配置">{activeResultColumns.filter(([key]) => !fixed.has(key)).map(([key, label]) =>
          <Label key={key}><Checkbox checked={!hidden.includes(key)} onCheckedChange={checked =>
            setView(old => ({...old, hidden: checked ? old.hidden.filter(id => id !== key) : [...old.hidden, key],
              sort: old.sort.filter(entry => entry.key !== key)}))}/>{label}</Label>)}</PopoverContent>
      </Popover>}
    </div>
    {error && <div role="alert" className="ev-error">{error}<Button variant="ghost" size="sm" type="button" onClick={() => setError("")}>关闭</Button></div>}
    <div className="matrix-scroll" ref={scroll}>
      <Table className="envelope-table" data-editing={editing}>
        <TableHeader><TableRow>{visible.map(([key, label, unit]) => {
          const index = activeSort.findIndex(entry => entry.key === key);
          const direction = activeSort[index]?.direction;
          const align = key === "label" ? "left" : key === "cold" ? "center" : "right";
          const sortHint = "排序（升序、降序、恢复），按住 Shift 追加多列排序";
          return <TableHead key={key} data-column={key} scope="col" aria-sort={ariaSort(direction)}>
            <SortButton direction={direction} align={align} order={activeSort.length > 1 && index >= 0 ? index + 1 : 0}
              data-sort={key} tooltip={sortHint} aria-label={`${label}${unit ? " " + unit : ""} ${sortHint}`}
              onClick={event => toggleSort(key, event.shiftKey)}>
              {label}{unit && " " + unit}
            </SortButton>
          </TableHead>;
        })}<TableHead scope="col" data-column="action">操作</TableHead></TableRow></TableHeader>
        <TableBody>{rows.map(item => {
          const id = item.scenario_id;
          const open = !editing && expanded === id && item.small_delta_t;
          return <Fragment key={id}>
            <TableRow data-scenario-id={id} aria-current={id === currentCaseId} data-small-delta={item.small_delta_t}
              data-hover={hover === id} onMouseEnter={() => setHover(id)} onMouseLeave={() => setHover(null)}
              onClick={() => {if (!editing && item.small_delta_t) setView(old => ({...old, expanded: open ? null : id}));}}>
              {visible.map(column => <TableCell key={column[0]} data-column={column[0]}>
                {editing ? <InputCell {...{item, column, disabled, update}} onError={setError}/>
                  : <MatrixCell item={item} column={column} expanded={!!open}/>}
              </TableCell>)}
              <TableCell data-column="action"><div>
                <AppTooltip label="进入主流程" side="left">
                  <Button variant="ghost" size="sm" type="button" className="table-action" aria-label={"进入主流程 " + item.label}
                    onClick={event => {event.stopPropagation(); onPivot(id);}}><ExternalLink size={14}/></Button>
                </AppTooltip>
                {editing && <AppTooltip label="删除工况" side="left">
                  <Button variant="ghost" size="sm" type="button" data-scenario-action="delete" aria-label={"删除工况 " + item.label}
                    disabled={disabled || inputs.length <= 1} onClick={() => commit(inputs.filter(row => row.id !== id))}>
                    <Trash2 size={14}/></Button>
                </AppTooltip>}
              </div></TableCell>
            </TableRow>
            {open && <TableRow><TableCell colSpan={visible.length + 1}><Numerator item={item}/></TableCell></TableRow>}
          </Fragment>;
        })}</TableBody>
      </Table>
      {!rows.length && <p className="empty-state">没有匹配的工况</p>}
    </div>
    <footer className="ev-status" data-stale={!!stale} role="status">
      <span className="ev-tally"><span>显示 </span>{rows.length} <span>个工况，</span>共 {cases.length} 个</span>
      {(loading || busy || stale) && <span>{loading ? "正在校验 CSV" : busy ? "计算中" : <><span>输入已修改，</span>结果待更新</>}</span>}
      {stale && <Button size="sm" type="button" data-workflow-action="recalculate-envelope" disabled={busy || loading || !onRecalculate}
        onClick={() => onRecalculate()}>重新计算全部工况</Button>}
    </footer>
  </section>;

  if (!inSidebar) return card;
  return <aside id="workflow-sidebar-pane" className="envelope-analysis envelope-matrix-pane"
    data-testid="envelope-sidebar" data-expanded={true} aria-label="工况矩阵">
    {card}
  </aside>;
}

/** Render the center 3D envelope stage (or full-width matrix) beneath the shared workbench floating HUD. @param {object} props */
export function EnvelopeStage({controller, packPicker, hudInStage = true, cardMode = false, expanded = false, onToggleExpand = null}) {
  const {cases, winners, currentCaseId, camera, onCameraChange, hover, hoverPoint, onPivot, converged, convergence, full} = controller;
  if (cardMode) {
    return <Envelope3D
      cardMode
      expanded={expanded}
      onToggleExpand={onToggleExpand}
      {...{winners, currentCaseId, camera, onCameraChange, hover, onPivot}}
      rows={cases}
      onHover={hoverPoint}
    />;
  }
  return <div className="workflow-envelope envelope-analysis" data-testid="workflow-envelope"
    data-hud={hudInStage ? "stage" : undefined} data-full={full}>
    <div className="ev-stage-body">
      <div className="ev-top-strip" data-compact={full}>
        <div className="ev-pack-meta">
          {packPicker}
          <span className="ev-count">{cases.length} 工况</span>
          <span className="ev-convergence" data-ok={converged}>{convergence}</span>
        </div>
        {!full && <EnvelopeExtremes {...{winners, currentCaseId, onPivot}}/>}
      </div>
      {full ? (
        <div className="ev-full-matrix">
          <EnvelopeMatrix controller={controller}/>
        </div>
      ) : (
        <div className="ev-chart">
          <Envelope3D {...{winners, currentCaseId, camera, onCameraChange, hover, onPivot}} rows={cases} onHover={hoverPoint}/>
        </div>
      )}
    </div>
  </div>;
}

/** Keep results and editable scenarios aligned by ID across recalculation, import and history. @param {object} props */
export function EnvelopeView({navigation, actions, packPicker, ...rest}) {
  const controller = useEnvelopeController({...rest, showUndoRedo: Boolean(navigation || rest.onUndo || rest.onRedo)});
  const {cases, winners, currentCaseId, camera, onCameraChange, hover, hoverPoint, onPivot, converged, convergence, full} = controller;
  return <TooltipProvider>
    <div className="workflow-envelope envelope-analysis" data-testid="workflow-envelope">
      {(navigation || actions || packPicker) && <header className="workflow-envelope-controls">
        {navigation}
        <div className="workflow-envelope-middle">
          {packPicker}
          <span className="ev-count">{cases.length} 工况</span>
          <span className="ev-convergence" data-ok={converged}>{convergence}</span>
        </div>
        {actions}
      </header>}
      <div className="ev-workspace" data-full={full}>
        <div className="ev-chart" hidden={full}>
          <Envelope3D {...{winners, currentCaseId, camera, onCameraChange, hover, onPivot}} rows={cases} onHover={hoverPoint}>
            <EnvelopeExtremes {...{winners, currentCaseId, onPivot}}/>
          </Envelope3D>
        </div>
        <EnvelopeMatrix controller={controller}/>
      </div>
    </div>
  </TooltipProvider>;
}
