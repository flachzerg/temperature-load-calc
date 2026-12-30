import React, {useEffect, useRef, useState} from "react";
import {PanelLeftClose, PanelLeftOpen} from "lucide-react";
import {Button} from "../../design-system/index.js";
import {AppTooltip} from "../ui/AppTooltip";

/**
 * Single independent, collapsible, resizable sidebar slot inside the left dock group.
 * Keeps its body mounted when collapsed so chat history, search queries, and scroll offsets persist.
 * @param {{
 *   slot: {
 *     id: string,
 *     title: string,
 *     icon: React.ComponentType<{size?: number, className?: string}>,
 *     pane: object,
 *     onToggle: () => void,
 *     testId?: string,
 *     toggleTestId?: string,
 *     resizeTestId?: string,
 *     ariaLabel?: string,
 *     collapseLabel?: string,
 *     expandLabel?: string,
 *     shortcut?: string,
 *     bodyClassName?: string,
 *     bodyTestId?: string,
 *     renderContent: () => React.ReactNode,
 *   },
 * }} props
 * @returns {React.JSX.Element}
 */
function SidebarSlot({slot}) {
  const {
    id,
    title,
    icon: Icon,
    pane,
    onToggle,
    testId,
    toggleTestId,
    resizeTestId,
    ariaLabel = title,
    collapseLabel = `收起${title}`,
    expandLabel = `展开${title}`,
    shortcut,
    bodyClassName = "",
    bodyTestId,
    renderContent,
  } = slot;

  const {width, min, max, overlay, closed, resizing, previewResize, resize, reset, setDragging} = pane;
  const drag = useRef(null);
  const paneDomId = `wb-sidebar-slot-${id}`;
  // Lazy-mount collapsed slots (e.g. AI Assistant at 1440px) so hidden trees incur zero startup/edit cost,
  // while keeping mounted state alive after first open so chat/search context persists across collapse toggles.
  const [everOpened, setEverOpened] = useState(!closed);
  useEffect(() => {
    if (!closed && !everOpened) setEverOpened(true);
  }, [closed, everOpened]);

  /** Derive updated width from the pointer grab point with rAF CSS-var preview during move and single commit on release.
   * @param {React.PointerEvent} event @param {boolean} persist */
  function handleMove(event, persist) {
    const origin = drag.current;
    if (!origin || origin.id !== event.pointerId) return;
    if (event.clientX !== origin.x) origin.moved = true;
    if (!origin.moved) return;
    const nextWidth = origin.width + (event.clientX - origin.x);
    origin.latestWidth = nextWidth;
    if (persist) {
      if (origin.rafId) {
        cancelAnimationFrame(origin.rafId);
        origin.rafId = 0;
      }
      resize(nextWidth, true);
      return;
    }
    if (previewResize) {
      if (!origin.rafId) {
        origin.rafId = requestAnimationFrame(() => {
          origin.rafId = 0;
          if (drag.current === origin) previewResize(origin.latestWidth);
        });
      }
    } else {
      resize(nextWidth, false);
    }
  }

  /** Clear active drag capture state on release or interruption. */
  function handleFinish() {
    const origin = drag.current;
    if (origin?.rafId) cancelAnimationFrame(origin.rafId);
    drag.current = null;
    setDragging(null);
  }

  const slotWidthCss = closed
    ? undefined
    : id === "agent"
      ? `var(--workflow-agent-width, ${width}px)`
      : id === "fleet"
        ? `var(--workflow-fleet-width, ${width}px)`
        : width;

  return (
    <aside
      id={paneDomId}
      className="wb-sidebar-slot"
      data-slot-id={id}
      data-testid={testId || `sidebar-slot-${id}`}
      data-collapsed={closed}
      data-overlay={overlay || undefined}
      data-resizing={resizing || undefined}
      aria-label={ariaLabel}
      style={{width: slotWidthCss}}
    >
      {closed ? (
        <div className="wb-sidebar-slot-rail">
          <AppTooltip label={expandLabel} shortcut={shortcut} side="right">
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="wb-sidebar-slot-rail-btn"
              data-testid={toggleTestId || `toggle-${id}-rail`}
              aria-expanded={false}
              aria-label={expandLabel}
              onClick={onToggle}
            >
              <PanelLeftOpen size={14}/>
            </Button>
          </AppTooltip>
          <AppTooltip label={expandLabel} side="right">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="wb-sidebar-slot-rail-tab"
              aria-label={title}
              aria-expanded={false}
              onClick={onToggle}
            >
              <Icon size={14}/>
              <span className="wb-sidebar-slot-rail-label">{title}</span>
            </Button>
          </AppTooltip>
        </div>
      ) : (
        <header className="wb-sidebar-slot-header">
          <div className="wb-sidebar-slot-title">
            <Icon size={14} className="wb-sidebar-slot-icon"/>
            <span>{title}</span>
          </div>
          <AppTooltip label={collapseLabel} shortcut={shortcut} side="bottom">
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="wb-sidebar-slot-collapse"
              data-testid={toggleTestId || `toggle-${id}-rail`}
              aria-expanded={true}
              aria-label={collapseLabel}
              onClick={onToggle}
            >
              <PanelLeftClose size={14}/>
            </Button>
          </AppTooltip>
        </header>
      )}

      <div
        className={`wb-sidebar-slot-body ${bodyClassName}`.trim()}
        data-sidebar-body={id}
        data-testid={bodyTestId}
        hidden={closed}
      >
        {(slot.eagerMount || everOpened || !closed) ? renderContent() : null}
      </div>

      {!closed && max >= min && (
        <div
          className="wb-sidebar-slot-resize"
          data-testid={resizeTestId || `workflow-${id}-resize`}
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-valuemin={min}
          aria-valuemax={max}
          aria-valuenow={width}
          aria-label={`调整${title}宽度`}
          aria-controls={paneDomId}
          onPointerDown={(event) => {
            if (event.button !== 0 || !event.isPrimary) return;
            event.preventDefault();
            event.currentTarget.focus({preventScroll: true});
            event.currentTarget.setPointerCapture(event.pointerId);
            drag.current = {id: event.pointerId, x: event.clientX, width, moved: false};
            setDragging(id);
          }}
          onPointerMove={(event) => handleMove(event, false)}
          onPointerUp={(event) => {
            handleMove(event, true);
            handleFinish();
          }}
          onPointerCancel={handleFinish}
          onLostPointerCapture={handleFinish}
          onDoubleClick={reset}
          onKeyDown={(event) => {
            const targets = {
              ArrowLeft: width - 24,
              ArrowRight: width + 24,
              Home: min,
              End: max,
            };
            if (!Object.hasOwn(targets, event.key)) return;
            event.preventDefault();
            resize(targets[event.key]);
          }}
        />
      )}
    </aside>
  );
}

/**
 * Declarative left dock region hosting an ordered list of independent, collapsible sidebars.
 * Lays the foundation for future composable sidebars separated by crisp 1px hairlines.
 * @param {{
 *   slots: Array<object>,
 *   testId?: string,
 *   ariaLabel?: string,
 *   collapsed?: boolean,
 * }} props
 * @returns {React.JSX.Element}
 */
export function LeftSidebarDock({
  slots,
  testId = "workbench-left-pane",
  ariaLabel = "AI 助手与机型生产线侧栏",
  collapsed = false,
}) {
  return (
    <div
      id="workflow-left-pane"
      className="wb-left-dock-group"
      data-testid={testId}
      data-collapsed={collapsed}
      role="region"
      aria-label={ariaLabel}
    >
      {slots.map((slot) => (
        <SidebarSlot key={slot.id} slot={slot}/>
      ))}
    </div>
  );
}
