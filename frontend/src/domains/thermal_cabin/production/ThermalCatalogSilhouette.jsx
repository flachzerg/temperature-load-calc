import React from "react";
import {fmt} from "../geometry/model";
import {catalogGeometry} from "./thermalCatalog";

const outline = {stroke:"#e6edf3", strokeWidth:1.9, strokeOpacity:.95};
const structure = {stroke:"#94a3b8", strokeWidth:1};
const projection = {stroke:"#64748b", strokeWidth:.8, strokeDasharray:"4 3"};
const dimension = {stroke:"#7e98a8", strokeWidth:.65};

/** Project actual stations into the pressurized part of a side elevation. @param {object} data @returns {object} */
export function sideLayout(data) {
  const {frames,segments,zones,lengthM,model,drawing} = data;
  const large = frames.length >= 30 || lengthM >= 18;
  const canopy = !large && frames.length < 12 && zones.length <= 1;
  const kind = large ? "airliner" : canopy ? "canopy" : "jet";
  const span = lengthM || frames.length;
  const radius = Math.min(12,Math.max(7.5, (large ? 12 : canopy ? 12.8 : 10.6) - span * .105 + zones.length * .14));
  const top = 39-radius, bottom = 39+radius;
  const start = canopy ? 53 : large ? 32 : 45;
  const end = 185 + Math.min(12,span*.38) - (canopy ? 9 : 0);
  const stationX = new Map();
  const interpolate = !drawing && lengthM && segments.length && segments.every(s => s.frame_range && s.length_m > 0);
  let station = 0;
  for (const [i,frame] of frames.entries()) {
    const fraction = drawing?.length ? (frame.x_m - frames[0].x_m) / drawing.length :
      interpolate ? station / lengthM : i / Math.max(1,frames.length-1);
    stationX.set(frame.id,start + (end-start)*fraction);
    const section = interpolate && segments.find(s => s.frame_range[0] <= frame.id && frame.id < s.frame_range[1]);
    if (section) station += section.length_m / (section.frame_range[1]-section.frame_range[0]);
  }
  const bounds = new Set([frames[0]?.id,frames.at(-1)?.id]);
  const spans = segments.map(segment => {
    const [left,right] = segment.frame_range ?? [segment.start_frame_id,segment.end_frame_id];
    bounds.add(left);
    bounds.add(right);
    return {...segment,x1:stationX.get(left),x2:stationX.get(right)};
  }).filter(s => s.x2 > s.x1);
  const bulkheads = Array.isArray(model.bulkheads) ? model.bulkheads.filter(b => stationX.has(b.frame_id)) : [];
  for (const row of bulkheads) bounds.add(row.frame_id);
  const front = spans.length ? Math.min(...spans.map(s => s.x1)) : start;
  const aft = spans.length ? Math.max(...spans.map(s => s.x2)) : end;
  return {...data,kind,top,bottom,start,end,front,aft,stationX,bounds,spans,bulkheads};
}

/** Draw the projected empennage, low wing and engine around the longitudinal datum. @param {object} props @returns {React.JSX.Element} */
function Projections({layout}) {
  const {kind,top,bottom,end,front,aft} = layout;
  const jet = kind === "jet";
  const wing = front + (aft-front)*.38;
  const chord = Math.max(22,(aft-front)*.29);
  const fin = end-(jet ? 3 : 9);
  const tip = Math.max(4,top-(jet ? 21 : 25));
  return <g {...projection}>
    <path d={`M${fin} ${top+1} q7 0 12 -5 L213 ${tip} h9 L214 33
      M${fin+20} ${top} L217 ${tip+1}
      M${wing} ${bottom-4} q${chord*.4} -3 ${chord} -3 l24 -8 7 -7 h3 l-4 10 -28 12 -28 1 Z`}/>
    <path d={jet ? `M201 ${tip+1} l14 -2 15 2 -15 1 Z` : "M196 34 L223 28 H231 L218 34 Z"}/>
    {kind !== "canopy" && <g transform={`translate(${jet ? aft-21 : wing+3} ${jet ? top+3 : bottom+2})`}>
      <path d="M0 -4 Q8 -6 19 -3 L25 -1 V2 L19 3 Q8 6 0 4 Q-2 0 0 -4 Z M3 -4 V4 M18 -3 V3"
        stroke="#94a3b8" strokeDasharray="none" strokeWidth="1"/>
    </g>}
  </g>;
}

/** Render one visible side, keeping each window group inside its owning segment. @param {object} props @returns {React.JSX.Element} */
function CabinWindows({layout}) {
  const {spans,windows,front,aft,top,bottom} = layout;
  const groups = spans.map(s => ({left:s.x1,right:s.x2,panes:(s.windows ?? []).reduce((n,w) =>
    n + (/风挡|驾驶舱|windshield|cockpit/i.test(w.name || w.id) ? 0 : w.count || 0),0)}));
  const unbound = windows.filter(w => !w.segment_id && !/windshield|vent|observation/i.test(w.id));
  if (unbound.length) groups.push({left:front,right:aft,panes:unbound.reduce((n,w) => n+(w.count || 0),0)});
  return <g {...structure}>
    {[front+3,aft-9].map((x,i) => <rect key={i} x={x} y={top+3} width="5.5" height={bottom-top-7} rx="1.2"/>)}
    {groups.map(({left,right,panes},index) => {
      const x = Math.max(left,front+10), width = Math.min(right,aft-10)-x;
      const count = Math.min(Math.ceil(panes/2),Math.floor(width/2.7));
      if (count <= 0) return null;
      const rx = Math.min(1.65,width/count*.25);
      return <g key={index} data-panes={panes}>
        {Array.from({length:count},(_,i) => <ellipse key={i} cx={x+(i+.5)*width/count} cy="36.5" rx={rx} ry={rx*1.5}/>)}
      </g>;
    })}
  </g>;
}

/** Draw the radome, windscreen, barrel, pressure domes and tapered aft body. @param {object} props @returns {React.JSX.Element} */
function Fuselage({layout}) {
  const {kind,top,bottom,start,end,front,aft,spans,bulkheads,stationX} = layout;
  const single = kind === "canopy";
  const brow = start-(kind === "jet" ? 12 : 5);
  const crown = start+(end-start)*.27;
  const nose = single
    ? `M12 43 Q29 ${top+5} ${start} ${top+4} C${start+14} ${top+3} ${crown-21} ${top-11} ${crown} ${top-11} S${crown+36} ${top} ${end-12} ${top}`
    : `M12 41 C12 38 17 ${top+7} ${brow-6} ${top+6} L${brow} ${top+1} Q${brow+2} ${top} ${start+4} ${top} H${end-12}`;
  const tail = single
    ? `L226 ${top+6} V${bottom-4} Q210 ${bottom} ${end} ${bottom} H${start+12} Q38 ${bottom} 12 43 Z`
    : `C${end+4} ${top} 218 31 226 32 L226 34 C212 36 ${end+5} ${bottom-5} ${end} ${bottom-3} Q${end-7} ${bottom} ${end-18} ${bottom} H${start+7} C${start-6} ${bottom} 12 46 12 41 Z`;
  return <>
    <path {...outline} d={nose+tail}/>
    <g {...structure}>
      {single ? <path d={`M${start} ${top+4} L${crown+23} ${top+1} M${crown-17} ${top-8} l5 10 M${crown+10} ${top-10} l-5 12
        M${crown+31} ${top+4} l-6 12 9 4 H${end}`}/> :
        <path d={`M${brow-6} ${top+7} l7 -5 h8 v4 Z M${brow+2} ${top+2} l-1 4 M${brow-7} ${top+6} q3 5 0 11`}/>}
      {spans.filter(s => s.floors?.length || s.has_airtight_floor).map(s =>
        <path key={s.id} d={`M${s.x1} ${bottom-5} H${s.x2} m0 1.6 H${s.x1}`}/>)}
      {[...new Set([...spans.flatMap(s => [s.x1,s.x2]),...bulkheads.map(b => stationX.get(b.frame_id))])]
        .filter(x => x > front && x < aft).map(x => <path key={x} d={`M${x} ${top} V${bottom}`}/>)}
    </g>
    <path {...outline} d={`M${front} ${top+(single ? 4 : 0)} Q${front-4} 39 ${front} ${bottom-1}
      M${aft} ${top+1} Q${aft+6} 39 ${aft} ${bottom-(end-aft < 8 ? 3 : 0)}`}/>
    {!single && <CabinWindows layout={layout}/>}
  </>;
}

/** Keep both end labels and omit only colliding intermediate frame labels. @param {object} props @returns {React.JSX.Element} */
function StationDimensions({layout}) {
  const {frames,bounds,stationX,lengthM,start,end,bottom} = layout;
  const label = frame => "FR."+(frame.label ?? frame.id);
  const half = frame => 2.1*label(frame).length + 2;
  let previousRight = -Infinity;
  return <g {...dimension}>
    {frames.filter(f => bounds.has(f.id)).map((frame,i,list) => {
      const x = stationX.get(frame.id);
      const show = i === list.length-1 || (x-half(frame) > previousRight && x+half(frame) < end-half(list.at(-1)));
      if (show) previousRight = x+half(frame);
      return <g key={frame.id}>
        <path d={`M${x} ${bottom+3} V59`}/>
        {show && <text x={x} y="66" stroke="none" fill="#94a3b8">{label(frame)}</text>}
      </g>;
    })}
    {lengthM > 0 && <>
      <path d={`M${start} 68 V79 M${end} 68 V79 M${start} 75 H${end}`}/>
      <path d={`M${start} 75 l4 -1.5 v3 Z M${end} 75 l-4 -1.5 v3 Z`} fill="#7e98a8"/>
      <rect x={(start+end)/2-24} y="70" width="48" height="10" fill="#0d2230" stroke="none"/>
      <text x={(start+end)/2} y="77.5" fontSize="7.5" stroke="none" fill="#e6edf3">{"L "+fmt(lengthM)+" m"}</text>
    </>}
  </g>;
}

/** Share linework and the physical projection between static and interactive drawings. @param {object} props @returns {React.JSX.Element} */
export function ThermalSideView({layout,children}) {
  return <svg className={children ? "tc-side-view" : "tc-side-view tno-catalog-svg"} viewBox="0 0 240 82"
    data-airframe={layout.kind} aria-hidden={children ? undefined : true} role={children ? "group" : undefined}
    aria-label={children ? "机身纵剖与隔框站位" : undefined} fill="none" strokeLinejoin="round"
    fontSize="6.5" fontFamily="var(--font-mono,monospace)" textAnchor="middle">
    <rect width="240" height="82" fill="#0d2230"/>
    <Projections layout={layout}/>
    <Fuselage layout={layout}/>
    <path d="M10 39 H235" stroke="#64748b" strokeWidth=".75" strokeDasharray="12 3 2 3" vectorEffect="non-scaling-stroke"/>
    <text x="6" y="41" fill="#94a3b8">CL</text>
    <StationDimensions layout={layout}/>
    {children}
  </svg>;
}

/** Render a card without assigning an aircraft topology to an empty model. @param {object} preset @returns {React.JSX.Element|null} */
export function renderThermalCatalogSilhouette(preset) {
  const data = catalogGeometry(preset);
  return data.frames.length ? <ThermalSideView layout={sideLayout(data)}/> : null;
}
