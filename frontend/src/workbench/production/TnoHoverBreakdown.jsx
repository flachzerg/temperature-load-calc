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
    <div className="tno-envelope-heading"><b>包线负荷范围</b><span>{label}</span></div>
    {state === "current" && <>
      {rows.map(row => <Reading key={row.label} {...row}/>)}
      {count != null && <div className="tno-coverage">覆盖 {count} 工况</div>}
    </>}
  </section>;
}

/** Portal a read-only breakdown while leaving nested controls in their own DOM. @param {object} props */
export function TnoHoverBreakdown({title, headline, headlineTone = "amber", rows = [], footer, envelope, children}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef(null);
  if (!title && !rows.length) return children;
  // A delayed Radix hover can fire after the user has already left the fleet page.
  return <HoverCard open={open} onOpenChange={next => setOpen(next && !!trigger.current?.getClientRects().length)}>
    <HoverCardTrigger ref={trigger} asChild onClickCapture={() => setOpen(false)}>{children}</HoverCardTrigger>
    <HoverCardContent side="right" align="start" className="tno-hover-card ds-hover-card" data-testid="tno-hover-breakdown">
      <div className="tno-headline"><b>{displayLabel(title)}</b>
        {!envelope && headline && <strong data-tone={headlineTone}>{displayLabel(headline)}</strong>}
      </div>
      {rows.length > 0 && <><Separator/>{envelope && <b className="tno-spec-heading">构型规格</b>}{rows.map((row, i) => <Reading key={i} {...row}/>)}</>}
      {footer && <><Separator/><Reading {...footer}/></>}
      {envelope && <><Separator/><EnvelopeSection envelope={envelope}/></>}
    </HoverCardContent>
  </HoverCard>;
}
