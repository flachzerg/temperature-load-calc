import React from "react";

/** Draw one indexed cell per slot, with a textual count for assistive technology. @param {object} props */
export function TnoSlotGrid({total = 15, active = 0, columns = 5, tone = "cyan", label}) {
  const size = Number.isFinite(total) ? Math.max(0, Math.trunc(total)) : 0;
  const lit = Number.isFinite(active) ? Math.min(size, Math.max(0, Math.trunc(active))) : 0;
  return <div className="tno-slots" data-tone={tone} role="img" aria-label={[label, lit + " / " + size].join(" ")}
    style={{"--slot-columns": Math.max(1, Math.trunc(columns) || 1)}}>
    {Array.from({length: size}, (_, i) => <span key={i} data-lit={i < lit || undefined}/>)}
  </div>;
}
