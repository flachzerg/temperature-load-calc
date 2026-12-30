import React, {useId} from "react";
import {Button} from "@/components/ui/button";
import {displayLabel} from "../../../workbench/production/fleetModel";
import {Hint} from "../controls";
import {fmt} from "../geometry/model";

const left = 145;
const top = 78;

/** Keep the diagram and input rows on the same human-readable material name.
 * @param {object} layer @returns {string} */
export function layerTitle(layer) {
  const name = layer.name?.trim();
  if (name && !/^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/i.test(name)) return displayLabel(name);
  const labels = {skin: "蒙皮层", insulation: "隔热层", air_gap: "空气夹层", fin: "框桁肋片",
    lining: "内饰板", equivalent_resistance: "等效热阻层"};
  return labels[layer.kind] || (layer.soft ? "隔热棉" : "材料层");
}

/** Trace an unbroken return loop from face to face, with tangent turns at both edges. @param {number} x @param {number} width @param {number} height @returns {string} */
function batting(x,width,height) {
  const loops = Math.max(3,Math.ceil(height/Math.min(40,Math.max(16,width*.55))));
  const pitch = height/loops;
  const right = x+width;
  let d = `M${x} ${top}`;
  for (let i=0; i<loops; i++) {
    const y = top + i*pitch;
    d += ` C${x} ${y+pitch*1.45} ${right} ${y-pitch*.95} ${right} ${y+pitch*.5}`;
    d += ` C${right} ${y+pitch*1.95} ${x} ${y-pitch*.45} ${x} ${y+pitch}`;
  }
  return d;
}

/** Cut a T web and flange at the same scale as the occupied height. @param {object} props @returns {React.JSX.Element} */
function Fin({x,width,height,hatch}) {
  const flange = Math.min(width*.2,9), mid = top+height/2;
  return <path d={`M${x} ${mid-4} h${width-flange} v-33 h${flange} v74 h${-flange} v-33 H${x} Z`}
    stroke="var(--wb-blueprint-ink)" strokeWidth="1.9" strokeOpacity=".95" fill={`url(#${hatch})`}/>;
}

/** Label each physical layer in a separate outside lane, including collapsed layers. @param {object} props @returns {React.JSX.Element} */
function Leader({layer,x,y,right}) {
  const elbow = right ? 402 : 128;
  const edge = right ? 414 : 116;
  const name = layerTitle(layer);
  const wrap = name.length > 8 ? Math.min(8,Math.ceil(name.length/2)) : 8;
  const label = (layer.kind === "fin" ? "h " : "") + fmt(layer.effective*1000)+" mm";
  return <g>
    <path d={`M${x} ${y+12} L${elbow} ${y} H${edge}`} stroke="var(--wb-blueprint-ink)" strokeOpacity=".55" strokeWidth=".65" fill="none"/>
    <circle cx={x} cy={y+12} r="2" fill="var(--wb-blueprint-ink)" fillOpacity=".68"/>
    <text x={right ? 421 : 109} y={y-2} textAnchor={right ? "start" : "end"} fill="var(--wb-blueprint-ink)">{label}</text>
    <text x={right ? 421 : 109} y={y+15} textAnchor={right ? "start" : "end"} fill="var(--wb-blueprint-ink)" fillOpacity=".72">
      {name.slice(0,wrap)}
      {name.length > wrap && <tspan x={right ? 421 : 109} dy="15">{name.length > 16 ? name.slice(wrap,15)+"…" : name.slice(wrap)}</tspan>}
    </text>
  </g>;
}

/** Draw the clearance, physical section and nominal compression envelope on a shared millimetre scale. @param {object} props @returns {React.JSX.Element} */
export function StackSection({preview,onLayer}) {
  const hatch = useId();
  const {clearance,extent,layers,ratio,conflict} = preview;
  const physical = layers.filter(layer => layer.consumes_clearance);
  const split = Math.ceil(physical.length/2);
  const height = Math.max(174,split*54);
  const scale = 240/(extent || 1);
  const edge = left+clearance*scale;
  const bottom = top+height;
  const rigid = physical.filter(layer => !layer.soft && !["air_gap","fin"].includes(layer.kind));
  return <div className="tc-drawing tc-section tc-wall-section">
    <svg viewBox={`0 0 530 ${bottom+58}`} className="tc-sheet" role="group" aria-label="壁板叠层剖面"
      data-testid="stack-section" data-compression={ratio}>
      <defs>{[45,135].map(angle => <pattern key={angle} id={hatch+angle} data-hatch="ANSI31" patternTransform={`rotate(${angle})`}
        width="5" height="5" patternUnits="userSpaceOnUse">
        <path d="M2 0 V5" stroke="var(--wb-blueprint-ink)" strokeOpacity=".28" strokeWidth=".95"/>
      </pattern>)}</defs>
      <text x="265" y="23" className="tc-section-title">壁板剖面图</text>
      <text x="22" y="49" textAnchor="start" fill="var(--wb-blueprint-ink)" fillOpacity=".72">外侧</text>
      <text x="508" y="49" textAnchor="end" fill="var(--wb-blueprint-ink)" fillOpacity=".72">舱内</text>
      <g stroke="var(--wb-blueprint-ink)" strokeOpacity=".55" strokeWidth=".65" fill="none">
        <path d={`M${left} 51 V73 M${edge} 51 V73 M${left} 58 H${edge}`}/>
        <path d={`M${left} 58 l7 -2.5 v5 Z M${edge} 58 l-7 -2.5 v5 Z`} fill="var(--wb-blueprint-ink)" fillOpacity=".55"/>
      </g>
      <text x={(left+edge)/2} y="47" fill={conflict ? "var(--wb-status-warn-border)" : "var(--wb-blueprint-ink)"}>{"H "+fmt(clearance*1000)+" mm"}</text>
      {physical.map((layer,index) => {
        const x = left+layer.start*scale, w = layer.effective*scale;
        const gap = layer.kind === "air_gap", fin = layer.kind === "fin";
        const angle = rigid.indexOf(layer)%2 === 1 ? 135 : 45;
        const right = index >= split;
        const lane = right ? index-split : index;
        const y = top + height*(lane+.5)/(right ? physical.length-split : split)-6;
        const title = layerTitle(layer)+" "+fmt(layer.effective*1000)+" mm"+
          (layer.soft ? " 名义 "+fmt(layer.nominal*1000)+" mm" : "");
        return <Hint key={layer.id || index} text={title}>
          <g className="tc-pick" role="button" tabIndex={0} aria-label={title} onClick={() => onLayer?.(layer)}
            onKeyDown={event => {
              if ([" ","Enter"].includes(event.key)) { event.preventDefault(); onLayer?.(layer); }
            }}>
            <rect className="tc-layer" x={x} width={w} y={top} height={height} data-material={layer.kind ?? "solid"}
              fill={gap || fin || layer.soft ? "none" : `url(#${hatch+angle})`} pointerEvents="all"
              stroke={gap || fin ? "none" : "var(--wb-blueprint-ink)"} strokeOpacity=".65" strokeWidth="1"/>
            {layer.soft && !gap && w > 0 && <path data-hatch="BATTING" d={batting(x,w,height)}
              stroke="var(--wb-blueprint-ink)" strokeOpacity=".65" strokeWidth="1" fill="none"/>}
            {fin && w > 0 && <Fin x={x} width={w} height={height} hatch={hatch+45}/>}
            {layer.soft && layer.nominal > layer.effective && <rect data-nominal={layer.nominal} x={x} y={top-6}
              width={layer.nominal*scale} height={height+12} stroke="var(--wb-status-warn-border)" strokeDasharray="4 3" fill="none"
              strokeWidth=".8" pointerEvents="none"/>}
            <Leader layer={layer} x={x+w/2} y={y} right={right}/>
          </g>
        </Hint>;
      })}
      <g pointerEvents="none" fill="none">
        <path d={`M${left} ${top} V${bottom} M${left+preview.used*scale} ${top} V${bottom}`}
          stroke="var(--wb-blueprint-ink)" strokeOpacity=".95" strokeWidth="1.9"/>
        {preview.residual !== 0 && <path d={`M${edge} 58 V${bottom+8}`} stroke="var(--wb-status-warn-border)" strokeDasharray="4 3" strokeWidth=".8"/>}
        <path d={`M20 ${bottom+18} H510`} stroke="var(--wb-blueprint-ink)" strokeOpacity=".42" strokeWidth=".65"/>
      </g>
      <text x="22" y={bottom+40} textAnchor="start">名义 {fmt(preview.nominal*1000)} mm</text>
      <text x="265" y={bottom+40}>有效 {fmt(preview.effective*1000)} mm</text>
      <text x="508" y={bottom+40} textAnchor="end" fill={ratio ? "var(--wb-status-warn-border)" : "var(--wb-blueprint-ink)"}>压缩 {fmt(ratio*100,1)}%</text>
    </svg>
    {layers.filter(layer => !layer.consumes_clearance).map(layer => {
      const content = <>
        <svg viewBox="0 0 32 12" width="24" height="9" aria-hidden="true"><path d="M0 6h5l3-5 5 10 5-10 5 10 3-5h6"
          stroke="currentColor" strokeWidth="1.5" fill="none"/></svg>
        <span>等效热阻（不占夹层厚度）：{layer.resistance_m2_k_w != null ? fmt(layer.resistance_m2_k_w,5)+" m² K/W" : fmt(layer.nominal*1000)+" mm"}</span>
      </>;
      return <Hint key={layer.id} text={layerTitle(layer)} side="top">
        {onLayer ? (
          <Button type="button" variant="ghost" size="sm" className="w-full text-[var(--wb-blueprint-ink)] opacity-85"
            onClick={() => onLayer(layer)}>
            {content}
          </Button>
        ) : (
          <div className="tc-nonclearance-note flex w-full items-center justify-center gap-1.5 py-1 text-xs text-[var(--wb-blueprint-ink)] opacity-85">
            {content}
          </div>
        )}
      </Hint>;
    })}
  </div>;
}
