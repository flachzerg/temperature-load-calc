import React from "react";
import {Badge} from "@/components/ui/badge";
import {Button} from "@/components/ui/button";
import {TnoHoverBreakdown} from "./TnoHoverBreakdown";

/** Expose a keyboard-accessible title and keep controls independent of line navigation. @param {object} props */
export function TnoLineCard({index, title, subtitle, badge, badgeTone = "cyan", active = false, modified = false,
  warning = false, breakdown, visual, controls, testId, onClick, onMouseEnter, onMouseLeave, fullVisual = false,
  fleetKey, disabled = false}) {
  const card = <div className="tno-line-card" data-tno-line={testId || String(index)}
    data-fleet-item={fleetKey} data-disabled={disabled || undefined}
    data-active={active || undefined} data-modified={modified || undefined} data-warning={warning || undefined}
    onMouseEnter={onMouseEnter} onMouseLeave={onMouseLeave}
    onClick={!disabled && onClick ? (event => {
      const control = event.target.closest("button, a, input, [role=button], [role=switch], [tabindex], [data-cad-part], [data-cad-frame], .tno-step");
      if (!event.defaultPrevented && !event.currentTarget.contains(control)) onClick(event);
    }) : undefined}>
    <div className="tno-line-head">
      <span className="tno-index">{String(index).padStart(2, "0")}</span>
      {onClick ? <Button type="button" variant="ghost" size="xs" className="tno-line-title" onClick={onClick}
        disabled={disabled} title={title} aria-pressed={fleetKey != null ? active : undefined}>
        {title}</Button> : <b className="tno-line-title">{title}</b>}
      {badge != null && <Badge variant="outline" data-tone={badgeTone}>{badge}</Badge>}
    </div>
    {subtitle && <div className="tno-subtitle">{subtitle}</div>}
    <div className="tno-line-body" data-full={fullVisual || !controls}>
      <div className="tno-visual">{visual}</div>
      {controls && <div className="tno-controls">{controls}</div>}
    </div>
  </div>;
  return breakdown ? <TnoHoverBreakdown {...breakdown}>{card}</TnoHoverBreakdown> : card;
}
