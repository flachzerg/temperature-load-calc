import React, {useRef} from "react";

/** Keep children mounted while collapsing. Both separators follow the pointer along the screen X axis.
 * @param {{pane:object, children:React.ReactNode, hidden?:boolean}} props @returns {React.JSX.Element} */
export function ResizableWorkbenchPane({pane, children, hidden = false}) {
  const {side, width, min, max, overlay, closed, resizing, resize, reset, setDragging} = pane;
  const left = side === "left";
  const sign = left ? 1 : -1;
  const drag = useRef(null);
  /** Derive the width from the original grab point so the 11px hit area never causes a jump.
   * @param {React.PointerEvent} event @param {boolean} persist */
  function move(event, persist) {
    const origin = drag.current;
    if (!origin || origin.id !== event.pointerId) return;
    if (event.clientX !== origin.x) origin.moved = true;
    if (origin.moved) resize(origin.width + sign * (event.clientX - origin.x), persist);
  }
  /** Release capture state for both completed and interrupted gestures. */
  function finish() {
    drag.current = null;
    setDragging(null);
  }
  return <div className="workflow-pane" data-side={side} data-overlay={overlay} data-resizing={resizing}
    hidden={hidden} style={overlay ? {width} : undefined}>
    {children}
    {!closed && max >= min && <div className="workflow-pane-resize"
      data-testid={left ? "workflow-left-resize" : "workflow-sidebar-resize"}
      role="separator" tabIndex={0} aria-orientation="vertical" aria-valuemin={min} aria-valuemax={max}
      aria-valuenow={width} aria-label={left ? "调整左侧机型栏宽度" : "调整右侧结果栏宽度"}
      aria-controls={left ? "workflow-left-pane" : "workflow-sidebar-pane"}
      onPointerDown={event => {
        if (event.button !== 0 || !event.isPrimary) return;
        event.preventDefault();
        event.currentTarget.focus({preventScroll: true});
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = {id: event.pointerId, x: event.clientX, width, moved: false};
        setDragging(side);
      }}
      onPointerMove={event => move(event, false)}
      onPointerUp={event => { move(event, true); finish(); }}
      onPointerCancel={finish} onLostPointerCapture={finish}
      onDoubleClick={reset}
      onKeyDown={event => {
        const targets = {ArrowLeft: width - sign * 24, ArrowRight: width + sign * 24,
          Home: left ? min : max, End: left ? max : min};
        if (!Object.hasOwn(targets, event.key)) return;
        event.preventDefault();
        resize(targets[event.key]);
      }}/>}
  </div>;
}
