import React from "react";
import {WorkflowSelect} from "../../../workflow/Select";
import {Action,Block,Extension,Field,Grid,PropertyGrid,Segments,display,fmt} from "./Step1Skeleton";
import {get,solids} from "./editorModel";

const modes=[["equivalent_r","等效热阻"],["fixed","固定厚度"],["residual","自动余量"]];
const emissivities=[["emissivity_hot","热侧发射率","ε_1"],["emissivity_cold","冷侧发射率","ε_2"]];
const orientations=[["vertical","竖直"],["horizontal_hot_below","水平热面在下"],["horizontal_hot_above","水平热面在上"],["inclined","倾斜"]];

/** Render inheritable skin, insulation and lining data in millimetres and SI conductivity. @param {object} props */
function SolidFields({ctx,path}){
  const shared=path==="model.thermal_defaults";
  return solids.map(([key,label,sub])=>{
    const prefix=path+"."+key+(shared?"_":".");
    return <React.Fragment key={key}>
      <Field ctx={ctx} path={prefix+"thickness_m"} label={label+"厚度"} unit="mm" scale={1000} symbol={"δ_"+sub}
        fallback={ctx.model.thermal_defaults[key+"_thickness_m"]}/>
      <Field ctx={ctx} path={prefix+"conductivity_w_m_k"} label={label+"导热"} unit="W/(m K)" symbol={"λ_"+sub}
        fallback={ctx.model.thermal_defaults[key+"_conductivity_w_m_k"]}/>
    </React.Fragment>;
  });
}

/** Replace both mutually exclusive convection entries in one update. @param {object} props */
function Defaults({ctx}){
  const path="model.thermal_defaults",d=ctx.model.thermal_defaults,velocity=d.cabin_convection_mode==="velocity";
  return <Block title="共享物性" path={path}><div className="ae-fields">
    <SolidFields ctx={ctx} path={path}/>
    <Field ctx={ctx} path={path+".cabin_convection_mode"} label="舱内对流" options={[["direct","直接指定"],["velocity","风速推导"]]}/>
    <Field ctx={ctx} path={path+".cabin_h_w_m2_k"} label="换热系数" symbol="h_c" unit="W/(m² K)" disabled={velocity}/>
    <Field ctx={ctx} path={path+".cabin_velocity_m_s"} label="风速" symbol="v" unit="m/s" disabled={!velocity}/>
    {emissivities.map(([key,label,symbol])=><Field key={key} ctx={ctx} path={path+"."+key} {...{label,symbol}}/>)}
  </div></Block>;
}

/** A resistance-only air space consumes no physical clearance. @param {object} props */
function Gap({ctx,path,label}){
  const gap=get(ctx.project,path)??{};
  return <div className="ae-gap">
    <Field ctx={ctx} path={path+".enabled"} label={label} toggle change={enabled=>ctx.set(path,{thickness_mode:"residual",...gap,enabled})}/>
    {gap.enabled&&<div className="ae-fields">
      <Field ctx={ctx} path={path+".thickness_mode"} label="气隙模式" options={modes}/>
      {gap.thickness_mode==="fixed"&&<Field ctx={ctx} path={path+".thickness_m"} label="气隙厚度" scale={1000} unit="mm"/>}
      {gap.thickness_mode==="equivalent_r"&&<Field ctx={ctx} path={path+".equivalent_r_m2_k_w"} label="等效热阻" unit="m² K/W"/>}
      {emissivities.map(([key,label,symbol])=><Field key={key} ctx={ctx} path={path+"."+key} {...{label,symbol}} fallback={ctx.model.thermal_defaults[key]}/>)}
    </div>}
  </div>;
}

/** Show computed thicknesses for the currently selected frame or typical stringer. @param {object} props */
export function Closure({view}){
  if(!view?.clearance) return <span className="ae-muted">净空待补</span>;
  return <div className="ae-closure">{[["有效隔热层",view.effective],["压缩量",view.compression],
    ["剩余气隙",view.gaps.reduce((n,g)=>n+g.effective,0)],["未分配",view.residual]].map(([name,value])=>
      <span key={name}>{name}<b>{fmt(value*1000)} mm</b></span>)}{view.conflict&&<strong className="ae-error-text">{view.conflict}</strong>}</div>;
}

/** Keep the geometric rib height read-only and independently close each wall path. @param {object} props */
function Wall({ctx,rib}){
  const key=rib?"rib":"net_skin",path=ctx.base+".wall."+key,s=ctx.local.segments[ctx.index];
  const n=rib?ctx.fin:0;
  return <div onFocus={()=>ctx.setSection(key)} onClick={()=>ctx.setSection(key)}>
    <Block title={rib?"肋片区域":"净蒙皮区域"} path={path}>
      <div className="ae-fields">
        <Field ctx={ctx} path={path+".clearance_m"} label="净空" symbol="H" scale={1000} unit="mm"/>
        {rib&&<div className="ae-field"><span className="ae-caption">肋片高度</span>
          <WorkflowSelect compact aria-label="肋片高度来源" value={String(n)} onChange={v=>ctx.setFin(Number(v))}
            options={s.fins.map((row,i)=>[String(i),display(row.name||"框 "+row.label)+" "+(row.height_m==null?"待补":fmt(row.height_m*1000)+" mm")])}/>
        </div>}
      </div>
      <Gap ctx={ctx} path={path+".inner_gap"} label="内气隙"/>
      {!rib&&<Gap ctx={ctx} path={path+".outer_gap"} label="第二气隙"/>}
      <Closure view={s.sections[key][n]}/>
      <div className="ae-fields"><SolidFields ctx={ctx} path={path}/></div>
    </Block>
  </div>;
}

/** Remove local material overrides while retaining section topology and clearance. @param {object} wall @returns {object} */
function inherit(wall){
  const next=structuredClone(wall);
  for(const part of [next.rib,next.net_skin]){
    for(const [key] of solids) delete part[key];
    for(const gap of [part.inner_gap,part.outer_gap]) if(gap){delete gap.emissivity_hot;delete gap.emissivity_cold;}
  }
  return next;
}

/** Edit the three physical air spaces independently and the two segment-wide boundaries once. @param {object} props @returns {React.JSX.Element} */
function WallProperties({ctx}){
  const base=ctx.base+".wall",outer=base+".outer_surface",vent=base+".ventilation";
  const target=ctx.target?.startsWith(base+".")&&/\.(outer_surface|ventilation)\b|\.(cavity_height_m|orientation|tilt_deg)$/.test(ctx.target)&&ctx.target;
  return <Extension title="空气夹层腔高、倾角与强迫通风（式 3-16 至 3-39）" target={target}>
    {[["rib.inner_gap","肋片区内气隙"],["net_skin.inner_gap","净蒙皮内气隙"],["net_skin.outer_gap","净蒙皮外气隙"]].map(([key,label])=>{
      const path=base+"."+key;
      return <div key={path} className="ae-fields ae-property-row" role="group" aria-label={label}>
        <strong>{label}</strong>
        <Field ctx={ctx} optional path={path+".cavity_height_m"} label="腔高" symbol="h" unit="m"/>
        <Field ctx={ctx} optional path={path+".orientation"} label="安装方向" options={orientations}/>
        <Field ctx={ctx} optional path={path+".tilt_deg"} label="倾角" symbol="θ" unit="°" min={0} max={180}/>
      </div>;
    })}
    <Block title="蒙皮外表面"><div className="ae-fields">
      <Field ctx={ctx} optional path={outer+".emissivity_ir"} label="外表面发射率" symbol="ε_o" min={0} max={1}/>
      <Field ctx={ctx} optional path={outer+".solar_absorptivity"} label="太阳吸收率" symbol="α_sw" min={0} max={1}/>
      <Field ctx={ctx} optional path={outer+".characteristic_length_x_m"} label="特征长度" symbol="x" unit="m"/>
      <Field ctx={ctx} optional path={outer+".projected_area_ratio"} label="投影面积比" symbol={"\\frac{A_p}{A}"} min={0} max={1}/>
    </div></Block>
    <Block title="强迫通风夹层"><div className="ae-fields">
      <Field ctx={ctx} optional path={vent+".channel_width_m"} label="通道宽" symbol="l" unit="m"/>
      <Field ctx={ctx} optional path={vent+".flow_length_m"} label="流程长" symbol="b" unit="m"/>
      <Field ctx={ctx} optional path={vent+".rib_fin_height_m"} label="肋高" symbol="L" unit="m"/>
      <Field ctx={ctx} optional path={vent+".flow_direction"} label="流向" options={[["exhaust","排气"],["supply","逆向送风"]]}/>
    </div></Block>
  </Extension>;
}

/** Step three shares material defaults with optional per-path overrides. @param {object} props */
export function Step3Wall({ctx}){
  const wall=ctx.segment?.wall;
  return <>
    <Defaults ctx={ctx}/>
    <PropertyGrid ctx={ctx} path="model.materials" label="材料" title="材料热容与辐射物性（瞬态与外平衡）" columns={[
      {key:"density_kg_m3",label:"密度",symbol:"ρ",unit:"kg/m³"},
      {key:"specific_heat_j_kg_k",label:"比热容",symbol:"c",unit:"J/(kg K)"},
      {key:"emissivity_ir",label:"红外发射率",symbol:"ε",min:0,max:1},
      {key:"solar_absorptivity",label:"太阳吸收率",symbol:"α_sw",min:0,max:1}]}/>
    <div className="ae-context-bar">
      <Segments ctx={ctx}/>
      {wall&&<div className="ae-tools">
        <Action disabled={ctx.model.segments.length<2} onClick={()=>ctx.set("model.segments",ctx.model.segments.map(s=>
          s===ctx.segment?s:{...s,wall:structuredClone(wall)}))}>复制至其他舱段</Action>
        <Action onClick={()=>ctx.set(ctx.base+".wall",inherit(wall))}>恢复继承值</Action>
      </div>}
    </div>
    {wall&&<>
      <div className="ae-pair"><Wall ctx={ctx} rib/><Wall ctx={ctx}/></div>
      <WallProperties ctx={ctx}/>
      <Grid ctx={ctx} title="分带" type="bands" path={ctx.base+".wall.bands"} columns={[
        {key:"name",label:"分带名称",text:true},{key:"fraction",label:"面积占比"},
        {key:"clearance_m",label:"分带净空",symbol:"H",unit:"mm",scale:1000,update:(row,value)=>{
          const next={...row,clearance_m:value};
          if(value==null) delete next.clearance_m;
          return next;
        }}]}/>
    </>}
  </>;
}
