import React, {useId} from "react";
import {ArrowRight, Waves} from "lucide-react";
import {Button} from "@/components/ui/button";
import {Hint} from "../controls";
import {fmt} from "../geometry/model";

/** Draw each physical layer and its nominal overhang on a single millimetre axis. @param {object} props */
export function StackSection({preview, onLayer}) {
  const hatch = useId();
  const {clearance,extent,layers,ratio,conflict} = preview;
  const scale = 414 / (extent || 1);
  const edge = 58 + clearance * scale;
  return <div className="tc-drawing tc-section"><svg viewBox="0 0 530 180" className="tc-sheet" role="group" aria-label="壁面层栈毫米剖面"
    data-testid="stack-section" data-compression={ratio}>
    <defs><pattern id={hatch} width="7" height="7" patternUnits="userSpaceOnUse">
      <rect width="7" height="7" fill="#205c5b"/><path d="M0 7L7 0" stroke="#86d5bf" strokeWidth="1.2"/>
    </pattern></defs>
    <g stroke={conflict ? "#ff8181" : "#a3d9eb"} fill="none">
      <path d={`M58 20v22m0-14H${edge}m0-8v22M54 32l8-8M${edge-4} 32l8-8`}/>
    </g>
    <text x="58" y="15" textAnchor="start">H {fmt(clearance*1000)} mm</text>
    <text x="472" y="15" textAnchor="end" fill={conflict ? "#ff8181" : "#ffd095"}>压缩 {fmt(ratio*100,1)}%</text>
    <text x="29" y="94">外侧</text><text x="501" y="94">舱内</text>
    {layers.filter(layer => layer.consumes_clearance).map((layer,index) => {
      const x = 58 + layer.start * scale, w = layer.effective * scale;
      const gap = layer.kind === "air_gap", fin = layer.kind === "fin";
      const title = (layer.name || layer.id || layer.kind) + " / " + fmt(layer.effective*1000) + " mm" +
        (layer.soft ? " / 名义 " + fmt(layer.nominal*1000) + " mm" : "");
      return <Hint key={layer.id || index} text={title}><g className="tc-pick" role="button" tabIndex={0} aria-label={title}
        onClick={() => onLayer?.(layer)} onKeyDown={event => {
          if ([" ","Enter"].includes(event.key)) { event.preventDefault(); onLayer?.(layer); }
        }}>
        <rect className="tc-layer" x={x} width={w} y="50" height="76" stroke="#acd3de" strokeWidth=".65"
          fill={layer.soft ? "url(#"+hatch+")" : gap || fin ? "#19425a" : index === 0 ? "#97b5c2" : "#668da2"}/>
        {gap && w > 5 && <g transform={`translate(${x+w/2} 88) scale(${Math.min(1,w/20)})`} color="#8fdcff">
          <Waves x="-9" y="-22" size={18}/><ArrowRight x="-9" y="3" size={18}/></g>}
        {fin && w > 0 && <g fill="#83afc4" stroke="#ceeefa">
          <path d={`M${x} 85h${w*0.94}V65h${w*0.06}v46h${-w*0.06}V91H${x}Z`}/>
          <path d={`M${x} 130v10m0-5h${w}m0-5v10`}/>
          <text x={x+w/2} y="153" stroke="none" fill="#d4f4ff">h {fmt(layer.effective*1000)} mm</text>
        </g>}
        {layer.soft && <rect x={x} y="43" width={layer.nominal*scale} height="90" stroke={conflict ? "#ff7878" : "#ffce87"}
          strokeDasharray="5 3" fill="none" strokeWidth="1.6" pointerEvents="none"/>}
      </g></Hint>;
    })}
    <path d={`M${edge} 36V135`} stroke={conflict ? "#ff6565" : "#b2dce6"} strokeDasharray="3 2" strokeWidth="1.7"/>
    {preview.residual < 0 && <rect x={edge} width={-preview.residual*scale} y="42" height="92" fill="#fb444477" pointerEvents="none"/>}
    <text x="58" y="171" textAnchor="start" fill="#ffce87">名义 {fmt(preview.nominal*1000)} mm</text>
    <text x="472" y="171" textAnchor="end" fill="#8bf1cd">有效 {fmt(preview.effective*1000)} mm</text>
  </svg>
    {layers.filter(layer => !layer.consumes_clearance).map(layer =>
      <Button key={layer.id} type="button" variant="ghost" size="sm" className="w-full text-sky-200"
        title={layer.name || layer.id} onClick={() => onLayer?.(layer)}>
        <svg viewBox="0 0 32 12" aria-hidden="true"><path d="M0 6h5l3-5 5 10 5-10 5 10 3-5h6"
          stroke="currentColor" strokeWidth="1.5" fill="none"/></svg>
        等效热阻 {layer.resistance_m2_k_w != null ? fmt(layer.resistance_m2_k_w,5)+" m² K/W" : fmt(layer.nominal*1000)+" mm"}，不占净空
      </Button>)}
  </div>;
}
