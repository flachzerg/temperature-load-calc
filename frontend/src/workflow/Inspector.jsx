import React, {useEffect, useLayoutEffect, useMemo, useRef, useState} from "react";
import {ArrowUpRight, Check, LoaderCircle, Pause, Plus, Settings2, X} from "lucide-react";
import {request} from "../model";
import {DISPLAY_ONLY_TYPES, endpoint, nameOf, portVariable} from "./graph";
import {BlueprintSection} from "./Blueprint";
import {displayText, InputGroups, TraceDetail} from "./Formula";
import {WorkflowSelect} from "./Select";
import {measure, traceFor} from "./values";
import {
  effectiveStrategyId, readStrategyFieldValue, strategyFieldSpecs,
} from "./strategy/strategyModel";
import {validateStrategyDraft} from "./strategy/strategyTransaction";
import {StrategySection} from "./strategy/StrategySection";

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

/** Convert legacy total-only devices to the server's split-power representation. @param {object} node @param {object} [aircraft] */
function editableConfig(node, aircraft) {
  const raw = node.config || {};
  const config = {...node.default_config, ...raw};
  if (node.type !== "loads.equipment") return config;
  const {equipment_w, power_w, cockpit_w, cabin_w, ...rest} = config;
  const legacyPower = raw.power_w ?? raw.equipment_w ?? aircraft?.equipment_w ?? power_w ?? equipment_w ?? 0;
  return {
    ...rest,
    label: config.label || node.title,
    cockpit_w: raw.cockpit_w ?? cockpit_w ?? 0,
    cabin_w: raw.cabin_w ?? (raw.cockpit_w == null ? legacyPower : 0),
  };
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
      const label = displayText(nameOf(nodes.find(n => n.id === id)));
      const metric = point?.graph_overlay?.edges?.[edge.id];
      const value = metric?.heat_w != null ? measure({value: metric.heat_w, unit: "W"}) : metric?.label || "待预览";
      const variable = insert && portVariable(edge.from);
      const detail = <><span>{label}{insert && <small>{from.port} → {to.port}</small>}{variable && <code>{variable}</code>}</span><b>{displayText(value)}</b></>;
      const jump = {"data-jump-node": id, disabled: saving, onClick: () => navigate(id)};
      return insert ? <div key={edge.id} className="ndv-binding">
        <button type="button" className="ndv-value-chip" data-variable={variable} data-port={from.port}
          onClick={() => insert(variable)}>{detail}</button>
        <button type="button" className="ndv-jump" {...jump} title="跳转到上游节点" aria-label={`跳转到上游节点 ${label}`}><ArrowUpRight size={16}/></button>
      </div> : <button key={edge.id} type="button" className="ndv-value-chip" {...jump}>{detail}<ArrowUpRight size={15}/></button>;
    })}
  </section>;
}

/** Keep-previous-data preview state machine: never clears inputs, formula, or blueprint while refreshing. @param {object} args */
function useNodePreview({scopeKey, requestedKey, payload, debounceMs, baseTrace, basePoint, node, onIssue}) {
  const seqRef = useRef(0);
  const [state, setState] = useState(() => ({
    scopeKey,
    snapshot: baseTrace ? {trace: baseTrace, point: basePoint, resolvedKey: "base"} : null,
    phase: payload ? "debouncing" : "idle",
    showSpinner: false,
    error: "",
  }));

  // Reset immediately on node/case scope switch; seed base snapshot when official trace loads.
  useEffect(() => {
    setState(prev => {
      if (prev.scopeKey !== scopeKey) {
        return {
          scopeKey,
          snapshot: baseTrace ? {trace: baseTrace, point: basePoint, resolvedKey: "base"} : null,
          phase: payload ? "debouncing" : "idle",
          showSpinner: false,
          error: "",
        };
      }
      if (!payload && baseTrace && prev.snapshot?.resolvedKey === "base" && prev.snapshot.trace !== baseTrace) {
        return {...prev, snapshot: {trace: baseTrace, point: basePoint, resolvedKey: "base"}};
      }
      if (!prev.snapshot && baseTrace) {
        return {...prev, snapshot: {trace: baseTrace, point: basePoint, resolvedKey: "base"}};
      }
      return prev;
    });
  }, [scopeKey, baseTrace, basePoint, payload]);

  useEffect(() => {
    if (!payload) {
      seqRef.current += 1;
      setState(prev => ({
        scopeKey,
        snapshot: baseTrace ? {trace: baseTrace, point: basePoint, resolvedKey: "base"} : prev.snapshot,
        phase: "idle",
        showSpinner: false,
        error: "",
      }));
      return undefined;
    }
    const seq = ++seqRef.current;
    const controller = new AbortController();
    let spinnerTimer = null;
    setState(prev => ({
      ...prev,
      scopeKey,
      snapshot: prev.scopeKey === scopeKey
        ? (prev.snapshot || (baseTrace ? {trace: baseTrace, point: basePoint, resolvedKey: "base"} : null))
        : (baseTrace ? {trace: baseTrace, point: basePoint, resolvedKey: "base"} : null),
      phase: "debouncing",
      showSpinner: false,
      error: "",
    }));
    const debounceTimer = setTimeout(async () => {
      if (controller.signal.aborted || seq !== seqRef.current) return;
      setState(prev => prev.scopeKey === scopeKey ? {...prev, phase: "refreshing"} : prev);
      spinnerTimer = setTimeout(() => {
        if (!controller.signal.aborted && seq === seqRef.current) {
          setState(prev => prev.scopeKey === scopeKey && prev.phase === "refreshing"
            ? {...prev, showSpinner: true} : prev);
        }
      }, 150);
      try {
        const body = await request("/api/workflow/calculate", payload, false, controller.signal);
        if (controller.signal.aborted || seq !== seqRef.current) return;
        const point = body.active_case_detail || body.cases?.[0];
        const nextTrace = traceFor(point?.node_traces, node);
        if (!nextTrace) throw new Error("当前工况没有返回此节点的计算记录");
        clearTimeout(spinnerTimer);
        setState({
          scopeKey,
          snapshot: {trace: nextTrace, point, resolvedKey: requestedKey},
          phase: "idle",
          showSpinner: false,
          error: "",
        });
      } catch (error) {
        if (controller.signal.aborted || seq !== seqRef.current) return;
        clearTimeout(spinnerTimer);
        onIssue(error);
        setState(prev => ({
          ...prev,
          scopeKey,
          phase: "error",
          showSpinner: false,
          error: error.message || "预览计算失败",
        }));
      }
    }, debounceMs);
    return () => {
      clearTimeout(debounceTimer);
      clearTimeout(spinnerTimer);
      controller.abort();
    };
  }, [scopeKey, requestedKey, payload, debounceMs, node, onIssue]);

  const sameScope = state.scopeKey === scopeKey;
  const snapshot = sameScope ? state.snapshot : (baseTrace ? {trace: baseTrace, point: basePoint, resolvedKey: "base"} : null);
  const pending = Boolean(payload) && (state.phase === "debouncing" || state.phase === "refreshing");
  const initialLoading = !snapshot?.trace && pending;
  return {
    trace: snapshot?.trace ?? null,
    point: snapshot?.point ?? basePoint ?? null,
    pending,
    refreshing: pending && state.showSpinner,
    initialLoading,
    error: sameScope ? state.error : "",
  };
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
export function Inspector({node, initialSlot, initialDraft, project, scenarioSetId, serializePayload, canEditTopology, current, trace,
  traceError, stale, comparison, onClose, onNavigate, onApply, onIssue, clearIssue}) {
  const draft = project.workflow;
  const dialog = useRef(null);
  const backdropDown = useRef(false);
  const expression = useRef(null);
  const sectionRefs = useRef(new Map());
  const custom = node.type.startsWith("custom.");
  const formula = node.type === "custom.formula";
  const transform = node.type.startsWith("transform.");
  const configurable = custom || transform || node.type === "loads.equipment";
  const canToggle = canEditTopology ? !DISPLAY_ONLY_TYPES.has(node.type) : node.type === "loads.equipment" && node.id === "n22";
  const readOnly = configurable && !canToggle;
  const slots = node.strategy_slots || [];

  const [originalConfig] = useState(() => editableConfig(node, project.aircraft));
  const [config, setConfig] = useState(() => {
    const base = editableConfig(node, project.aircraft);
    if (!initialDraft?.fieldValues) return base;
    const seeded = {...base};
    for (const slot of slots) {
      for (const option of slot.strategies || []) {
        for (const spec of strategyFieldSpecs(slot.interface_id, option.id)) {
          if (spec.storage === "node_config" && Object.hasOwn(initialDraft.fieldValues, spec.name)) {
            seeded[spec.name] = initialDraft.fieldValues[spec.name];
          }
        }
      }
    }
    return seeded;
  });
  const [pendingClose, setPendingClose] = useState(null);
  const savingRequest = useRef(null);
  const [enabled, setEnabled] = useState(node.enabled !== false);
  const [choices, setChoices] = useState(() => ({
    ...(draft.strategies || {}),
    ...(initialDraft?.interfaceId && initialDraft?.strategyId ? {[initialDraft.interfaceId]: initialDraft.strategyId} : {}),
  }));
  const [compare, setCompare] = useState(() => (initialDraft ? initialDraft.compare : comparison));
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [fieldErrors, setFieldErrors] = useState({});
  const [focusedSlot, setFocusedSlot] = useState(initialSlot || "");
  const [debounceMs, setDebounceMs] = useState(110);
  const [solver, setSolver] = useState(() => {
    const base = {...(draft.solver || {})};
    if (initialDraft?.fieldValues && Object.hasOwn(initialDraft.fieldValues, "fixed_gap_h_w_m2_k")) {
      base.fixed_gap_h_w_m2_k = initialDraft.fieldValues.fixed_gap_h_w_m2_k;
    }
    return base;
  });

  const configChanged = JSON.stringify(config) !== JSON.stringify(originalConfig);
  const compareChanged = JSON.stringify(compare || null) !== JSON.stringify(comparison || null);
  const modified = configChanged || enabled !== (node.enabled !== false) || JSON.stringify(solver) !== JSON.stringify(draft.solver) ||
    JSON.stringify(choices) !== JSON.stringify(draft.strategies);
  const dirty = modified || compareChanged;
  const nextWorkflow = useMemo(() => ({
    ...draft,
    strategies: choices,
    solver,
    nodes: draft.nodes.map(n => n.id === node.id ? {...n, enabled, ...(configChanged ? {config} : {})} : n),
  }), [draft, choices, solver, node.id, enabled, configChanged, config]);
  const next = useMemo(() => ({...project, workflow: nextWorkflow}), [project, nextWorkflow]);

  // Pre-validate strategy companion fields so incomplete numeric inputs don't trigger spurious 422 preview calls.
  const localValidation = useMemo(() => {
    if (configurable || !slots.length) return {valid: true, errors: {}};
    const merged = {};
    for (const slot of slots) {
      const selectedId = effectiveStrategyId(slot, choices);
      const values = {};
      for (const opt of slot.strategies || []) {
        for (const spec of strategyFieldSpecs(slot.interface_id, opt.id)) {
          values[spec.name] = spec.storage === "solver" ? solver?.[spec.name] : config?.[spec.name];
        }
      }
      const res = validateStrategyDraft({draft: nextWorkflow, slot, strategyId: selectedId, fieldValues: values, compare});
      Object.assign(merged, res.errors);
    }
    return {valid: Object.keys(merged).length === 0, errors: merged};
  }, [configurable, slots, choices, solver, config, nextWorkflow, compare]);

  const needsPreview = dirty || stale || transform || (configurable && !trace);
  const payload = useMemo(() => {
    if (!enabled || !current || !needsPreview) return null;
    if (!configurable && !localValidation.valid) return null;
    return serializePayload(next, scenarioSetId, compare, {scenario_id: current.scenario_id, single_case_only: true});
  }, [enabled, current, needsPreview, configurable, localValidation.valid, serializePayload, next, scenarioSetId, compare]);

  const scopeKey = `${scenarioSetId || ""}:${current?.scenario_id || ""}:${node.id}`;
  const requestedKey = useMemo(() => payload ? JSON.stringify(payload) : "none", [payload]);
  const preview = useNodePreview({
    scopeKey,
    requestedKey,
    payload,
    debounceMs,
    baseTrace: trace,
    basePoint: current,
    node,
    onIssue,
  });

  const activeTrace = preview.trace;
  const activePoint = preview.point;
  const invalid = Boolean(saveError || preview.error || Object.keys(fieldErrors).length);
  const inputs = node.available_variables?.length ? node.available_variables : fallbackVariables.map(name => ({name}));
  const upstream = draft.edges.filter(edge => endpoint(edge.to).id === node.id);
  const downstream = draft.edges.filter(edge => endpoint(edge.from).id === node.id);
  const links = {nodes: draft.nodes, point: activePoint, saving, navigate: requestClose};
  const fields = [...(numbers[node.type] || [])];

  useLayoutEffect(() => {
    const element = dialog.current;
    element.showModal();
    return () => { savingRequest.current?.abort(); element.close(); };
  }, []);

  useEffect(() => {
    if (!initialSlot || slots.length <= 1) return;
    const target = sectionRefs.current.get(initialSlot);
    if (target) target.scrollIntoView({block: "nearest", behavior: "smooth"});
    const timer = setTimeout(() => setFocusedSlot(""), 1800);
    return () => clearTimeout(timer);
  }, [initialSlot, slots.length]);

  /** Protect the current draft, retaining a requested destination until discard. @param {string} [destination] @param {boolean} [discard] */
  function requestClose(destination = "", discard = false) {
    if (saving) return;
    if (dirty && !discard) { setPendingClose({destination}); return; }
    clearIssue(node.id);
    if (destination) { onNavigate(destination); return; }
    const element = dialog.current;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) { onClose(); return; }
    if (element.inert) return;
    element.inert = true;
    const fade = element.animate([{opacity: 1}, {opacity: 0, transform: "translateY(4px)"}], {duration: 110, fill: "forwards"});
    fade.onfinish = () => { if (element.isConnected) onClose(); };
  }

  /** A new edit supersedes the previous plan, including a save still in flight. */
  function clearFeedback() {
    setPendingClose(null);
    savingRequest.current?.abort();
    savingRequest.current = null;
    setSaving(false);
    setSaveError("");
    setFieldErrors({});
    clearIssue(node.id);
  }

  /** Set one field without destroying other configuration. @param {string} key @param {unknown} value */
  function field(key, value) {
    clearFeedback();
    setDebounceMs(340);
    setConfig(old => ({...old, [key]: value}));
  }

  /** Set one companion strategy field onto solver or node config. @param {object} slot @param {string} key @param {unknown} value */
  function setStrategyField(slot, key, value) {
    clearFeedback();
    setDebounceMs(340);
    if (key === "fixed_gap_h_w_m2_k") {
      setSolver(old => ({...old, [key]: value}));
    } else {
      setConfig(old => ({...old, [key]: value}));
    }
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
    if (readOnly || saving) return;
    if (!configurable && !localValidation.valid) {
      setFieldErrors(localValidation.errors);
      setSaveError(Object.values(localValidation.errors)[0] || "请完善策略参数");
      return;
    }
    setSaving(true);
    setSaveError("");
    setFieldErrors({});
    const controller = new AbortController();
    savingRequest.current = controller;
    try {
      const report = await request("/api/workflow/plan", serializePayload(next, scenarioSetId, compare), false, controller.signal);
      if (controller.signal.aborted) return;
      if (!report.valid) throw new Error(report.errors?.join(" / ") || "执行计划无效");
      if (dirty) onApply(next, compare);
      else onClose();
    } catch (cause) {
      if (controller.signal.aborted) return;
      onIssue(cause);
      setSaveError(cause.message);
      setSaving(false);
    }
  }

  /** Read merged companion field values for one strategy slot. @param {object} slot */
  function slotFieldValues(slot) {
    const values = {};
    for (const option of slot.strategies || []) {
      for (const spec of strategyFieldSpecs(slot.interface_id, option.id)) {
        if (spec.storage === "solver") {
          values[spec.name] = solver?.[spec.name] !== undefined && solver?.[spec.name] !== null
            ? solver[spec.name] : readStrategyFieldValue(nextWorkflow, slot, spec);
        } else {
          values[spec.name] = config?.[spec.name] !== undefined && config?.[spec.name] !== null
            ? config[spec.name] : spec.defaultValue;
        }
      }
    }
    return values;
  }

  const displayedErrors = Object.keys(fieldErrors).length ? fieldErrors : (dirty ? localValidation.errors : {});

  return <dialog ref={dialog} className="ndv-dialog" data-testid="workflow-ndv" aria-label={displayText(nameOf(node))}
    onPointerDown={event => { backdropDown.current = event.button === 0 && event.target === dialog.current; }}
    onPointerCancel={() => { backdropDown.current = false; }}
    onPointerUp={event => { if (event.target !== dialog.current) backdropDown.current = false; }}
    onClick={event => {
      const dismiss = backdropDown.current && event.target === dialog.current && !saving;
      backdropDown.current = false;
      if (dismiss) requestClose();
    }}
    onCancel={event => { event.preventDefault(); requestClose(); }}>
    <form onSubmit={save} onChangeCapture={clearFeedback}>
      <header className="ndv-header">
        <div className="ndv-title"><Settings2 size={19}/><h2>{displayText(nameOf(node))}</h2></div>
        <div className="ndv-actions">
          {canToggle && <button type="button" data-ndv-action="disable" className="button button-quiet" onClick={() => { clearFeedback(); setEnabled(!enabled); }}>
            {enabled ? <Pause size={14}/> : <Check size={14}/>}{enabled ? "停用" : "启用"}</button>}
          <button type="button" data-ndv-action="cancel" className="button" disabled={saving} onClick={() => requestClose()}>{readOnly ? "关闭" : "取消"}</button>
          {!readOnly && <button type="submit" data-ndv-action="save" className="button button-primary" disabled={saving}>{saving ? "校验中…" : "保存并应用"}</button>}
          <button type="button" className="button button-quiet" aria-label="关闭" disabled={saving}
            onClick={() => requestClose()}><X size={16}/></button>
        </div>
      </header>
      {pendingClose && dirty && <div className="ndv-discard" role="alert">
        <strong>有未保存修改</strong>
        <button type="button" className="button" disabled={saving}
          onClick={() => requestClose(pendingClose.destination, true)}>放弃修改</button>
        <button type="button" className="button button-primary" onClick={() => setPendingClose(null)}>继续编辑</button>
      </div>}
      {saveError && <p className="wf-error" data-testid="save-error" role="alert">{saveError}</p>}
      <div className="ndv-columns">
        <aside className="ndv-column ndv-inputs">
          <Connections {...links} edges={upstream} upstream insert={formula && !readOnly ? insert : null}/>
          <div className="ndv-section-head">
            <h3>{formula && !readOnly ? "可用变量" : "节点输入"}</h3>
            {preview.refreshing && <span className="ndv-refresh-pill" role="status"><LoaderCircle size={11} className="spin"/>更新中</span>}
          </div>
          {formula && !readOnly ? <><p className="wf-muted">点击插入光标位置</p>
            {[...inputs, ...(config.variables || []).filter(v => v.name)].map((v, i) =>
              <button type="button" className="ndv-value-chip" data-variable={v.name} data-port={v.port} key={i} onClick={() => insert(v.name)}>
                <span>{v.name}<small>{v.label}</small></span><b>{v.display || v.unit}</b></button>)}</>
            : <InputGroups trace={activeTrace} current={activePoint} loading={preview.initialLoading} disabled={!enabled}/>}
        </aside>
        <fieldset disabled={readOnly} className="ndv-column ndv-strategies">
          {readOnly && <p className="wf-muted">当前分支仅可查看。</p>}
          <div className="ndv-section-head">
            <h3>{configurable ? "节点配置" : "计算策略"}</h3>
            {!configurable && slots.length > 1 && <span className="wf-count-badge">{slots.length}</span>}
          </div>
          {!configurable && (slots.length > 0 ? <div className="strat-stack">
            {slots.map(slot => <StrategySection
              key={slot.interface_id}
              slot={slot}
              draft={nextWorkflow}
              selectedId={effectiveStrategyId(slot, choices)}
              originalStrategies={draft.strategies}
              fieldValues={slotFieldValues(slot)}
              fieldErrors={displayedErrors}
              compare={compare}
              disabled={readOnly || saving}
              focused={focusedSlot === slot.interface_id}
              showCompare
              sectionRef={el => {
                if (el) sectionRefs.current.set(slot.interface_id, el);
                else sectionRefs.current.delete(slot.interface_id);
              }}
              onSelectStrategy={(nextId, nextCompare) => {
                clearFeedback();
                setDebounceMs(100);
                setChoices(prev => {
                  const updated = {...prev, [slot.interface_id]: nextId};
                  if (nextId === slot.default_strategy_id && !draft.strategies?.[slot.interface_id]) {
                    delete updated[slot.interface_id];
                  }
                  return updated;
                });
                setCompare(nextCompare);
              }}
              onChangeField={(key, val) => setStrategyField(slot, key, val)}
              onChangeCompare={nextCompare => {
                clearFeedback();
                setDebounceMs(100);
                setCompare(nextCompare);
              }}
            />)}
          </div> : <p className="wf-muted">当前节点采用固定算法。</p>)}
          {configurable && <label className="wf-field">节点名称<input aria-invalid={invalid} required name="label" maxLength={128} value={config.label ?? node.title ?? ""}
            onChange={e => field("label", e.target.value)}/></label>}
          {formula && <>
            <label className="wf-field">公式表达式<textarea aria-invalid={invalid} name="expression" ref={expression} required maxLength={1024} rows={4}
              value={config.expression} onChange={e => field("expression", e.target.value)}/></label>
            <div className="wf-pair"><div className="wf-field"><span>目标舱段</span>
              <WorkflowSelect aria-label="目标舱段" aria-invalid={invalid} value={config.target_zone}
                options={[{value: "cabin", label: "客舱"}, {value: "cockpit", label: "驾驶舱"},
                  {value: "split", label: "两舱均分"}, {value: "inherit", label: "沿用上游分舱"}]}
                onChange={val => field("target_zone", val)}/></div>
              <label className="wf-field">单位<input aria-invalid={invalid} name="unit" required value={config.unit} onChange={e => field("unit", e.target.value)}/></label></div>
            <Variables invalid={invalid} values={config.variables || []} change={value => field("variables", value)}/>
          </>}
          {fields.map(([key, title, unit]) => <label className="wf-field" key={key}>{title} {unit}
            <input aria-invalid={invalid} type="number" required step="any" name={key} value={config[key] ?? ""} onChange={e => field(key, numeric(e.target))}/></label>)}
          {custom && <label className="compare-toggle"><input aria-invalid={invalid} type="checkbox" name="apply_to_total" checked={config.apply_to_total}
            onChange={e => field("apply_to_total", e.target.checked)}/>计入总载荷</label>}
          {!enabled && <p className="wf-muted">节点已停用，运行时将跳过。</p>}
        </fieldset>
        <aside className="ndv-column ndv-output">
          <BlueprintSection node={node} trace={activeTrace} strategies={choices} pending={preview.refreshing}/>
          <Connections {...links} edges={downstream}/>
          <div className="ndv-section-head">
            <h3>公式与输出</h3>
            {preview.refreshing && <span className="ndv-refresh-pill" role="status"><LoaderCircle size={11} className="spin"/>更新中</span>}
          </div>
          <p className="wf-muted">
            {!enabled ? "节点已停用" : preview.refreshing ? "单工况预览 更新中" : payload ? "单工况预览" : stale || dirty ? "上次计算结果" : displayText(activeTrace?.status_summary)} / {displayText(current?.label)}
          </p>
          <TraceDetail trace={activeTrace} pending={preview.initialLoading} error={saveError ? null : payload ? preview.error : traceError}
            expression={formula ? config.expression : null}/>
        </aside>
      </div>
    </form>
  </dialog>;
}
