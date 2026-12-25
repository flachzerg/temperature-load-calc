import React, {useState} from "react";
import {Badge} from "@/components/ui/badge";
import {Button} from "@/components/ui/button";
import {displayLabel} from "./fleetModel";
import {TnoHoverBreakdown} from "./TnoHoverBreakdown";

/** Expose a keyboard-accessible title and keep controls independent of line navigation. @param {object} props */
export function TnoLineCard({index, title, actions, badge, badgeTone = "cyan", active = false, modified = false,
  warning = false, breakdown, visual, controls, testId, onClick, onMouseEnter, onMouseLeave, fullVisual = false,
  fleetKey, disabled = false}) {
  const [overActions, setOverActions] = useState(false);
  const [focusActions, setFocusActions] = useState(false);
  const card = <div className="tno-line-content">
    <div className="tno-line-head">
      <span className="tno-index">{String(index).padStart(2, "0")}</span>
      {onClick ? <Button type="button" variant="ghost" size="xs" className="tno-line-title" onClick={onClick}
        disabled={disabled} aria-pressed={fleetKey != null ? active : undefined}>
        {displayLabel(title)}</Button> : <b className="tno-line-title">{displayLabel(title)}</b>}
      {fleetKey == null && badge != null && <Badge variant="outline" data-tone={badgeTone}>{displayLabel(badge)}</Badge>}
    </div>
    <div className="tno-line-body" data-full={fullVisual || !controls}>
      <div className="tno-visual">{visual}</div>
      {controls && <div className="tno-controls">{controls}</div>}
    </div>
  </div>;
  return <div className="tno-line-card" data-actions={!!actions} data-tno-line={testId || String(index)}
    data-fleet-item={fleetKey} data-disabled={disabled || undefined}
    data-active={active || undefined} data-modified={modified || undefined} data-warning={warning || undefined}
    onMouseEnter={onMouseEnter} onMouseLeave={onMouseLeave}
    onClick={!disabled && onClick ? (event => {
      const control = event.target.closest("button, a, input, [role=button], [role=switch], [tabindex], [data-cad-part], [data-cad-frame], .tno-step");
      if (!event.defaultPrevented && (!event.currentTarget.contains(control) || event.target.closest(".tno-cad-inset"))) onClick(event);
    }) : undefined}>
    {breakdown && !overActions && !focusActions ? <TnoHoverBreakdown {...breakdown}>{card}</TnoHoverBreakdown> : card}
    {actions && <div className="tno-line-actions"
      onPointerEnter={() => setOverActions(true)} onPointerLeave={() => setOverActions(false)}
      onFocus={() => setFocusActions(true)} onBlur={() => setFocusActions(false)}>{actions}</div>}
  </div>;
}
