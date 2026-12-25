import React,{useState} from "react";
import {Button} from "@/components/ui/button";
import {Input} from "@/components/ui/input";
import {Label} from "@/components/ui/label";
import {Switch} from "@/components/ui/switch";
import {Collapsible,CollapsibleContent,CollapsibleTrigger} from "@/components/ui/collapsible";
import {Checkbox} from "@/components/ui/checkbox";
import {Table,TableHeader,TableHead,TableRow,TableBody,TableCell} from "@/components/ui/table";
import {Dialog,DialogTrigger,DialogContent,DialogTitle,DialogFooter} from "@/components/ui/dialog";
import {ChevronRight,CircleAlert,ClipboardPaste,Plus,Trash2} from "lucide-react";
import {AppTooltip} from "../../../workbench/ui/AppTooltip";
import {WorkflowSelect} from "../../../workflow/Select";
import {MathSymbol,cleanDisplayLabel} from "../../../workflow/MathSymbol";
import {applyGrid,get,insertFrame,makeRow,rowReferenced,sides,stations} from "./editorModel";

/** Clean labels from imported projects without rewriting their source data. @param {unknown} value @returns {string} */
export function display(value){return cleanDisplayLabel(value).replace(/\s+[|/]\s+/g," ");}
/** Print measured values without displaying null as zero. @param {?number} n @returns {string} */
export function fmt(n){return Number.isFinite(n)?String(Number(n.toFixed(6))):"—";}
/** Map stable identifiers to readable names. @param {object[]} rows @returns {Array} */
export function choices(rows){return rows.map((row,i)=>[row.id,display(row.label||row.name)||"未命名 "+(i+1)]);}
/** Small secondary action shared across step toolbars. @param {object} props */
export function Action(props){return <Button type="button" size="sm" variant="outline" {...props}/>;}
/** Section with a frozen-width title and wrapping actions. @param {object} props */
export function Block({title,actions,children,path}){
  return <section className="ae-block" data-path={path}><div className="ae-bar"><h3>{title}</h3>{actions}</div>{children}</section>;
}
/** Keep advanced tables unmounted until requested or targeted by a diagnostic. @param {object} props @returns {React.JSX.Element} */
export function Extension({title,target,children}){
  return <Collapsible className="ae-extension ae-block" key={target||""} defaultOpen={!!target}>
    <CollapsibleTrigger asChild><Action variant="ghost" className="ae-extension-trigger">
      <ChevronRight aria-hidden="true"/>{title}<span className="ae-muted">选填</span>
    </Action></CollapsibleTrigger>
    <CollapsibleContent className="ae-extension-body">{children}</CollapsibleContent>
  </Collapsible>;
}
/** Label, symbol and engineering unit occupy distinct inline boxes. @param {object} props */
export function Caption({label,symbol,unit}){
  return <span className="ae-caption">{label}{symbol&&<MathSymbol text={symbol}/>}{unit&&<small>{unit}</small>}</span>;
}
/** Numeric edits publish SI values while preserving incomplete keystrokes. @param {object} props */
export function NumberBox({value,change,scale=1,...props}){
  const [draft,setDraft]=useState(null);
  return <Input type="number" step="any" inputMode="decimal" placeholder="待补" {...props}
    value={draft??(value==null?"":Number((value*scale).toPrecision(12)))}
    onBlur={()=>setDraft(null)} onChange={e=>{
      const el=e.currentTarget;
      setDraft(el.value);
      if(!el.validity.badInput) change(el.value===""?null:el.valueAsNumber/scale);
    }}/>;
}
/** Render a bound cell or labelled engineering control. @param {object} props */
export function Field({ctx,path,label,symbol,unit,options,text,toggle,check,disabled,cell,scale,onPaste,change,fallback,optional,min,max}){
  const value=get(ctx.project,path)??fallback;
  const update=change??(v=>ctx.set(path,optional&&(v===null||v==="")?undefined:v));
  const problem=ctx.errors.get(path);
  const common={"aria-label":label,"aria-invalid":!!problem,"data-path":path,disabled,onPaste,"aria-description":problem?.message};
  const Toggle=check?Checkbox:Switch;
  const control=toggle||check?<Toggle {...common} checked={!!value} onCheckedChange={update}/>:
    options?<WorkflowSelect {...common} compact options={optional?[["","未指定"],...options]:options} value={value} placeholder="待选" onChange={update}/>:
    text?<Input {...common} value={String(value??"").replace(/\s+[|/]\s+/g," ").replace(/[_\u00b7]/g," ")} placeholder={optional?"选填":"待补"} onChange={e=>update(e.target.value)}/>:
    <NumberBox {...common} value={value} scale={scale} change={update} min={min} max={max} placeholder={optional?"选填":"待补"}/>;
  const field=<span className={toggle||check?"ae-switch-control":"ae-control"}>
    {control}
    {problem&&<AppTooltip label={problem.message} side="top">
      <span className="ae-field-error" aria-label={problem.message}><CircleAlert size={12}/></span>
    </AppTooltip>}
  </span>;
  if(cell) return field;
  return <Label className={toggle||check?"ae-toggle":"ae-field"}><Caption {...{label,symbol,unit}}/>{field}</Label>;
}

/** Parse a visible clipboard region before publishing one immutable table change. @param {object} props */
function ImportGrid({run}){
  const [open,show]=useState(false),[value,edit]=useState(""),[error,fail]=useState("");
  return <Dialog open={open} onOpenChange={show}>
    <DialogTrigger asChild><Action><ClipboardPaste size={13} aria-hidden="true"/>批量粘贴</Action></DialogTrigger>
    <DialogContent className="ae-import" aria-describedby={undefined}><DialogTitle>从 Excel、TSV 或 CSV 粘贴</DialogTitle>
      <p className="ae-muted ae-import-hint">支持从表格软件复制多行多列数据后直接粘贴写入</p>
      <textarea className="ae-paste" aria-label="表格数据" value={value} onChange={e=>edit(e.target.value)}/>
      {error&&<strong role="alert" className="ae-error-text">{error}</strong>}
      <DialogFooter>
        <Action onClick={()=>show(false)}>取消</Action>
        <Button type="button" size="sm" disabled={!value.trim()} onClick={()=>{
          const message=run(value);
          fail(message);
          if(!message){edit("");show(false);}
        }}>写入表格</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}

/** A schema-driven grid for direct edits, rectangular pastes and protected row operations. @param {object} props */
export function Grid({ctx,path,title,columns,type,paste,actions,tools,transform,protect,extra,create,remove=true,optional=false}){
  const rows=get(ctx.project,path)??[];
  const [error,fail]=useState("");
  const editable=columns.filter(c=>!c.render&&!c.readOnly);
  const factory=create??(type?i=>makeRow(type,i):undefined);
  const withActions=!!(tools||factory&&remove);
  const publish=list=>ctx.set(path,transform?transform(list):list);
  /** Reject malformed imports atomically. @param {string} value @param {number} start @param {number} offset @returns {string} */
  function importRows(value,start=0,offset=0){
    try{publish(applyGrid(rows,value,editable,factory,start,offset));return "";}
    catch(error){
      if(!(error instanceof RangeError||error instanceof TypeError||error instanceof SyntaxError)) throw error;
      return error.message;
    }
  }
  return <Block title={title} path={path} actions={<div className="ae-bar-actions">{actions}
    {paste&&<ImportGrid run={importRows}/>}
    {factory&&<Action className="ae-action-add" aria-label={"新增"+title} onClick={()=>publish([...rows,factory(rows.length)])}><Plus size={13} aria-hidden="true"/>新增{type==="bands"?"分带":""}</Action>}</div>}>
    {error&&<strong role="alert" className="ae-error-text ae-grid-error">{error}</strong>}
    <Table aria-label={title}><TableHeader><TableRow>
      {columns.map(({key,...caption})=><TableHead key={key}><Caption {...caption}/></TableHead>)}
      {withActions&&<TableHead className="ae-actions">操作</TableHead>}
    </TableRow></TableHeader><TableBody>
      {!rows.length&&<TableRow><TableCell colSpan={columns.length+Number(withActions)} className="ae-table-empty">暂无记录，可点击右上角新增</TableCell></TableRow>}
      {rows.map((row,i)=>{
        const base=path+"."+i,blocked=protect&&rowReferenced(ctx.project,row),detail=extra?.(row,i);
        return <React.Fragment key={row.id??i}>
          <TableRow data-path={base} data-active={ctx.selection===base||ctx.selection.startsWith(base+".")} onFocus={()=>ctx.select(base)} onClick={()=>ctx.select(base)}>
            {columns.map(c=>{
              const {key,...props}=c;
              return <TableCell key={key} className={c.render?"ae-derived":undefined}>
                {c.render?c.render(row,i):<Field ctx={ctx} cell path={base+"."+key} optional={optional} {...props}
                  fallback={typeof c.fallback==="function"?c.fallback(row):c.fallback}
                  disabled={typeof c.disabled==="function"?c.disabled(row,i):c.disabled}
                  change={c.update?v=>ctx.set(base,c.update(row,v)):undefined}
                  onPaste={paste?e=>{
                    const text=e.clipboardData.getData("text/plain");
                    if(!/[\t\n,]/.test(text)) return;
                    e.preventDefault();fail(importRows(text,i,editable.indexOf(c)));
                  }:undefined}/>}
              </TableCell>;
            })}
            {withActions&&<TableCell className="ae-actions"><div className="ae-tools">{tools?.(row,i)}
              {factory&&remove&&<AppTooltip label={blocked?"已被引用，无法删除":"删除此行"} side="top"><Action variant="ghost" size="xs" className="ae-action-delete" disabled={blocked} onClick={()=>{
                const list=rows.filter((_,j)=>i!==j);
                if(type?.endsWith("_stations")&&i>0&&i<rows.length-1){
                  const a=rows[i-1].spacing_to_next_m,b=row.spacing_to_next_m;
                  list[i-1]={...list[i-1],spacing_to_next_m:a==null||b==null?null:a+b};
                }
                publish(list);
              }}><Trash2 size={12} aria-hidden="true"/>删除</Action></AppTooltip>}</div></TableCell>}
          </TableRow>
          {detail&&<TableRow className="ae-detail-row"><TableCell colSpan={columns.length+Number(withActions)}>{detail}</TableCell></TableRow>}
        </React.Fragment>;
      })}
    </TableBody></Table>
  </Block>;
}

/** Keep the selected segment stable across geometry, wall, floor and window views. @param {object} props */
export function Segments({ctx}){
  return <div className="ae-segments-bar">
    <span className="ae-segments-label">当前舱段</span>
    <div className="ae-segments">{ctx.model.segments.map((s,i)=><Action key={s.id}
      aria-pressed={ctx.index===i} onClick={()=>ctx.select("model.segments."+i)}>{display(s.name)||"未命名"}</Action>)}
      {!ctx.model.segments.length&&<Action onClick={()=>ctx.jump(1,"model.segments")}>添加舱段</Action>}</div>
  </div>;
}

/** Commit counts on blur so intermediate digits never truncate existing rows. @param {object} props */
function Count({ctx,type,label}){
  const rows=ctx.model[type], [value,edit]=useState(null), [error,fail]=useState("");
  return <Label className="ae-field">{label}
    <Input type="number" min={0} step={1} aria-label={label} value={value??rows.length}
      onChange={e=>edit(e.target.value)} onKeyDown={e=>{if(e.key==="Enter") e.currentTarget.blur();}}
      onBlur={()=>{
        if(value==null) return;
        const count=Number(value);
        edit(null);
        if(value===""||!Number.isSafeInteger(count)||count<0||count>10000){fail("数量无效");return;}
        if(rows.slice(count).some(r=>rowReferenced(ctx.project,r))){fail("已被引用");return;}
        fail("");ctx.set("model."+type,Array.from({length:count},(_,i)=>rows[i]??makeRow(type,i)));
      }}/>
    {error&&<strong role="alert" className="ae-error-text">{error}</strong>}</Label>;
}

/** Station spacing and optional mirrored stringer generation. @param {object} props */
function StationTable({ctx,frames=false}){
  const [spacing,setSpacing]=useState(null);
  const type=frames?"frame_stations":"stringer_stations",rows=ctx.model[type],path="model."+type;
  const label=frames?"框":"桁",frameOptions=choices(ctx.model.frame_stations);
  return <Grid {...{ctx,path,type}} title={label+"表"} paste protect transform={list=>stations(list,list.length)}
    actions={<div className="ae-bar-actions"><NumberBox className="ae-spacing-input" aria-label={label+"等距间距"} value={spacing} change={setSpacing} placeholder="间距 m"/>
      <Action className="ae-action-spacing" disabled={!(spacing>0)||rows.length<2} onClick={()=>ctx.set(path,stations(rows,rows.length,spacing,type))}>等距填充</Action>
      {!frames&&<><Action disabled={!rows.length} onClick={()=>ctx.set(path,stations(rows,rows.length,spacing,type,true))}>对称生成</Action>
        <Action onClick={()=>ctx.set(path,rows.map((r,i)=>({...r,label:String(i+1)})))}>连续编号</Action></>}</div>}
    columns={[{key:"label",label:label+"号",text:true},{key:"spacing_to_next_m",label:label+"间距",unit:"m",disabled:(_,i)=>frames&&i===rows.length-1},
      ...frames?[{key:"x",label:"累计站位",unit:"m",render:(_,i)=>fmt(ctx.local.frames[i]?.x_m)}]:
        [{key:"side",label:"侧别",options:sides},{key:"start_frame_id",label:"起框",options:frameOptions},{key:"end_frame_id",label:"止框",options:frameOptions}]]}
    tools={frames?(row,i)=><Action variant="ghost" size="xs" className="ae-action-insert" disabled={i===rows.length-1} onClick={()=>ctx.set(path,insertFrame(rows,i))}>插入{display(row.label)}a</Action>:null}/>;
}

/** Edit additional properties without duplicating the owning table's row actions. @param {object} props @returns {React.JSX.Element} */
export function PropertyGrid({ctx,path,title,label,columns}){
  const target=ctx.target?.startsWith(path+".")&&columns.some(c=>ctx.target.endsWith("."+c.key))&&ctx.target;
  return <Extension title={title} target={target}>
    {get(ctx.project,path)?.length?<Grid ctx={ctx} title={label+"物性"} path={path} optional columns={[
      {key:"name",label,render:(row,i)=>display(row.name)||label+" "+(i+1)},...columns]}/>:
      <div className="ae-empty ae-muted">暂无{label}</div>}
  </Extension>;
}

/** Describe installed hardware only. Operating states belong to the scenario set. @param {object} props @returns {React.JSX.Element} */
function Hardware({ctx,zones}){
  const segments=choices(ctx.model.segments);
  const surfaces=ctx.model.segments.flatMap(s=>[[s.id,display(s.name)],
    ...choices(s.windows).map(([id,name])=>[id,display(s.name)+" "+name])]);
  const common=[{key:"name",label:"名称",text:true},{key:"zone_id",label:"所属温区",options:zones}];
  const target=/^model\.(internal_radiations|deicing_systems|leakage_paths)\b/.test(ctx.target)&&ctx.target;
  return <Extension title="附加热源与边界硬件（第三章）" target={target}>
    <Grid ctx={ctx} title="内表面长波辐射偶对" path="model.internal_radiations" type="internal_radiations" optional protect columns={[
      ...common,{key:"source_segment_id",label:"辐射舱段",options:segments},{key:"target_segment_id",label:"接收舱段",options:segments},
      {key:"area_m2",label:"辐射面积",unit:"m²"},{key:"view_factor",label:"角系数",min:0,max:1},
      {key:"emissivity_eff",label:"有效发射率",min:0,max:1}]}/>
    <Grid ctx={ctx} title="防冰系统" path="model.deicing_systems" type="deicing_systems" optional protect columns={[
      ...common,{key:"type",label:"防冰形式",optional:false,options:[["hot_air_jet","热空气防冰射流"],["electric_film","电热风挡"],["electric_wire","电热丝风挡"]]},
      {key:"surface_ref_id",label:"加热表面",options:surfaces},{key:"heat_area_m2",label:"加热面积",unit:"m²"}]}
      extra={(row,i)=>{
        const path="model.deicing_systems."+i;
        return <div className="ae-fields">
          {row.type==="hot_air_jet"?<>
            <Field ctx={ctx} optional path={path+".geometry"} label="射流表面" options={[["flat","平面"],["curved","曲面"]]}/>
            <Field ctx={ctx} optional path={path+".slot_width_b_m"} label="喷口宽度" symbol="b" unit="m"/>
            <Field ctx={ctx} optional path={path+".jet_length_x_m"} label="射流长度" symbol="x" unit="m"/>
          </>:<>
            <Field ctx={ctx} optional path={path+".max_power_density_w_m2"} label="最大功率密度" unit="W/m²"/>
            <Field ctx={ctx} optional path={path+".inward_fraction"} label="向舱放热比例" min={0} max={1}/>
            <Field ctx={ctx} optional path={path+".target_inner_temp_c"} label="目标内表面温度" unit="°C"/>
          </>}
        </div>;
      }}/>
    <Grid ctx={ctx} title="空气密封泄漏通道" path="model.leakage_paths" type="leakage_paths" optional protect columns={[
      ...common,{key:"location_type",label:"密封位置",text:true},
      {key:"direction",label:"泄漏方向",optional:false,options:[["outflow","冷气外泄"],["inflow","外气渗入"]]},
      {key:"equivalent_orifice_area_m2",label:"等效孔口面积",unit:"m²"},
      {key:"allowable_leak_rate_kg_s",label:"允许漏气率",unit:"kg/s"},{key:"ref_delta_p_pa",label:"参考压差",unit:"Pa"}]}/>
  </Extension>;
}

/** Step one binds frame and temperature-zone IDs independently of display names. @param {object} props */
export function Step1Skeleton({ctx}){
  const frames=choices(ctx.model.frame_stations),zones=choices(ctx.model.zones);
  const zoneOptions=[["","外部边界"],...zones];
  return <>
    <Block title="机型定义"><div className="ae-fields">
      <Field ctx={ctx} path="model.name" text label="机型名"/>
      <Field ctx={ctx} path="model.reference_datum_m" label="基准站位" unit="m"/>
      {[["frame_stations","框总数"],["stringer_stations","桁总数"],["partitions","隔板数"],["segments","舱段数"]].map(([type,label])=>
        <Count key={type} {...{ctx,type,label}}/>)}
    </div></Block>
    <StationTable ctx={ctx} frames/><StationTable ctx={ctx}/>
    <Grid ctx={ctx} path="model.zones" type="zones" title="温区" protect columns={[
      {key:"name",label:"温区名称",text:true},{key:"default_temp_c",label:"默认舱温",unit:"°C"},{key:"group",label:"分组",text:true}]}/>
    <PropertyGrid ctx={ctx} path="model.zones" title="温区第三章扩展物性" label="温区" columns={[
      {key:"volume_m3",label:"容积",unit:"m³"},{key:"pressure_pa",label:"舱压",unit:"Pa"},
      {key:"equipment_thermal_mass_j_k",label:"设备热容",unit:"J/K"}]}/>
    <Grid ctx={ctx} path="model.segments" type="segments" title="舱段" protect columns={[
      {key:"name",label:"舱段名称",text:true},{key:"bounds.start_frame_id",label:"起框",options:frames},
      {key:"bounds.end_frame_id",label:"止框",options:frames},{key:"bounds.coverage",label:"覆盖部位",options:[...sides,["sector","扇区"]]},
      {key:"bounds.sector_fraction",label:"扇区占比",disabled:s=>s.bounds.coverage!=="sector"},{key:"zone_id",label:"温区",options:zones}]}/>
    <Grid ctx={ctx} path="model.partitions" type="partitions" title="隔板" columns={[
      {key:"name",label:"隔板名称",text:true},{key:"frame_id",label:"所在框",options:frames},{key:"side",label:"侧别",options:sides},
      {key:"left_zone_id",label:"左温区",options:zoneOptions},{key:"right_zone_id",label:"右温区",options:zoneOptions},
      {key:"area_m2",label:"面积",unit:"m²"},{key:"thickness_m",label:"板厚",unit:"m"},
      {key:"conductivity_w_m_k",label:"导热系数",unit:"W/(m K)"},{key:"insulation_m",label:"隔热厚度",unit:"m"},
      {key:"insulation_k",label:"隔热导热系数",unit:"W/(m K)"}]}/>
    <PropertyGrid ctx={ctx} path="model.partitions" title="隔板第三章扩展物性" label="隔板" columns={[
      {key:"perimeter_m",label:"周长",symbol:"u",unit:"m"},
      {key:"edge_fin_geometry",label:"边缘肋片形式",options:[["strip","条带"],["circular","圆形"],["rectangular","矩形"]]},
      {key:"adjacent_h_w_m2_k",label:"邻舱换热系数",symbol:"h_a",unit:"W/(m² K)"},
      {key:"metal_conductivity_w_m_k",label:"金属导热系数",unit:"W/(m K)"},
      {key:"insulation_conductivity_w_m_k",label:"隔热层导热系数",unit:"W/(m K)"}]}/>
    <Hardware ctx={ctx} zones={zones}/>
  </>;
}
