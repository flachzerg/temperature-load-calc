import React, {useEffect, useLayoutEffect, useMemo, useRef, useState} from "react";
import {ArrowUpRight, BookOpen, Check, Pause, Plus, X} from "lucide-react";
import {request} from "../model";
import {calculationInput, endpoint, nameOf, portVariable} from "./graph";
import {BlueprintSection} from "./Blueprint";
import {StepIcon} from "./Elements";
import {InputGroups, TraceDetail} from "./Formula";
import {measure, traceFor} from "./values";

const fallbackVariables = ["t_skin_c", "t_cabin_c", "delta_t_k", "q_solar_w_m2", "structural_w", "solar_w", "personnel_w", "total_w"];
const numbers = {
  "custom.heat_source": [["cockpit_w", "驾驶舱功率", "W"], ["cabin_w", "客舱功率", "W"], ["cold_factor", "冷天系数", ""]],
  "custom.scale_factor": [["factor", "裕度系数", ""], ["offset_w", "固定偏移", "W"]],
  "loads.equipment": [["cockpit_w", "驾驶舱设备功率", "W"], ["cabin_w", "客舱设备功率", "W"]],
  "transform.temperature_bias": [["offset_k", "温度偏置", "K"]],
  "transform.heat_scale": [["factor", "热流倍率", "（无量纲）"]],
};

/** Preserve empty fields so the browser can reject an incomplete numeric entry. @param {HTMLInputElement} field */
function numeric(field) {
  return field.value === "" ? "" : field.valueAsNumber;
}

/** Convert legacy total-only devices to the server's split-power representation. @param {object} node */
function editableConfig(node) {
  const config = {...node.default_config, ...node.config};
  if (node.type !== "loads.equipment") return config;
  const {equipment_w, power_w, cockpit_w, cabin_w, ...rest} = config;
  return {...rest, label: config.label || node.title, cockpit_w: cockpit_w ?? 0,
    cabin_w: cabin_w ?? (cockpit_w == null ? power_w ?? equipment_w ?? 0 : 0)};
}

/** Show each connected port and keep formula insertion independent of navigation. @param {object} props */
function Connections({edges, nodes, point, upstream = false, insert, navigate, saving}) {
  const direction = upstream ? "上游" : "下游";
  return <section className="ndv-connections">
    <h3>{direction}{upstream ? "输入" : "输出"}节点{edges.length > 0 && <small>点击跳转</small>}</h3>
    {!edges.length && <p className="wf-muted">无{direction}连线</p>}
    {insert && edges.length > 0 && <p className="wf-muted">点击变量插入公式，点击箭头跳转</p>}
    {edges.map(edge => {
      const from = endpoint(edge.from), to = endpoint(edge.to);
      const id = upstream ? from.id : to.id;
      const label = nameOf(nodes.find(n => n.id === id));
      const metric = point?.graph_overlay?.edges?.[edge.id];
      const value = metric?.heat_w != null ? measure({value: metric.heat_w, unit: "W"}) : metric?.label || "待预览";
      const variable = insert && portVariable(edge.from);
      const detail = <><span>{label}<small>{from.port} → {to.port}</small>{variable && <code>{variable}</code>}</span><b>{value}</b></>;
      const jump = {"data-jump-node": id, disabled: saving, onClick: () => navigate(id)};
      return insert ? <div key={edge.id} className="ndv-binding">
        <button type="button" className="ndv-value-chip" data-variable={variable} data-port={from.port}
          onClick={() => insert(variable)}>{detail}</button>
        <button type="button" className="ndv-jump" {...jump} title="跳转到上游节点" aria-label={`跳转到上游节点 ${label}`}><ArrowUpRight size={16}/></button>
      </div> : <button key={edge.id} type="button" className="ndv-value-chip" {...jump}>{detail}<ArrowUpRight size={15}/></button>;
    })}
  </section>;
}

/** Debounce one-case previews and discard every response superseded by a newer draft. @param {object} payload @param {object} node @param {Function} onIssue */
function usePreview(payload, node, onIssue) {
  const [response, setResponse] = useState(null);
  useEffect(() => {
    if (!payload) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const body = await request("/api/workflow/calculate", payload, false, controller.signal);
        if (controller.signal.aborted) return;
        const point = body.active_case_detail || body.cases?.[0];
        const trace = traceFor(point?.node_traces, node);
        if (!trace) throw new Error("当前工况没有返回此节点的计算记录");
        setResponse({payload, trace, point});
      } catch (error) {
        if (controller.signal.aborted) return;
        onIssue(error);
        setResponse({payload, error: error.message});
      }
    }, 360);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [payload, node, onIssue]);
  return response?.payload === payload ? response : {pending: !!payload};
}

/** Position a native top-layer popover beside its card, even in a scrolling modal. @param {object} props */
function StrategyDetail({anchor, strategy, onMouseEnter, onMouseLeave}) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const tip = ref.current;
    tip.showPopover();
    /** Prefer either side, then use the larger vertical space on narrow screens. */
    function place() {
      const r = anchor.getBoundingClientRect();
      const gap = 10, width = document.documentElement.clientWidth, height = window.innerHeight;
      const right = width - r.right - 2 * gap, left = r.left - 2 * gap;
      const side = Math.max(right, left) >= 280;
      const above = r.top - 2 * gap, below = height - r.bottom - 2 * gap;
      tip.style.width = Math.min(376, side ? Math.max(left, right) : width - 2 * gap) + "px";
      tip.style.maxHeight = (side ? height - 2 * gap : Math.max(100, above, below)) + "px";
      const box = tip.getBoundingClientRect();
      const x = side ? (right >= left ? r.right + gap : r.left - gap - box.width) : (width - box.width) / 2;
      const y = side ? r.top : (below >= above ? r.bottom + gap : r.top - gap - box.height);
      tip.style.left = Math.max(gap, Math.min(x, width - gap - box.width)) + "px";
      tip.style.top = Math.max(gap, Math.min(y, height - gap - box.height)) + "px";
    }
    place();
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => {
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
      tip.hidePopover();
    };
  }, [anchor, strategy]);
  return <aside ref={ref} className="strategy-detail" id="strategy-detail" role="tooltip" popover="manual"
    onMouseEnter={onMouseEnter} onMouseLeave={onMouseLeave}>
    <header><strong>{strategy.title}</strong>
      {strategy.badge && (strategy.badge !== "builtin" || strategy.source) &&
        <span>{strategy.badge === "builtin" ? "内置" : strategy.badge}</span>}
    </header>
    <code>{strategy.id}</code>
    {strategy.description && <><h4>物理方法说明</h4><p>{strategy.description}</p></>}
    {strategy.applicability && <><h4>适用条件与假设</h4><p>{strategy.applicability}</p></>}
    {strategy.source && <footer><h4><BookOpen size={14}/>引用来源</h4>{strategy.source}</footer>}
  </aside>;
}

/** Choose one registered strategy per interface and optionally compare alternatives. @param {object} props */
function Strategies({slots, slotId, setSlotId, choices, original, setChoices, compare, setCompare}) {
  const [hovered, setHovered] = useState(null);
  const [focused, setFocused] = useState(null);
  const leaveTimer = useRef(null);
  useEffect(() => () => clearTimeout(leaveTimer.current), []);
  /** Let the pointer cross the small gap to a scrollable detail without flicker. */
  function leave() {
    clearTimeout(leaveTimer.current);
    leaveTimer.current = setTimeout(() => setHovered(null), 140);
  }
  const slot = slots.find(s => s.interface_id === slotId);
  if (!slot) return <p className="wf-muted">当前节点采用固定算法，可在此启用或停用。</p>;
  const detail = hovered || focused;
  const selected = choices[slotId] || slot.default_strategy_id;
  const others = slot.strategies.filter(s => s.id !== selected);
  const alternative = others.find(s => s.id === original?.[slotId]) || others[0];
  return <>
    <div className="slot-tabs">{slots.map(s => <button type="button" key={s.interface_id} data-slot-id={s.interface_id}
      className={slotId === s.interface_id ? "active" : ""} onClick={() => setSlotId(s.interface_id)}>{s.label}</button>)}</div>
    <div className="strategy-list">{slot.strategies.map(s => <button type="button" key={s.id} data-strategy-id={s.id}
      aria-describedby={detail?.strategy === s ? "strategy-detail" : undefined}
      onMouseEnter={e => { clearTimeout(leaveTimer.current); setHovered({anchor: e.currentTarget, strategy: s}); }}
      onMouseLeave={leave}
      onFocus={e => { setFocused({anchor: e.currentTarget, strategy: s}); setHovered(null); }}
      onBlur={() => setFocused(null)}
      className={`strategy-card ${selected === s.id ? "selected" : ""}`} onClick={event => {
        // Pointer clicks also focus the button. Only keyboard focus should pin the detail after leaving.
        if (event.detail > 0) {
          setFocused(null);
          setHovered({anchor: event.currentTarget, strategy: s});
        }
        setChoices({...choices, [slotId]: s.id});
        if (compare?.interface_id === slotId) setCompare({...compare, strategy_a: s.id, strategy_b: slot.strategies.find(v => v.id !== s.id)?.id});
      }}>
      <span className="strategy-radio">{s.id === selected && <Check size={11}/>}</span>
      <span><b>{s.title}</b><small>{s.id}</small></span>
    </button>)}</div>
    {detail && slot.strategies.includes(detail.strategy) && <StrategyDetail {...detail}
      onMouseEnter={() => { clearTimeout(leaveTimer.current); setHovered(detail); }} onMouseLeave={leave}/>}
    {others.length > 0 && <>
      <label className="compare-toggle"><input type="checkbox" checked={compare?.interface_id === slotId} onChange={e =>
        setCompare(e.target.checked ? {interface_id: slotId, strategy_a: selected, strategy_b: alternative.id} : null)}/>启用 A/B 对比</label>
      {compare?.interface_id === slotId && <label className="wf-field">对比策略 B<select value={compare.strategy_b} onChange={e =>
        setCompare({...compare, strategy_b: e.target.value})}>{others.map(s => <option key={s.id} value={s.id}>{s.title}</option>)}</select></label>}
    </>}
  </>;
}

/** Edit names, numeric values and units as typed backend variable records. @param {object} props */
function Variables({values, change, invalid}) {
  /** Update one row without altering siblings. @param {number} index @param {object} patch */
  function update(index, patch) {
    change(values.map((row, i) => i === index ? {...row, ...patch} : row));
  }
  return <div className="wf-variables">
    <header>自定义参数<button type="button" onClick={() => change([...values, {name: "", value: 1, unit: "-"}])}>
      <Plus size={13}/>添加参数</button></header>
    {values.map((row, i) => <div key={i}>
      <input aria-invalid={invalid} aria-label="参数名" placeholder="名称" required value={row.name} onChange={e => update(i, {name: e.target.value})}/>
      <input aria-invalid={invalid} aria-label="参数值" type="number" step="any" required value={row.value} onChange={e => update(i, {value: numeric(e.target)})}/>
      <input aria-invalid={invalid} aria-label="参数单位" placeholder="单位" value={row.unit || ""} onChange={e => update(i, {unit: e.target.value})}/>
      <button type="button" aria-label="删除参数" onClick={() => change(values.filter((_, j) => i !== j))}><X size={14}/></button>
    </div>)}
  </div>;
}

/** Inspect a node, stage a complete edit and validate it before committing one history entry. @param {object} props */
export function Inspector({node, initialSlot, draft, preset, current, trace, traceError, stale, comparison, onClose, onNavigate, onApply, onIssue, clearIssue}) {
  const dialog = useRef(null);
  const backdropDown = useRef(false);
  const expression = useRef(null);
  const custom = node.type.startsWith("custom.");
  const formula = node.type === "custom.formula";
  const transform = node.type.startsWith("transform.");
  const configurable = custom || transform || node.type === "loads.equipment";
  const [config, setConfig] = useState(() => editableConfig(node));
  const savingRequest = useRef(null);
  const [enabled, setEnabled] = useState(node.enabled !== false);
  const [choices, setChoices] = useState(draft.strategies || {});
  const [slotId, setSlotId] = useState(initialSlot || node.strategy_slots?.[0]?.interface_id);
  const [compare, setCompare] = useState(comparison);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [solver, setSolver] = useState(draft.solver);
  const next = useMemo(() => ({...draft, strategies: choices, solver,
    nodes: draft.nodes.map(n => n.id === node.id ? {...n, enabled, ...(Object.keys(config).length ? {config} : {})} : n)}),
    [draft, choices, config, solver, enabled, node.id]);
  const modified = JSON.stringify(calculationInput(next)) !== JSON.stringify(calculationInput(draft));
  const needsPreview = modified || transform || (configurable && (stale || !trace));
  const payload = useMemo(() => enabled && current && needsPreview
    ? {project: preset.default_project, workflow: calculationInput(next), scenario_set_id: preset.default_scenario_set_id,
      scenario_id: current.scenario_id, single_case_only: true} : null,
  [enabled, current, needsPreview, preset, next]);
  const preview = usePreview(payload, node, onIssue);
  const activeTrace = payload ? preview.trace : trace;
  const activePoint = payload ? preview.point : current;
  const invalid = Boolean(saveError || preview.error);
  const inputs = node.available_variables?.length ? node.available_variables : fallbackVariables.map(name => ({name}));
  const upstream = draft.edges.filter(edge => endpoint(edge.to).id === node.id);
  const downstream = draft.edges.filter(edge => endpoint(edge.from).id === node.id);
  const links = {nodes: draft.nodes, point: stale && !payload ? null : activePoint, saving, navigate};
  const dirty = JSON.stringify([config, enabled, choices, solver, compare]) !==
    JSON.stringify([editableConfig(node), node.enabled !== false, draft.strategies || {}, draft.solver, comparison]);
  const fields = [...(numbers[node.type] || [])];
  if (node.type === "environment.skin_solar" && choices["skin.boundary"] === "prescribed") fields.push(["skin_c", "指定蒙皮温度", "°C"]);
  if (node.type === "glazing.solve" && choices["solar.effective_area"] === "direct_projection") {
    fields.push(["azimuth_deg", "太阳方位角", "°"], ["elevation_deg", "太阳高度角", "°"]);
  }
  useEffect(() => {
    const element = dialog.current;
    element.showModal();
    return () => { savingRequest.current?.abort(); element.close(); };
  }, []);

  /** Discard only the local preview and open the connected node in the applied graph. @param {string} id */
  function navigate(id) {
    clearIssue(node.id);
    onNavigate(id);
  }

  /** A new edit supersedes the previous plan, including a save still in flight. */
  function clearFeedback() {
    savingRequest.current?.abort();
    savingRequest.current = null;
    setSaving(false);
    setSaveError("");
    clearIssue(node.id);
  }

  /** Set one field without destroying other configuration. @param {string} key @param {unknown} value */
  function field(key, value) {
    clearFeedback();
    setConfig(old => ({...old, [key]: value}));
  }

  /** Replace only the selected text and restore the caret after the inserted identifier. @param {string} name */
  function insert(name) {
    const input = expression.current;
    const start = input.selectionStart;
    field("expression", input.value.slice(0, start) + name + input.value.slice(input.selectionEnd));
    requestAnimationFrame(() => { input.focus(); input.setSelectionRange(start + name.length, start + name.length); });
  }

  /** Submit the real plan and surface server diagnostics in place. @param {Event} event */
  async function save(event) {
    event.preventDefault();
    setSaving(true);
    setSaveError("");
    const controller = new AbortController();
    savingRequest.current = controller;
    try {
      const report = await request("/api/workflow/plan", {project: preset.default_project,
        workflow: calculationInput(next), scenario_set_id: preset.default_scenario_set_id}, false, controller.signal);
      if (controller.signal.aborted) return;
      if (!report.valid) throw new Error(report.errors?.join(" / ") || "执行计划无效");
      onApply(next, compare);
    } catch (cause) {
      if (controller.signal.aborted) return;
      onIssue(cause);
      setSaveError(cause.message);
      setSaving(false);
    }
  }

  return <dialog ref={dialog} className="ndv-dialog" data-testid="workflow-ndv" aria-label={nameOf(node)}
    onMouseDown={event => { backdropDown.current = event.target === dialog.current; }}
    onClick={event => {
      const dismiss = backdropDown.current && event.target === dialog.current && !saving;
      backdropDown.current = false;
      if (dismiss) onClose();
    }}
    onCancel={event => { event.preventDefault(); if (!saving) onClose(); }}>
    <form onSubmit={save} onChangeCapture={clearFeedback}>
      <header className="ndv-header">
        <div className="ndv-title"><StepIcon node={node}/><div><h2>{nameOf(node)}</h2><p>{node.type}</p></div></div>
        {dirty && (upstream.length > 0 || downstream.length > 0) && <span role="status">跳转将放弃未保存的修改</span>}
        <div className="ndv-actions">
          <button type="button" data-ndv-action="disable" className="button button-quiet" onClick={() => { clearFeedback(); setEnabled(!enabled); }}>
            {enabled ? <Pause size={14}/> : <Check size={14}/>}{enabled ? "停用" : "启用"}</button>
          <button type="button" data-ndv-action="cancel" className="button" disabled={saving} onClick={onClose}>取消</button>
          <button type="submit" data-ndv-action="save" className="button button-primary" disabled={saving}>{saving ? "校验中…" : "保存并应用"}</button>
        </div>
      </header>
      {saveError && <p className="wf-error" data-testid="save-error" role="alert">{saveError}</p>}
      <div className="ndv-columns">
        <aside className="ndv-column ndv-inputs">
          <Connections {...links} edges={upstream} upstream insert={formula ? insert : null}/>
          <h3>{formula ? "可用变量" : "节点输入"}</h3>
          {formula ? <><p className="wf-muted">点击插入光标位置</p>
            {[...inputs, ...(config.variables || []).filter(v => v.name)].map((v, i) =>
              <button type="button" className="ndv-value-chip" data-variable={v.name} data-port={v.port} key={i} onClick={() => insert(v.name)}>
                <span>{v.name}<small>{v.label}</small></span><b>{v.display || v.unit}</b></button>)}</> : <InputGroups trace={activeTrace} current={activePoint}/>}
        </aside>
        <section className="ndv-column ndv-strategies">
          <h3>{configurable ? "节点配置" : "计算策略"}</h3>
          {!configurable && <Strategies slots={node.strategy_slots || []} original={draft.strategies}
            setChoices={value => { clearFeedback(); setChoices(value); }} {...{slotId, setSlotId, choices, compare, setCompare}}/>}
          {configurable && <label className="wf-field">节点名称<input aria-invalid={invalid} required name="label" maxLength={128} value={config.label ?? node.title ?? ""}
            onChange={e => field("label", e.target.value)}/></label>}
          {formula && <>
            <label className="wf-field">公式表达式<textarea aria-invalid={invalid} name="expression" ref={expression} required maxLength={1024} rows={4}
              value={config.expression} onChange={e => field("expression", e.target.value)}/></label>
            <div className="wf-pair"><label className="wf-field">目标舱段<select aria-invalid={invalid} name="target_zone" value={config.target_zone}
              onChange={e => field("target_zone", e.target.value)}><option value="cabin">客舱</option><option value="cockpit">驾驶舱</option>
              <option value="split">两舱均分</option><option value="inherit">沿用上游分舱</option></select></label>
              <label className="wf-field">单位<input aria-invalid={invalid} name="unit" required value={config.unit} onChange={e => field("unit", e.target.value)}/></label></div>
            <Variables invalid={invalid} values={config.variables || []} change={value => field("variables", value)}/>
          </>}
          {fields.map(([key, title, unit]) => <label className="wf-field" key={key}>{title} {unit}
            <input aria-invalid={invalid} type="number" required step="any" name={key} value={config[key] ?? (key.endsWith("_deg") ? 0 : "")} onChange={e => field(key, numeric(e.target))}/></label>)}
          {slotId === "gap.transfer" && choices[slotId] === "fixed_h" && <label className="wf-field">气隙换热系数 W/(m² K)
            <input aria-invalid={invalid} required type="number" min="0.0001" step="any" value={solver?.fixed_gap_h_w_m2_k ?? 5}
              onChange={e => setSolver({...solver, fixed_gap_h_w_m2_k: numeric(e.target)})}/></label>}
          {custom && <label className="compare-toggle"><input aria-invalid={invalid} type="checkbox" name="apply_to_total" checked={config.apply_to_total}
            onChange={e => field("apply_to_total", e.target.checked)}/>计入总载荷</label>}
          {!enabled && <p className="wf-muted">节点已停用，运行时将跳过。</p>}
        </section>
        <aside className="ndv-column ndv-output">
          <BlueprintSection node={node} trace={activeTrace} strategies={choices} pending={preview.pending}/>
          <Connections {...links} edges={downstream}/>
          <h3>公式与输出</h3>
          <p className="wf-muted">{payload ? "单工况预览" : stale || modified ? "上次计算结果" : trace?.status_summary} / {current?.label}</p>
          <TraceDetail trace={activeTrace} pending={preview.pending} error={saveError ? null : payload ? preview.error : traceError}
            expression={formula ? config.expression : null}/>
        </aside>
      </div>
    </form>
  </dialog>;
}
