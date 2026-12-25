import {AppTooltip} from "../workbench/ui/AppTooltip";
import {Button} from "@/components/ui/button";
import React, {useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState} from "react";
import {Background, MiniMap, ReactFlow, ReactFlowProvider, SelectionMode, useEdgesState, useNodesState, useReactFlow} from "@xyflow/react";
import {GripHorizontal, Layers3, LayoutDashboard, LoaderCircle, LockKeyhole, Map as MapIcon, Maximize2, Minimize2, Minus, Play, Plus, Redo2, RotateCcw, Scan, Undo2} from "lucide-react";
import {Actions, canToggleNode, edgeTypes, nodeTypes, projectGraph, projectModularGraph} from "./Elements";
import {NodeCreatorPanel, NODE_MIME} from "./Creator";
import {arrangeVisible, connect, createStep, endpoint, GRID, lineage, removeSteps, visibleGraph} from "./graph";
import {moduleContributions} from "./pipelineModel";
import {Formula, displayText} from "./Formula";
import {Popover, PopoverAnchor, PopoverContent} from "@/components/ui/popover";
import {nameOf} from "./graph";
import {reading} from "./values";
import {StrategyQuickEditor} from "./strategy/StrategyQuickEditor";
import {traceFor} from "./values";
import "@xyflow/react/dist/style.css";

const fit = {padding: {x: "32px", top: "68px", bottom: "106px"}, maxZoom: 1.1, minZoom: .12};
const fitWithBlueprint = {...fit, padding: {...fit.padding, bottom: "184px"}};
const options = {hideAttribution: true};

const BP_DEFAULT_W = 320;
const BP_DEFAULT_H = 160;
const BP_MIN_W = 260;
const BP_MAX_W = 840;
const BP_MIN_H = 136;
const BP_MAX_H = 500;
const BP_EDGE = 12;
const BP_DOCK_BOTTOM = 62;
const BP_TOP_SAFE = 56;

/** Clamp a floating blueprint box inside the visible flow stage bounds.
 * @param {number} x @param {number} y @param {number} width @param {number} height
 * @param {number} stageW @param {number} stageH */
function clampBlueprintRect(x, y, width, height, stageW, stageH) {
  const maxW = Math.max(BP_MIN_W, Math.min(BP_MAX_W, Math.floor(stageW - BP_EDGE * 2)));
  const maxH = Math.max(BP_MIN_H, Math.min(BP_MAX_H, Math.floor(stageH - 96)));
  const minW = Math.min(BP_MIN_W, maxW);
  const minH = Math.min(BP_MIN_H, maxH);
  const w = Math.round(Math.max(minW, Math.min(maxW, width)));
  const h = Math.round(Math.max(minH, Math.min(maxH, height)));
  const clampedX = Math.round(Math.max(BP_EDGE, Math.min(x, Math.max(BP_EDGE, stageW - BP_EDGE - w))));
  const clampedY = Math.round(Math.max(BP_EDGE, Math.min(y, Math.max(BP_EDGE, stageH - BP_EDGE - h))));
  return {x: clampedX, y: clampedY, width: w, height: h};
}

/** Interactive draggable and resizable deep-navy CAD blueprint floating dock inside the flow stage.
 * @param {{stageRef: React.RefObject<HTMLElement|null>, children: React.ReactNode}} props */
function FloatingBlueprintHost({stageRef, children}) {
  const boxRef = useRef(null);
  const [pos, setPos] = useState(null);
  const [size, setSize] = useState(null);
  const [expanded, setExpanded] = useState(false);
  const [interacting, setInteracting] = useState(null);
  const customPosRef = useRef(false);
  const dragRef = useRef(null);
  const resizeRef = useRef(null);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      const rect = stage.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      setSize(prevSize => {
        const curW = prevSize?.width ?? BP_DEFAULT_W;
        const curH = prevSize?.height ?? BP_DEFAULT_H;
        const maxW = Math.max(BP_MIN_W, Math.min(BP_MAX_W, Math.floor(rect.width - BP_EDGE * 2)));
        const maxH = Math.max(BP_MIN_H, Math.min(BP_MAX_H, Math.floor(rect.height - 96)));
        const nextW = prevSize ? Math.round(Math.min(curW, maxW)) : null;
        const nextH = prevSize ? Math.round(Math.min(curH, maxH)) : null;
        setPos(prevPos => {
          if (!prevPos) return null;
          const clamped = clampBlueprintRect(prevPos.x, prevPos.y, nextW ?? BP_DEFAULT_W, nextH ?? BP_DEFAULT_H, rect.width, rect.height);
          return clamped.x === prevPos.x && clamped.y === prevPos.y ? prevPos : {x: clamped.x, y: clamped.y};
        });
        if (!prevSize || (nextW === curW && nextH === curH)) return prevSize;
        return {width: nextW, height: nextH};
      });
    });
    observer.observe(stage);
    return () => observer.disconnect();
  }, [stageRef]);

  /** Reset blueprint to default bottom-left docked position and standard size. */
  const handleReset = useCallback(() => {
    customPosRef.current = false;
    setExpanded(false);
    setSize(null);
    setPos(null);
  }, []);

  /** Toggle smoothly between standard card size and large overview size while clamping inside stage bounds. */
  const handleToggleExpand = useCallback(() => {
    const stageRect = stageRef.current?.getBoundingClientRect();
    const stageW = stageRect?.width || 960;
    const stageH = stageRect?.height || 640;
    if (!expanded) {
      const targetW = Math.round(Math.max(BP_DEFAULT_W, Math.min(640, stageW - 36)));
      const targetH = Math.round(Math.max(BP_DEFAULT_H, Math.min(330, stageH - 110)));
      const curX = pos ? pos.x : BP_EDGE;
      const curY = pos ? pos.y : Math.max(BP_TOP_SAFE, stageH - BP_DOCK_BOTTOM - targetH);
      const clamped = clampBlueprintRect(curX, curY, targetW, targetH, stageW, stageH);
      setPos({x: clamped.x, y: clamped.y});
      setSize({width: clamped.width, height: clamped.height});
      setExpanded(true);
    } else {
      setExpanded(false);
      setSize(null);
      if (!customPosRef.current) {
        setPos(null);
      } else if (pos) {
        const clamped = clampBlueprintRect(pos.x, pos.y, BP_DEFAULT_W, BP_DEFAULT_H, stageW, stageH);
        setPos({x: clamped.x, y: clamped.y});
      }
    }
  }, [expanded, pos, stageRef]);

  /** Begin pointer-captured drag within the flow stage. @param {React.PointerEvent} event */
  function handleDragStart(event) {
    if (event.button !== 0 || event.target.closest("button")) return;
    const stageRect = stageRef.current?.getBoundingClientRect();
    const boxRect = boxRef.current?.getBoundingClientRect();
    if (!stageRect || !boxRect) return;
    event.stopPropagation();
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      pointerId: event.pointerId,
      clientX: event.clientX,
      clientY: event.clientY,
      startX: boxRect.left - stageRect.left,
      startY: boxRect.top - stageRect.top,
      width: boxRect.width,
      height: boxRect.height,
    };
    setInteracting("drag");
  }

  /** Update floating blueprint coordinates during drag while clamping inside stage bounds. @param {React.PointerEvent} event */
  function handleDragMove(event) {
    const state = dragRef.current;
    if (!state || state.pointerId !== event.pointerId) return;
    const stageRect = stageRef.current?.getBoundingClientRect();
    if (!stageRect) return;
    event.stopPropagation();
    const dx = event.clientX - state.clientX;
    const dy = event.clientY - state.clientY;
    if (Math.abs(dx) > 2 || Math.abs(dy) > 2) customPosRef.current = true;
    const clamped = clampBlueprintRect(
      state.startX + dx,
      state.startY + dy,
      state.width,
      state.height,
      stageRect.width,
      stageRect.height,
    );
    setPos({x: clamped.x, y: clamped.y});
  }

  /** Complete drag gesture and release pointer capture. @param {React.PointerEvent} event */
  function handleDragEnd(event) {
    if (!dragRef.current || dragRef.current.pointerId !== event.pointerId) return;
    event.stopPropagation();
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    dragRef.current = null;
    setInteracting(null);
  }

  /** Begin pointer-captured bottom-right resize gesture. @param {React.PointerEvent} event */
  function handleResizeStart(event) {
    if (event.button !== 0) return;
    const stageRect = stageRef.current?.getBoundingClientRect();
    const boxRect = boxRef.current?.getBoundingClientRect();
    if (!stageRect || !boxRect) return;
    event.stopPropagation();
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const startX = Math.round(boxRect.left - stageRect.left);
    const startY = Math.round(boxRect.top - stageRect.top);
    resizeRef.current = {
      pointerId: event.pointerId,
      clientX: event.clientX,
      clientY: event.clientY,
      startX,
      startY,
      startW: boxRect.width,
      startH: boxRect.height,
    };
    setPos({x: startX, y: startY});
    setInteracting("resize");
  }

  /** Resize floating blueprint continuously while clamping both dimensions and stage containment. @param {React.PointerEvent} event */
  function handleResizeMove(event) {
    const state = resizeRef.current;
    if (!state || state.pointerId !== event.pointerId) return;
    const stageRect = stageRef.current?.getBoundingClientRect();
    if (!stageRect) return;
    event.stopPropagation();
    const dx = event.clientX - state.clientX;
    const dy = event.clientY - state.clientY;
    const clamped = clampBlueprintRect(
      state.startX,
      state.startY,
      state.startW + dx,
      state.startH + dy,
      stageRect.width,
      stageRect.height,
    );
    setPos({x: clamped.x, y: clamped.y});
    setSize({width: clamped.width, height: clamped.height});
    setExpanded(clamped.width >= 460 || clamped.height >= 240);
  }

  /** Complete resize gesture and release pointer capture. @param {React.PointerEvent} event */
  function handleResizeEnd(event) {
    if (!resizeRef.current || resizeRef.current.pointerId !== event.pointerId) return;
    event.stopPropagation();
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    resizeRef.current = null;
    setInteracting(null);
  }

  const isModified = Boolean(pos || size || expanded);
  const inlineStyle = {
    ...(pos ? {left: `${pos.x}px`, top: `${pos.y}px`, bottom: "auto", right: "auto"} : {}),
    ...(size ? {width: `${size.width}px`, height: `${size.height}px`} : {}),
  };
  const embeddedContent = React.isValidElement(children)
    ? React.cloneElement(children, {embedded: true, expanded})
    : children;
  const zoomLabel = expanded ? "还原标准尺寸" : "一键放大蓝图";

  return (
    <div
      ref={boxRef}
      className={`wf-floating-blueprint nodrag nopan nowheel ${expanded ? "is-expanded" : ""} ${interacting === "drag" ? "is-dragging" : ""} ${interacting === "resize" ? "is-resizing" : ""}`}
      data-testid="canvas-floating-blueprint"
      data-expanded={String(expanded)}
      style={inlineStyle}
      onPointerDown={event => event.stopPropagation()}
      onMouseDown={event => event.stopPropagation()}
    >
      <div
        className="wf-bp-header"
        data-blueprint-drag-handle=""
        onPointerDown={handleDragStart}
        onPointerMove={handleDragMove}
        onPointerUp={handleDragEnd}
        onPointerCancel={handleDragEnd}
        onDoubleClick={handleReset}
      >
        <GripHorizontal size={14} className="wf-bp-grip" aria-hidden="true"/>
        <span className="wf-bp-title">机身工程蓝图</span>
        <div className="wf-bp-actions" onPointerDown={event => event.stopPropagation()}>
          {isModified && (
            <AppTooltip label="复位位置与尺寸" side="top">
              <Button
                variant="ghost"
                size="icon-xs"
                type="button"
                className="wf-bp-btn"
                data-blueprint-reset=""
                aria-label="复位位置与尺寸"
                onClick={handleReset}
              >
                <RotateCcw size={12}/>
              </Button>
            </AppTooltip>
          )}
          <AppTooltip label={zoomLabel} side="top">
            <Button
              variant="ghost"
              size="icon-xs"
              type="button"
              className="wf-bp-btn"
              data-blueprint-zoom-toggle=""
              aria-label={zoomLabel}
              aria-pressed={expanded}
              onClick={handleToggleExpand}
            >
              {expanded ? <Minimize2 size={12}/> : <Maximize2 size={12}/>}
            </Button>
          </AppTooltip>
        </div>
      </div>
      <div className="wf-bp-body">{embeddedContent}</div>
      <div
        className="wf-bp-resize-handle"
        role="separator"
        aria-label="拖拽缩放蓝图尺寸"
        data-blueprint-resize-handle=""
        onPointerDown={handleResizeStart}
        onPointerMove={handleResizeMove}
        onPointerUp={handleResizeEnd}
        onPointerCancel={handleResizeEnd}
      />
    </div>
  );
}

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

/** Follow only outgoing edges from the visible physical consumers. @param {object} graph @param {Set<string>} affected */
function downstream(graph, affected) {
  const nodes = new Set(graph.nodes.filter(node => affected.has(node.id)).map(node => node.id));
  const links = new Set();
  for (const id of nodes) {
    for (const edge of graph.edges) {
      if (endpoint(edge.from).id !== id) continue;
      links.add(edge.id);
      nodes.add(endpoint(edge.to).id);
    }
  }
  return {nodes, links};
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
function Editor({navigation, actions: workbenchActions, project, projection, moduleIcon, generic, scenarioSetId, compare, serializePayload, draft, core, catalog, current, traces, selected, selectedPort,
  select, open, commit, commitProject, history, undo, redo, active, modal, locked, busy, stale, getTrace, notify, issues, tracked,
  canEditTopology, customized, enterDeveloper, highlightedNodeIds, modifiedNodeIds, pendingCount = 0, recalculate, blueprint,
  onHoverNode, onNavigateParamGroup, isBranchOff}) {
  const flow = useReactFlow();
  const viewportFit = blueprint ? fitWithBlueprint : fit;
  const root = useRef(null);
  const [showAllSteps, setShowAllSteps] = useState(false);
  const [modulePositions, setModulePositions] = useState({});
  const [quickStrategy, setQuickStrategy] = useState(null);
  const visible = useMemo(() => visibleGraph(draft, {showAllSteps: canEditTopology && showAllSteps, issues,
    selected: canEditTopology ? selected : null, tracked}), [draft, canEditTopology, showAllSteps, issues, selected, tracked]);
  const projected = useMemo(() => canEditTopology ? projectGraph(visible, projection?.model_dependencies) : projectModularGraph(draft, catalog, modulePositions, projection),
    [canEditTopology, visible, draft, catalog, modulePositions, projection]);
  const linkedView = useMemo(() => projected.modelLinks?.length
    ? {...visible, edges: [...visible.edges, ...projected.modelLinks]} : visible, [visible, projected.modelLinks]);
  const moduleTotals = useMemo(() => generic ? {} : moduleContributions(current, draft), [current, draft, generic]);
  const [nodes, setNodes, onNodesChange] = useNodesState(projected.nodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState(projected.edges);
  const [zoom, setZoom] = useState(1);
  const [map, setMap] = useState(false);
  const [creator, setCreator] = useState(null);
  const [menu, setMenu] = useState(null);
  const [hover, setHover] = useState(null);
  const [popover, setPopover] = useState(null);
  const popoverAnchorRef = useRef(null);
  popoverAnchorRef.current = popover?.anchor ?? null;
  const [dragging, setDragging] = useState(false);
  const timer = useRef();
  const [closing, setClosing] = useState(false);
  const tidyPending = useRef(false);
  const prevCanEdit = useRef(canEditTopology);
  const draggingNow = useRef(false);
  const previousProjection = useRef(projected);
  const resetHover = useCallback(() => {
    clearTimeout(timer.current);
    setClosing(false);
    setHover(null);
    setPopover(null);
    onHoverNode?.(null);
  }, [onHoverNode]);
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
    if (!active || modal || creator || busy) { resetHover(); setQuickStrategy(null); }
    if (!active || !canEditTopology || locked) { setCreator(null); setMenu(null); }
  }, [active, modal, creator, busy, canEditTopology, locked, resetHover]);
  useEffect(() => { setQuickStrategy(null); }, [canEditTopology]);
  useLayoutEffect(() => {
    const modeChanged = prevCanEdit.current !== canEditTopology;
    prevCanEdit.current = canEditTopology;
    const previous = previousProjection.current;
    if (previous === projected && !modeChanged) return;
    previousProjection.current = projected;
    setNodes(old => modeChanged ? projected.nodes : reconcile(projected.nodes, old));
    setEdges(old => modeChanged ? projected.edges : reconcile(projected.edges, old));
    if (tidyPending.current || modeChanged) {
      tidyPending.current = false;
      requestAnimationFrame(() => flow.fitView({...viewportFit, duration: motion(300)}));
    }
  }, [projected, canEditTopology, flow, setNodes, setEdges, viewportFit]);
  const selectedModuleId = useMemo(() => {
    if (!selected || canEditTopology) return "";
    const hit = projected.nodes.find(item => item.data?.module?.nodeIds?.includes(selected));
    return hit?.id || "";
  }, [selected, canEditTopology, projected.nodes]);
  useEffect(() => {
    if (draggingNow.current) return;
    const activeId = canEditTopology ? selected : selectedModuleId;
    setNodes(old => old.map(n => !!n.selected === (!!activeId && n.id === activeId) ? n : {...n, selected: !!activeId && n.id === activeId}));
  }, [selected, selectedModuleId, canEditTopology, setNodes]);
  const modularEdges = useMemo(() => canEditTopology ? [] : projected.edges.map(edge => ({
    id: edge.id, from: edge.source + ".out", to: edge.target + ".in",
  })), [canEditTopology, projected.edges]);
  const focus = dragging ? null : quickStrategy?.moduleId || hover || (canEditTopology ? selected : selectedModuleId);
  const path = useMemo(() => {
    if (!canEditTopology) {
      if (highlightedNodeIds.size) {
        const modIds = new Set();
        for (const nid of highlightedNodeIds) {
          const hit = projected.nodes.find(item => item.data?.module?.nodeIds?.includes(nid));
          if (hit) modIds.add(hit.id);
        }
        if (modIds.size) {
          const nodesSet = new Set(modIds);
          const linksSet = new Set();
          for (const id of nodesSet) {
            for (const edge of modularEdges) {
              if (endpoint(edge.from).id === id) {
                linksSet.add(edge.id);
                nodesSet.add(endpoint(edge.to).id);
              }
            }
          }
          return {nodes: nodesSet, links: linksSet};
        }
      }
      if (!focus || !projected.nodes.some(node => node.id === focus)) return null;
      return lineage(modularEdges, focus);
    }
    if (highlightedNodeIds.size) return downstream(linkedView, highlightedNodeIds);
    if (!focus || !visible.nodes.some(node => node.id === focus)) return null;
    if (!hover && selectedPort && focus === selected) {
      const upstream = new Set([focus]), downstreamNodes = new Set([focus]), links = new Set();
      for (const id of upstream) {
        for (const edge of linkedView.edges) {
          if (endpoint(edge.to).id === id) { links.add(edge.id); upstream.add(endpoint(edge.from).id); }
        }
      }
      for (const edge of linkedView.edges) {
        const src = endpoint(edge.from);
        if (src.id === focus && src.port === selectedPort) {
          links.add(edge.id);
          downstreamNodes.add(endpoint(edge.to).id);
        }
      }
      for (const id of downstreamNodes) {
        if (id === focus) continue;
        for (const edge of linkedView.edges) {
          if (endpoint(edge.from).id === id) { links.add(edge.id); downstreamNodes.add(endpoint(edge.to).id); }
        }
      }
      return {nodes: new Set([...upstream, ...downstreamNodes]), links};
    }
    return lineage(linkedView.edges, focus);
  }, [canEditTopology, projected.nodes, modularEdges, visible, linkedView, highlightedNodeIds, focus, hover, selected, selectedPort]);
  const visibleNodes = useMemo(() => !path ? nodes : nodes.map(node => {
    const id = node.parentId || node.id;
    const hasIssue = canEditTopology ? !!issues[id] : node.data?.module?.nodeIds?.some(nid => issues[nid]);
    const dim = !path.nodes.has(id) && !hasIssue;
    return {...node, className: dim ? "wf-muted-node" : "wf-in-path", zIndex: hover === id ? 30 : node.selected ? 10 : 0};
  }), [nodes, path, hover, issues, canEditTopology]);
  const visibleEdges = useMemo(() => !path ? edges : edges.map(edge => {
    const live = edge.type === "straight" ? path?.nodes.has(edge.source) : path?.links.has(edge.id);
    return {...edge, className: [edge.className, path && (live ? "wf-active" : "wf-muted-edge")].filter(Boolean).join(" ")};
  }), [edges, path]);

  /** Save one history entry for orchestration edits, or local presentation positions for engineering modules. @param {object[]} moved */
  function savePositions(moved) {
    draggingNow.current = false;
    setDragging(false);
    if (!moved?.length) return;
    if (!canEditTopology) {
      setModulePositions(prev => {
        const next = {...prev};
        let changed = false;
        for (const item of moved) {
          if (!item?.id || !item.position) continue;
          const x = Math.round(item.position.x);
          const y = Math.round(item.position.y);
          if (next[item.id]?.x !== x || next[item.id]?.y !== y) {
            next[item.id] = {x, y};
            changed = true;
          }
        }
        return changed ? next : prev;
      });
      return;
    }
    const positions = new Map(moved.map(item => [item.id, item.position]));
    const next = draft.nodes.map(node => positions.has(node.id) ? {...node, position: positions.get(node.id)} : node);
    if (next.some((n, i) => n.position.x !== draft.nodes[i].position.x || n.position.y !== draft.nodes[i].position.y)) {
      commit({...draft, nodes: next});
    }
  }

  /** Reset custom modular positions back to the manifest spacing and fit view. */
  function resetModularLayout() {
    resetHover();
    tidyPending.current = true;
    setModulePositions({});
    requestAnimationFrame(() => flow.fitView({...viewportFit, duration: motion(260)}));
  }

  /** Clear only deletable instances and selected calculation edges. @param {string[]} ids @param {string[]} edgeIds */
  function remove(ids, edgeIds) {
    if (!canEditTopology || locked) return;
    const deleting = ids.filter(id => !core.has(id));
    if (!deleting.length && !edgeIds.length) return;
    resetHover();
    commit(removeSteps(draft, deleting, edgeIds));
    if (deleting.includes(selected)) select("");
  }

  /** Add, append, insert or duplicate a step at a flow coordinate. @param {object} spec @param {object} intent */
  function add(spec, intent = creator) {
    if (!canEditTopology || locked) return;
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
    if (locked) return;
    if (action === "delete") return remove([node.id], []);
    if (action === "copy") return add(node, {copy: true, position: {x: node.position.x + 112, y: node.position.y + 232}});
    if (action !== "toggle" || !canToggleNode(node, canEditTopology)) return;
    commit({...draft, nodes: draft.nodes.map(n => n.id === node.id ? {...n, enabled: n.enabled === false} : n)});
  }

  /** Open an append drawer only on genuine blank-canvas drops. @param {Event} event @param {object} state */
  function finishConnection(event, state) {
    if (!canEditTopology || state.isValid || !state.fromHandle || locked) return;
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
    if (!canEditTopology || locked) return;
    setMenu(null);
    tidyPending.current = true;
    commit(arrangeVisible(draft, linkedView));
  }

  /** Start the hover preview after inadvertent pointer crossings have settled. @param {MouseEvent} event @param {object} node */
  function enter(event, node) {
    if (draggingNow.current || creator || modal || busy || quickStrategy ||
      event.target.closest(".wf-node-status, .wf-node-tools, .workflow-handle, .wf-equip-pill")) return;
    resetHover();
    const isMod = node.type === "module";
    const targetNodeId = isMod ? node.data?.primary?.id : (node.parentId || node.id);
    setHover(node.parentId || node.id);
    if (targetNodeId) onHoverNode?.(targetNodeId);
    if (node.parentId || !targetNodeId) return;
    const anchor = event.target.closest(".react-flow__node");
    if (!anchor) return;
    timer.current = setTimeout(() => {
      setPopover({anchor, id: targetNodeId});
      if (!current?.graph_overlay?.nodes?.[targetNodeId]?.hover_card?.formula_mathml) getTrace(targetNodeId);
    }, 210);
  }

  /** Toggle the anchored quick strategy editor while cancelling any hover formula card. @param {object} nextQuick */
  const openQuickStrategy = useCallback(nextQuick => {
    if (locked || busy || modal) return;
    resetHover();
    setMenu(null);
    setQuickStrategy(prev => (
      prev && prev.slot?.interface_id === nextQuick.slot?.interface_id && prev.nodeId === nextQuick.nodeId
        ? null : nextQuick
    ));
  }, [locked, busy, modal, resetHover]);

  useEffect(() => {
    /** Ignore native text undo, IME composition and modal controls. @param {KeyboardEvent} event */
    function keyboard(event) {
      if (!active || modal || quickStrategy || event.isComposing || event.defaultPrevented || draggingNow.current) return;
      if (event.key === "Escape") { setCreator(null); setMenu(null); return; }
      if (event.target.isContentEditable || event.target.closest?.("input, textarea, select, [contenteditable=true]") || locked) return;
      const key = event.key.toLowerCase();
      if ((event.ctrlKey || event.metaKey) && (key === "z" || key === "y")) {
        event.preventDefault();
        setCreator(null);
        if (key === "y" || event.shiftKey) redo(); else undo();
      } else if (canEditTopology && (key === "delete" || key === "backspace")) {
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
    for (const edge of draft.edges) {
      const watts = current?.graph_overlay?.edges?.[edge.id]?.heat_w;
      const source = endpoint(edge.from);
      const preferPort = source.id === selected && selectedPort ? selectedPort : "glazing_heat";
      if (Number.isFinite(watts) && (!heat.has(source.id) || source.port === preferPort)) heat.set(source.id, watts);
    }
    return heat;
  }, [current, draft.edges, selected, selectedPort]);
  const actions = useMemo(() => ({
    open: (...args) => callbacks.current.open(...args),
    act: (...args) => callbacks.current.act(...args),
    remove: (...args) => callbacks.current.remove(...args),
    openQuickStrategy, quickStrategy, compare, project, moduleIcon, isBranchOff,
    create: setCreator, core, draft, selected, current, stale, locked, scale, issues, heatByNode, moduleTotals,
    canEditTopology, highlightedNodeIds, modifiedNodeIds, resetHover,
  }), [openQuickStrategy, quickStrategy, compare, project, moduleIcon, isBranchOff, core, draft, selected, current, stale, locked, scale, issues, heatByNode, moduleTotals, canEditTopology, highlightedNodeIds, modifiedNodeIds, resetHover]);
  /** Suspend hover previews during both single and group drags. */
  function startDrag() {
    draggingNow.current = true;
    setDragging(true);
    resetHover();
    setQuickStrategy(null);
  }

  /** Preserve one focus target for enabled and disabled canvas controls.
   * @param {string} key @param {string} label @param {React.ElementType} Icon @param {Function} fn
   * @param {boolean} [disabled] @param {string} [shortcut] @returns {React.JSX.Element} */
  function control(key, label, Icon, fn, disabled = false, shortcut) {
    return <AppTooltip label={label} shortcut={shortcut} side="top">
      <Button variant="ghost" size="sm" type="button" aria-label={label} data-canvas-action={key} onClick={fn}
        disabled={disabled} aria-pressed={key === "minimap" ? map : undefined}><Icon size={15}/></Button>
    </AppTooltip>;
  }
  const stepsLabel = showAllSteps ? "仅显示主流程" : "显示全部步骤";
  return <div className={`workflow-canvas ${busy ? "is-running" : ""} ${dragging ? "is-dragging" : ""}`}
    data-testid="workflow-canvas" data-topology-editable={canEditTopology} style={{"--wf-tool-scale": scale}}>
    {navigation}
    {workbenchActions}
    <div className="wf-flow-stage" ref={root}
      onDragOver={event => {
        if (canEditTopology && !locked && event.dataTransfer.types.includes(NODE_MIME)) { event.preventDefault(); event.dataTransfer.dropEffect = "copy"; }
      }}
      onDrop={event => {
        if (!canEditTopology || locked) return;
        const spec = catalog.find(n => n.type === event.dataTransfer.getData(NODE_MIME));
        if (!spec || event.target.closest(".wf-creator")) return;
        event.preventDefault();
        add(spec, {...creator, exact: true, position: flow.screenToFlowPosition({x: event.clientX, y: event.clientY})});
      }}>
    {blueprint && <FloatingBlueprintHost stageRef={root}>{blueprint}</FloatingBlueprintHost>}
    <Actions.Provider value={actions}>
      <ReactFlow nodes={visibleNodes} edges={visibleEdges} nodeTypes={nodeTypes} edgeTypes={edgeTypes}
        onNodesChange={changes => {
          onNodesChange(changes);
          if (!draggingNow.current) {
            const nudges = changes.filter(item => item.type === "position" && item.position && item.dragging === undefined);
            if (nudges.length) savePositions(nudges);
          }
        }} onEdgesChange={onEdgesChange}
        onNodeDragStart={startDrag}
        onNodeDragStop={(_, node, moved) => savePositions(moved.length ? moved : [node])}
        onSelectionDragStart={startDrag}
        onSelectionDragStop={(_, moved) => savePositions(moved)}
        onNodeClick={(event, node) => {
          if (node.parentId || event.shiftKey || event.ctrlKey || event.metaKey) return;
          setQuickStrategy(null);
          const targetId = node.type === "module" ? node.data?.primary?.id : node.id;
          if (targetId) select(targetId);
        }}
        onNodeMouseEnter={enter} onNodeMouseLeave={leavePreview}
        onEdgeClick={() => { setQuickStrategy(null); select(""); }} onPaneClick={() => { setMenu(null); setCreator(null); setQuickStrategy(null); select(""); }}
        onPaneContextMenu={event => {
          event.preventDefault();
          if (!canEditTopology || locked) return;
          const rect = root.current.getBoundingClientRect();
          setMenu({left: Math.min(rect.width - 152, event.clientX - rect.left), top: Math.min(rect.height - 90, event.clientY - rect.top)});
        }}
        onConnectStart={resetHover} isValidConnection={link => canEditTopology && !locked && !!linked(draft, link)}
        onConnect={link => {
          if (!canEditTopology || locked) return;
          const next = linked(draft, link);
          if (next) commit(next);
        }} onConnectEnd={finishConnection}
        onInit={instance => setZoom(instance.getZoom())} onMoveStart={() => { resetHover(); setQuickStrategy(null); }} onMoveEnd={(_, vp) => setZoom(vp.zoom)}
        nodesConnectable={canEditTopology && !locked} nodesDraggable={!locked} connectionRadius={20} nodeDragThreshold={4}
        deleteKeyCode={null} selectionKeyCode="Shift" selectionMode={SelectionMode.Partial} snapToGrid snapGrid={GRID}
        minZoom={.12} maxZoom={2.4} fitView fitViewOptions={viewportFit} zoomOnDoubleClick={false} proOptions={options}>
        <Background gap={20} size={1.15} color="#c7d7d7"/>
        {map && <MiniMap position="bottom-right" pannable zoomable nodeColor={n => n.parentId ? "#aad0ca" : "#387a77"}
          maskColor="#eaf3f388" style={{width: 166, height: 105}}/>}
      </ReactFlow>
    </Actions.Provider>
    {canEditTopology && <div className="wf-hud wf-top">
      <AppTooltip label="添加节点"><Button variant="ghost" size="sm" type="button" data-canvas-action="add" disabled={locked} onClick={() => setCreator({})}><Plus size={16}/>添加节点</Button></AppTooltip>
      <AppTooltip label="一键整理"><Button variant="ghost" size="sm" type="button" data-canvas-action="tidy" disabled={locked} onClick={tidy}><LayoutDashboard size={15}/>一键整理</Button></AppTooltip>
      <AppTooltip label={stepsLabel}><Button variant="ghost" size="sm" type="button" data-canvas-action="toggle-steps" aria-pressed={showAllSteps}
        aria-label={stepsLabel}
        onClick={() => { resetHover(); tidyPending.current = true; setShowAllSteps(value => !value); }}>
        <Layers3 size={15}/>{showAllSteps ? "全部步骤" : "主流程"} ({visible.nodes.length})
      </Button></AppTooltip>
    </div>}
    {!canEditTopology && customized && <div className="wf-flow-summary" data-testid="workflow-flow-summary">
      <LockKeyhole size={13}/>
      <span data-testid="custom-workflow">含自定义分支</span>
      <span className="wf-count-badge">{projected.nodes.length}</span>
      <Button variant="ghost" size="sm" type="button" data-canvas-action="enter-developer" onClick={enterDeveloper}>进入编排模式</Button>
    </div>}
    <Button variant="ghost" size="sm" type="button" className="wf-run" data-workflow-action="run" data-stale={stale} aria-busy={busy}
      onClick={recalculate} disabled={busy}>
      {busy ? <LoaderCircle className="spin" size={18}/> : <Play size={16} fill="currentColor"/>}
      {busy ? "计算中…" : stale ? "重新计算" : "开始计算"}
      {!busy && stale && pendingCount > 0 && <span className="wf-run-badge">{pendingCount}</span>}
    </Button>
    {active && <div className="wf-hud wf-bottom" role="toolbar" aria-label="画布操作">
      <div>
        {control("fit", "适应画布", Scan, () => flow.fitView({...viewportFit, duration: motion(260)}))}
        {control("reset-layout", "恢复模块排布", LayoutDashboard, canEditTopology ? tidy : resetModularLayout,
          canEditTopology ? locked : !Object.keys(modulePositions).length)}
      </div>
      <div>
        {control("zoom-out", "缩小", Minus, () => flow.zoomOut({duration: motion(160)}))}
        <output aria-label="画布缩放">{Math.round(zoom * 100)}%</output>
        {control("zoom-in", "放大", Plus, () => flow.zoomIn({duration: motion(160)}))}
      </div>
      <div>
        {control("undo", "撤销", Undo2, () => { resetHover(); undo(); }, !history.past.length || locked, "Ctrl+Z")}
        {control("redo", "重做", Redo2, () => { resetHover(); redo(); }, !history.future.length || locked, "Ctrl+Y")}
      </div>
      <div>{control("minimap", "小地图", MapIcon, () => setMap(value => !value))}</div>
    </div>}
    {canEditTopology && !locked && menu && <div className="wf-hud wf-menu" style={menu}>
      <Button variant="ghost" size="sm" type="button" disabled={locked} onClick={() => { setCreator({}); setMenu(null); }}><Plus size={15}/>添加节点</Button>
      <Button variant="ghost" size="sm" type="button" disabled={locked} onClick={tidy}><LayoutDashboard size={15}/>一键整理</Button>
    </div>}
    {canEditTopology && creator && !locked && <NodeCreatorPanel intent={creator} draft={draft} catalog={catalog} onChoose={add} onClose={() => setCreator(null)}/>}
    {popNode && !modal && !quickStrategy && <Popover open onOpenChange={open => { if (!open) resetHover(); }}>
      <PopoverAnchor virtualRef={popoverAnchorRef}/>
      <PopoverContent side="right" collisionPadding={12} sideOffset={10} role="tooltip"
        className={closing ? "wf-popover ds-hover-card is-closing" : "wf-popover ds-hover-card"} data-testid="formula-hover"
        onOpenAutoFocus={event => event.preventDefault()} onCloseAutoFocus={event => event.preventDefault()}
        onMouseEnter={keepPreview} onMouseLeave={leavePreview}>
        <header><b>{displayText(nameOf(popNode))}</b>{stale && <span>上次结果</span>}</header>
        <Formula source={traceFor(traces, popNode) || current?.graph_overlay?.nodes?.[popNode.id]?.hover_card}/>
        <strong>{reading(current?.graph_overlay?.nodes?.[popNode.id], traceFor(traces, popNode))}</strong>
      </PopoverContent>
    </Popover>}
    {quickStrategy && !modal && !busy && <StrategyQuickEditor
      key={`${quickStrategy.nodeId}:${quickStrategy.slot?.interface_id}`}
      anchor={quickStrategy.anchor}
      slot={quickStrategy.slot}
      nodeId={quickStrategy.nodeId}
      moduleTitle={quickStrategy.moduleTitle}
      project={project}
      scenarioSetId={scenarioSetId}
      compare={compare}
      serializePayload={serializePayload}
      locked={locked}
      onClose={() => setQuickStrategy(null)}
      onCommit={(nextProject, nextCompare) => commitProject(nextProject, nextCompare)}
      onOpenInspector={(targetNodeId, slotId, localDraft) => {
        setQuickStrategy(null);
        open(targetNodeId, slotId, localDraft);
      }}
      onNavigateParamGroup={onNavigateParamGroup}
    />}
    </div>
  </div>;
}
