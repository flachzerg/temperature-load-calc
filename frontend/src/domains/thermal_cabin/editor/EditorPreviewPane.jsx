import React,{useMemo} from "react";
import {MathSymbol} from "../../../workflow/MathSymbol";
import {AircraftElevation,adaptVNext} from "../blueprint";
import {StackSection} from "../layers/StackSection";
import {previewStack} from "../layers/preview";
import {areaKeys,floorLayers} from "./editorModel";
import {Action,Block,display,fmt} from "./Step1Skeleton";
import {Closure} from "./Step3Wall";

/** Build the shared elevation from current SI dimensions, including interpolated pitches.
 * @param {object} model @param {object} local @returns {object} */
function editorBlueprint(model,local){
  const frames=local.frames.map(f=>({...f,label:display(f.label)}));
  const segments=local.segments.map(s=>({
    ...s,name:display(s.name),gross:s.area_gross_m2,net:s.area_net_m2,
    windows:s.windows.map(w=>({...w,name:display(w.name),segment_id:s.id})),
    floors:model.floor_enabled&&s.floor.enabled?[{...s.floor,segment_id:s.id}]:[],
  }));
  const windows=segments.flatMap(s=>s.windows),floors=segments.flatMap(s=>s.floors);
  const partitions=model.partitions.map(p=>({...p,name:display(p.name)}));
  const zones=model.zones.map(z=>({...z,name:display(z.name)}));
  const drawing={frames,segments,length:local.length_m};
  return adaptVNext({model:{...model,frames,segments,windows,floors,partitions,zones}},{drawing});
}

/** Match shared CAD entity IDs to indexed form paths in both directions. @param {object} props */
function Elevation({ctx}){
  const {model,local,step,selection}=ctx;
  const spec=useMemo(()=>editorBlueprint(model,local),[model,local]);
  if(!spec.frames.length) return <div className="ae-empty-cad"><span>框站位待补</span></div>;
  const targets=new Map();
  for(const [i,f] of model.frame_stations.entries()) targets.set(f.id,[step===2?2:1,"model.frame_stations."+i]);
  for(const [i,p] of model.partitions.entries()) targets.set(p.id,[1,"model.partitions."+i]);
  for(const [i,s] of spec.segments.entries()){
    const base="model.segments."+i;
    targets.set(s.id,[step,base]);
    for(const [j,w] of s.windows.entries()) targets.set(w.id,[5,base+".windows."+j]);
    for(const floor of s.floors) targets.set(floor.id,[4,base+".floor"]);
  }
  let activeId=null;
  for(const [id,[,path]] of targets) if(selection===path||selection.startsWith(path+".")) activeId=id;
  return <AircraftElevation spec={spec} variant="detail" interactive activeId={activeId}
    onPickPart={(_,row)=>{
      const target=targets.get(row.id);
      if(target) ctx.jump(...target);
    }}/>;
}

/** Check both area identities per segment so opposite errors cannot cancel. @param {object[]} segments @returns {string} */
function areaStatus(segments){
  if(!segments.length) return "待补";
  let incomplete=false;
  for(const s of segments){
    const values=areaKeys.map(key=>s["area_"+key+"_m2"]);
    if(values.some(v=>v<0)) return "不闭合";
    if(!values.every(Number.isFinite)){incomplete=true;continue;}
    const [gross,glass,opaque,root,net]=values;
    if(Math.abs(gross-glass-opaque)>1e-8||Math.abs(opaque-root-net)>1e-8) return "不闭合";
  }
  return incomplete?"待补":"已闭合";
}

/** Draw the shared panel layers, replacing the interlayer cavity with a beam in the second channel. @param {object} props */
function FloorSection({ctx}){
  const f=ctx.segment?.floor;
  if(!ctx.model.floor_enabled||!f?.enabled) return <div className="ae-empty">地板换热关闭</div>;
  if(f.method==="specified_u") return <Block title="指定传热系数"><div className="ae-values">
    <span><MathSymbol text="U"/><b>{fmt(f.specified_u_w_m2_k)} W/(m² K)</b></span>
  </div></Block>;
  const wingbox=f.method==="handoff_wingbox";
  const beam=wingbox?f.wingbox?.beam_height_m:f.beam?.fin_length_m;
  const isBeam=ctx.section!=="panel";
  const layers=floorLayers.flatMap(([key,name])=>{
    if(wingbox&&key==="felt") return [];
    const row=f[key];
    const list=row?.enabled?[{...row,name,id:key,kind:"solid"}]:[];
    if(key==="insulation"&&beam>0) list.push({kind:isBeam?"fin":"air_gap",name:isBeam?"地板梁":"夹层",id:"beam",thickness_m:beam});
    return list;
  });
  const depth=layers.reduce((sum,l)=>sum+(l.thickness_m??0),0);
  return <Block title="地板剖面" actions={["panel","beam"].map((id,i)=>
    <Action key={id} aria-pressed={isBeam===!!i} onClick={()=>ctx.setSection(id)}>{i?"地板梁通道":"夹层通道"}</Action>)}>
    {depth>0?<StackSection preview={previewStack({layers,H:depth})} onLayer={l=>{
      const field=l.id==="beam"?(wingbox?"wingbox.beam_height_m":"beam.fin_length_m"):l.id+".thickness_m";
      ctx.jump(4,ctx.base+".floor."+field);
    }}/>:
      <div className="ae-empty">构造尺寸待补</div>}
    <div className="ae-values">{["夹层","地板梁"].map(name=><span key={name}>{name}<b>{fmt(beam==null?null:beam*1000)} mm</b></span>)}</div>
  </Block>;
}

/** Display the selected physical fin section and its closure ledger. @param {object} props */
function WallSection({ctx}){
  const s=ctx.local.segments[ctx.index],key=ctx.section==="net_skin"?"net_skin":"rib";
  const view=s?.sections[key][key==="rib"?ctx.fin:0];
  return <Block title="壁面剖面" actions={["rib","net_skin"].map((id,i)=>
    <Action key={id} aria-pressed={key===id} onClick={()=>ctx.setSection(id)}>{i?"净蒙皮":"肋片"}</Action>)}>
    {view?.clearance>0?<StackSection preview={view} onLayer={l=>{
      if(l.id==="fin"){
        const fin=s.fins[ctx.fin],idx=ctx.model.frame_stations.findIndex(f=>f.id===fin?.id);
        ctx.jump(2,(idx>=0?"model.frame_stations."+idx:ctx.base+".stringers."+s.stringers.indexOf(fin))+".height_m");
      }else ctx.jump(3,ctx.base+".wall."+key+"."+l.id+"."+(l.id==="insulation"?"thickness_m":"thickness_mode"));
    }}/>:null}
    <Closure view={view}/>
  </Block>;
}

/** Right hand drafting pane and full-model ledger. @param {object} props */
export function EditorPreviewPane({ctx}){
  const {model,resolved,step}=ctx;
  const status=areaStatus(resolved.segments);
  return <aside className="ae-preview tc" aria-label="实时预览">
    <Block title="机身纵剖" actions={<span className="ae-status">{ctx.status}</span>}>
      <div className="ae-cad ab-root"><Elevation ctx={ctx}/></div>
      <div className="ae-strip"><span>{model.frame_stations.length} 框</span><span>{model.segments.length} 舱段</span>
        <span>{model.partitions.length} 隔板</span><b>{fmt(resolved.length_m)} m</b></div>
    </Block>
    {step===3?<WallSection ctx={ctx}/>:step===4?<FloorSection ctx={ctx}/>:
      <Block title="全机面积闭合" actions={<><span className="ae-muted">m²</span>
        <span className={"ae-balance "+(status==="已闭合"?"ae-pass":status==="待补"?"ae-pending":"ae-error-text")}>{status}</span></>}>
        <div className="ae-values">{areaKeys.map((k,i)=>{
          const value=resolved.totals["area_"+k+"_m2"];
          return <span key={k}><MathSymbol text={"A_"+k}/>{["毛蒙皮","透明面","不透明面","框桁根部","净蒙皮"][i]}
            <b className={value<0?"ae-error-text":undefined}>{fmt(value)}</b></span>;
        })}</div>
        <div className="ae-strip"><span>{model.zones.length} 温区</span><span>{model.stringer_stations.length} 桁</span>
          <span>{model.segments.reduce((n,s)=>n+s.windows.length,0)} 窗组</span></div>
      </Block>}
  </aside>;
}
