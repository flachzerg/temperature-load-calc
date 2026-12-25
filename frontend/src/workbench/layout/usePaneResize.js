import {useLayoutEffect, useRef, useState} from "react";

const LEFT = {min: 240, max: 520, initial: 300, key: "temperature-load:workflow-left-width"};
const RIGHT = {min: 360, max: 860, initial: 440, key: "temperature-load:workflow-sidebar-width"};
const RAIL = 36;
const CENTER = 512;

/** Start with narrow rails if a dock would cover the canvas. @returns {boolean} */
export function compactWorkspace() {
  return window.innerWidth < CENTER + RAIL + RIGHT.min;
}

/** Read a width preference, retaining the default when browser storage is restricted.
 * @param {typeof LEFT} spec @returns {number} */
function readWidth(spec) {
  try {
    const saved = Number(window.localStorage.getItem(spec.key));
    if (Number.isSafeInteger(saved) && saved >= spec.min) return Math.min(saved, spec.max);
  } catch (error) {
    if (error.name !== "SecurityError") throw error;
  }
  return spec.initial;
}

/** Maintain preferences separately from the widths temporarily constrained by the viewport.
 * @param {{active:boolean, envelope:boolean, rightOpen:boolean, closeRight:Function, notify:Function}} options
 * @returns {object} */
export function usePaneResize({active, envelope, rightOpen, closeRight, notify}) {
  const workspaceRef = useRef(null);
  const [space, setSpace] = useState(() => window.innerWidth);
  const [leftClosed, setLeftClosed] = useState(compactWorkspace);
  const [widths, setWidths] = useState(() => ({left: readWidth(LEFT), right: readWidth(RIGHT)}));
  const [priority, setPriority] = useState(() => widths.right > RIGHT.initial ? "right" : "auto");
  const [dragging, setDragging] = useState(null);
  useLayoutEffect(() => {
    const root = workspaceRef.current;
    if (!active || !root) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width) setSpace(Math.floor(entry.contentRect.width));
    });
    observer.observe(root);
    return () => observer.disconnect();
  }, [active]);

  // Keep the last actively resized pane readable. Collapse the fleet before a wide results pane clips the graph.
  const budget = space - CENTER;
  const rightVisible = !envelope && rightOpen;
  const rightOverlay = rightVisible && budget < RIGHT.min + RAIL;
  const rightRail = envelope ? 0 : RAIL;
  const autoCollapsedLeft = rightVisible && (rightOverlay || budget < LEFT.min + RIGHT.min ||
    (priority === "right" && widths.right > budget - LEFT.min));
  const collapsed = leftClosed || autoCollapsedLeft;
  const leftOverlay = !collapsed && budget < LEFT.min + rightRail;
  const leftMin = collapsed || leftOverlay ? RAIL : LEFT.min;
  const rightMin = !rightVisible || rightOverlay ? rightRail : RIGHT.min;
  const leftMax = Math.min(LEFT.max, leftOverlay ? space - rightRail : budget - rightMin);
  const rightMax = Math.min(RIGHT.max, rightOverlay ? space - RAIL : budget - RAIL);
  const left = collapsed ? RAIL : Math.min(widths.left, leftMax,
    priority === "left" || !rightVisible ? Infinity : Math.max(LEFT.min, budget - widths.right));
  const right = !rightVisible ? rightRail : Math.min(widths.right, rightMax,
    rightOverlay ? Infinity : budget - (priority === "left" ? left : leftMin));

  /** Restore the left rail without discarding either stored preference. */
  function toggleLeft() {
    if (collapsed) {
      if (rightVisible && budget < LEFT.min + RIGHT.min) closeRight();
      setPriority("left");
    }
    setLeftClosed(!collapsed);
  }

  /** Bind shared pointer, reset and keyboard behavior to the inner edge.
   * @param {"left"|"right"} side @param {number} width @param {number} max @param {boolean} overlay
   * @param {boolean} closed @returns {object} */
  function pane(side, width, max, overlay, closed) {
    const spec = side === "left" ? LEFT : RIGHT;
    /** Commit a user preference only at the end of an interaction.
     * @param {number} value @param {boolean} [persist] @returns {number} */
    function resize(value, persist = true) {
      const next = Math.max(spec.min, Math.min(max, Math.round(value)));
      setPriority(side);
      setWidths(old => old[side] === next ? old : {...old, [side]: next});
      if (persist) {
        try { window.localStorage.setItem(spec.key, String(next)); }
        catch (error) {
          if (!["SecurityError", "QuotaExceededError"].includes(error.name)) throw error;
          notify("侧栏宽度未保存，" + error.message);
        }
      }
      return next;
    }
    return {side, width, max, min: spec.min, overlay, closed, resizing: dragging === side,
      resize, reset: () => resize(spec.initial), setDragging};
  }
  return {workspaceRef, collapsed, autoCollapsedLeft, toggleLeft, dragging,
    leftPane: pane("left", left, leftMax, leftOverlay, collapsed),
    rightPane: pane("right", right, rightMax, rightOverlay, !rightVisible),
    style: {"--workflow-left-width": (leftOverlay ? RAIL : left) + "px",
      "--workflow-sidebar-width": (rightOverlay ? RAIL : right) + "px"}};
}
