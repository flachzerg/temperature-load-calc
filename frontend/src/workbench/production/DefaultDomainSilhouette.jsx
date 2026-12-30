import React from "react";

/** Draw a finned enclosure on three isometric planes, with a port for each visible graph node. @param {object} props */
export function DefaultDomainSilhouette({preset}) {
  const nodes = preset?.default_project?.workflow?.nodes ?? preset?.workflow?.nodes ?? preset?.node_catalog;
  const ports = Math.max(1, Math.min(6, nodes?.length ?? 4));
  return <svg className="tno-chassis" viewBox="0 0 224 128" aria-hidden="true" fill="none"
    stroke="var(--wb-blueprint-ink)" strokeOpacity="0.65" strokeWidth="0.9" strokeLinejoin="round" strokeLinecap="round">
    <g stroke="var(--wb-blueprint-ink)" strokeOpacity="0.45" strokeWidth="0.7" strokeDasharray="12 3 2 3">
      <path vectorEffect="non-scaling-stroke" d="M34 92 190 2M33 18 191 109M112 2v124"/>
    </g>
    <g stroke="var(--wb-blueprint-ink)" strokeOpacity="1" strokeWidth="1.6">
      <path vectorEffect="non-scaling-stroke" d="M48 46 116 6.76 176 41.38V81.38L108 120.62 48 86Z"/>
      <path vectorEffect="non-scaling-stroke" d="M48 46 108 80.62 176 41.38M108 80.62v40"/>
    </g>
    <g transform="matrix(1 .577 1 -.577 48 46)">
      <rect x="4" y="4" width="52" height="60" rx="2"/>
      {[[7, 7], [53, 7], [7, 61], [53, 61], [30, 7], [30, 61]].map(([x, y]) =>
        <circle key={x + "-" + y} cx={x} cy={y} r="1.35"/>)}
      {Array.from({length: 8}, (_, i) => <rect key={i} x="12" y={12 + 3 * i} width="22" height="1.2" rx=".6"/>)}
      <path d="M36 41h14v15H36zM39 45h8m-8 4h8m-8 3h4"/>
    </g>
    <g transform="matrix(1 -.577 0 1 108 80.62)">
      <rect x="3" y="3" width="62" height="33" rx="2"/>
      {Array.from({length: 12}, (_, i) => <path key={i} transform={`translate(${5 + i * 5} 5)`}
        d="M0 27V0l3 3v26l-3-2M3 3h2"/>)}
      <path d="M0 37h68l5 3H5l-5-3M5 40v2h68v-2M9 38.5h5m44 0h5"/>
    </g>
    <g transform="matrix(1 .577 0 1 48 46)">
      <rect x="3" y="3" width="54" height="34" rx="2"/>
      <path d="M9 8h18v10H9zM33 8h18v10H33zM12 11h12m-12 3h8m16-3h12m-12 3h8"/>
      {[[6, 6], [54, 6], [6, 34], [54, 34]].map(([x, y]) => <circle key={x + "-" + y} cx={x} cy={y} r="1"/>)}
      {Array.from({length: ports}, (_, i) => <g key={i} transform={`translate(${6 + (i + .5) * 48 / ports} 27)`}>
        <circle r="3.5"/><circle r="1.7"/><path d="M0-3.5v1.8"/>
      </g>)}
    </g>
  </svg>;
}
