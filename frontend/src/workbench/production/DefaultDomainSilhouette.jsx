import React from "react";

/** Draw a manifest-driven CAD wireframe variant (enclosure, layered stack, or condition waveform). @param {object} props */
export function DefaultDomainSilhouette({preset, rows, variant = "chassis"}) {
  const ports = Math.min(12, preset?.node_catalog?.length ?? preset?.default_project?.workflow?.nodes?.length ?? 0);
  const modules = Math.min(8, rows?.length ?? preset?.entity_schemas?.length ?? 0);
  if (variant === "stack") {
    const count = Math.max(2, Math.min(6, modules || 3));
    const totalW = 92;
    const gap = 3;
    const w = (totalW - gap * (count - 1)) / count;
    return <svg className="tno-chassis" viewBox="0 0 150 104" aria-hidden="true" fill="none"
      stroke="currentColor" strokeWidth="1" strokeLinejoin="round" strokeLinecap="round">
      <path opacity=".42" strokeDasharray="4 3" d="M10 18h130M10 86h130M75 8v88"/>
      {Array.from({length: count}, (_, i) => {
        const x = 28 + i * (w + gap);
        const odd = i % 2 === 1;
        return <g key={i} opacity={rows?.[i]?.enabled === false ? .35 : 1}>
          <rect x={x} y="22" width={w} height="60" fill={odd ? "#28d7b820" : "#0b2430"} stroke={odd ? "var(--tno-cyan)" : "currentColor"}/>
          {odd && <path opacity=".65" d={`M${x + 3} 30l${w - 6} 12M${x + 3} 48l${w - 6} 12M${x + 3} 66l${w - 6} 12`}/>}
        </g>;
      })}
      <path stroke="var(--tno-cyan)" d="M12 52h12m-4-4 4 4-4 4M126 52h12m-4-4 4 4-4 4"/>
    </svg>;
  }
  if (variant === "wave") {
    const count = Math.max(2, Math.min(6, modules || 3));
    return <svg className="tno-chassis" viewBox="0 0 150 104" aria-hidden="true" fill="none"
      stroke="currentColor" strokeWidth="1" strokeLinejoin="round" strokeLinecap="round">
      <path opacity=".4" strokeDasharray="3 3" d="M18 24h116M18 52h116M18 80h116"/>
      <path d="M18 14v70h118"/>
      <path stroke="var(--tno-cyan)" strokeWidth="1.4" d="M24 72 C46 72 54 28 76 34 C98 40 106 62 128 24"/>
      {Array.from({length: count}, (_, i) => {
        const cx = 30 + (i / Math.max(1, count - 1)) * 94;
        const cy = 70 - (i % 2 === 0 ? 12 + i * 7 : 38 - i * 3);
        return <circle key={i} cx={cx} cy={cy} r="3" fill="#071820" stroke="var(--tno-cyan)" strokeWidth="1.2"/>;
      })}
    </svg>;
  }
  const pitch = 40 / Math.max(1, modules);
  return <svg className="tno-chassis" viewBox="0 0 150 104" aria-hidden="true" fill="none"
    stroke="currentColor" strokeWidth="1" strokeLinejoin="round" strokeLinecap="round">
    <path opacity=".48" strokeDasharray="4 3" d="M6 49h138M76 4v96M8 85l55-32h73"/>
    <path opacity=".7" d="M17 82v13m72-13v13M14 91h78M14 94l6-6m66 6 6-6M95 85l42-24m-43 21 3 6m37-30 4 6"/>
    <path fill="#122f39" d="M17 31 57 8h72L89 31Z"/>
    <path fill="#0b2029" d="M89 31 129 8v51L89 82Z"/>
    <path fill="#071820" d="M17 31h72v51H17Z"/>
    <path d="M20 34h66v45H20ZM24 36v41m58-41v41M22 84h9m44 0h9"/>
    <g opacity=".75">{Array.from({length: 9}, (_, i) => <path key={i}
      d={`M${32 + i * 6} 27l25-14m${39 - i * 2} ${22 - i * 2.3}v37`}/>)}</g>
    <g transform="translate(27 37)">{Array.from({length: modules}, (_, i) =>
      <g key={i} transform={`translate(0 ${i * pitch})`} opacity={rows?.[i]?.enabled === false ? .35 : 1}>
        <rect width="40" height={pitch - 1.6} rx=".8"/>
        <path d={`M4 ${(pitch - 1.6) / 2}h17m5 0h3`}/>
        <circle cx="35" cy={(pitch - 1.6) / 2} r="1" fill="var(--tno-cyan)" stroke="none"/>
      </g>)}</g>
    <g stroke="var(--tno-cyan)">{Array.from({length: ports}, (_, i) =>
      <circle key={i} cx={72 + (i % 2) * 6} cy={40 + Math.floor(i / 2) * 6.5} r="1.85"/>)}</g>
  </svg>;
}
