import React, {useLayoutEffect, useRef, useState} from "react";
import "./tabs-bar.css";

/**
 * Measure the currently active tab element inside a container and expose smooth sliding coordinates.
 * Suppresses animation on the first paint so initial layout never flashes.
 * @param {React.RefObject<HTMLElement>} containerRef
 * @param {string} activeKey
 * @returns {{style: object, ready: boolean, animated: boolean}}
 */
export function useSlidingIndicator(containerRef, activeKey, {matchVertical = true} = {}) {
  const [box, setBox] = useState(null);
  const [animated, setAnimated] = useState(false);

  useLayoutEffect(() => {
    const frame = requestAnimationFrame(() => setAnimated(true));
    return () => cancelAnimationFrame(frame);
  }, []);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    /** Read the active tab's offset inside its positioned parent. */
    function measure() {
      const target = container.querySelector(':scope > :is([aria-selected="true"], [aria-pressed="true"], [data-state="active"], [data-state="on"])');
      if (!target || (target.offsetWidth === 0 && target.offsetHeight === 0)) {
        setBox(null);
        return;
      }
      const {offsetLeft: left, offsetTop: top, offsetWidth: width, offsetHeight: height} = target;
      setBox(previous =>
        previous?.left === left &&
        previous.top === top &&
        previous.width === width &&
        previous.height === height
          ? previous
          : {left, top, width, height},
      );
    }

    measure();
    let disposed = false;
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    // A label or count change can move the active tab without resizing the bar.
    for (const tab of container.querySelectorAll(":scope > :not(.wf-sliding-indicator)")) observer.observe(tab);
    document.fonts?.ready?.then(() => { if (!disposed) measure(); });
    return () => { disposed = true; observer.disconnect(); };
  }, [containerRef, activeKey]);

  const style = box
    ? {
        transform: `translate3d(${box.left}px, ${matchVertical ? box.top : 0}px, 0)`,
        width: `${box.width}px`,
        ...(matchVertical ? {height: `${box.height}px`} : {}),
        opacity: 1,
      }
    : {opacity: 0};
  return {style, ready: Boolean(box), animated};
}

/**
 * Wrap any horizontal tab or segmented button bar with a gliding active indicator.
 * @param {object} props
 */
export function SlidingTabContainer({
  as: Tag = "div",
  activeKey,
  variant = "underline",
  className = "",
  children,
  ...rest
}) {
  const ref = useRef(null);
  const {style, animated} = useSlidingIndicator(ref, activeKey, {matchVertical: variant !== "underline"});
  return (
    <Tag
      ref={ref}
      className={`wf-sliding-tabs is-${variant} ${animated ? "is-animated" : ""} ${className}`.trim()}
      {...rest}
    >
      <span className="wf-sliding-indicator" style={style} aria-hidden="true"/>
      {children}
    </Tag>
  );
}
