import React from "react";

/** Display a bounded count, using the ratio only when no explicit count is supplied. @param {object} props */
export function TnoSegmentedMeter({ratio = 0, total = 10, activeCount, tone = "cyan", label}) {
  const size = Number.isFinite(total) ? Math.max(0, Math.trunc(total)) : 0;
  const count = activeCount ?? Math.round(Math.min(1, Math.max(0, ratio)) * size);
  const lit = Number.isFinite(count) ? Math.min(size, Math.max(0, Math.round(count))) : 0;
  return <div className="tno-meter" role="meter" aria-label={label} data-tone={tone}
    aria-valuemin={0} aria-valuemax={size} aria-valuenow={lit}>
    {Array.from({length: size}, (_, i) => <span key={i} data-lit={i < lit || undefined}/>)}
  </div>;
}
