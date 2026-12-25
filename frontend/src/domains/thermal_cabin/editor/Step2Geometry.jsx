import React,{useState} from "react";
import {WorkflowSelect} from "../../../workflow/Select";
import {Action,Grid,choices,display,fmt} from "./Step1Skeleton";
import {areaKeys} from "./editorModel";

/** Apply one source record's measured fields across an inclusive frame interval. @param {object} props */
function RangeFill({ctx,fields}){
  const rows=ctx.model.frame_stations,options=choices(rows);
  const [from,start]=useState(""),[to,end]=useState("");
  const a=rows.findIndex(f=>f.id===from),b=rows.findIndex(f=>f.id===to);
  return <div className="ae-range-fill">
    <WorkflowSelect compact aria-label="复制起框" placeholder="起框" options={options} value={from} onChange={start}/>
    <span className="ae-range-arrow" aria-hidden="true">→</span>
    <WorkflowSelect compact aria-label="填充止框" placeholder="止框" options={options} value={to} onChange={end}/>
    <Action disabled={a<0||b<=a} onClick={()=>{
      const data=Object.fromEntries(fields.filter(c=>rows[a][c.key]!=null).map(c=>[c.key,rows[a][c.key]]));
      ctx.set("model.frame_stations",rows.map((row,i)=>i>a&&i<=b?{...row,...data}:row));
    }}>沿用起框参数</Action>
  </div>;
}

/** Step two keeps glass, root and net areas read-only and linked to their defining rows. @param {object} props */
export function Step2Geometry({ctx}){
  const dimensions=[{key:"height_m",label:"框高",unit:"m"},{key:"thickness_m",label:"框厚",unit:"m"},
    {key:"perimeter_m",label:"周长",unit:"m"},{key:"root_width_m",label:"根宽",unit:"m"},
    {key:"material_id",label:"材料",options:choices(ctx.model.materials)},{key:"perimeter_factor",label:"周长系数"}];
  return <>
    <Grid ctx={ctx} path="model.segments" title="舱段面积闭合" columns={[
      {key:"name",label:"舱段",render:s=>display(s.name)},
      {key:"skin_area.basis",label:"面积口径",options:[["gross_given","给定毛面积"],["opaque_given","给定不透明面积"],["geometry","几何推导"]]},
      {key:"skin_area.value_m2",label:"给定面积",unit:"m²",disabled:s=>s.skin_area.basis==="geometry"},
      ...areaKeys.map(key=>({key,symbol:"A_"+key,unit:"m²",render:(_,i)=>{
        const value=ctx.resolved.segments[i]?.["area_"+key+"_m2"];
        return key==="glass"?<Action variant="ghost" size="xs" className="ae-link-cell" onClick={()=>ctx.jump(5,"model.segments."+i+".windows")}>{fmt(value)}</Action>:
          <span className={value<0?"ae-error-text":undefined}>{fmt(value)}</span>;
      }}))]}/>
    <Grid ctx={ctx} title="逐框几何" path="model.frame_stations" paste actions={<RangeFill ctx={ctx} fields={dimensions}/>}
      columns={[{key:"label",label:"框号",render:f=>display(f.label)},...dimensions]}/>
    {ctx.model.segments.map((s,i)=><Grid key={s.id} ctx={ctx} path={"model.segments."+i+".stringers"} type="stringers"
      title={display(s.name)+" 典型桁"} paste columns={[
        {key:"name",label:"名称",text:true},{key:"count",label:"根数"},{key:"height_m",label:"桁高",unit:"m"},
        {key:"thickness_m",label:"桁厚",unit:"m"},{key:"root_width_m",label:"根宽",unit:"m"},
        {key:"conductivity_w_m_k",label:"导热系数",unit:"W/(m K)"},{key:"total_length_m",label:"有效总长",unit:"m"},{key:"crossings",label:"交叉数"}]}/>)}
  </>;
}
