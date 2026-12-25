import React,{useState} from "react";
import {Action,Block,Field,Grid,PropertyGrid,Segments,fmt} from "./Step1Skeleton";

/** Step five separates conduction area from optional optical geometry. @param {object} props */
export function Step5Glazing({ctx}){
  const [expanded,expand]=useState(null);
  const path=ctx.base+".windows",solar="model.solar_policy";
  return <>
    <Block title="太阳策略"><div className="ae-fields">
      <Field ctx={ctx} path={solar+".mode"} label="投影方式" options={[
        ["max_projection","最大投影扫描"],["side_independent","侧向独立照射"],["direct","给定太阳方向"]]}/>
      {ctx.model.solar_policy.mode==="direct"&&<>
        <Field ctx={ctx} path={solar+".azimuth_deg"} label="方位角" unit="°"/>
        <Field ctx={ctx} path={solar+".elevation_deg"} label="高度角" unit="°"/>
      </>}
    </div></Block>
    <Segments ctx={ctx}/>
    {ctx.segment&&<Grid ctx={ctx} title="窗组" path={path} type="windows" paste protect
      actions={<Action onClick={()=>ctx.jump(2,ctx.base+".skin_area.value_m2")}>面积闭合</Action>}
      columns={[{key:"name",label:"窗组名",text:true},{key:"count",label:"数量"},{key:"area_m2",label:"单片面积",unit:"m²"},
        {key:"total",label:"总面积",unit:"m²",render:w=>w.count==null||w.area_m2==null?"—":fmt(w.count*w.area_m2)},
        {key:"u_w_m2_k",label:"传热系数",symbol:"U",unit:"W/(m² K)"},{key:"transmittance",label:"透射率",symbol:"τ"},
        {key:"symmetric",label:"对称窗组",toggle:true,readOnly:true}]}
      tools={(w,i)=><Action variant="ghost" size="xs" className="ae-action-detail" aria-expanded={expanded===w.id} onClick={()=>{
        ctx.select(path+"."+i);expand(expanded===w.id?null:w.id);
      }}>光学几何</Action>}
      extra={(w,i)=>{
        const base=path+"."+i;
        if(expanded!==w.id&&!ctx.target?.startsWith(base+".optical")&&!ctx.target?.startsWith(base+".normal")) return null;
        return <div className="ae-row-detail">
          <div className="ae-row-detail-title">光学几何与法向量</div>
          <div className="ae-fields">
            <Field ctx={ctx} path={base+".optical_override"} label="独立光学几何" toggle/>
            {w.optical_override&&<>
              <Field ctx={ctx} path={base+".optical_count"} label="光学数量"/>
              <Field ctx={ctx} path={base+".optical_area_m2"} label="光学单片面积" unit="m²"/>
            </>}
            {["x","y","z"].map((axis,n)=><Field key={axis} ctx={ctx} path={base+".normal."+n} label={"法向量 "+axis} symbol={"n_"+axis}/>)}
          </div>
        </div>;
      }}/>}
    {ctx.segment&&<PropertyGrid ctx={ctx} path={path} title="透明面第三章扩展物性" label="窗组" columns={[
      {key:"optical_layers",label:"多层光学",render:w=>{
        const count=(w.optical_layers??w.layers)?.length;
        return count?count+" 层":"整体透射率";
      }},
      {key:"secondary_inward_fraction",label:"二次向舱放热比例",unit:"0–1",min:0,max:1}]}/>}
  </>;
}
