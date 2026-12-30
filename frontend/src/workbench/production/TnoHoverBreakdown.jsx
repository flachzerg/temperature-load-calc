import React, {useRef, useState} from "react";
import {HoverCard, HoverCardContent, HoverCardTrigger} from "@/components/ui/hover-card";
import {Separator} from "@/components/ui/separator";
import {displayLabel} from "./fleetModel";

/** Keep labels and optional provenance attached to the corresponding reading. @param {object} props */
function Reading({label, value, tone = "neutral", detail}) {
  return <div className="tno-reading">
    <span>{displayLabel(label)}{detail && <small>{displayLabel(detail)}</small>}</span>
    <strong data-tone={tone}>{displayLabel(value)}</strong>
  </div>;
}

/** Distinguish previous extrema from the current envelope and from an unrun case pack.
 * @param {object} props @returns {React.JSX.Element} */
function EnvelopeSection({envelope}) {
  const {state, count, rows} = envelope;
  const label = state === "empty" ? "未计算" : state === "stale" ? "待重算" : "已计算";
  return <section className="tno-envelope-section" data-envelope-state={state}>
    <div className="tno-envelope-heading"><b>热负荷范围</b><span>{label}</span></div>
    {state === "current" && <>
      {rows.map(row => <Reading key={row.label} {...row}/>)}
      {count != null && <div className="tno-coverage">覆盖 {count} 工况</div>}
    </>}
  </section>;
}

let lastFleetCardClickMs = 0;

/** Portal a read-only breakdown while leaving nested controls in their own DOM. @param {object} props */
export function TnoHoverBreakdown({title, headline, headlineTone = "amber", statusRows = [], rows = [], footer, envelope, disabled = false, children}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef(null);
  if (!title && !rows.length && !statusRows.length) return children;
  const effectiveOpen = open && !disabled;
  // A delayed Radix hover can fire after clicking or switching models (which remounts FleetRail);
  // suppress ghost opens briefly across remounts using a module-level click timestamp.
  return <HoverCard open={effectiveOpen} closeDelay={120} onOpenChange={next => {
    if (disabled) {
      setOpen(false);
      return;
    }
    if (next && Date.now() - lastFleetCardClickMs < 1100) return;
    setOpen(next && !!trigger.current?.getClientRects().length);
  }}>
    <HoverCardTrigger ref={trigger} asChild onClickCapture={() => { lastFleetCardClickMs = Date.now(); setOpen(false); }}>{children}</HoverCardTrigger>
    {effectiveOpen && <HoverCardContent side="right" align="start" className="tno-hover-card ds-hover-card" data-testid="tno-hover-breakdown">
      <div className="tno-headline"><b>{displayLabel(title)}</b>
        {!envelope && headline && <strong data-tone={headlineTone}>{displayLabel(headline)}</strong>}
      </div>
      {statusRows.length > 0 && <div className="tno-status-rows" data-testid="tno-hover-status">
        {statusRows.map((row, i) => <Reading key={i} {...row}/>)}
      </div>}
      {rows.length > 0 && <><Separator/>{envelope && <b className="tno-spec-heading">方案参数</b>}<div className={rows.length > 4 ? "tno-spec-grid" : undefined}>{rows.map((row, i) => <Reading key={i} {...row}/>)}</div></>}
      {footer && <><Separator/><Reading {...footer}/></>}
      {envelope && <><Separator/><EnvelopeSection envelope={envelope}/></>}
    </HoverCardContent>}
  </HoverCard>;
}
