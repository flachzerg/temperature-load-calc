import {Button} from "@/components/ui/button";
import {Input} from "@/components/ui/input";
import {Label} from "@/components/ui/label";
import {Checkbox} from "@/components/ui/checkbox";
import {Dialog, DialogTitle, DialogContent} from "@/components/ui/dialog";
import {useNodePreview} from "../workbench/state/usePreview";
import {AppTooltip} from "../workbench/ui/AppTooltip";
import React, {useEffect, useMemo, useRef, useState} from "react";
import {ArrowUpRight, Check, LoaderCircle, Pause, Plus, Settings2, X} from "lucide-react";
import {request} from "../model";
import {DISPLAY_ONLY_TYPES, endpoint, nameOf, portVariable} from "./graph";

import {displayText, InputGroups, TraceDetail} from "./Formula";
import {MathSymbol} from "./MathSymbol";
import {WorkflowSelect} from "./Select";
import {measure} from "./values";
import {
  effectiveStrategyId,
} from "./strategy/strategyModel";
import {applyStrategyTransaction, createSlotDraft, validateStrategyDraft} from "./strategy/strategyTransaction";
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
    <h3>{direction}{upstream ? "输入" : "输出"}节点</h3>
    {!edges.length && <p className="wf-muted">无{direction}连线</p>}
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
        <Button variant="ghost" size="sm" type="button" className="ndv-value-chip" data-variable={variable} data-port={from.port}
          onClick={() => insert(variable)}>{detail}</Button>
        <AppTooltip label="跳转到上游节点" side="top">
          <Button variant="ghost" size="sm" type="button" className="ndv-jump" {...jump} aria-label={`跳转到上游节点 ${label}`}><ArrowUpRight size={16}/></Button>
        </AppTooltip>
      </div> : <Button variant="ghost" size="sm" key={edge.id} type="button" className="ndv-value-chip" {...jump}>{detail}<ArrowUpRight size={15}/></Button>;
    })}
  </section>;
}

/** Edit names, numeric values and units as typed backend variable records. @param {object} props */
function Variables({values, change, invalid}) {
  /** Update one row without altering siblings. @param {number} index @param {object} patch */
  function update(index, patch) {
    change(values.map((row, i) => i === index ? {...row, ...patch} : row));
  }
  return <div className="wf-variables">
    <header>自定义参数<Button variant="ghost" size="sm" type="button" onClick={() => change([...values, {name: "", value: 1, unit: "-"}])}>
      <Plus size={13}/>添加参数</Button></header>
    {values.map((row, i) => <div key={i}>
      <Input aria-invalid={invalid} aria-label="参数名" placeholder="名称" required value={row.name} onChange={e => update(i, {name: e.target.value})}/>
      <Input aria-invalid={invalid} aria-label="参数值" type="number" step="any" required value={row.value} onChange={e => update(i, {value: numeric(e.target)})}/>
      <Input aria-invalid={invalid} aria-label="参数单位" placeholder="单位" value={row.unit || ""} onChange={e => update(i, {unit: e.target.value})}/>
      <Button variant="ghost" size="sm" type="button" aria-label="删除参数" onClick={() => change(values.filter((_, j) => i !== j))}><X size={14}/></Button>
    </div>)}
  </div>;
}

/** Inspect a node, stage a complete edit and validate it before committing one history entry. @param {object} props */
export function Inspector({node, nodeDiagram: NodeDiagram, generic, initialSlot, initialDraft, project, scenarioSetId, serializePayload, canEditTopology, current, trace,
  traceError, stale, comparison, onClose, onNavigate, onApply, onIssue, clearIssue}) {
  const draft = project.workflow;
  const dialog = useRef(null);

  const expression = useRef(null);
  const sectionRefs = useRef(new Map());
  const custom = node.type.startsWith("custom.");
  const formula = node.type === "custom.formula";
  const transform = node.type.startsWith("transform.");
  const configurable = custom || transform || node.type === "loads.equipment";
  const canToggle = canEditTopology ? !DISPLAY_ONLY_TYPES.has(node.type) : node.type === "loads.equipment" && node.id === "n22";
  const readOnly = configurable && !canToggle;
  const slots = node.strategy_slots || [];

  const [originalConfig] = useState(() => editableConfig(node, project.model ?? project.aircraft));
  const [config, setConfig] = useState(originalConfig);
  const defaults = useMemo(() => Object.fromEntries(slots.map(slot => [slot.interface_id,
    createSlotDraft(draft, {...slot, nodeId: node.id}, comparison, project).fieldValues])), [node, draft, comparison, project]);
  const [values, setValues] = useState(() => initialDraft ? {...defaults, [initialDraft.interfaceId]: initialDraft.fieldValues} : defaults);
  const [pendingClose, setPendingClose] = useState(null);
  const savingRequest = useRef(null);
  const [enabled, setEnabled] = useState(node.enabled !== false);
  const [choices, setChoices] = useState(() => ({
    ...(draft.strategies || {}),
    ...(initialDraft?.interfaceId && initialDraft?.strategyId ? {[initialDraft.interfaceId]: initialDraft.strategyId} : {}),
  }));
  const [compare, setCompare] = useState(() => (initialDraft ? initialDraft.compare : comparison));
  const [saving, setSaving] = useState(false);
  const [open, setOpen] = useState(true);
  const [saveError, setSaveError] = useState("");
  const [fieldErrors, setFieldErrors] = useState({});
  const [focusedSlot, setFocusedSlot] = useState(initialSlot || "");
  const [debounceMs, setDebounceMs] = useState(110);
  const closeTimer = useRef(null);
  const closing = useRef(false);
  const configChanged = JSON.stringify(config) !== JSON.stringify(originalConfig);
  const compareChanged = JSON.stringify(compare || null) !== JSON.stringify(comparison || null);
  const modified = configChanged || enabled !== (node.enabled !== false) || JSON.stringify(values) !== JSON.stringify(defaults) ||
    JSON.stringify(choices) !== JSON.stringify(draft.strategies);
  const dirty = modified || compareChanged;
  const {next, localValidation} = useMemo(() => {
    let result = {...project, workflow: {...draft, strategies: choices,
      nodes: draft.nodes.map(n => n.id === node.id ? {...n, enabled, ...(configChanged ? {config} : {})} : n)}};
    const errors = {};
    for (const entry of slots) {
      const slot = {...entry, nodeId: node.id};
      const strategyId = effectiveStrategyId(slot, choices);
      const args = {project: result, draft: result.workflow, slot, strategyId, fieldValues: values[slot.interface_id], compare};
      const validation = validateStrategyDraft(args);
      Object.assign(errors, validation.errors);
      if (validation.valid && dirty) result = applyStrategyTransaction(args).project;
    }
    return {next: result, localValidation: {valid: !Object.keys(errors).length, errors}};
  }, [project, draft, node, choices, enabled, configChanged, config, values, compare, dirty]);
  const nextWorkflow = next.workflow;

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

  useEffect(() => () => {
    savingRequest.current?.abort();
    if (closeTimer.current) window.clearTimeout(closeTimer.current);
  }, []);

  useEffect(() => {
    if (!initialSlot || slots.length <= 1) return;
    const target = sectionRefs.current.get(initialSlot);
    if (target) target.scrollIntoView({block: "nearest", behavior: "smooth"});
    const timer = setTimeout(() => setFocusedSlot(""), 1800);
    return () => clearTimeout(timer);
  }, [initialSlot, slots.length]);

  /** Close through Radix presence so the exit animation completes before the parent unmounts. */
  function finishClose() {
    if (closing.current) return;
    clearIssue(node.id);
    closing.current = true;
    setOpen(false);
    const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
    const delay = reducedMotion ? 0 : 170;
    if (delay === 0) onClose();
    else closeTimer.current = window.setTimeout(() => {
      closeTimer.current = null;
      onClose();
    }, delay);
  }

  /** Protect the current draft, retaining a requested destination until discard. @param {string} [destination] @param {boolean} [discard] */
  function requestClose(destination = "", discard = false) {
    if (saving || closing.current) return;
    if (dirty && !discard) { setPendingClose({destination}); return; }
    if (destination) { onNavigate(destination); return; }
    finishClose();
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
    setValues(previous => ({...previous, [slot.interface_id]: {...previous[slot.interface_id], [key]: value}}));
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
    const invalidControl = dialog.current?.querySelector("input:invalid, textarea:invalid");
    if (invalidControl) { invalidControl.reportValidity(); return; }
    if (!localValidation.valid) {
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
      if (!report.valid) throw new Error(report.errors?.join("、") || "执行计划无效");
      if (dirty) onApply(next, compare);
      setSaving(false);
      finishClose();
    } catch (cause) {
      if (controller.signal.aborted) return;
      onIssue(cause);
      setSaveError(cause.message);
      setSaving(false);
    }
  }

  const displayedErrors = Object.keys(fieldErrors).length ? fieldErrors : (dirty ? localValidation.errors : {});

  const inputTrace = generic && activeTrace ? {...activeTrace, inputs_grouped: [{group: "输入", items: activeTrace.inputs || []}]} : activeTrace;
  return <Dialog open={open} onOpenChange={nextOpen => { if (!nextOpen) requestClose(); }}>
    <DialogContent ref={dialog} className="ndv-dialog" data-testid="workflow-ndv" aria-describedby={undefined} showCloseButton={false}>
    <div className="ndv-body" onChangeCapture={clearFeedback} onKeyDown={event => {
      if (event.key === "Enter" && event.target.tagName === "INPUT" && !event.nativeEvent.isComposing) save(event);
    }}>
      <header className="ndv-header">
        <div className="ndv-title"><Settings2 size={19}/><DialogTitle>{displayText(nameOf(node))}</DialogTitle></div>
        <div className="ndv-actions">
          {canToggle && <Button variant="ghost" size="sm" type="button" data-ndv-action="disable" className="button button-quiet" onClick={() => { clearFeedback(); setEnabled(!enabled); }}>
            {enabled ? <Pause size={14}/> : <Check size={14}/>}{enabled ? "停用" : "启用"}</Button>}
          <Button variant="ghost" size="sm" type="button" data-ndv-action="cancel" className="button" disabled={saving} onClick={() => requestClose()}>{readOnly ? "关闭" : "取消"}</Button>
          {!readOnly && <Button variant="ghost" size="sm" type="button" onClick={save} data-ndv-action="save" className="button button-primary" disabled={saving}>{saving ? "校验中…" : "保存并应用"}</Button>}
          <Button variant="ghost" size="sm" type="button" className="button button-quiet" aria-label="关闭" disabled={saving}
            onClick={() => requestClose()}><X size={16}/></Button>
        </div>
      </header>
      {pendingClose && dirty && <div className="ndv-discard" role="alert">
        <strong>有未保存修改</strong>
        <Button variant="ghost" size="sm" type="button" className="button" disabled={saving}
          onClick={() => requestClose(pendingClose.destination, true)}>放弃修改</Button>
        <Button variant="ghost" size="sm" type="button" className="button button-primary" onClick={() => setPendingClose(null)}>继续编辑</Button>
      </div>}
      {saveError && <p className="wf-error" data-testid="save-error" role="alert">{saveError}</p>}
      <div className="ndv-columns">
        <aside className="ndv-column ndv-inputs">
          <Connections {...links} edges={upstream} upstream insert={formula && !readOnly ? insert : null}/>
          <div className="ndv-section-head">
            <h3>{formula && !readOnly ? "可用变量" : "节点输入"}</h3>
            {preview.refreshing && <span className="ndv-refresh-pill" role="status"><LoaderCircle size={11} className="spin"/>更新中</span>}
          </div>
          {formula && !readOnly ? [...inputs, ...(config.variables || []).filter(v => v.name)].map((v, i) =>
              <Button variant="ghost" size="sm" type="button" className="ndv-value-chip" data-variable={v.name} data-port={v.port} key={i} onClick={() => insert(v.name)}>
                <span><MathSymbol text={v.label || v.name}/>{v.label && v.name !== v.label && <small><code data-technical="true">{v.name}</code></small>}</span><b>{v.display || v.unit}</b></Button>)
            : <InputGroups trace={inputTrace} current={activePoint} loading={preview.initialLoading} disabled={!enabled}/>}
        </aside>
        <fieldset disabled={readOnly} className="ndv-column ndv-strategies">
          {readOnly && <p className="wf-muted">只读</p>}
          <div className="ndv-section-head">
            <h3>{configurable ? "节点配置" : "计算策略"}</h3>
            {!configurable && slots.length > 1 && <span className="wf-count-badge">{slots.length}</span>}
          </div>
          {!configurable && (slots.length > 0 ? <div className="strat-stack">
            {slots.map(slot => <StrategySection
              key={slot.interface_id}
              slot={slot}
              draft={nextWorkflow} project={next}
              selectedId={effectiveStrategyId(slot, choices)}
              originalStrategies={draft.strategies}
              fieldValues={values[slot.interface_id]}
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
          </div> : <Settings2 size={16} aria-label="无可调策略"/>)}
          {configurable && <Label className="wf-field">节点名称<Input aria-invalid={invalid} required name="label" maxLength={128} value={config.label ?? node.title ?? ""}
            onChange={e => field("label", e.target.value)}/></Label>}
          {formula && <>
            <Label className="wf-field">公式表达式<Input aria-invalid={invalid} name="expression" ref={expression} required maxLength={1024}
              value={config.expression} onChange={e => field("expression", e.target.value)}/></Label>
            <div className="wf-pair"><div className="wf-field"><span>目标舱段</span>
              <WorkflowSelect aria-label="目标舱段" aria-invalid={invalid} value={config.target_zone}
                options={[{value: "cabin", label: "客舱"}, {value: "cockpit", label: "驾驶舱"},
                  {value: "split", label: "两舱均分"}, {value: "inherit", label: "沿用上游分舱"}]}
                onChange={val => field("target_zone", val)}/></div>
              <Label className="wf-field">单位<Input aria-invalid={invalid} name="unit" required value={config.unit} onChange={e => field("unit", e.target.value)}/></Label></div>
            <Variables invalid={invalid} values={config.variables || []} change={value => field("variables", value)}/>
          </>}
          {fields.map(([key, title, unit]) => <Label className="wf-field" key={key}>{title} {unit}
            <Input aria-invalid={invalid} type="number" required step="any" name={key} value={config[key] ?? ""} onChange={e => field(key, numeric(e.target))}/></Label>)}
          {custom && <Label className="compare-toggle"><Checkbox aria-invalid={invalid} name="apply_to_total" checked={config.apply_to_total}
            onCheckedChange={checked => field("apply_to_total", checked)}/>计入总载荷</Label>}
          {!enabled && <p className="wf-muted">已停用</p>}
        </fieldset>
        <aside className="ndv-column ndv-output">
          {NodeDiagram && <NodeDiagram node={node} project={next} trace={activeTrace} strategies={choices} pending={preview.refreshing}/>}
          <Connections {...links} edges={downstream}/>
          <div className="ndv-section-head">
            <h3>公式与输出</h3>
            {preview.refreshing && <span className="ndv-refresh-pill" role="status"><LoaderCircle size={11} className="spin"/>更新中</span>}
          </div>
          <p className="wf-muted">
            {!enabled ? "已停用" : preview.refreshing ? "单工况预览 更新中" : payload ? "单工况预览" : stale || dirty ? "上次计算结果" : displayText(activeTrace?.status_summary)} {displayText(current?.label)}
          </p>
          <TraceDetail trace={activeTrace} pending={preview.initialLoading} error={saveError ? null : payload ? preview.error : traceError}
            expression={formula ? config.expression : null}/>
        </aside>
      </div>
    </div>
    </DialogContent>
  </Dialog>;
}
