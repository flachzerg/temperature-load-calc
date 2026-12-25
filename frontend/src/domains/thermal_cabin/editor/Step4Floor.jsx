import React from "react";
import {Block,Field,Segments,choices} from "./Step1Skeleton";
import {beamFields,floorLayers} from "./editorModel";

/** Select the active adjacent boundary and expose only the associated source data. @param {object} props */
function FloorBoundary({ctx,path,floor}){
  const adjacent=floor.adjacent??{};
  return <div className="ae-fields">
    <Field ctx={ctx} path={path+".area_m2"} label="地板面积" unit="m²"/>
    <Field ctx={ctx} path={path+".position.mode"} label="位置基准" options={[["height","高度"],["stringer","桁位"]]}/>
    {floor.position?.mode==="stringer"?
      <Field ctx={ctx} path={path+".position.stringer_id"} label="对应桁位" options={choices(ctx.model.stringer_stations)}/>:
      <Field ctx={ctx} path={path+".position.height_m"} label="地板高度" unit="m"/>}
    <Field ctx={ctx} path={path+".adjacent.kind"} label="邻接边界" options={[["zone","温区"],["external","外部边界"]]}
      change={kind=>ctx.set(path+".adjacent",{...adjacent,kind,temp_mode:kind==="zone"?"adjacent":"ambient"})}/>
    {adjacent.kind==="zone"?
      <Field ctx={ctx} path={path+".adjacent.zone_id"} label="邻接温区" options={choices(ctx.model.zones.filter(z=>z.id!==ctx.segment.zone_id))}/>:
      <Field ctx={ctx} path={path+".adjacent.label"} label="邻接名称" text/>}
    <Field ctx={ctx} path={path+".adjacent.temp_mode"} label="边界温度" options={adjacent.kind==="zone"?[["adjacent","相邻舱温"]]:
      [["ambient","环境温度"],["wingbox","翼盒温度"],["fixed","指定温度"]]}/>
    {adjacent.temp_mode==="fixed"&&<Field ctx={ctx} path={path+".adjacent.fixed_temp_c"} label="指定温度" unit="°C"/>}
    <Field ctx={ctx} path={path+".method"} label="计算方法" change={method=>{
      const next={...floor,method};
      if(method==="handoff_wingbox") for(const [key] of floorLayers.slice(0,3)) next[key]={...floor[key],enabled:true};
      ctx.set(path,next);
    }} options={[
      ["layered_beam","分层与梁传热"],["specified_u","指定传热系数"],["handoff_wingbox","交接翼盒模型"]]}/>
    {floor.method==="specified_u"&&<Field ctx={ctx} path={path+".specified_u_w_m2_k"} label="传热系数" symbol="U" unit="W/(m² K)"/>}
  </div>;
}

/** Step four gates both floor channels without dropping inactive layer or beam values. @param {object} props */
export function Step4Floor({ctx}){
  const path=ctx.base+".floor",floor=ctx.segment?.floor;
  return <>
    <div className="ae-master">
      <Field ctx={ctx} path="model.floor_enabled" label="考虑地板换热" toggle/>
      <span className="ae-muted ae-master-hint">关闭时跳过地板传热计算，已录入参数将保留</span>
    </div>
    {ctx.model.floor_enabled&&<><Segments ctx={ctx}/>
      {floor&&<Block title="舱段地板" path={path} actions={<Field ctx={ctx} path={path+".enabled"} label="启用地板" toggle/>}>
        {floor.enabled&&<FloorBoundary {...{ctx,path,floor}}/>}
      </Block>}
      {floor?.enabled&&floor.method!=="specified_u"&&<>
        <Block title="双通道构造">
          {floorLayers.filter(([key])=>floor.method!=="handoff_wingbox"||key!=="felt").map(([key,name])=><div className="ae-floor-layer" data-enabled={Boolean(floor[key]?.enabled)} key={key}>
            <Field ctx={ctx} path={path+"."+key+".enabled"} label={name} check disabled={floor.method==="handoff_wingbox"}/>
            {floor[key]?.enabled&&<>
              <Field ctx={ctx} path={path+"."+key+".thickness_m"} label={name+"厚度"} symbol="δ" scale={1000} unit="mm"/>
              <Field ctx={ctx} path={path+"."+key+".conductivity_w_m_k"} label={name+"导热"} symbol="λ" unit="W/(m K)"/>
            </>}
          </div>)}
        </Block>
        {floor.method==="handoff_wingbox"?<Block title="翼盒参数" path={path+".wingbox"}><div className="ae-fields">
          {[["length_m","长度","m"],["beam_height_m","梁高","m"],["beam_thickness_m","梁厚","m"],["beam_spacing_m","梁间距","m"],
            ["beam_count","梁数"],["cavity_count","夹层数"],["outside_h_w_m2_k","外侧换热系数","W/(m² K)"],["effective_emissivity","有效发射率"]]
            .map(([key,label,unit])=><Field key={key} ctx={ctx} path={path+".wingbox."+key} {...{label,unit}}/>)}
        </div></Block>:<Block title="地板梁" path={path+".beam"}><div className="ae-fields">
          <Field ctx={ctx} path={path+".beam.count"} label="梁数"/>
          {beamFields.map(({key,...props})=><Field key={key} ctx={ctx} path={path+".beam."+key} {...props}/>)}
        </div></Block>}
      </>}
    </>}
  </>;
}
