import React, {useId, useState} from "react";
import {Archive, ArrowDownUp, Calculator, CircleCheck, CircleSlash, Columns2, Layers, Plus, Power, Trash2, TriangleAlert} from "lucide-react";
import {Button} from "@/components/ui/button";
import {Checkbox} from "@/components/ui/checkbox";
import {Label} from "@/components/ui/label";
import {Switch} from "@/components/ui/switch";
import {ToggleGroup, ToggleGroupItem} from "@/components/ui/toggle-group";
import {TooltipProvider} from "@/components/ui/tooltip";
import {Action, Hint, Numeric} from "../controls";
import {floorActive, fmt, nextId, update} from "../geometry/model";
import {beamFields, beamUsed, editFloor, floorDesign} from "./floors";

const modes = [["double_cavity_fin_v1","双空腔肋片",Columns2],["layered_floor_v1","分层地板",Layers],["specified_u_v1","指定 U",Calculator]];
const parts = [["ceiling","天花板"],["insulation","隔热层"],["beam","地板梁"],["deck","地板"],["carpet","毛毡"]];

/** Render dimensioned material and beam paths at one scale; plate symbols have no assumed thickness. @param {object} props */
function FloorSection({design,active}) {
  const hatch = useId();
  const wool = design.insulation ? design.insulation_m ?? 0 : 0;
  const beam = design.beam ? design.beam_length_m ?? 0 : 0;
  const felt = design.carpet ? design.carpet_m : 0;
  const scale = 105 / (Math.max(wool,beam) + felt || 1);
  const y = 38 + felt * scale;
  const bottom = y + Math.max(beam,wool)*scale;
  return <div className="tc-drawing tc-section" data-bypassed={!active}>
    <svg className="tc-sheet" viewBox="0 0 530 192" role="group" aria-label="地板双通道毫米剖面" data-testid="floor-section">
      <defs><pattern id={hatch} width="7" height="7" patternUnits="userSpaceOnUse">
        <rect width="7" height="7" fill="#1c5659"/><path d="M0 7L7 0" stroke="#80d2bc"/></pattern></defs>
      <text x="142" y="20">梁间通道</text><text x="388" y="20">地板梁通道</text>
      <path d="M265 24V166" stroke="#95c8d8" strokeDasharray="5 4" opacity=".6"/>
      {design.carpet && <Hint text={"毛毡 " + fmt(felt*1000) + " mm"}><g tabIndex={0} data-layer="carpet">
        <rect x="40" y="38" width="450" height={felt*scale} fill="#d79e56" className="tc-layer"/>
        <path d="M40 38H490" stroke="#ffdc92" strokeWidth="2" strokeDasharray="2 2"/>
      </g></Hint>}
      {design.deck && <Hint text="地板面板 / 仅示意"><path d={`M40 ${y}H490`} stroke="#ccdfe7" strokeWidth="3" tabIndex={0}/></Hint>}
      {design.insulation && <Hint text={"隔热层 " + fmt(wool*1000) + " mm"}><rect tabIndex={0} className="tc-layer"
        x="56" y={y} width="172" height={wool*scale} fill={"url(#"+hatch+")"} stroke="#9de5d1"/></Hint>}
      {design.beam && <Hint text={beam ? "梁长 " + fmt(beam*1000) + " mm" : "梁长待输入"}><g tabIndex={0}>
        <path d={`M340 ${y}h96M388 ${y}v${beam*scale}M340 ${y+beam*scale}h96`} stroke="#a6cbde" strokeWidth="6"/>
        {!beam && <path d={`M388 ${y}V150`} stroke="#a6cbde" strokeDasharray="5 5"/>}
      </g></Hint>}
      {design.ceiling && <Hint text="天花板 / 仅示意"><path d={`M40 ${bottom+7}H490`} stroke="#95b2be" strokeWidth="3" tabIndex={0}/></Hint>}
      <g color="#aad9ec" opacity={active ? 1 : 0.3}>
        {[32,498].map(x => <ArrowDownUp key={x} x={x-9} y="78" size={18}/>)}
      </g>
      <text x="142" y="177">{fmt(wool*1000)} mm</text>
      <text x="388" y="177">{design.beam && !beam ? "L 未指定" : "L " + fmt(beam*1000) + " mm"}</text>
    </svg>
  </div>;
}

/** Expose every floor instance and retain its inputs while any gate is closed. @param {object} props */
export function FloorEditor({project,busy,onChangeModel}) {
  const model = project.model;
  const floors = model.floors ?? [];
  const [selection,setSelection] = useState(null);
  const floor = floors.find(item => item.id === selection) ?? floors[0];
  const enabled = model.project_floor_enabled !== false;
  const active = !!floor && floorActive(model,floor);
  const design = floor && floorDesign(model,floor);
  const specified = design?.mode === "specified_u_v1";
  /** Add a new instance with an explicit zero area until measured. @param {object} segment */
  function add(segment) {
    const id = nextId(floors,"floor");
    const item = {id,name:segment.name+" 地板 "+(floors.length+1),segment_id:segment.id,area_m2:0,model:modes[0][0],
      segment_floor_enabled:true,branch_enabled:true,project_floor_enabled:true,insulation_m:0.0508,
      insulation_conductivity_w_m_k:0.038,carpet_enabled:false,carpet_thickness_m:0.006,carpet_conductivity_w_m_k:0.043};
    onChangeModel({...model,floors:[...floors,item]});
    setSelection(id);
  }
  /** Commit a physical input or drawing preference through a single immutable update. @param {object} changes @param {object} patch */
  function edit(changes,patch) {
    onChangeModel(editFloor(model,floor,changes,patch));
  }
  return <TooltipProvider><div className="tc tc-editor" data-testid="floor-editor">
    <div className="tc-row tc-heading">
      <Label><Power size={16}/>全局地板<Switch aria-label="全局地板" checked={enabled} disabled={busy}
        onCheckedChange={project_floor_enabled => onChangeModel({...model,project_floor_enabled})}/></Label>
      {!active && floor && <span className="tc-inline tc-muted" role="status"><CircleSlash size={15}/>已旁路</span>}
    </div>
    <div className="tc-paths">
      {(model.segments ?? []).map(segment => <div className="tc-inline tc-floor-option" key={segment.id}>
        <strong>{segment.name || segment.id}</strong>
        {floors.filter(item => item.segment_id === segment.id).map(item => {
          const Icon = floorActive(model,item) ? CircleCheck : CircleSlash;
          return <span key={item.id} className="tc-inline">
            <Button type="button" variant="outline" size="xs" aria-pressed={floor?.id === item.id} onClick={() => setSelection(item.id)}>
              <Icon/>{item.name || item.id}
            </Button>
            <Switch size="sm" checked={item.segment_floor_enabled !== false} disabled={busy} aria-label={item.name+" 舱段地板"}
              onCheckedChange={segment_floor_enabled => onChangeModel(update(model,"floors",item.id,{segment_floor_enabled}))}/>
          </span>;
        })}
        <Action icon={Plus} label={"新增地板 / "+segment.name} disabled={busy} onClick={() => add(segment)}/>
      </div>)}
      {!model.segments?.length && <span className="tc-muted">请先添加舱段</span>}
    </div>
    {floor && <div key={floor.id} className="tc-fields">
      <div className="tc-row tc-heading">
        <ToggleGroup type="single" aria-label="地板模型" value={design.mode} disabled={busy} onValueChange={mode => mode && edit({mode})}>
          {modes.map(([id,text,Icon]) => <ToggleGroupItem key={id} value={id}><Icon size={15}/>{text}</ToggleGroupItem>)}
        </ToggleGroup>
        <Label>分支<Switch aria-label="地板分支" checked={floor.branch_enabled !== false} disabled={busy} onCheckedChange={branch_enabled => edit({},{branch_enabled})}/></Label>
        {floor.project_floor_enabled === false && <Label>实例<Switch aria-label="地板实例" checked={false} disabled={busy} onCheckedChange={project_floor_enabled => edit({},{project_floor_enabled})}/></Label>}
        <Action label="删除地板" icon={Trash2} disabled={busy} onClick={() => {
          const sections = {...model.metadata?.floor_sections};
          delete sections[floor.id];
          onChangeModel({...model,floors:floors.filter(item => item.id !== floor.id),metadata:{...model.metadata,floor_sections:sections}});
        }}/>
      </div>
      <div className="tc-row">{parts.map(([key,title]) => {
        const drawingOnly = specified || key === "ceiling" || key === "deck";
        return <Hint key={key} text={drawingOnly ? "仅剖面存档" : "控制对应热路输入"}><Label>
          <Checkbox aria-label={title} checked={!!design[key]} disabled={busy} onCheckedChange={value => edit({[key]:value,
            ...(key === "carpet" && value && !design.carpet_m ? {carpet_m:0.006} : {})})}/>{title}{drawingOnly && <Archive size={12}/>}
        </Label></Hint>;
      })}</div>
      <FloorSection {...{design,active}}/>
      <div className="tc-input-grid">
        <Label>面积 (m²)<Numeric label="地板面积 m²" value={floor.area_m2} disabled={busy} onChange={area_m2 => edit({},{area_m2})}/></Label>
        {["insulation","carpet"].map(key => {
          const title = key === "carpet" ? "毛毡" : "隔热层";
          const conductivity = key + "_conductivity_w_m_k";
          return <React.Fragment key={key}>
            <Label>{title} (mm)<Numeric label={title + " 厚度 mm"} scale={1000} value={design[key+"_m"]} disabled={busy || !design[key]}
              onChange={v => edit({[key+"_m"]:v})}/></Label>
            <Label>{title} λ<Numeric label={title + " 导热系数"} value={floor[conductivity] ?? (key === "carpet" ? 0.043 : 0.038)}
              disabled={busy || !design[key]} onChange={v => edit({},{[conductivity]:v})}/></Label>
          </React.Fragment>;
        })}
      </div>
      <div className="tc-row tc-heading"><strong>地板梁</strong>
        {specified && design.beam_u == null && <span className="tc-inline tc-error"><TriangleAlert size={14}/>需指定 U 值</span>}
      </div>
      <div className="tc-input-grid">{beamFields.map(([key,,title]) => {
        const used = beamUsed(design,key,active);
        const Icon = used ? Calculator : Archive;
        const meaning = key === "beam_u" ? specified ? "U W/(m² K)" : design.mode === "layered_floor_v1" ? "u 面积比" : "u 周缘 (m)" : title;
        return <Label key={key}><span className="tc-inline"><Hint text={used ? "参与计算" : "仅存档，当前未参与计算"}>
          <span tabIndex={0} className={used ? "tc-derived" : "tc-muted"}><Icon size={14}/></span></Hint>{meaning}</span>
          <Numeric label={meaning} optional disabled={busy} value={design[key]} onChange={v => edit({[key]:v})}/>
        </Label>;
      })}</div>
    </div>}
  </div></TooltipProvider>;
}
