import React, {createContext, memo, useContext, useEffect, useRef, useState} from "react";
import {
  AlertTriangle, ArrowLeftRight, Box, Calculator, Check, CircleSlash2, Columns3, Copy, Flame, Gauge, GitBranch,
  Layers3, LayoutGrid, PanelTop, Pencil, Percent, Play, Plus, Power, Ruler, Sigma, SlidersHorizontal,
  SquareDashed, Sun, Thermometer, Trash2, Users, Wind, X, Zap,
} from "lucide-react";
import {BaseEdge, EdgeLabelRenderer, Handle, MarkerType, Position, getBezierPath} from "@xyflow/react";
import {CARD_HEIGHT, CARD_WIDTH, category, CUSTOM, DISPLAY_ONLY_TYPES, endpoint, nameOf, slotLabel} from "./graph";
import {BlueprintMini} from "./Blueprint";
import {formatWatts} from "./values";

export const Actions = createContext(null);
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

/** Project strategy slots as real, non-executable relative children. @param {object} draft */
export function projectGraph(draft) {
  const nodes = [];
  const edges = draft.edges.map(edge => {
    const source = endpoint(edge.from);
    const target = endpoint(edge.to);
    return {id: edge.id, type: "metric", source: source.id, target: target.id, sourceHandle: source.port || draft.nodes.find(n => n.id === source.id)?.outputs[0]?.name,
      targetHandle: target.port || draft.nodes.find(n => n.id === target.id)?.inputs[0]?.name, data: edge, markerEnd: {type: MarkerType.ArrowClosed, width: 13, height: 13, color: "#659692"}};
  });
  for (const [index, node] of draft.nodes.entries()) {
    const slots = node.strategy_slots || [];
    nodes.push({id: node.id, type: "workflow", position: node.position, width: CARD_WIDTH, height: CARD_HEIGHT, style: {"--wf-order": index}, data: node});
    slots.forEach((slot, index) => {
      const id = `sub:${node.id}:${slot.interface_id}`;
      const width = CARD_WIDTH / slots.length;
      nodes.push({id, parentId: node.id, position: {x: index * width, y: CARD_HEIGHT + 26}, width, height: 66,
        type: "strategy", draggable: false, selectable: false, connectable: false, deletable: false, focusable: false,
        data: {owner: node.id, slot, label: slotLabel(slot, draft.strategies)}});
      edges.push({id: "edge:" + id, type: "straight", source: node.id, target: id, sourceHandle: "slot-" + slot.interface_id,
        targetHandle: "strategy", selectable: false, focusable: false, deletable: false, className: "wf-subedge"});
    });
  }
  return {nodes, edges};
}

/** Render actual typed registry ports at unique, evenly spaced positions. @param {object} props */
function Ports({ports, output = false}) {
  return ports?.map((port, i) => <Handle key={port.name} id={port.name} type={output ? "source" : "target"}
    position={output ? Position.Right : Position.Left} className={`workflow-handle workflow-handle-${output ? "output" : "input"}`}
    title={`${port.name} / ${port.semantic_type} / ${port.unit}`}
    style={{top: `${(i + 1) * 100 / (ports.length + 1)}%`}}/>);
}

/** Render an editable calculation card and its floating action strip. @param {object} props */
const StepCard = memo(function StepCard({data: node, selected}) {
  const ui = useContext(Actions);
  const overlay = ui.current?.graph_overlay?.nodes?.[node.id];
  const off = node.enabled === false;
  const disabled = off || (!ui.stale && ["disabled", "skipped"].includes(overlay?.status));
  const core = ui.core.has(node.id);
  const issue = ui.issues[node.id];
  const tasks = [["edit", Pencil, "编辑配置"]];
  if (!DISPLAY_ONLY_TYPES.has(node.type)) tasks.push(["toggle", off ? Play : Power, off ? "启用" : "停用"]);
  tasks.push(["copy", Copy, node.singleton ? "单例节点不可复制" : "复制节点"], ["delete", Trash2, core ? "预设节点不可删除" : "删除节点"]);
  const title = nameOf(node);
  const caption = node.type === "environment.skin_solar" ? "蒙皮温度与辐照" : title;
  const value = overlay?.badge_value || overlay?.hover_card?.value_text;
  const heatW = ui.stale || disabled ? null : overlay?.heat_w ?? ui.heatByNode.get(node.id)
    ?? (node.type === "loads.total_balance" ? ui.current?.total_w : null);
  const subtitle = category(node) === CUSTOM ? node.type.split(".").at(-1) : category(node);
  const status = issue || (disabled ? (off ? "已停用" : "分支已跳过") : ui.stale ? "待重算" : overlay?.subtitle || "待运行");
  return <div data-node-id={node.id} data-node-title={title} data-node-type={node.type}
    aria-invalid={!!issue} className={`workflow-node ${issue ? "is-error" : ""} ${disabled ? "workflow-node-disabled" : ""} ${selected ? "workflow-node-selected" : ""}`}
    aria-label={`节点 ${title}`} onDoubleClick={() => ui.open(node.id)}>
    <div role="toolbar" className="wf-node-tools nodrag nopan" aria-label="节点操作" onDoubleClick={event => event.stopPropagation()}>
      {tasks.map(([action, Icon, label]) => <button key={action} type="button" data-node-action={action} title={label}
        aria-label={label} disabled={action === "delete" && core || action === "copy" && node.singleton || ui.locked && action !== "edit"}
        onClick={event => { event.stopPropagation(); ui.act(action, node); }}><Icon size={17}/></button>)}
    </div>
    <Ports ports={node.inputs}/><BlueprintMini node={node} heatW={heatW}/>
    <div className="wf-node-text"><b title={title}>{caption}</b><small>{issue ? "配置有误" : disabled || ui.stale ? status : value || subtitle}</small></div>
    <span className="wf-node-status" data-state={issue ? "error" : disabled ? "off" : ui.stale ? "stale" : overlay?.status} title={status}>
      {issue ? <AlertTriangle size={15} strokeWidth={2.5}/> : disabled ? <CircleSlash2 size={16}/> : !ui.stale && overlay?.status === "passed" ? <Check size={14} strokeWidth={3}/> : <span/>}
    </span>
    <Ports ports={node.outputs} output/>
    {node.strategy_slots?.map((slot, i, slots) => <Handle key={slot.interface_id} id={"slot-" + slot.interface_id}
      type="source" position={Position.Bottom} isConnectable={false} className="workflow-handle-slot"
      style={{left: `${100 * (i + .5) / slots.length}%`}}/>)}
  </div>;
});

/** Open the owning node at the exact projected slot. @param {object} props */
const StrategyCard = memo(function StrategyCard({data}) {
  const ui = useContext(Actions);
  const Icon = {"solar.effective_area": Sun, "solar.transmittance": Layers3, "gap.transfer": Wind,
    "insulation.effective": Layers3, "skin.boundary": Thermometer, "ua.definition": Gauge}[data.slot.interface_id] || ArrowLeftRight;
  return <button type="button" className="wf-strategy nodrag nopan" data-subnode-slot={data.slot.interface_id}
    data-parent-id={data.owner} title={data.slot.label + " / " + data.label}
    onClick={event => { event.stopPropagation(); ui.open(data.owner, data.slot.interface_id); }}>
    <Handle type="target" position={Position.Top} id="strategy" isConnectable={false}/>
    <span><Icon size={19}/></span><b>{data.label}</b>
  </button>;
});

/** Bridge the SVG hit area and its HTML action capsule with a short leave delay. @param {object} props */
const MetricEdge = memo(function MetricEdge(props) {
  const ui = useContext(Actions);
  const {id, selected, markerEnd, data} = props;
  const [path, x, y] = getBezierPath(props);
  const [hover, setHover] = useState(false);
  const timer = useRef();
  useEffect(() => () => clearTimeout(timer.current), []);
  const listeners = {
    onMouseEnter() { clearTimeout(timer.current); setHover(true); },
    onMouseLeave() { timer.current = setTimeout(() => setHover(false), 155); },
  };
  const overlay = ui.current?.graph_overlay?.edges?.[id];
  const source = endpoint(data.from);
  const branch = {glazing_heat: "透明面导热", solar_heat: "太阳辐射", cockpit_w: "驾驶舱", cabin_w: "客舱",
    cabin_temperature: "舱温", ambient_temperature: "环境温度", skin_temperature: "蒙皮温度"}[source.port];
  const label = overlay?.label || data.label || (overlay?.heat_w != null && formatWatts(overlay.heat_w));
  return <><g {...listeners}><BaseEdge id={id} path={path} markerEnd={markerEnd} interactionWidth={28}
    className={`wf-link ${hover || selected ? "hot" : ""} ${overlay?.skipped || overlay?.active === false ? "skipped" : ""}`}/></g>
    <EdgeLabelRenderer>
      {label && !ui.stale && (hover || selected) && <span className="wf-edge-label" data-edge-from={data.from}
        style={{transform: `translate(-50%, -50%) translate(${x}px, ${y - 32 * ui.scale}px) scale(var(--wf-tool-scale))`}}><b>{branch || source.port}</b>{branch && <span>{source.port}</span>}{label}</span>}
      {!ui.locked && (hover || selected) && <div className="wf-edge-tools nodrag nopan" data-edge-tools={id} {...listeners}
        style={{transform: `translate(-50%, -50%) translate(${x}px, ${y}px) scale(var(--wf-tool-scale))`}}>
        <button type="button" aria-label="在线上插入节点" title="在线上插入节点" onClick={() => {
          setHover(false); ui.create({edgeId: id, from: data.from, to: data.to, position: {x, y}});
        }}><Plus size={16}/></button>
        <button type="button" aria-label="断开连线" title="断开连线" onClick={() => ui.remove([], [id])}><X size={15}/></button>
      </div>}
    </EdgeLabelRenderer></>;
});

export const nodeTypes = {workflow: StepCard, strategy: StrategyCard};
export const edgeTypes = {metric: MetricEdge};
