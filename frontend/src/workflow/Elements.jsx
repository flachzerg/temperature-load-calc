import {AppTooltip} from "../workbench/ui/AppTooltip";
import {Button} from "@/components/ui/button";
import React, {createContext, memo, useContext, useEffect, useMemo, useRef, useState} from "react";
import {
  AlertTriangle, ArrowLeftRight, Box, Calculator, Check, CircleSlash2, Columns3, Copy, Flame, Gauge, GitBranch,
  Layers3, LayoutGrid, PanelTop, Pencil, Percent, Play, Plus, Power, Ruler, Sigma, SlidersHorizontal,
  SquareDashed, Sun, Thermometer, Trash2, Users, Wind, X, Zap,
} from "lucide-react";
import {BaseEdge, EdgeLabelRenderer, getBezierPath, Handle, MarkerType, Position} from "@xyflow/react";
import {CARD_HEIGHT, CARD_WIDTH, category, CUSTOM, DISPLAY_ONLY_TYPES, endpoint, nameOf, slotLabel} from "./graph";
import {projectModules} from "./pipelineModel";
import {projectGraph as projectManifest, metricForModule} from "../workbench/graph/projection";

import {formatValue, formatWatts} from "./values";
import {formatStripStrategyValue, isNonDefaultStrategy, shortStrategyTitle} from "./strategy/strategyModel";
import {StrategyStrip} from "./strategy/StrategyStrip";

export const Actions = createContext(null);
const PORT_LABELS = {
  ambient_temperature: "环境温度", skin_temperature: "蒙皮温度", cabin_temperature: "舱内温度",
  glazing_heat: "透明面导热", solar_heat: "太阳辐射", band_heat: "净蒙皮传热", frame_heat: "框桁传热",
  floor_heat: "地板传热", endwall_heat: "端隔板传热", structural_heat: "结构传热", personnel_heat: "人员显热",
  equipment_heat: "设备散热", heat_terms: "热流分项", opaque_skin_area: "不透明外壁面积", total_w: "总热载荷",
  wall_w: "壁面换热", equipment_w: "设备散热",
};

/** Convert a technical port name into a safe Chinese presentation label. @param {unknown} value @returns {string} */
function portLabel(value) {
  const text = String(value ?? "");
  return PORT_LABELS[text] || text.replace(/_/g, " ").replace(/\btemperature\b/gi, "温度").trim() || "端口";
}
const icons = {layout: LayoutGrid, surface: Box, frame: Columns3, area: Ruler, band: Layers3, fin: Columns3,
  skin: Layers3, material: Thermometer, branch: GitBranch, floor: PanelTop, beam: Columns3, sum: Sigma,
  window: SquareDashed, sun: Sun, scenario: SlidersHorizontal, partition: PanelTop, person: Users, equipment: Zap,
  total: Sigma, ua: Gauge, formula: Calculator, heat_source: Flame, scale_factor: Percent,
  thermometer: Thermometer, scale: Percent};

/** Use a single catalog icon vocabulary in cards, dialogs and the creator. @param {object} props */
export function StepIcon({node, size = 22}) {
  const Icon = icons[node.icon] || icons[node.type.split(".").at(-1)] || Box;
  return <span className="wf-icon" data-kind={category(node)}><Icon size={size} strokeWidth={1.8}/></span>;
}

/** Project presentation-only dependencies without changing any executable ports.
 * @param {object} draft @param {object[]} [dependencies] @returns {object} */
export function projectGraph(draft, dependencies = []) {
  const nodes = [];
  const edges = draft.edges.map(edge => {
    const source = endpoint(edge.from);
    const target = endpoint(edge.to);
    return {id: edge.id, type: "metric", source: source.id, target: target.id, sourceHandle: source.port || draft.nodes.find(n => n.id === source.id)?.outputs[0]?.name,
      targetHandle: target.port || draft.nodes.find(n => n.id === target.id)?.inputs[0]?.name, data: edge, markerEnd: {type: MarkerType.ArrowClosed, width: 13, height: 13, color: "#659692"}};
  });
  const ids = new Set(draft.nodes.map(node => node.id));
  const modelLinks = [];
  for (const dependency of dependencies ?? []) {
    const source = dependency.from ?? dependency.source, target = dependency.to ?? dependency.target;
    if (!ids.has(source) || !ids.has(target) || source === target) continue;
    const id = dependency.id ?? `dep:${source}->${target}`;
    modelLinks.push({id, from: source + ".model-out", to: target + ".model-in"});
    edges.push({id, type: "modelDep", source, target, sourceHandle: "model-out", targetHandle: "model-in",
      className: "wf-link wf-model-dep", selectable: false, focusable: false, deletable: false, reconnectable: false,
      markerEnd: {type: MarkerType.ArrowClosed, width: 13, height: 13, color: "#6b8e9e"},
      ariaLabel: dependency.label || "模型输入依赖", data: dependency});
  }
  for (const [index, node] of draft.nodes.entries()) {
    const slots = node.strategy_slots || [];
    nodes.push({id: node.id, type: "workflow", position: node.position, width: CARD_WIDTH, height: CARD_HEIGHT, style: {"--wf-order": index}, data: node});
    const cols = slots.length > 2 ? 2 : Math.max(1, slots.length);
    const colWidth = CARD_WIDTH / cols;
    slots.forEach((slot, slotIdx) => {
      const id = `sub:${node.id}:${slot.interface_id}`;
      const col = slotIdx % cols;
      const row = Math.floor(slotIdx / cols);
      nodes.push({id, parentId: node.id, position: {x: col * colWidth, y: CARD_HEIGHT + 26 + row * 74}, width: colWidth, height: 66,
        type: "strategy", draggable: false, selectable: false, connectable: false, deletable: false, focusable: false,
        data: {owner: node.id, ownerTitle: nameOf(node), slot, label: shortStrategyTitle(draft.strategies?.[slot.interface_id] || slot.default_strategy_id, slot)}});
      edges.push({id: "edge:" + id, type: "straight", source: node.id, target: id, sourceHandle: "slot-" + slot.interface_id,
        targetHandle: "strategy", selectable: false, focusable: false, deletable: false, className: "wf-subedge"});
    });
  }
  return {nodes, edges, modelLinks};
}

/** Only the standard equipment instance is switchable in engineering mode. @param {object} node @param {boolean} canEditTopology */
export function canToggleNode(node, canEditTopology) {
  return canEditTopology ? !DISPLAY_ONLY_TYPES.has(node.type) : node.type === "loads.equipment" && node.id === "n22";
}

/** Render actual typed registry ports at unique, evenly spaced positions. @param {object} props */
function Ports({ports, output = false}) {
  const ui = useContext(Actions);
  return ports?.map((port, i) => <AppTooltip key={port.name} label={[portLabel(port.name), port.unit].filter(Boolean).join(" ")}>
    <Handle id={port.name} type={output ? "source" : "target"}
    isConnectable={ui.canEditTopology && !ui.locked} position={output ? Position.Right : Position.Left} className={`workflow-handle workflow-handle-${output ? "output" : "input"}`}
    aria-label={portLabel(port.name)} onPointerEnter={ui.resetHover}
    style={{top: `${(i + 1) * 100 / (ports.length + 1)}%`}}/></AppTooltip>);
}

/** Render an editable calculation card and its floating action strip. @param {object} props */
const StepCard = memo(function StepCard({data: node, selected}) {
  const ui = useContext(Actions);
  const ModuleIcon = ui.moduleIcon || StepIcon;
  const overlay = ui.current?.graph_overlay?.nodes?.[node.id];
  const off = node.enabled === false;
  const switchOff = ui.isBranchOff?.(node.type, ui.draft);
  const disabled = switchOff || off || (!ui.stale && ["disabled", "skipped"].includes(overlay?.status));
  const core = ui.core.has(node.id);
  const issue = ui.issues[node.id];
  const tasks = [["edit", Pencil, "编辑配置"]];
  if (canToggleNode(node, ui.canEditTopology)) tasks.push(["toggle", off ? Play : Power, off ? "启用" : "停用"]);
  if (ui.canEditTopology) tasks.push(["copy", Copy, node.singleton ? "单例节点不可复制" : "复制节点"], ["delete", Trash2, core ? "预设节点不可删除" : "删除节点"]);
  const highlighted = ui.highlightedNodeIds.has(node.id);
  const modified = ui.modifiedNodeIds.has(node.id);
  const title = nameOf(node);
  const caption = node.type === "environment.skin_solar" ? "蒙皮温度与辐照" : title;
  const value = overlay?.badge_value || overlay?.hover_card?.value_text;
  const heatW = disabled ? null : overlay?.heat_w ?? ui.heatByNode.get(node.id)
    ?? (node.type === "loads.total_balance" ? ui.current?.total_w : null);
  const subtitle = category(node) === CUSTOM ? node.type.split(".").at(-1) : category(node);
  const status = issue || (switchOff ? "已关闭" : disabled ? (off ? "已停用" : "分支已跳过") : ui.stale ? "结果待更新（保留上次计算值）" : overlay?.subtitle || "待运行");
  return <div data-node-id={node.id} data-node-title={title} data-node-type={node.type}
    data-switch-off={switchOff || undefined}
    data-highlighted={highlighted} data-modified={modified}
    aria-invalid={!!issue} className={`workflow-node ${issue ? "is-error" : ""} ${disabled ? "workflow-node-disabled" : ""} ${selected ? "workflow-node-selected" : ""}`}
    aria-label={`节点 ${title}`} onDoubleClick={() => ui.open(node.id)}>
    <div role="toolbar" className="wf-node-tools nodrag nopan" onPointerEnter={ui.resetHover} aria-label="节点操作" onDoubleClick={event => event.stopPropagation()}>
      {tasks.map(([action, Icon, label]) => <AppTooltip key={action} label={label} side="top">
        <Button variant="ghost" size="sm" type="button" data-node-action={action}
        aria-label={label} disabled={action === "delete" && core || action === "copy" && node.singleton || ui.locked && action !== "edit"}
        onClick={event => { event.stopPropagation(); ui.act(action, node); }}><Icon size={17}/></Button></AppTooltip>)}
    </div>
    <Ports ports={node.inputs}/><ModuleIcon node={node} heatW={heatW}/>
    <div className="wf-node-text"><b>{caption}</b><small>{issue ? "配置有误" : disabled ? status : value || subtitle}</small></div>
    {highlighted && <span className="wf-node-link-beacon" data-node-indicator="highlighted" aria-hidden="true"/>}
    <AppTooltip label={issue || (modified && !disabled ? "包含已修改参数" : status)}>
    <span className="wf-node-status" tabIndex={0} onPointerEnter={ui.resetHover} onFocus={ui.resetHover}
      data-state={issue ? "error" : disabled ? "off" : modified ? "modified" : overlay?.status === "passed" ? "passed" : "idle"}
      data-node-indicator={modified && !issue && !disabled ? "modified" : undefined}>
      {issue ? <AlertTriangle size={12} strokeWidth={2.5}/>
        : disabled ? <CircleSlash2 size={13}/>
        : modified ? <Pencil size={11} strokeWidth={2.5}/>
        : overlay?.status === "passed" ? <Check size={12} strokeWidth={3}/>
        : <span/>}
    </span></AppTooltip>
    <Ports ports={node.outputs} output/>
    <Handle type="target" id="model-in" position={Position.Left} isConnectable={false} className="wf-model-anchor"/>
    <Handle type="source" id="model-out" position={Position.Right} isConnectable={false} className="wf-model-anchor"/>
    {node.strategy_slots?.map((slot, i, slots) => <Handle key={slot.interface_id} id={"slot-" + slot.interface_id}
      type="source" position={Position.Bottom} isConnectable={false} className="workflow-handle-slot"
      style={{left: `${100 * (i % Math.min(slots.length, 2) + .5) / Math.min(slots.length, 2)}%`}}/>)}
  </div>;
});

/** Open the anchored quick strategy editor from an orchestration subnode. @param {object} props */
const StrategyCard = memo(function StrategyCard({data}) {
  const ui = useContext(Actions);
  const Icon = {"solar.effective_area": Sun, "solar.transmittance": Layers3, "gap.transfer": Wind,
    "insulation.effective": Layers3, "skin.boundary": Thermometer, "ua.definition": Gauge}[data.slot.interface_id] || ArrowLeftRight;
  const nonDefault = isNonDefaultStrategy(data.slot, ui.draft?.strategies);
  const isCompared = ui.compare?.interface_id === data.slot.interface_id;
  const isOpen = ui.quickStrategy?.nodeId === data.owner && ui.quickStrategy?.slot?.interface_id === data.slot.interface_id;
  const displayVal = formatStripStrategyValue(data.slot, ui.draft, ui.project);
  return <AppTooltip label={`${data.slot.label} ${displayVal}${nonDefault ? "（已切换策略）" : ""}`}><Button variant="ghost" size="sm" type="button" className={`wf-strategy nodrag nopan nowheel ${nonDefault ? "is-non-default" : ""} ${isOpen ? "is-open" : ""}`}
    data-subnode-slot={data.slot.interface_id}
    data-parent-id={data.owner}
    data-non-default={nonDefault ? "true" : "false"}
    aria-haspopup="dialog"
    aria-expanded={isOpen}
    aria-label={`${data.slot.label} ${displayVal}`}
    onClick={event => {
      event.stopPropagation();
      ui.openQuickStrategy({
        anchor: event.currentTarget,
        slot: {...data.slot, nodeId: data.owner},
        nodeId: data.owner,
        moduleId: data.owner,
        moduleTitle: data.ownerTitle,
      });
    }}>
    <Handle type="target" position={Position.Top} id="strategy" isConnectable={false}/>
    <span>
      <Icon size={18}/>
      {nonDefault && <Pencil size={12} aria-label="已切换策略"/>}
      {isCompared && <em className="wf-strategy-ab">对比</em>}
    </span>
    <b>{displayVal}</b>
  </Button></AppTooltip>;
});

/** Reuse the path across selection, hover and run updates that leave geometry unchanged.
 * @param {object} props @returns {ReturnType<typeof getBezierPath>} */
function useEdgePath({sourceX, sourceY, targetX, targetY}) {
  return useMemo(() => getBezierPath({sourceX, sourceY, sourcePosition: Position.Right,
    targetX, targetY, targetPosition: Position.Left, curvature: 0.25}), [sourceX, sourceY, targetX, targetY]);
}

/** Bridge the SVG hit area and its HTML action capsule with a short leave delay. @param {object} props */
const MetricEdge = memo(function MetricEdge(props) {
  const ui = useContext(Actions);
  const {id, selected, markerEnd, data} = props;
  const [path, x, y] = useEdgePath(props);
  const [hover, setHover] = useState(false);
  const timer = useRef();
  useEffect(() => () => clearTimeout(timer.current), []);
  const listeners = {
    onMouseEnter() { clearTimeout(timer.current); setHover(true); },
    onMouseLeave() { timer.current = setTimeout(() => setHover(false), 155); },
  };
  const overlay = ui.current?.graph_overlay?.edges?.[id];
  const source = endpoint(data.from);
  const branch = {cockpit_w: "驾驶舱", cabin_w: "客舱"}[source.port] || portLabel(source.port);
  const label = overlay?.label || data.label || (overlay?.heat_w != null ? formatWatts(overlay.heat_w) : "");
  return <><g {...listeners}><BaseEdge id={id} path={path} markerEnd={markerEnd} interactionWidth={28}
    className={`wf-link ${hover || selected ? "hot" : ""} ${overlay?.skipped || overlay?.active === false ? "skipped" : ""}`}/></g>
    <EdgeLabelRenderer>
      {(hover || selected) && <span className="wf-edge-label" data-edge-from={data.from}
        style={{transform: `translate(-50%, -50%) translate(${x}px, ${y - 32 * ui.scale}px) scale(var(--wf-tool-scale))`}}><b>{branch}</b>{label !== branch && label}</span>}
      {ui.canEditTopology && !ui.locked && (hover || selected) && <div className="wf-edge-tools nodrag nopan" data-edge-tools={id} {...listeners}
        style={{transform: `translate(-50%, -50%) translate(${x}px, ${y}px) scale(var(--wf-tool-scale))`}}>
        <AppTooltip label="在线上插入节点"><Button variant="ghost" size="sm" type="button" aria-label="在线上插入节点" onClick={() => {
          setHover(false); ui.create({edgeId: id, from: data.from, to: data.to, position: {x, y}});
        }}><Plus size={16}/></Button></AppTooltip>
        <AppTooltip label="断开连线"><Button variant="ghost" size="sm" type="button" aria-label="断开连线" onClick={() => ui.remove([], [id])}><X size={15}/></Button></AppTooltip>
      </div>}
    </EdgeLabelRenderer></>;
});

/** Derive a manifest from the original layout only for servers without projection metadata.
 * @param {object} draft @param {object[]} catalog @returns {object} */
function legacyManifest(draft, catalog) {
  const groups = projectModules(draft, catalog);
  const stages = groups.map(s => ({...s, id: s.stage}));
  const modules = groups.flatMap(s => s.modules.filter(m => !m.dynamic).map(m => ({...m,
    primary: draft.nodes.find(n => n.id === m.nodeId)?.type, node_types: [...new Set(m.steps.map(step => step.type))]})));
  return {stages, modules};
}

/** Supply historical model links only for unversioned manifests with the original seven modules.
 * @param {object} draft @param {object[]} catalog @param {object} positions @param {object} view @returns {object} */
export function projectModularGraph(draft, catalog, positions, view) {
  const manifest = view ?? legacyManifest(draft, catalog);
  if (manifest.module_edges) return projectManifest(draft, manifest, catalog, positions);
  const surfaces = ["mod_wall", "mod_floor_endwall", "mod_glazing_solar"];
  const branches = [...surfaces, "mod_internal"];
  const ids = new Set(manifest.modules.map(mod => mod.id));
  if (!["mod_geometry", "mod_boundary", "mod_balance", ...branches].every(id => ids.has(id))) {
    return projectManifest(draft, manifest, catalog, positions);
  }
  const module_edges = [
    ...surfaces.map(target => ({source: "mod_geometry", target})),
    ...branches.map(target => ({source: "mod_boundary", target})),
    ...branches.map(source => ({source, target: "mod_balance"})),
  ];
  return projectManifest(draft, {...manifest, module_edges}, catalog, positions);
}

/** Use the declared output unit or the server-provided reading. @param {object} data @param {object} current @param {object} contribution */
function moduleMetricText(data, current, contribution) {
  if (!current || current.pending) return "待计算";
  const metric = metricForModule(data, current);
  if (metric.text != null) return String(metric.text).replace(/\u00b7|\s+[|/]\s+/g, " ");
  if (Number.isFinite(metric.value)) return [metric.label, formatValue(metric.value, 2), metric.unit].filter(Boolean).join(" ");
  if (Number.isFinite(contribution?.total_w)) return formatWatts(contribution.total_w);
  return "已就绪";
}

/** Render a manifest module and its registered icon. @param {object} props */
const ModuleCard = memo(function ModuleCard({data, selected}) {
  const ui = useContext(Actions);
  const {module: mod, primary, slots, nodes} = data;
  const ModuleIcon = ui.moduleIcon || StepIcon;
  const contribution = ui.moduleTotals?.[mod.id];
  const switchOff = ui.isBranchOff?.(mod.id, ui.draft);
  const heatW = switchOff ? null : Number.isFinite(contribution?.total_w) ? contribution.total_w
    : metricForModule(data, ui.current).value;
  const issueNode = nodes.find(node => ui.issues[node.id]);
  const issue = issueNode ? ui.issues[issueNode.id] : "";
  const equipNode = mod.id === "mod_internal" ? nodes.find(node => node.type === "loads.equipment" && node.id === "n22") : null;
  const toggleNode = mod.dynamic ? primary : equipNode;
  const toggleLabel = toggleNode && (toggleNode.enabled === false ? "启用" : "停用") + nameOf(toggleNode);
  const off = switchOff || (mod.dynamic && primary.enabled === false);
  const highlighted = nodes.some(node => ui.highlightedNodeIds.has(node.id));
  const modified = nodes.some(node => ui.modifiedNodeIds.has(node.id));
  const isSelected = selected || nodes.some(node => node.id === ui.selected);
  const overlay = ui.current?.graph_overlay?.nodes?.[primary.id];
  const status = overlay?.status ?? ui.current?.node_traces?.[primary.id]?.status ?? ui.current?.status;
  const passed = !issue && !off && !ui.stale && !ui.current?.pending &&
    (status === "passed" || (status == null && Number.isFinite(heatW)));
  const metric = issue ? "配置有误" : switchOff ? "已关闭" : off ? "已停用" : moduleMetricText(data, ui.current, contribution);
  const isBalance = data.last;

  return <div
    data-module-id={mod.id}
    data-switch-off={switchOff || undefined}
    data-node-id={primary.id}
    data-node-title={mod.title}
    data-node-type={primary.type}
    data-stage={mod.stage}
    data-dynamic={mod.dynamic ? "true" : undefined}
    data-highlighted={highlighted}
    data-modified={modified}
    aria-invalid={!!issue}
    aria-label={`模块 ${mod.title}`}
    className={`workflow-node workflow-module-node ${isBalance ? "is-balance" : ""} ${issue ? "is-error" : ""} ${off ? "workflow-node-disabled" : ""} ${isSelected ? "workflow-node-selected" : ""}`}
    onDoubleClick={primary.id ? () => ui.open(primary.id) : undefined}
  >
    {primary.id && <div role="toolbar" className="wf-node-tools nodrag nopan" onPointerEnter={ui.resetHover} aria-label="模块操作" onDoubleClick={event => event.stopPropagation()}>
      <AppTooltip label="编辑配置与策略" side="top"><Button variant="ghost" size="sm" type="button" data-node-action="edit" aria-label="编辑配置与策略"
        onClick={event => { event.stopPropagation(); ui.open(primary.id); }}><Pencil size={15}/></Button></AppTooltip>
      {toggleNode && <AppTooltip label={toggleLabel} side="top"><Button variant="ghost" size="sm" type="button" data-node-action="toggle"
        aria-label={toggleLabel}
        disabled={ui.locked}
        onClick={event => { event.stopPropagation(); ui.act("toggle", toggleNode); }}>
        {toggleNode.enabled === false ? <Play size={15}/> : <Power size={15}/>}
      </Button></AppTooltip>}
      {mod.dynamic && <AppTooltip label="删除自定义分支" side="top"><Button variant="ghost" size="sm" type="button" data-node-action="delete" aria-label="删除自定义分支"
        disabled={ui.locked}
        onClick={event => { event.stopPropagation(); ui.act("delete", primary); }}><Trash2 size={15}/></Button></AppTooltip>}
    </div>}
    {data.incoming && <Handle type="target" position={Position.Left} isConnectable={false} className="workflow-handle workflow-handle-input"/>}
    <div className="wf-mod-body">
      <div className="wf-mod-head">
        <ModuleIcon node={primary} heatW={heatW}/>
        <div className="wf-node-text">
          <div className="wf-mod-title-row">
            <b>{data.ordinal && <span className="wf-module-index">{data.ordinal}</span>}{mod.title}</b>
            {equipNode && <AppTooltip label={equipNode.enabled === false ? "启用电子设备" : "停用电子设备"}><Button variant="ghost" size="sm" type="button" className={`wf-equip-pill nodrag nopan ${equipNode.enabled === false ? "" : "is-on"}`}
              disabled={ui.locked} onPointerEnter={ui.resetHover}
              onClick={event => { event.stopPropagation(); ui.act("toggle", equipNode); }}>
              {equipNode.enabled === false ? "设备关闭" : "设备开启"}
            </Button></AppTooltip>}
          </div>
          <small className={Number.isFinite(heatW) ? (heatW > 0 ? "is-hot" : heatW < 0 ? "is-cold" : "") : ""}>{metric}</small>
        </div>
      </div>
      <StrategyStrip
        project={ui.project} slots={slots}
        draft={ui.draft}
        compare={ui.compare}
        issues={ui.issues}
        activeInterfaceId={ui.quickStrategy?.moduleId === mod.id ? ui.quickStrategy.slot?.interface_id : ""}
        locked={ui.locked}
        onOpenQuick={({anchor, slot, nodeId}) => ui.openQuickStrategy({
          anchor, slot, nodeId, moduleId: mod.id, moduleTitle: mod.title,
        })}
      />
    </div>
    {highlighted && <span className="wf-node-link-beacon" data-node-indicator="highlighted" aria-hidden="true"/>}
    <AppTooltip label={issue || (off ? metric : modified ? "参数已修改" : passed ? "已完成" : ui.stale ? "结果待更新" : "待运行")}>
    <span className="wf-node-status" tabIndex={0} onPointerEnter={ui.resetHover} onFocus={ui.resetHover}
      data-state={issue ? "error" : off ? "off" : modified ? "modified" : passed ? "passed" : "idle"}
      data-node-indicator={modified && !issue && !off ? "modified" : undefined}>
      {issue ? <AlertTriangle size={12} strokeWidth={2.5}/>
        : off ? <CircleSlash2 size={13}/>
        : modified ? <Pencil size={11} strokeWidth={2.5}/>
        : passed ? <Check size={12} strokeWidth={3}/>
        : <span/>}
    </span></AppTooltip>
    {data.outgoing && <Handle type="source" position={Position.Right} isConnectable={false} className="workflow-handle workflow-handle-output"/>}
  </div>;
});

/** Keep model inputs outside all editing and pointer interactions. @param {object} props @returns {React.JSX.Element} */
function ModelDependency(props) {
  return <BaseEdge id={props.id} path={useEdgePath(props)[0]} markerEnd={props.markerEnd} interactionWidth={0}/>;
}

/** Render smooth module-stage edges with signed heat badges on hover/selection. @param {object} props */
const ModuleEdge = memo(function ModuleEdge(props) {
  const ui = useContext(Actions);
  const {id, selected, markerEnd, data} = props;
  const [path, x, y] = useEdgePath(props);
  const [hover, setHover] = useState(false);
  const watts = data?.loadMod ? ui.moduleTotals?.[data.loadMod]?.total_w : null;
  const value = ui.current?.[data.metricKey];
  const label = ui.isBranchOff?.(data.sourceMod, ui.draft) ? "已关闭"
    : Number.isFinite(watts) ? formatWatts(watts)
    : Number.isFinite(value) && data.metricKey?.endsWith("_w") ? formatWatts(value) : data.sourceTitle;
  return <>
    <g onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
      <BaseEdge id={id} path={path} markerEnd={markerEnd} interactionWidth={24}
        className={`wf-link ${hover || selected ? "hot" : ""}`}/>
    </g>
    <EdgeLabelRenderer>
      {label && (hover || selected) && <span className="wf-edge-label"
        style={{transform: `translate(-50%, -50%) translate(${x}px, ${y - 18 * ui.scale}px) scale(var(--wf-tool-scale))`}}>
        <b>{label}</b>
      </span>}
    </EdgeLabelRenderer>
  </>;
});

export const nodeTypes = {workflow: StepCard, strategy: StrategyCard, module: ModuleCard};
export const edgeTypes = {metric: MetricEdge, moduleEdge: ModuleEdge, modelDep: ModelDependency};
