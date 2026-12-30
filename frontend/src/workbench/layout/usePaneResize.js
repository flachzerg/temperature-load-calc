import {useCallback, useLayoutEffect, useRef, useState} from "react";

export const AGENT = {min: 240, max: 440, initial: 280, key: "temperature-load:workflow-agent-width"};
export const LEFT = {min: 240, max: 440, initial: 288, key: "temperature-load:workflow-left-width"};
export const RIGHT = {min: 380, max: 1040, initial: 480, widePreset: 820, key: "temperature-load:workflow-sidebar-width"};
export const RAIL = 36;
export const CENTER_MIN_W = 460;
export const AGENT_AUTO_OPEN_MIN_W = 1680;
export const CENTER_SPLIT = {
  minRatio: 0.18,
  maxRatio: 0.68,
  defaultRatio: 0.34,
  collapsedPx: 36,
  key: "temperature-load:center-top-ratio",
};

const VALID_PRESETS = new Set(["balanced", "top-collapsed", "top-max", "bottom-max"]);

/** Start with narrow rails if docks would squeeze the center workspace below CENTER_MIN_W. @returns {boolean} */
export function compactWorkspace() {
  return window.innerWidth < CENTER_MIN_W + RAIL + RAIL + RIGHT.min;
}

/** Read a width preference, retaining the default when browser storage is restricted.
 * @param {typeof AGENT | typeof LEFT | typeof RIGHT} spec @returns {number} */
function readWidth(spec) {
  try {
    const saved = Number(window.localStorage.getItem(spec.key));
    if (Number.isSafeInteger(saved) && saved >= spec.min) return Math.min(saved, spec.max);
  } catch (error) {
    if (error.name !== "SecurityError") throw error;
  }
  return spec.initial;
}

/** Read the persisted center-top ratio preference within [0.18, 0.68]. @param {number} [fallback] @returns {number} */
function readCenterTopRatio(fallback = CENTER_SPLIT.defaultRatio) {
  try {
    const raw = window.localStorage.getItem(CENTER_SPLIT.key);
    if (raw != null && raw !== "") {
      const saved = Number(raw);
      if (Number.isFinite(saved) && saved >= CENTER_SPLIT.minRatio && saved <= CENTER_SPLIT.maxRatio) {
        return saved;
      }
    }
  } catch (error) {
    if (error.name !== "SecurityError") throw error;
  }
  return clampRatio(fallback);
}

/** Clamp and round a center-top split ratio to 4 decimal places. @param {number} ratio @returns {number} */
function clampRatio(ratio) {
  const safe = Number.isFinite(ratio) ? ratio : CENTER_SPLIT.defaultRatio;
  return Math.round(Math.max(CENTER_SPLIT.minRatio, Math.min(CENTER_SPLIT.maxRatio, safe)) * 10000) / 10000;
}

/** Fit pane widths proportionally within available space without violating pane minimums.
 * @param {number} available @param {Array<{id: string, pref: number, min: number}>} openItems @param {string} priorityId */
function allocateWidths(available, openItems, priorityId) {
  const result = {};
  for (const item of openItems) result[item.id] = item.pref;
  let overflow = openItems.reduce((sum, item) => sum + item.pref, 0) - available;
  if (overflow <= 0) return result;

  // Trim non-priority panes down to their minimums first, then priority pane last.
  const ordered = [
    ...openItems.filter((item) => item.id !== priorityId),
    ...openItems.filter((item) => item.id === priorityId),
  ];
  for (const item of ordered) {
    if (overflow <= 0) break;
    const slack = Math.max(0, result[item.id] - item.min);
    const take = Math.min(slack, overflow);
    result[item.id] -= take;
    overflow -= take;
  }
  return result;
}

/** Maintain independent left sidebars (AI Assistant + Fleet Production), right pane, wide-table toggle,
 * and vertical center split while protecting CENTER_MIN_W across 1280x800 and 1440x900 viewports.
 * @param {{
 *   active: boolean,
 *   envelope: boolean,
 *   rightOpen: boolean,
 *   closeRight: Function,
 *   hasBlueprint?: boolean,
 *   notify: Function,
 * }} options
 * @returns {object} */
export function usePaneResize({active, envelope, rightOpen, closeRight, hasBlueprint = true, initialTopRatio = CENTER_SPLIT.defaultRatio, notify}) {
  const workspaceRef = useRef(null);
  const centerRef = useRef(null);
  const wideMemoryRef = useRef(null);

  const [space, setSpace] = useState(() => window.innerWidth);
  const [centerHeight, setCenterHeight] = useState(() => Math.max(360, window.innerHeight));
  const [agentClosed, setAgentClosed] = useState(() => window.innerWidth < AGENT_AUTO_OPEN_MIN_W);
  const [fleetClosed, setFleetClosed] = useState(compactWorkspace);
  const [widths, setWidths] = useState(() => ({
    agent: readWidth(AGENT),
    fleet: readWidth(LEFT),
    right: readWidth(RIGHT),
  }));
  const [priority, setPriority] = useState(() => (widths.right > RIGHT.initial ? "right" : "auto"));
  const [rightWide, setRightWide] = useState(false);
  const [topRatio, setTopRatioState] = useState(() => readCenterTopRatio(initialTopRatio));
  const [splitPreset, setSplitPresetState] = useState("balanced");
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

  useLayoutEffect(() => {
    const center = centerRef.current;
    if (!active || !center) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.height) setCenterHeight(Math.floor(entry.contentRect.height));
    });
    observer.observe(center);
    return () => observer.disconnect();
  }, [active]);

  const budget = space - CENTER_MIN_W;
  const rightVisible = !envelope && rightOpen;
  const rightRail = envelope ? 0 : RAIL;

  // Smart auto-collapse priority protects center readability (>= CENTER_MIN_W) on narrower viewports.
  const rightOverlay = rightVisible && budget < RIGHT.min + RAIL + RAIL;
  let autoCollapsedAgent = false;
  let autoCollapsedFleet = false;

  const wantAgent = !agentClosed;
  const wantFleet = !fleetClosed;
  const baseRightFloor = rightVisible && !rightOverlay ? RIGHT.min : rightRail;

  if (rightOverlay) {
    autoCollapsedAgent = wantAgent;
    autoCollapsedFleet = wantFleet;
  } else {
    if (wantAgent && wantFleet && budget < AGENT.min + LEFT.min + baseRightFloor) {
      if (priority === "agent") autoCollapsedFleet = true;
      else autoCollapsedAgent = true;
    }
    const agentStillOpen = wantAgent && !autoCollapsedAgent;
    const fleetStillOpen = wantFleet && !autoCollapsedFleet;
    const needRight = rightVisible && !rightOverlay;
    if (agentStillOpen && !fleetStillOpen && budget < AGENT.min + RAIL + baseRightFloor) {
      autoCollapsedAgent = needRight || budget < AGENT.min + RAIL + rightRail;
    } else if (fleetStillOpen && !agentStillOpen && budget < RAIL + LEFT.min + baseRightFloor) {
      autoCollapsedFleet = needRight || budget < RAIL + LEFT.min + rightRail;
    }
    // Wide right table preference auto-collapses lower-priority sidebars when needed.
    if (rightVisible && priority === "right") {
      if (wantAgent && !autoCollapsedAgent && wantFleet && !autoCollapsedFleet) {
        if (widths.right > budget - AGENT.min - LEFT.min) autoCollapsedAgent = true;
      }
      if (wantFleet && !autoCollapsedFleet && widths.right > budget - RAIL - LEFT.min) {
        autoCollapsedFleet = true;
      }
      if (wantAgent && !autoCollapsedAgent && !wantFleet && widths.right > budget - AGENT.min - RAIL) {
        autoCollapsedAgent = true;
      }
    }
  }

  const effAgentClosed = agentClosed || autoCollapsedAgent;
  const effFleetClosed = fleetClosed || autoCollapsedFleet;
  const collapsed = effAgentClosed && effFleetClosed;
  const autoCollapsedLeft = autoCollapsedAgent || autoCollapsedFleet;

  // Allocate exact non-overlay widths inside budget.
  const openItems = [];
  if (!effAgentClosed) openItems.push({id: "agent", pref: widths.agent, min: AGENT.min});
  if (!effFleetClosed) openItems.push({id: "fleet", pref: widths.fleet, min: LEFT.min});
  if (rightVisible && !rightOverlay) openItems.push({id: "right", pref: widths.right, min: RIGHT.min});

  const fixedRailTotal = (effAgentClosed ? RAIL : 0) + (effFleetClosed ? RAIL : 0) + (!rightVisible ? rightRail : 0);
  const availableForOpen = Math.max(0, budget - fixedRailTotal);
  const allocated = allocateWidths(availableForOpen, openItems, priority === "left" ? "fleet" : priority);

  const agentW = effAgentClosed ? RAIL : Math.max(AGENT.min, Math.min(AGENT.max, allocated.agent ?? widths.agent));
  const fleetW = effFleetClosed ? RAIL : Math.max(LEFT.min, Math.min(LEFT.max, allocated.fleet ?? widths.fleet));
  const rightW = !rightVisible
    ? rightRail
    : rightOverlay
      ? Math.min(RIGHT.max, Math.max(RIGHT.min, space - RAIL - RAIL))
      : Math.max(RIGHT.min, Math.min(RIGHT.max, allocated.right ?? widths.right));

  const agentMax = Math.min(
    AGENT.max,
    Math.max(AGENT.min, budget - (effFleetClosed ? RAIL : LEFT.min) - baseRightFloor),
  );
  const fleetMax = Math.min(
    LEFT.max,
    Math.max(LEFT.min, budget - (effAgentClosed ? RAIL : AGENT.min) - baseRightFloor),
  );
  const rightMax = Math.min(
    RIGHT.max,
    rightOverlay ? space - RAIL - RAIL : Math.max(RIGHT.min, budget - RAIL - RAIL),
  );

  /** Restore or collapse the AI Assistant sidebar independently. */
  const toggleAgent = useCallback(() => {
    if (effAgentClosed) {
      if (rightWide) {
        wideMemoryRef.current = null;
        setRightWide(false);
      }
      if (rightVisible && budget < AGENT.min + RAIL + RIGHT.min) closeRight();
      setPriority("agent");
      setAgentClosed(false);
    } else {
      setAgentClosed(true);
    }
  }, [effAgentClosed, rightWide, rightVisible, budget, closeRight]);

  /** Restore or collapse the Fleet / Production sidebar independently. */
  const toggleFleet = useCallback(() => {
    if (effFleetClosed) {
      if (rightWide) {
        wideMemoryRef.current = null;
        setRightWide(false);
      }
      if (rightVisible && budget < RAIL + LEFT.min + RIGHT.min) closeRight();
      setPriority("fleet");
      setFleetClosed(false);
    } else {
      setFleetClosed(true);
    }
  }, [effFleetClosed, rightWide, rightVisible, budget, closeRight]);

  /** Expand the right pane to wide-table preset (<= 820px, preserving center >= 460px) or restore exact prior state. */
  const toggleRightWide = useCallback(() => {
    if (rightWide && wideMemoryRef.current) {
      const saved = wideMemoryRef.current;
      wideMemoryRef.current = null;
      setRightWide(false);
      setWidths((old) => ({...old, right: saved.width}));
      setAgentClosed(saved.agentClosed);
      setFleetClosed(saved.fleetClosed);
      setPriority(saved.priority);
      return;
    }
    wideMemoryRef.current = {
      width: widths.right,
      agentClosed,
      fleetClosed,
      priority,
    };
    const target = Math.max(RIGHT.min, Math.min(RIGHT.widePreset, RIGHT.max, budget - RAIL - RAIL));
    if (budget - target < AGENT.min + LEFT.min) setAgentClosed(true);
    if (budget - target < RAIL + LEFT.min) setFleetClosed(true);
    setPriority("right");
    setWidths((old) => ({...old, right: Math.round(target)}));
    setRightWide(true);
  }, [rightWide, widths.right, agentClosed, fleetClosed, priority, budget]);

  /** Commit center-top ratio within [0.18, 0.68] and optionally persist to localStorage.
   * @param {number} value @param {boolean} [persist] @returns {number} */
  const setTopRatio = useCallback((value, persist = true) => {
    const next = clampRatio(value);
    setTopRatioState(next);
    setSplitPresetState("balanced");
    if (persist) {
      try {
        window.localStorage.setItem(CENTER_SPLIT.key, String(next));
      } catch (error) {
        if (!["SecurityError", "QuotaExceededError"].includes(error.name)) throw error;
        notify?.("视口高度比例未保存，" + error.message);
      }
    }
    return next;
  }, [notify]);

  /** Switch center vertical split preset cleanly. @param {"balanced"|"top-collapsed"|"top-max"|"bottom-max"} preset */
  const setSplitPreset = useCallback((preset) => {
    if (!VALID_PRESETS.has(preset)) return;
    setSplitPresetState(preset);
  }, []);

  /** Reset vertical split back to balanced default layout. */
  const resetSplit = useCallback(() => {
    setTopRatio(initialTopRatio, true);
  }, [initialTopRatio, setTopRatio]);

  /** Nudge vertical split ratio by a signed delta (for keyboard navigation). @param {number} delta */
  const nudgeSplit = useCallback((delta) => {
    const base = splitPreset === "top-max" ? CENTER_SPLIT.maxRatio : topRatio;
    setTopRatio(base + delta, true);
  }, [splitPreset, topRatio, setTopRatio]);

  const effectiveTopRatio = !hasBlueprint || splitPreset === "bottom-max"
    ? 0
    : splitPreset === "top-collapsed"
      ? (centerHeight > 0 ? CENTER_SPLIT.collapsedPx / centerHeight : 0)
      : splitPreset === "top-max"
        ? CENTER_SPLIT.maxRatio
        : topRatio;

  const topHeightPx = !hasBlueprint || splitPreset === "bottom-max"
    ? 0
    : splitPreset === "top-collapsed"
      ? CENTER_SPLIT.collapsedPx
      : Math.round(centerHeight * effectiveTopRatio);

  const centerTopCssValue = !hasBlueprint || splitPreset === "bottom-max"
    ? "0px"
    : splitPreset === "top-collapsed"
      ? `${CENTER_SPLIT.collapsedPx}px`
      : centerHeight > 0
        ? `${topHeightPx}px`
        : `${(effectiveTopRatio * 100).toFixed(2)}%`;

  const setSplitDragging = useCallback((activeDrag) => {
    setDragging(activeDrag ? "center-split" : null);
  }, []);

  /** Preview center-top split height directly via CSS custom property during pointer drag (zero React re-renders).
   * @param {number} value @returns {number} */
  const previewTopRatio = useCallback((value) => {
    const next = clampRatio(value);
    const root = workspaceRef.current;
    if (root && hasBlueprint) {
      const px = Math.round(centerHeight * next);
      root.style.setProperty("--wb-center-top-h", centerHeight > 0 ? `${px}px` : `${(next * 100).toFixed(2)}%`);
    }
    return next;
  }, [centerHeight, hasBlueprint]);

  const splitHandle = {
    topRatio: effectiveTopRatio,
    savedTopRatio: topRatio,
    minRatio: CENTER_SPLIT.minRatio,
    maxRatio: CENTER_SPLIT.maxRatio,
    defaultRatio: CENTER_SPLIT.defaultRatio,
    containerHeight: centerHeight,
    splitPreset,
    resizing: dragging === "center-split",
    previewTopRatio,
    setTopRatio,
    setSplitPreset,
    reset: resetSplit,
    nudge: nudgeSplit,
    setDragging: setSplitDragging,
  };

  const centerSplit = {
    topRatio,
    effectiveTopRatio,
    splitPreset,
    centerHeight,
    topHeightPx,
    cssHeight: centerTopCssValue,
    hasBlueprint,
    resizing: dragging === "center-split",
    setTopRatio,
    setSplitPreset,
    reset: resetSplit,
    nudge: nudgeSplit,
    splitHandle,
  };

  /** Bind shared pointer, reset, and keyboard resize behavior to one sidebar pane.
   * @param {"agent"|"fleet"|"right"} id @param {"left"|"right"} side @param {object} spec
   * @param {number} width @param {number} max @param {boolean} overlay @param {boolean} closed */
  function makePane(id, side, spec, width, max, overlay, closed) {
    /** Commit a user width preference for one pane.
     * @param {number} value @param {boolean} [persist] @returns {number} */
    function resize(value, persist = true) {
      const next = Math.max(spec.min, Math.min(max, Math.round(value)));
      if (id === "right" && rightWide) {
        wideMemoryRef.current = null;
        setRightWide(false);
      }
      setPriority(id);
      setWidths((old) => (old[id] === next ? old : {...old, [id]: next}));
      if (persist) {
        try {
          window.localStorage.setItem(spec.key, String(next));
        } catch (error) {
          if (!["SecurityError", "QuotaExceededError"].includes(error.name)) throw error;
          notify?.("侧栏宽度未保存，" + error.message);
        }
      }
      return next;
    }
    /** Preview a sidebar width directly via CSS custom properties during pointer drag (zero React re-renders).
     * @param {number} value @returns {number} */
    function previewResize(value) {
      const next = Math.max(spec.min, Math.min(max, Math.round(value)));
      const root = workspaceRef.current;
      if (root) {
        if (id === "agent") {
          root.style.setProperty("--workflow-agent-width", next + "px");
          root.style.setProperty("--workflow-left-width", (next + fleetW) + "px");
        } else if (id === "fleet") {
          root.style.setProperty("--workflow-fleet-width", next + "px");
          root.style.setProperty("--workflow-left-width", (agentW + next) + "px");
        } else if (id === "right" && !overlay) {
          root.style.setProperty("--workflow-sidebar-width", next + "px");
        }
      }
      return next;
    }
    return {
      id,
      side,
      width,
      max,
      min: spec.min,
      overlay,
      closed,
      resizing: dragging === id,
      previewResize,
      resize,
      reset: () => resize(spec.initial),
      setDragging,
    };
  }

  const agentPane = makePane("agent", "left", AGENT, agentW, agentMax, false, effAgentClosed);
  const fleetPane = makePane("fleet", "left", LEFT, fleetW, fleetMax, false, effFleetClosed);
  const rightPane = makePane("right", "right", RIGHT, rightW, rightMax, rightOverlay, !rightVisible);
  const leftTotalWidth = agentW + fleetW;

  return {
    workspaceRef,
    centerRef,
    collapsed,
    autoCollapsedLeft,
    toggleLeft: toggleFleet,
    toggleAgent,
    toggleFleet,
    rightWide,
    toggleRightWide,
    dragging,
    centerSplit,
    splitHandle,
    agentPane,
    fleetPane,
    leftPane: fleetPane,
    rightPane,
    style: {
      "--workflow-agent-width": agentW + "px",
      "--workflow-fleet-width": fleetW + "px",
      "--workflow-left-width": leftTotalWidth + "px",
      "--workflow-sidebar-width": (rightOverlay ? RAIL : rightW) + "px",
      "--wb-center-top-h": centerTopCssValue,
    },
  };
}
