import React, {useRef} from "react";

/**
 * Bauhaus horizontal splitter separating the center-top blueprint viewport and center-bottom main stage.
 * Renders a 1px hairline visual divider with a 7px invisible pointer hit zone, double-click 34% reset,
 * and keyboard ArrowUp/ArrowDown fine adjustment.
 * @param {{
 *   handle: {
 *     topRatio: number,
 *     savedTopRatio?: number,
 *     minRatio: number,
 *     maxRatio: number,
 *     defaultRatio: number,
 *     containerHeight: number,
 *     splitPreset: string,
 *     resizing: boolean,
 *     setTopRatio: (ratio: number, persist?: boolean) => number,
 *     reset: () => void,
 *     nudge: (delta: number) => void,
 *     setDragging: (active: boolean) => void,
 *   },
 *   controlsId?: string,
 *   label?: string,
 * }} props
 * @returns {React.JSX.Element}
 */
export function HorizontalSplitter({
  handle,
  controlsId = "wb-center-top-viewport",
  label = "调整蓝图与编辑区高度比例",
}) {
  const {
    topRatio,
    savedTopRatio = topRatio,
    minRatio,
    maxRatio,
    defaultRatio,
    containerHeight,
    splitPreset,
    resizing,
    previewTopRatio,
    setTopRatio,
    reset,
    nudge,
    setDragging,
  } = handle;
  const drag = useRef(null);

  /** Derive the updated vertical ratio from the initial pointer grab point without jumping.
   * Uses rAF direct CSS-var preview during move and commits React state once on pointerup.
   * @param {React.PointerEvent} event @param {boolean} persist */
  function move(event, persist) {
    const origin = drag.current;
    if (!origin || origin.id !== event.pointerId) return;
    if (event.clientY !== origin.y) origin.moved = true;
    if (!origin.moved) return;
    const height = Math.max(200, origin.height);
    const nextRatio = origin.ratio + (event.clientY - origin.y) / height;
    origin.latestRatio = nextRatio;
    if (persist) {
      if (origin.rafId) {
        cancelAnimationFrame(origin.rafId);
        origin.rafId = 0;
      }
      setTopRatio(nextRatio, true);
      return;
    }
    if (previewTopRatio) {
      if (!origin.rafId) {
        origin.rafId = requestAnimationFrame(() => {
          origin.rafId = 0;
          if (drag.current === origin) previewTopRatio(origin.latestRatio);
        });
      }
    } else {
      setTopRatio(nextRatio, false);
    }
  }

  /** Clear pointer drag capture state on completion or interruption. */
  function finish() {
    const origin = drag.current;
    if (origin?.rafId) cancelAnimationFrame(origin.rafId);
    drag.current = null;
    setDragging(false);
  }

  const pctNow = Math.round(topRatio * 100);
  const pctMin = Math.round(minRatio * 100);
  const pctMax = Math.round(maxRatio * 100);

  return (
    <div
      className="wb-horizontal-splitter"
      data-testid="center-horizontal-splitter"
      data-resizing={resizing}
      data-preset={splitPreset}
      role="separator"
      tabIndex={0}
      aria-orientation="horizontal"
      aria-valuemin={pctMin}
      aria-valuemax={pctMax}
      aria-valuenow={pctNow}
      aria-label={label}
      aria-controls={controlsId}
      onPointerDown={(event) => {
        if (event.button !== 0 || !event.isPrimary) return;
        event.preventDefault();
        event.currentTarget.focus({preventScroll: true});
        event.currentTarget.setPointerCapture(event.pointerId);
        const startRatio = splitPreset === "balanced"
          ? topRatio
          : splitPreset === "top-max"
            ? maxRatio
            : splitPreset === "top-collapsed" || splitPreset === "bottom-max"
              ? minRatio
              : savedTopRatio;
        drag.current = {
          id: event.pointerId,
          y: event.clientY,
          ratio: startRatio,
          height: containerHeight,
          moved: false,
        };
        setDragging(true);
      }}
      onPointerMove={(event) => move(event, false)}
      onPointerUp={(event) => {
        move(event, true);
        finish();
      }}
      onPointerCancel={finish}
      onLostPointerCapture={finish}
      onDoubleClick={reset}
      onKeyDown={(event) => {
        const step = event.shiftKey ? 0.01 : 0.03;
        if (event.key === "ArrowUp") {
          event.preventDefault();
          nudge(-step);
        } else if (event.key === "ArrowDown") {
          event.preventDefault();
          nudge(step);
        } else if (event.key === "Home") {
          event.preventDefault();
          setTopRatio(minRatio, true);
        } else if (event.key === "End") {
          event.preventDefault();
          setTopRatio(maxRatio, true);
        } else if (event.key === "Enter" || event.key === "0") {
          event.preventDefault();
          setTopRatio(defaultRatio, true);
        }
      }}
    />
  );
}
