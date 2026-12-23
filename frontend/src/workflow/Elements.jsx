import React, {createContext, memo, useContext, useEffect, useRef, useState} from "react";
import {
  AlertTriangle, ArrowLeftRight, Box, Calculator, Check, CircleSlash2, Columns3, Copy, Flame, Gauge, GitBranch,
  Layers3, LayoutGrid, PanelTop, Pencil, Percent, Play, Plus, Power, Ruler, Sigma, SlidersHorizontal,
  SquareDashed, Sun, Thermometer, Trash2, Users, Wind, X, Zap,
} from "lucide-react";
import {BaseEdge, EdgeLabelRenderer, Handle, MarkerType, Position, getBezierPath} from "@xyflow/react";
import {CARD_HEIGHT, CARD_WIDTH, category, CUSTOM, DISPLAY_ONLY_TYPES, endpoint, nameOf, slotLabel} from "./graph";
import {moduleContributions, projectModules, strategySlotsForModule} from "./pipelineModel";
import {BlueprintMini} from "./Blueprint";
import {formatValue, formatWatts} from "./values";
import {formatStripStrategyValue, isNonDefaultStrategy, shortStrategyTitle} from "./strategy/strategyModel";
import {StrategyStrip} from "./strategy/StrategyStrip";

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
  return {nodes, edges};
}

/** Only the standard equipment instance is switchable in engineering mode. @param {object} node @param {boolean} canEditTopology */
export function canToggleNode(node, canEditTopology) {
  return canEditTopology ? !DISPLAY_ONLY_TYPES.has(node.type) : node.type === "loads.equipment" && node.id === "n22";
}

/** Render actual typed registry ports at unique, evenly spaced positions. @param {object} props */
function Ports({ports, output = false}) {
  const ui = useContext(Actions);
  return ports?.map((port, i) => <Handle key={port.name} id={port.name} type={output ? "source" : "target"}
    isConnectable={ui.canEditTopology && !ui.locked} position={output ? Position.Right : Position.Left} className={`workflow-handle workflow-handle-${output ? "output" : "input"}`}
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
  const status = issue || (disabled ? (off ? "已停用" : "分支已跳过") : ui.stale ? "结果待更新（保留上次计算值）" : overlay?.subtitle || "待运行");
  return <div data-node-id={node.id} data-node-title={title} data-node-type={node.type}
    data-highlighted={highlighted} data-modified={modified}
    aria-invalid={!!issue} className={`workflow-node ${issue ? "is-error" : ""} ${disabled ? "workflow-node-disabled" : ""} ${selected ? "workflow-node-selected" : ""}`}
    aria-label={`节点 ${title}`} onDoubleClick={() => ui.open(node.id)}>
    <div role="toolbar" className="wf-node-tools nodrag nopan" aria-label="节点操作" onDoubleClick={event => event.stopPropagation()}>
      {tasks.map(([action, Icon, label]) => <button key={action} type="button" data-node-action={action} title={label}
        aria-label={label} disabled={action === "delete" && core || action === "copy" && node.singleton || ui.locked && action !== "edit"}
        onClick={event => { event.stopPropagation(); ui.act(action, node); }}><Icon size={17}/></button>)}
    </div>
    <Ports ports={node.inputs}/><BlueprintMini node={node} heatW={heatW}/>
    <div className="wf-node-text"><b title={title}>{caption}</b><small>{issue ? "配置有误" : disabled ? status : value || subtitle}</small></div>
    {highlighted && <span className="wf-node-link-beacon" data-node-indicator="highlighted" aria-hidden="true"/>}
    <span className="wf-node-status"
      data-state={issue ? "error" : disabled ? "off" : modified ? "modified" : overlay?.status === "passed" ? "passed" : "idle"}
      data-node-indicator={modified && !issue && !disabled ? "modified" : undefined}
      title={issue || (disabled ? status : modified ? "包含已修改参数" : overlay?.status === "passed" ? "已收敛" : "待运行")}>
      {issue ? <AlertTriangle size={12} strokeWidth={2.5}/>
        : disabled ? <CircleSlash2 size={13}/>
        : modified ? <Pencil size={11} strokeWidth={2.5}/>
        : overlay?.status === "passed" ? <Check size={12} strokeWidth={3}/>
        : <span/>}
    </span>
    <Ports ports={node.outputs} output/>
    {node.strategy_slots?.map((slot, i, slots) => <Handle key={slot.interface_id} id={"slot-" + slot.interface_id}
      type="source" position={Position.Bottom} isConnectable={false} className="workflow-handle-slot"
      style={{left: `${100 * (i + .5) / slots.length}%`}}/>)}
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
  const displayVal = formatStripStrategyValue(data.slot, ui.draft);
  return <button type="button" className={`wf-strategy nodrag nopan nowheel ${nonDefault ? "is-non-default" : ""} ${isOpen ? "is-open" : ""}`}
    data-subnode-slot={data.slot.interface_id}
    data-parent-id={data.owner}
    data-non-default={nonDefault ? "true" : "false"}
    aria-haspopup="dialog"
    aria-expanded={isOpen}
    title={`${data.slot.label} / ${displayVal}`}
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
      {nonDefault && <i className="wf-strategy-dot" aria-label="非默认"/>}
      {isCompared && <em className="wf-strategy-ab">A/B</em>}
    </span>
    <b>{displayVal}</b>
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
      {label && (hover || selected) && <span className="wf-edge-label" data-edge-from={data.from}
        style={{transform: `translate(-50%, -50%) translate(${x}px, ${y - 32 * ui.scale}px) scale(var(--wf-tool-scale))`}}><b>{branch || source.port}</b>{branch && <span>{source.port}</span>}{label}</span>}
      {ui.canEditTopology && !ui.locked && (hover || selected) && <div className="wf-edge-tools nodrag nopan" data-edge-tools={id} {...listeners}
        style={{transform: `translate(-50%, -50%) translate(${x}px, ${y}px) scale(var(--wf-tool-scale))`}}>
        <button type="button" aria-label="在线上插入节点" title="在线上插入节点" onClick={() => {
          setHover(false); ui.create({edgeId: id, from: data.from, to: data.to, position: {x, y}});
        }}><Plus size={16}/></button>
        <button type="button" aria-label="断开连线" title="断开连线" onClick={() => ui.remove([], [id])}><X size={15}/></button>
      </div>}
    </EdgeLabelRenderer></>;
});

/** Project the clean 4-stage 7-module flow onto the ReactFlow canvas base for engineering mode.
 * @param {object} draft @param {object[]} catalog @param {Record<string, {x: number, y: number}>} [savedPositions] */
export function projectModularGraph(draft, catalog, savedPositions = null) {
  const stages = projectModules(draft, catalog);
  const stage1 = stages[0]?.modules || [];
  const stage2 = stages[1]?.modules || [];
  const stage3 = stages[2]?.modules || [];
  const stage4 = stages[3]?.modules || [];
  const rowStep = 204;
  const stage3Count = Math.max(1, stage3.length);
  const totalHeight = (stage3Count - 1) * rowStep + 154;
  const centerY = Math.max(24, Math.round((totalHeight - 132) / 2));
  const byId = new Map(draft.nodes.map(node => [node.id, node]));
  const nodes = [];
  const edges = [];

  /** Append one modular ReactFlow node with its resolved primary node and strategy slots. */
  function pushModule(mod, x, y, width, baseHeight, order) {
    const primary = byId.get(mod.nodeId) || byId.get(mod.nodeIds[0]);
    if (!primary) return;
    const slots = strategySlotsForModule(mod, draft, catalog);
    const height = Math.max(baseHeight, slots.length >= 2 ? 154 : slots.length === 1 ? 128 : 114);
    const customPos = savedPositions?.[mod.id];
    const position = customPos && Number.isFinite(customPos.x) && Number.isFinite(customPos.y)
      ? {x: customPos.x, y: customPos.y} : {x, y};
    nodes.push({
      id: mod.id,
      type: "module",
      position,
      width,
      height,
      draggable: true,
      connectable: false,
      deletable: false,
      style: {"--wf-order": order},
      data: {module: mod, primary, slots, nodes: mod.nodeIds.map(id => byId.get(id)).filter(Boolean)},
    });
  }

  let order = 0;
  stage1.forEach((mod, i) => pushModule(mod, 24, centerY + i * 176, 272, 128, order++));
  stage2.forEach((mod, i) => pushModule(mod, 404, centerY + i * 176, 256, 114, order++));
  stage3.forEach((mod, i) => pushModule(mod, 772, 16 + i * rowStep, 312, 132, order++));
  stage4.forEach((mod, i) => pushModule(mod, 1200, centerY - 4 + i * 176, 280, 134, order++));

  const m1 = stage1[0]?.id;
  const m2 = stage2[0]?.id;
  const m4 = stage4[0]?.id;
  const marker = {type: MarkerType.ArrowClosed, width: 13, height: 13, color: "#659692"};
  if (m1 && m2) {
    edges.push({id: `me:${m1}->${m2}`, type: "moduleEdge", source: m1, target: m2, markerEnd: marker, data: {sourceMod: m1, targetMod: m2}});
  }
  for (const mod of stage3) {
    if (m2) {
      edges.push({id: `me:${m2}->${mod.id}`, type: "moduleEdge", source: m2, target: mod.id, markerEnd: marker, data: {sourceMod: m2, targetMod: mod.id}});
    }
    if (m4) {
      edges.push({id: `me:${mod.id}->${m4}`, type: "moduleEdge", source: mod.id, target: m4, markerEnd: marker, data: {sourceMod: mod.id, targetMod: m4, loadMod: mod.id}});
    }
  }
  return {nodes, edges, stages};
}

/** Compact metric text for each stage's modular card on the ReactFlow canvas. @param {object} mod @param {object} current @param {object} contribution @param {object} draft */
function moduleMetricText(mod, current, contribution, draft) {
  if (!current) return "待计算";
  if (mod.id === "mod_boundary") {
    return `蒙皮 ${formatValue(current.t_skin_c, 1)} °C / 舱 ${formatValue(current.t_cabin_c, 0)} °C`;
  }
  if (mod.id === "mod_geometry") {
    const net = current.graph_overlay?.nodes?.[mod.nodeId]?.badge_value || current.graph_overlay?.nodes?.[mod.nodeId]?.hover_card?.value_text;
    return net ? `净蒙皮 ${net}` : "4 舱段 / 23 框";
  }
  if (mod.id === "mod_balance") {
    const ua = Number.isFinite(current.ua_total_w_k) && !current.zero_delta_t ? `UA ${formatValue(current.ua_total_w_k, 2)} W/K` : "UA 无定义";
    return `${formatWatts(current.total_w)} / ${ua}`;
  }
  if (contribution && "offset_k" in contribution) {
    const v = contribution.offset_k;
    return `温度偏置 ${v >= 0 ? "+" : ""}${formatValue(v, 2)} K`;
  }
  if (contribution && "factor" in contribution) {
    return `热流倍率 ×${formatValue(contribution.factor, 3)}`;
  }
  if (Number.isFinite(contribution?.total_w)) {
    return formatWatts(contribution.total_w);
  }
  const node = draft?.nodes?.find(item => item.id === mod.nodeId);
  return current.graph_overlay?.nodes?.[node?.id]?.badge_value || "已就绪";
}

/** Render a clean 4-stage module card on top of the tuned ReactFlow node base with CAD BlueprintMini icon. @param {object} props */
const ModuleCard = memo(function ModuleCard({data, selected}) {
  const ui = useContext(Actions);
  const {module: mod, primary, slots, nodes} = data;
  const contribution = ui.moduleTotals?.[mod.id];
  const heatW = Number.isFinite(contribution?.total_w) ? contribution.total_w
    : mod.id === "mod_balance" ? ui.current?.total_w : null;
  const issueNode = nodes.find(node => ui.issues[node.id]);
  const issue = issueNode ? ui.issues[issueNode.id] : "";
  const equipNode = mod.id === "mod_internal" ? nodes.find(node => node.type === "loads.equipment" && node.id === "n22") : null;
  const toggleNode = mod.dynamic ? primary : equipNode;
  const off = mod.dynamic ? primary.enabled === false : false;
  const highlighted = nodes.some(node => ui.highlightedNodeIds.has(node.id));
  const modified = nodes.some(node => ui.modifiedNodeIds.has(node.id));
  const isSelected = selected || nodes.some(node => node.id === ui.selected);
  const overlay = ui.current?.graph_overlay?.nodes?.[primary.id];
  const passed = !issue && !off && overlay?.status === "passed";
  const metric = issue ? "配置有误" : off ? "已停用" : moduleMetricText(mod, ui.current, contribution, ui.draft);
  const isBalance = mod.id === "mod_balance";

  return <div
    data-module-id={mod.id}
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
    onDoubleClick={() => ui.open(primary.id)}
  >
    <div role="toolbar" className="wf-node-tools nodrag nopan" aria-label="模块操作" onDoubleClick={event => event.stopPropagation()}>
      <button type="button" data-node-action="edit" title="编辑配置与策略" aria-label="编辑配置与策略"
        onClick={event => { event.stopPropagation(); ui.open(primary.id); }}><Pencil size={15}/></button>
      {toggleNode && <button type="button" data-node-action="toggle"
        title={toggleNode.enabled === false ? `启用${nameOf(toggleNode)}` : `停用${nameOf(toggleNode)}`}
        aria-label={toggleNode.enabled === false ? `启用${nameOf(toggleNode)}` : `停用${nameOf(toggleNode)}`}
        disabled={ui.locked}
        onClick={event => { event.stopPropagation(); ui.act("toggle", toggleNode); }}>
        {toggleNode.enabled === false ? <Play size={15}/> : <Power size={15}/>}
      </button>}
      {mod.dynamic && <button type="button" data-node-action="delete" title="删除自定义分支" aria-label="删除自定义分支"
        disabled={ui.locked}
        onClick={event => { event.stopPropagation(); ui.act("delete", primary); }}><Trash2 size={15}/></button>}
    </div>
    {mod.stage > 1 && <Handle type="target" position={Position.Left} isConnectable={false} className="workflow-handle workflow-handle-input"/>}
    <div className="wf-mod-body">
      <div className="wf-mod-head">
        <BlueprintMini node={primary} heatW={heatW}/>
        <div className="wf-node-text">
          <div className="wf-mod-title-row">
            <b title={mod.title}>{mod.title}</b>
            {equipNode && <button type="button" className={`wf-equip-pill nodrag nopan ${equipNode.enabled === false ? "" : "is-on"}`}
              disabled={ui.locked} title={equipNode.enabled === false ? "点击启用电子设备" : "点击停用电子设备"}
              onClick={event => { event.stopPropagation(); ui.act("toggle", equipNode); }}>
              {equipNode.enabled === false ? "设备关闭" : "设备开启"}
            </button>}
          </div>
          <small className={Number.isFinite(heatW) ? (heatW > 0 ? "is-hot" : heatW < 0 ? "is-cold" : "") : ""}>{metric}</small>
        </div>
      </div>
      <StrategyStrip
        slots={slots}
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
    <span className="wf-node-status"
      data-state={issue ? "error" : off ? "off" : modified ? "modified" : passed ? "passed" : "idle"}
      data-node-indicator={modified && !issue && !off ? "modified" : undefined}
      title={issue || (off ? "已停用" : modified ? "包含已修改参数" : passed ? "已收敛" : "待运行")}>
      {issue ? <AlertTriangle size={12} strokeWidth={2.5}/>
        : off ? <CircleSlash2 size={13}/>
        : modified ? <Pencil size={11} strokeWidth={2.5}/>
        : passed ? <Check size={12} strokeWidth={3}/>
        : <span/>}
    </span>
    {mod.stage < 4 && <Handle type="source" position={Position.Right} isConnectable={false} className="workflow-handle workflow-handle-output"/>}
  </div>;
});

/** Render smooth module-stage edges with signed heat badges on hover/selection. @param {object} props */
const ModuleEdge = memo(function ModuleEdge(props) {
  const ui = useContext(Actions);
  const {id, selected, markerEnd, data} = props;
  const [path, x, y] = getBezierPath(props);
  const [hover, setHover] = useState(false);
  const watts = data?.loadMod ? ui.moduleTotals?.[data.loadMod]?.total_w : null;
  const label = Number.isFinite(watts) ? formatWatts(watts) : "";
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
export const edgeTypes = {metric: MetricEdge, moduleEdge: ModuleEdge};
