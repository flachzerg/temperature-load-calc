import React, {useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState} from "react";
import {Background, MiniMap, ReactFlow, ReactFlowProvider, SelectionMode, useEdgesState, useNodesState, useReactFlow} from "@xyflow/react";
import {Layers3, LayoutDashboard, Map as MapIcon, Minus, Plus, Redo2, Scan, Undo2} from "lucide-react";
import {Actions, edgeTypes, nodeTypes, projectGraph} from "./Elements";
import {NodeCreatorPanel, NODE_MIME} from "./Creator";
import {arrangeVisible, connect, createStep, endpoint, GRID, lineage, removeSteps, visibleGraph} from "./graph";
import {FormulaPopover} from "./Formula";
import {traceFor} from "./values";
import "@xyflow/react/dist/style.css";

const fit = {padding: {x: "36px", y: "66px"}, maxZoom: 1.1, minZoom: .12};
const options = {hideAttribution: true};

/** Honor motion settings for imperative camera transitions too. @param {number} duration */
function motion(duration) {
  return matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : duration;
}

/** Preserve live selections and node dimensions across committed edits. @param {object[]} next @param {object[]} previous */
function reconcile(next, previous) {
  const existing = new Map(previous.map(item => [item.id, item]));
  return next.map(item => {
    const old = existing.get(item.id);
    return old ? {...item, selected: old.selected, measured: old.measured} : item;
  });
}

/** Transform a pair of React Flow handles into a validated workflow change. @param {object} draft @param {object} link */
function linked(draft, link) {
  return connect(draft, `${link.source}.${link.sourceHandle}`, `${link.target}.${link.targetHandle}`);
}

/** Mount one provider for the full editing session. @param {object} props */
export function Canvas(props) {
  return <ReactFlowProvider><Editor {...props}/></ReactFlowProvider>;
}

/** Maintain local drag frames separately from immutable, undoable document commits. @param {object} props */
function Editor({draft, core, catalog, current, traces, selected, select, open, commit, history, undo, redo,
  active, modal, locked, busy, stale, getTrace, notify, issues, tracked}) {
  const flow = useReactFlow();
  const root = useRef(null);
  const [showAllSteps, setShowAllSteps] = useState(false);
  const visible = useMemo(() => visibleGraph(draft, {showAllSteps, issues, selected, tracked}),
    [draft, showAllSteps, issues, selected, tracked]);
  const projected = useMemo(() => projectGraph(visible), [visible]);
  const [nodes, setNodes, onNodesChange] = useNodesState(projected.nodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState(projected.edges);
  const [zoom, setZoom] = useState(1);
  const [map, setMap] = useState(false);
  const [creator, setCreator] = useState(null);
  const [menu, setMenu] = useState(null);
  const [hover, setHover] = useState(null);
  const [popover, setPopover] = useState(null);
  const [dragging, setDragging] = useState(false);
  const timer = useRef();
  const [closing, setClosing] = useState(false);
  const tidyPending = useRef(false);
  const draggingNow = useRef(false);
  const previousProjection = useRef(projected);
  const resetHover = useCallback(() => {
    clearTimeout(timer.current);
    setClosing(false);
    setHover(null);
    setPopover(null);
  }, []);
  /** Allow crossing the space from the card to its scrollable preview. */
  function leavePreview() {
    clearTimeout(timer.current);
    if (!popover) { resetHover(); return; }
    timer.current = setTimeout(() => {
      setClosing(true);
      timer.current = setTimeout(resetHover, motion(145));
    }, 180);
  }
  /** Cancel both delayed dismissal and a pending fade. */
  function keepPreview() {
    clearTimeout(timer.current);
    setClosing(false);
  }
  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    if (!active || modal || creator || busy) resetHover();
    if (!active) { setCreator(null); setMenu(null); }
  }, [active, modal, creator, busy, resetHover]);
  useLayoutEffect(() => {
    const previous = previousProjection.current;
    if (previous === projected) return;
    previousProjection.current = projected;
    const revealed = projected.nodes.some(n => !n.parentId && core.has(n.id) && !previous.nodes.some(old => old.id === n.id));
    setNodes(old => reconcile(projected.nodes, old));
    setEdges(old => reconcile(projected.edges, old));
    if (tidyPending.current || revealed) {
      tidyPending.current = false;
      requestAnimationFrame(() => flow.fitView({...fit, duration: motion(380)}));
    }
  }, [projected, core, flow, setNodes, setEdges]);
  useEffect(() => {
    if (!selected || draggingNow.current) return;
    setNodes(old => old.map(n => !!n.selected === (n.id === selected) ? n : {...n, selected: n.id === selected}));
  }, [selected, setNodes]);
  const focus = dragging ? null : hover || selected;
  const path = useMemo(() => focus ? lineage(draft.edges, focus) : null, [draft.edges, focus]);
  const visibleNodes = useMemo(() => !path ? nodes : nodes.map(node => {
    const id = node.parentId || node.id;
    const dim = !path.nodes.has(id) && !issues[id];
    return {...node, className: dim ? "wf-muted-node" : "wf-in-path", zIndex: hover === id ? 30 : node.selected ? 10 : 0};
  }), [nodes, path, hover, issues]);
  const visibleEdges = useMemo(() => !path ? edges : edges.map(edge => {
    const live = edge.type === "straight" ? path?.nodes.has(edge.source) : path?.links.has(edge.id);
    return {...edge, className: [edge.className, path && (live ? "wf-active" : "wf-muted-edge")].filter(Boolean).join(" ")};
  }), [edges, path]);

  /** Save one history entry for a completed single or group move. @param {object[]} moved */
  function savePositions(moved) {
    draggingNow.current = false;
    setDragging(false);
    const positions = new Map(moved.map(item => [item.id, item.position]));
    const next = draft.nodes.map(node => positions.has(node.id) ? {...node, position: positions.get(node.id)} : node);
    if (next.some((n, i) => n.position.x !== draft.nodes[i].position.x || n.position.y !== draft.nodes[i].position.y)) {
      commit({...draft, nodes: next});
    }
  }

  /** Clear only deletable instances and selected calculation edges. @param {string[]} ids @param {string[]} edgeIds */
  function remove(ids, edgeIds) {
    if (locked) return;
    const deleting = ids.filter(id => !core.has(id));
    if (!deleting.length && !edgeIds.length) return;
    resetHover();
    commit(removeSteps(draft, deleting, edgeIds));
    if (deleting.includes(selected)) select("");
  }

  /** Add, append, insert or duplicate a step at a flow coordinate. @param {object} spec @param {object} intent */
  function add(spec, intent = creator) {
    const rect = root.current.getBoundingClientRect();
    const center = intent.position || flow.screenToFlowPosition({x: rect.left + rect.width / 2, y: rect.top + rect.height / 2});
    const change = createStep(draft, spec, intent, center);
    if (!change) { notify("端口不匹配，无法在此处添加节点"); return; }
    setCreator(null);
    resetHover();
    commit(change.next);
    select(change.id);
  }

  /** Dispatch the floating node toolbar actions. @param {string} action @param {object} node */
  function act(action, node) {
    if (action === "edit") return open(node.id);
    if (action === "delete") return remove([node.id], []);
    if (action === "copy") return add(node, {copy: true, position: {x: node.position.x + 112, y: node.position.y + 232}});
    commit({...draft, nodes: draft.nodes.map(n => n === node ? {...n, enabled: n.enabled === false} : n)});
  }

  /** Open an append drawer only on genuine blank-canvas drops. @param {Event} event @param {object} state */
  function finishConnection(event, state) {
    if (state.isValid || !state.fromHandle || locked) return;
    const point = event.changedTouches?.[0] || event;
    const hit = document.elementFromPoint(point.clientX, point.clientY);
    if (hit?.closest(".react-flow__node") || state.toHandle) {
      notify("无法连接，请检查端口类型、重复连线或循环依赖");
      return;
    }
    if (!hit?.closest(".react-flow__pane")) return;
    const address = state.fromNode.id + "." + state.fromHandle.id;
    const position = flow.screenToFlowPosition({x: point.clientX, y: point.clientY});
    setCreator({[state.fromHandle.type === "source" ? "from" : "to"]: address, position, exact: true});
  }

  /** Reflow the graph and animate the viewport once positions have committed. */
  function tidy() {
    setMenu(null);
    tidyPending.current = true;
    commit(arrangeVisible(draft, visible));
  }

  /** Start the hover preview after inadvertent pointer crossings have settled. @param {MouseEvent} event @param {object} node */
  function enter(event, node) {
    if (draggingNow.current || creator || modal || busy) return;
    resetHover();
    setHover(node.parentId || node.id);
    if (node.parentId) return;
    const anchor = event.target.closest(".react-flow__node");
    if (!anchor) return;
    timer.current = setTimeout(() => {
      setPopover({anchor, id: node.id});
      if (!current?.graph_overlay?.nodes?.[node.id]?.hover_card?.formula_mathml) getTrace(node.id);
    }, 210);
  }

  useEffect(() => {
    /** Ignore native text undo, IME composition and modal controls. @param {KeyboardEvent} event */
    function keyboard(event) {
      if (!active || modal || event.isComposing || event.defaultPrevented || draggingNow.current) return;
      if (event.key === "Escape") { setCreator(null); setMenu(null); return; }
      if (event.target.isContentEditable || event.target.closest?.("input, textarea, select, [contenteditable=true]") || locked) return;
      const key = event.key.toLowerCase();
      if ((event.ctrlKey || event.metaKey) && (key === "z" || key === "y")) {
        event.preventDefault();
        setCreator(null);
        if (key === "y" || event.shiftKey) redo(); else undo();
      } else if (key === "delete" || key === "backspace") {
        event.preventDefault();
        remove(nodes.filter(n => n.selected && !n.parentId).map(n => n.id), edges.filter(e => e.selected && e.type === "metric").map(e => e.id));
      }
    }
    window.addEventListener("keydown", keyboard);
    return () => window.removeEventListener("keydown", keyboard);
  });

  const popNode = popover && draft.nodes.find(n => n.id === popover.id);
  const scale = Math.min(2.5, Math.max(1, 1 / zoom));
  // Keep renderer subscriptions stable during pointer moves, while dispatching against the latest document.
  const callbacks = useRef({open, act, remove});
  useLayoutEffect(() => { callbacks.current = {open, act, remove}; });
  const heatByNode = useMemo(() => {
    const heat = new Map();
    if (stale) return heat;
    for (const edge of draft.edges) {
      const watts = current?.graph_overlay?.edges?.[edge.id]?.heat_w;
      const source = endpoint(edge.from);
      if (Number.isFinite(watts) && (!heat.has(source.id) || source.port === "glazing_heat")) heat.set(source.id, watts);
    }
    return heat;
  }, [current, draft.edges, stale]);
  const actions = useMemo(() => ({
    open: (...args) => callbacks.current.open(...args),
    act: (...args) => callbacks.current.act(...args),
    remove: (...args) => callbacks.current.remove(...args),
    create: setCreator, core, current, stale, locked, scale, issues, heatByNode,
  }), [core, current, stale, locked, scale, issues, heatByNode]);
  const buttons = [
    ["fit", "适应画布", Scan, () => flow.fitView({...fit, duration: motion(260)})],
    ["zoom-in", "放大", Plus, () => flow.zoomIn({duration: motion(160)})],
    ["zoom-out", "缩小", Minus, () => flow.zoomOut({duration: motion(160)})],
    ["undo", "撤销", Undo2, undo, !history.past.length || locked],
    ["redo", "重做", Redo2, redo, !history.future.length || locked],
    ["minimap", "小地图", MapIcon, () => setMap(value => !value)],
  ];
  return <div className={`workflow-canvas ${busy ? "is-running" : ""} ${dragging ? "is-dragging" : ""}`}
    ref={root} data-testid="workflow-canvas" style={{"--wf-tool-scale": scale}}
    onDragOver={event => {
      if (event.dataTransfer.types.includes(NODE_MIME)) { event.preventDefault(); event.dataTransfer.dropEffect = "copy"; }
    }}
    onDrop={event => {
      const spec = catalog.find(n => n.type === event.dataTransfer.getData(NODE_MIME));
      if (!spec || locked || event.target.closest(".wf-creator")) return;
      event.preventDefault();
      add(spec, {...creator, exact: true, position: flow.screenToFlowPosition({x: event.clientX, y: event.clientY})});
    }}>
    <Actions.Provider value={actions}>
      <ReactFlow nodes={visibleNodes} edges={visibleEdges} nodeTypes={nodeTypes} edgeTypes={edgeTypes}
        onNodesChange={changes => {
          onNodesChange(changes);
          if (!draggingNow.current) {
            const nudges = changes.filter(item => item.type === "position" && item.position && item.dragging === undefined);
            if (nudges.length) savePositions(nudges);
          }
        }} onEdgesChange={onEdgesChange}
        onNodeDragStart={() => { draggingNow.current = true; setDragging(true); resetHover(); }}
        onNodeDragStop={(_, node, moved) => savePositions(moved.length ? moved : [node])}
        onSelectionDragStop={(_, moved) => savePositions(moved)}
        onNodeClick={(event, node) => { if (!node.parentId && !event.shiftKey && !event.ctrlKey && !event.metaKey) select(node.id); }}
        onNodeMouseEnter={enter} onNodeMouseLeave={leavePreview}
        onEdgeClick={() => select("")} onPaneClick={() => { setMenu(null); setCreator(null); select(""); }}
        onPaneContextMenu={event => {
          event.preventDefault();
          const rect = root.current.getBoundingClientRect();
          setMenu({left: Math.min(rect.width - 152, event.clientX - rect.left), top: Math.min(rect.height - 90, event.clientY - rect.top)});
        }}
        onConnectStart={resetHover} isValidConnection={link => !!linked(draft, link)}
        onConnect={link => { const next = linked(draft, link); if (next) commit(next); }} onConnectEnd={finishConnection}
        onInit={instance => setZoom(instance.getZoom())} onMoveStart={resetHover} onMoveEnd={(_, vp) => setZoom(vp.zoom)}
        nodesConnectable={!locked} nodesDraggable={!locked} connectionRadius={20} nodeDragThreshold={4}
        deleteKeyCode={null} selectionKeyCode="Shift" selectionMode={SelectionMode.Partial} snapToGrid snapGrid={GRID}
        minZoom={.12} maxZoom={2.4} fitView fitViewOptions={fit} zoomOnDoubleClick={false} proOptions={options}>
        <Background gap={16} size={1.3} color="#bad0cf"/>
        {map && <MiniMap pannable zoomable nodeColor={n => n.parentId ? "#aad0ca" : "#387a77"}
          maskColor="#eaf3f388" style={{width: 166, height: 105}}/>}
      </ReactFlow>
    </Actions.Provider>
    <div className="wf-hud wf-top">
      <button type="button" data-canvas-action="add" disabled={locked} onClick={() => setCreator({})}><Plus size={16}/>添加节点</button>
      <button type="button" data-canvas-action="tidy" disabled={locked} onClick={tidy}><LayoutDashboard size={15}/>一键整理</button>
      <button type="button" data-canvas-action="toggle-steps" aria-pressed={showAllSteps}
        title={showAllSteps ? "仅显示主流程" : "显示全部步骤"} aria-label={showAllSteps ? "仅显示主流程" : "显示全部步骤"}
        onClick={() => { resetHover(); tidyPending.current = true; setShowAllSteps(value => !value); }}>
        <Layers3 size={15}/>{showAllSteps ? "全部步骤" : "主流程"} ({visible.nodes.length})
      </button>
    </div>
    <div className="wf-hud wf-bottom">{buttons.map(([key, label, Icon, fn, disabled]) =>
      <React.Fragment key={key}>{key === "undo" && <span>{Math.round(zoom * 100)}%</span>}
        <button type="button" title={label} aria-label={label} data-canvas-action={key} onClick={fn}
          disabled={disabled} aria-pressed={key === "minimap" ? map : undefined}><Icon size={16}/></button>
      </React.Fragment>)}</div>
    {menu && <div className="wf-hud wf-menu" style={menu}>
      <button type="button" disabled={locked} onClick={() => { setCreator({}); setMenu(null); }}><Plus size={15}/>添加节点</button>
      <button type="button" disabled={locked} onClick={tidy}><LayoutDashboard size={15}/>一键整理</button>
    </div>}
    {creator && !locked && <NodeCreatorPanel intent={creator} draft={draft} catalog={catalog} onChoose={add} onClose={() => setCreator(null)}/>}
    {popNode && !modal && <FormulaPopover node={popNode} anchor={popover.anchor} overlay={current?.graph_overlay?.nodes?.[popNode.id]}
      onEnter={keepPreview} onLeave={leavePreview} closing={closing}
      trace={traceFor(traces, popNode)} strategies={draft.strategies} stale={stale}/>}
  </div>;
}
