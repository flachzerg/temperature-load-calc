import React from "react";
import {HoverCard, HoverCardContent, HoverCardTrigger} from "@/components/ui/hover-card";
import {Separator} from "@/components/ui/separator";

/** Keep labels and optional provenance attached to the corresponding reading. @param {object} props */
function Reading({label, value, tone = "neutral", detail}) {
  return <div className="tno-reading">
    <span>{label}{detail != null && <small>{detail}</small>}</span>
    <strong data-tone={tone}>{value}</strong>
  </div>;
}

/** Portal a read-only breakdown while leaving nested controls in their own DOM. @param {object} props */
export function TnoHoverBreakdown({title, headline, headlineTone = "amber", subtitle, rows = [], footer, children}) {
  if (!title && !rows.length) return children;
  return <HoverCard>
    <HoverCardTrigger asChild>{children}</HoverCardTrigger>
    <HoverCardContent side="right" align="start" className="tno-hover-card" data-testid="tno-hover-breakdown">
      <div className="tno-headline"><b>{title}</b><strong data-tone={headlineTone}>{headline}</strong></div>
      {subtitle && <div className="tno-subtitle">{subtitle}</div>}
      {rows.length > 0 && <><Separator/>{rows.map((row, i) => <Reading key={i} {...row}/>)}</>}
      {footer && <><Separator/><Reading {...footer}/></>}
    </HoverCardContent>
  </HoverCard>;
}
