import React, {useLayoutEffect, useRef, useState} from "react";
import "./tabs-bar.css";

/**
 * Measure the currently active tab element inside a container and expose smooth sliding coordinates.
 * Suppresses animation on the first paint so initial layout never flashes.
 * @param {React.RefObject<HTMLElement>} containerRef
 * @param {string} activeKey
 * @returns {{style: object, ready: boolean, animated: boolean}}
 */
export function useSlidingIndicator(containerRef, activeKey) {
  const [box, setBox] = useState(null);
  const [animated, setAnimated] = useState(false);
  const initialized = useRef(false);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    /** Read the active tab's offset inside its positioned parent. */
    function measure() {
      const target = container.querySelector('[aria-selected="true"], [aria-pressed="true"]');
      if (!target) {
        setBox(null);
        return;
      }
      setBox({
        left: target.offsetLeft,
        top: target.offsetTop,
        width: target.offsetWidth,
        height: target.offsetHeight,
      });
    }

    measure();
    if (!initialized.current) {
      initialized.current = true;
      const frame = requestAnimationFrame(() => setAnimated(true));
      const observer = new ResizeObserver(measure);
      observer.observe(container);
      return () => {
        cancelAnimationFrame(frame);
        observer.disconnect();
      };
    }

    const observer = new ResizeObserver(measure);
    observer.observe(container);
    return () => observer.disconnect();
  }, [containerRef, activeKey]);

  const style = box
    ? {
        transform: `translate3d(${box.left}px, 0, 0)`,
        width: `${box.width}px`,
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
  const {style, animated} = useSlidingIndicator(ref, activeKey);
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
