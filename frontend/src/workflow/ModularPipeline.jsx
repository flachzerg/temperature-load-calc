import React, {useMemo, useState} from "react";
import {HoverCard, Popover} from "radix-ui";
import {
  Check, ChevronDown, Cpu, Grid2x2, Layers, LoaderCircle, Plane, Play, Plug, Plus, Scale, Settings,
  SlidersHorizontal, Sun, ThermometerSun, Trash2, Users, X,
} from "lucide-react";
import {Button, Input, Switch} from "@/design-system/index.js";
import {endpoint, removeSteps, slotLabel} from "./graph.js";
import {
  branchOptions, branchTitle, insertBranch, moduleContributions, projectModules,
  strategyFields, strategySlotsForModule, withStrategy,
} from "./pipelineModel.js";
import {formatValue, measure, reading, records} from "./values.js";
import "./modular-pipeline.css";

// Load the selection controls only when configuring a branch.
const BranchSelect = React.lazy(() => import("./Select.jsx").then(({WorkflowSelect}) => ({default: WorkflowSelect})));

const ICONS = {
  mod_boundary: ThermometerSun, mod_geometry: Plane, mod_wall: Layers, mod_floor_endwall: Grid2x2,
  mod_glazing_solar: Sun, mod_internal: Users, mod_balance: Scale,
  "loads.equipment": Cpu, "transform.heat_scale": SlidersHorizontal, "transform.temperature_bias": SlidersHorizontal,
  "custom.scale_factor": SlidersHorizontal,
};
const SHORT_LABELS = {
  endwall_b1_26frame_pressurized: "4 框 + 26 框", endwall_b1_4frame: "仅 4 框",
  double_cavity_fin_v1: "双空腔与肋片", per_case_structural_delta_t: "结构温差 UA",
  flight_recovery_table_v1: "飞行恢复系数", max_projection_scan_1deg: "最大投影 1°",
};

/** Keep registry labels and legacy overlay strings free of canvas markers. @param {unknown} value */
function display(value) {
  return String(value ?? "").replace(/[\u00b7_]|\s+[|/]\s+/g, " ").replace(/\bn\d{2}\b/g, "").trim();
}

/** Format an applied load without dropping a small signed residual. @param {number} value */
function watts(value) {
  return Number.isFinite(value) ? (value < 0 ? "−" : value > 0 ? "+" : "") + formatValue(Math.abs(value), 1) + " W" : "—";
}

/** Choose the precise split outlet even when only the compact case overlay has loaded. @param {object} step @param {object} ui */
function stepValue(step, ui) {
  if (!step.available) return "不可用";
  const node = ui.nodes.get(step.nodeId);
  const overlay = ui.current?.graph_overlay?.nodes?.[node.id];
  if (node.enabled === false) return "已停用";
  if (ui.stale) return "待重算";
  if (overlay?.status === "skipped") return "已跳过";
  const trace = ui.traces?.[node.id];
  if (step.port === "solar_heat") {
    const output = records(trace?.outputs).find(item => ["solar_heat", "Φ_sol"].includes(item.name));
    if (output) return measure(output);
    const edge = ui.draft.edges.find(e => e.from === node.id + ".solar_heat");
    return display(overlay?.hover_card?.key_metrics?.[0]?.value ?? ui.current?.graph_overlay?.edges?.[edge?.id]?.label ?? "—");
  }
  return display(reading(overlay, trace));
}

/**
 * Keep each menu attached to its own focusable trigger across scroll and resize.
 * @param {{ui: object, slot?: object, children: React.ReactElement}} props
 * @returns {React.JSX.Element}
 */
function PipelineMenu({ui, slot, children}) {
  const id = React.useId();
  const heading = slot ? display(slot.label) : "添加自定义分支";
  const open = ui.menuId === id;
  return <Popover.Root open={open} onOpenChange={next => next ? ui.show(id) : ui.close()}>
    <Popover.Trigger asChild>{children}</Popover.Trigger>
    <Popover.Portal>
      <Popover.Content data-slot="popover-content" className="mp-popover" aria-label={heading}
        align="start" sideOffset={6} collisionPadding={8}>
        <div>
          <header><strong>{heading}</strong><Popover.Close aria-label="关闭"><X size={16}/></Popover.Close></header>
          {slot ? <StrategyMenu slot={slot} ui={ui}/> :
            <React.Suspense fallback={<LoaderCircle aria-label="载入选项"/>}><BranchMenu ui={ui}/></React.Suspense>}
        </div>
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}

/** Render a required, finite engineering quantity with native range feedback. @param {object} props */
function Quantity({field}) {
  return <label className="mp-field">
    <span>{field.label}</span>
    <Input type="number" size="sm" name={field.name} required defaultValue={field.initial} min={field.min} max={field.max} step="any"/>
    <small>{field.unit}</small>
  </label>;
}

/** Change parameterless strategies immediately and keep companion fields local until submit. @param {object} props */
function StrategyMenu({ui, slot}) {
  const [pending, setPending] = useState(null);
  const selected = ui.draft.strategies?.[slot.interface_id] ?? slot.default_strategy_id;
  const fields = strategyFields(ui.draft, slot, pending);
  /** Send a complete revision after native input validation. @param {Event} event */
  function confirm(event) {
    event.preventDefault();
    const values = Object.fromEntries(fields.map(field => [field.name, event.currentTarget.elements.namedItem(field.name).valueAsNumber]));
    ui.commit(withStrategy(ui.draft, slot, pending, values));
  }
  return <>
    {slot.strategies.map(option => <Button variant="ghost" size="sm" type="button" className="mp-option" key={option.id}
      data-strategy-id={option.id} aria-pressed={(pending || selected) === option.id}
      onClick={() => {
        if (strategyFields(ui.draft, slot, option.id).length) setPending(option.id);
        else {
          if (selected !== option.id) ui.onChangeStrategy(slot.interface_id, option.id);
          ui.close();
        }
      }}>
      <span>{display(option.title)}{option.description && <small>{display(option.description)}</small>}</span>
      {(pending || selected) === option.id && <Check size={15}/>}
    </Button>)}
    {pending && <form onSubmit={confirm}>
      {fields.map(field => <Quantity key={field.name} field={field}/>)}
      <footer><Button variant="outline" size="sm" type="button" onClick={ui.close}>取消</Button><Button variant="default" size="sm" type="submit">确认切换</Button></footer>
    </form>}
  </>;
}

const BRANCH_FIELDS = {
  "custom.heat_source": [["cockpit_w", "驾驶舱功率", "W"], ["cabin_w", "客舱功率", "W"], ["cold_factor", "冷天系数", ""]],
  "custom.scale_factor": [["factor", "裕度系数", ""], ["offset_w", "固定偏移", "W"]],
  "transform.heat_scale": [["factor", "热流倍率", ""]],
  "transform.temperature_bias": [["offset_k", "温度偏置", "K", -150, 150]],
};

/** Identify a collector edge, distinguishing split sources and repeated transforms. @param {object} edge @param {Map} nodes */
function edgeLabel(edge, nodes) {
  const {id, port} = endpoint(edge.from);
  const suffix = {solar_heat: "太阳辐射", cockpit_w: "驾驶舱", cabin_w: "客舱"}[port];
  return display([branchTitle(nodes.get(id)), suffix].filter(Boolean).join(" "));
}

/** Offer legal inserts only, with explicit consumer selection for scales and typed plugin bindings. @param {object} props */
function BranchMenu({ui}) {
  const options = useMemo(() => branchOptions(ui.draft, ui.catalog), [ui.draft, ui.catalog]);
  const [choice, setChoice] = useState(null);
  const [edgeId, setEdgeId] = useState(null);
  const [ports, setPorts] = useState({});
  if (!choice) return options.map(option => {
    const Icon = ICONS[option.type] ?? Plug;
    const hint = option.reason || (option.plugin && !option.intent.to ? "独立输出，不计入总热平衡" : "");
    return <Button variant="ghost" size="sm" type="button" className="mp-option" key={option.type + (option.scope ?? "")}
      data-add-type={option.type} data-scope={option.scope} disabled={!!option.reason} onClick={() => setChoice(option)}>
      <Icon size={17}/><span>{display(option.label)}{hint && <small>{display(hint)}</small>}</span>
    </Button>;
  });
  const {type, spec, inputs, edges} = choice;
  const fields = BRANCH_FIELDS[type] ?? [];
  /** Add the entire connected branch as one history entry. @param {Event} event */
  function submit(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const config = Object.fromEntries(fields.map(([key]) => [key, form.elements.namedItem(key).valueAsNumber]));
    if (form.elements.namedItem("label")) config.label = form.elements.namedItem("label").value.trim();
    const bindings = Object.fromEntries((inputs ?? []).map(({input,sources}) => [input.name, ports[input.name] ?? sources[0]?.from]));
    const {next, id} = insertBranch(ui.draft, choice, {config, bindings, edgeId: edgeId ?? edges?.[0]?.id});
    ui.commit(next);
    if (type === "custom.formula") ui.onOpenInspector(id);
  }
  return <form onSubmit={submit}>
    <strong>{display(choice.label)}</strong>
    {!choice.plugin && <label className="mp-field">名称<Input size="sm" name="label" required pattern=".*\S.*" maxLength={128}
      defaultValue={display(choice.scope ? choice.label : spec.default_config?.label || choice.label)}/></label>}
    {edges && <div className="mp-field">热流支路
      <BranchSelect aria-label="热流支路" value={edgeId ?? edges[0]?.id} onChange={setEdgeId}
        options={edges.map((edge,i) => [edge.id, (i+1)+". "+edgeLabel(edge,ui.nodes)])}/>
    </div>}
    {inputs?.map(({input, sources}) => <div className="mp-field" key={input.name}>{display(input.name)}
      <BranchSelect aria-label={display(input.name)} value={ports[input.name] ?? sources[0]?.from}
        options={sources.map(source => [source.from,display(source.label)])}
        onChange={value => setPorts(old => ({...old,[input.name]:value}))}/>
    </div>)}
    {fields.map(([name, label, unit, min, max]) => <Quantity key={name}
      field={{name, label, unit, min, max, initial: spec.default_config?.[name]}}/>)}
    {type === "custom.formula" && <small>添加后在详情中编辑公式与分舱设置。</small>}
    <footer><Button variant="outline" size="sm" type="button" onClick={() => { setChoice(null); setEdgeId(null); setPorts({}); }}>返回</Button><Button variant="default" size="sm" type="submit">确认添加</Button></footer>
  </form>;
}

/** Toggle the actual instance, preserving every configuration and wiring field. @param {object} props */
function EnableSwitch({node, ui, label}) {
  const enabled = node.enabled !== false;
  return <label className="mp-switch" data-checked={enabled} aria-disabled={ui.busy || undefined}>
    <Switch size="sm" disabled={ui.busy} checked={enabled} data-toggle-node={node.id} aria-label={label}
      onCheckedChange={checked => ui.commit({...ui.draft,
        nodes: ui.draft.nodes.map(n => n.id === node.id ? {...n, enabled: checked} : n)})}/>
    <span>{node.type === "loads.equipment" ? "设备" : ""}{enabled ? "开启" : "关闭"}</span>
  </label>;
}

/** Display the main physical readout separately from intermediate formula outputs. @param {object} props */
function Readout({module, ui}) {
  const {current, stale} = ui;
  const values = ui.contributions[module.id];
  if (stale) return <span className="mp-wait">待重算</span>;
  if (!current) return <span className="mp-wait">待计算</span>;
  if (module.id === "mod_boundary") return <div className="mp-summary">
    <strong>{display(current.label)}</strong>
    <span>环境 <b>{formatValue(current.ambient_c, 1)} °C</b></span>
    <span>蒙皮 <b>{formatValue(current.t_skin_c, 1)} °C</b></span>
    <span>舱内 <b>{formatValue(current.t_cabin_c, 1)} °C</b></span>
  </div>;
  if (module.id === "mod_geometry") return <div className="mp-summary">
    {module.steps.filter(s => ["geometry.layout", "surface.inventory", "surface.net_area"].includes(s.type)).map(step =>
      <span key={step.type}>{{"geometry.layout": "总长", "surface.inventory": "蒙皮", "surface.net_area": "净面积"}[step.type]}
        <b>{stepValue(step, ui)}</b></span>)}
  </div>;
  if (module.id === "mod_balance") return <div className="mp-summary mp-total">
    <strong>{watts(values.total_w)}</strong>
    <span>驾驶舱 <b>{watts(values.cockpit_w)}</b></span>
    <span>客舱 <b>{watts(values.cabin_w)}</b></span>
    <span>UA <b>{values.ua_total_w_k == null ? "—" : formatValue(values.ua_total_w_k, 2) + " W/K"}</b></span>
  </div>;
  if ("factor" in values) return <b>× {formatValue(values.factor, 4)}</b>;
  if ("offset_k" in values) return <b>{values.offset_k > 0 ? "+" : ""}{formatValue(values.offset_k, 3)} K</b>;
  return <b className="mp-power" data-cold={values.total_w < 0}>{watts(values.total_w)}</b>;
}

/**
 * Anchor the zone breakdown to the same button for keyboard and pointer users.
 * @param {{module: object, ui: object, label: string}} props
 * @returns {React.JSX.Element}
 */
function ReadingButton({module, ui, label}) {
  const {id, nodeId, dynamic} = module;
  const node = ui.nodes.get(nodeId);
  const values = ui.contributions[id];
  const sources = ui.current?.sankey?.sources;
  const missing = !ui.stale && dynamic && sources && !sources.some(row => (row.node_id ?? row.id) === nodeId)
    && values?.total_w !== undefined;
  const trigger = <Button variant="ghost" size="sm" type="button" className="mp-reading" aria-label={"选择" + label} data-module-select={id}
    disabled={!node} onClick={() => ui.onSelectModule(id, nodeId)}>
    {missing ? <span>{node?.enabled === false ? "已停用" : "未计入总热平衡"}</span> : <Readout module={module} ui={ui}/>}
  </Button>;
  if (missing || ui.stale || !ui.current || id === "mod_balance" || !Number.isFinite(values?.total_w)) return trigger;
  return <HoverCard.Root openDelay={140} closeDelay={120}>
    <HoverCard.Trigger asChild>{trigger}</HoverCard.Trigger>
    <HoverCard.Portal>
      <HoverCard.Content data-slot="hover-card-content" className="mp-zones" sideOffset={10} collisionPadding={12}>
        <span>驾驶舱 {watts(values.cockpit_w)}</span><span>客舱 {watts(values.cabin_w)}</span>
      </HoverCard.Content>
    </HoverCard.Portal>
  </HoverCard.Root>;
}

/** Render one physical module or extension, keeping selection and disclosure in the workbench. @param {object} props */
function ModuleCard({module, ui}) {
  const {id, nodeId, dynamic, steps} = module;
  const node = ui.nodes.get(nodeId);
  const Icon = ICONS[id] ?? ICONS[node?.type] ?? Plug;
  const expanded = ui.expandedModules;
  const open = expanded instanceof Set ? expanded.has(id) : Array.isArray(expanded) ? expanded.includes(id) : !!expanded?.[id];
  const selected = module.nodeIds.includes(ui.selectedNodeId);
  const title = display(module.title) || "扩展分支";
  const slots = strategySlotsForModule(module, ui.draft, ui.catalog);
  const device = id === "mod_internal" && ui.nodes.get(steps.find(s => s.type === "loads.equipment")?.nodeId);
  const hover = {source: "module", moduleId: id, nodeId, label: title,
    parts: [...new Set(steps.filter(s => s.available).flatMap(s => s.parts))]};
  /** Refuse lossy graph edits without changing history. */
  function remove() {
    let next;
    try {
      next = removeSteps(ui.draft, [nodeId], ui.catalog);
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      ui.report(error.message);
      return;
    }
    ui.commit(next);
    ui.onHover(null);
  }
  return <article className="mp-card" aria-label={title} data-module-id={id} data-selected={selected}
    data-dynamic={!!dynamic} data-disabled={dynamic && node.enabled === false}
    onMouseEnter={() => ui.onHover(hover)} onMouseLeave={() => ui.onHover(null)}
    onClick={event => {
      if (node && event.currentTarget.contains(event.target) && !event.target.closest("button, .mp-switch")) ui.onSelectModule(id, nodeId);
    }}>
    <header>
      <Button variant="ghost" size="sm" type="button" className="mp-title" aria-label={title + "详情"} disabled={!node}
        onClick={() => ui.onOpenInspector(nodeId)}>
        <Icon size={19} aria-hidden="true" data-module-icon={id}/><span>{title}</span>
      </Button>
      <Button variant="ghost" size="icon-xs" type="button" className="mp-icon" data-module-inspect={id} disabled={!node}
        aria-label={"编辑" + title} onClick={() => ui.onOpenInspector(nodeId)}><Settings size={14}/></Button>
      <Button variant="ghost" size="icon-xs" type="button" className="mp-icon mp-expand" data-module-expand={id}
        aria-expanded={open} aria-label={(open ? "收起" : "展开") + title} onClick={() => ui.onToggleExpand(id)}>
        <ChevronDown size={16}/>
      </Button>
    </header>
    <div className="mp-body">
      <ReadingButton module={module} ui={ui} label={title}/>
      {(slots.length > 0 || device || dynamic) && <div className="mp-tools">
        {slots.map(slot => {
          const key = slot.interface_id;
          const active = ui.draft.strategies?.[key] ?? slot.default_strategy_id;
          const label = display(SHORT_LABELS[active] ?? slotLabel(slot, ui.draft.strategies));
          return <PipelineMenu key={key} slot={slot} ui={ui}>
            <Button variant="outline" size="xs" type="button" className="mp-chip" data-strategy-slot={key}
              aria-label={display(slot.label) + " " + label} disabled={ui.busy || !slot.strategies.length}>
              <span>{label}</span><ChevronDown size={11}/>
            </Button>
          </PipelineMenu>;
        })}
        {device && <EnableSwitch ui={ui} node={device} label="电子设备"/>}
        {dynamic && <>
          <EnableSwitch ui={ui} node={node} label={title}/>
          <Button variant="ghost" size="icon-xs" type="button" className="mp-icon mp-remove" aria-label={"删除" + title}
            data-remove-node={nodeId} disabled={ui.busy} onClick={remove}><Trash2 size={15}/></Button>
        </>}
      </div>}
    </div>
    {open && <div className="mp-steps">
      {steps.map(step => <Button variant="ghost" size="sm" type="button" className="mp-step-btn" key={step.type + "/" + step.port}
        data-step-node={step.nodeId} data-port={step.port} disabled={!step.available}
        aria-pressed={step.available && step.nodeId === ui.selectedNodeId && (!step.port || step.port === ui.selectedPort)}
        onMouseEnter={() => step.available && ui.onHover({source: "step", nodeId: step.nodeId, port: step.port, label: display(step.title)})}
        onMouseLeave={() => ui.onHover(hover)}
        onClick={() => ui.onSelectStep(step.nodeId, step.port)}>
        <span>{display(step.title)}</span><b>{stepValue(step, ui)}</b>
      </Button>)}
    </div>}
  </article>;
}

/** Orthogonal half-gap rails follow each row's actual height, including expanded substeps. @param {object} props */
function Rails({first, last}) {
  return <>{["left", "right"].map(side => <svg aria-hidden="true" key={side} className={"mp-rail mp-" + side}>
    {!first && <line x1="50%" x2="50%" y1="0" y2="50%"/>}
    {!last && <line x1="50%" x2="50%" y1="50%" y2="100%"/>}
    <line x1={side === "left" ? "50%" : 0} y1="50%" x2={side === "left" ? "100%" : "50%"} y2="50%"/>
    {side === "left" && <svg x="100%" y="50%" overflow="visible"><path d="M-5 -4 L-1 0 L-5 4"/></svg>}
  </svg>)}</>;
}

/** Present the projected stages and their parallel branch instances. @param {object} props */
export function ModularPipeline({
  draft, catalog, current, traces, selectedNodeId, selectedPort, expandedModules, onToggleExpand,
  stale, busy, onSelectModule, onSelectStep, onOpenInspector, onCommit, onChangeStrategy, onHover, onRecalculate,
}) {
  const [menu, setMenu] = useState(null);
  const [error, report] = useState("");
  const stages = useMemo(() => projectModules(draft, catalog), [draft, catalog]);
  const nodes = useMemo(() => new Map(draft.nodes.map(n => [n.id, n])), [draft]);
  const contributions = useMemo(() => moduleContributions(current, draft), [current, draft]);
  /** Discard pending options along with the menu's unsubmitted form. */
  const close = () => setMenu(null);
  const ui = {draft, catalog, current, traces, nodes, contributions, selectedNodeId, selectedPort, expandedModules,
    onToggleExpand, stale, busy, onSelectModule, onSelectStep, onOpenInspector, onChangeStrategy, onHover, report, close,
    menuId: !busy && menu && menu.draft === draft ? menu.id : null,
    show: id => setMenu({id, draft}),
    commit: next => { close(); report(""); onCommit(next); }};
  return <section className="modular-pipeline" data-testid="modular-pipeline" aria-label="模块化计算流程">
    <div className="mp-scroll">
      <div className="mp-grid">
        {stages.map(({stage, modules, title}) => <section className="mp-stage" key={stage} data-stage={stage} aria-label={title}>
          <h3><span>0{stage}</span>{stage === 2 && title}</h3>
          <div className="mp-stack">
            {modules.map((module, index) => <div key={module.id} className="mp-row">
              {stage === 2 && <Rails first={!index} last={index === modules.length - 1}/>}
              <ModuleCard module={module} ui={ui}/>
            </div>)}
            {stage !== 2 && <svg className="mp-link" aria-hidden="true">
              <line x1="0" x2="100%" y1="50%" y2="50%"/>
              {stage === 3 && <svg x="100%" y="50%" overflow="visible"><path d="M-5 -4 L-1 0 L-5 4"/></svg>}
            </svg>}
          </div>
          {stage === 2 && <PipelineMenu ui={ui}>
            <Button variant="outline" size="sm" type="button" data-testid="add-custom-branch" className="mp-add" disabled={busy}>
              <Plus size={15}/>添加自定义分支
            </Button>
          </PipelineMenu>}
        </section>)}
      </div>
    </div>
    {error && <div role="alert" className="mp-error">{error}<Button variant="ghost" size="xs" type="button" onClick={() => report("")}>关闭</Button></div>}
    <Button variant="default" type="button" className="mp-run" data-testid="pipeline-recalculate" disabled={busy} onClick={() => onRecalculate()}>
      {busy ? <LoaderCircle size={16}/> : <Play size={15} fill="currentColor"/>}{busy ? "计算中" : "开始计算"}
    </Button>
  </section>;
}
