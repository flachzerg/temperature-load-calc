import React, {useId, useState} from "react";
import {ArrowDownUp, Calculator, CircleSlash, Columns2, Layers, Plus, Power, Ruler, SquareStack, Trash2, TriangleAlert} from "lucide-react";
import {Button} from "@/components/ui/button";
import {Checkbox} from "@/components/ui/checkbox";
import {Label} from "@/components/ui/label";
import {Switch} from "@/components/ui/switch";
import {displayLabel} from "../../../workbench/production/fleetModel";
import {MathSymbol} from "../../../workflow/MathSymbol";
import {WorkflowSelect} from "../../../workflow/Select";
import {SlidingTabContainer} from "../../../workflow/TabsBar";
import {Action, Hint, Numeric} from "../controls";
import {floorActive, fmt, nextId, update} from "../geometry/model";
import {beamFields, beamUsed, editFloor, floorDesign} from "./floors";

const modes = [["double_cavity_fin_v1","双空腔肋片",Columns2],["layered_floor_v1","分层地板",Layers],["specified_u_v1","指定 U",Calculator]];
const parts = [["ceiling","天花板"],["insulation","隔热层"],["beam","地板梁"],["deck","地板"],["carpet","毛毡"]];

/** Clean user-facing label without raw snake_case identifiers. @param {string} raw @param {string} fallback */
function safeName(raw, fallback) {
  const text = String(raw ?? "").trim();
  if (text && !/^[A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)+$/.test(text)) return displayLabel(text);
  return fallback;
}

const BEAM_SYMBOLS = {
  beam_length_m: ["L", "(m)"],
  beam_conductivity_w_m_k: ["\\lambda", "W/(m K)"],
  a1_m2: ["A_1", "(m²)"],
  a2_m2: ["A_2", "(m²)"],
  a3_m2: ["A_3", "(m²)"],
  a4_m2: ["A_4", "(m²)"],
};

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
      {design.deck && <Hint text="地板面板"><path d={`M40 ${y}H490`} stroke="#ccdfe7" strokeWidth="3" tabIndex={0}/></Hint>}
      {design.insulation && <Hint text={"隔热层 " + fmt(wool*1000) + " mm"}><rect tabIndex={0} className="tc-layer"
        x="56" y={y} width="172" height={wool*scale} fill={"url(#"+hatch+")"} stroke="#9de5d1"/></Hint>}
      {design.beam && <Hint text={beam ? "梁长 " + fmt(beam*1000) + " mm" : "梁长待输入"}><g tabIndex={0}>
        <path d={`M340 ${y}h96M388 ${y}v${beam*scale}M340 ${y+beam*scale}h96`} stroke="#a6cbde" strokeWidth="6"/>
        {!beam && <path d={`M388 ${y}V150`} stroke="#a6cbde" strokeDasharray="5 5"/>}
      </g></Hint>}
      {design.ceiling && <Hint text="天花板"><path d={`M40 ${bottom+7}H490`} stroke="#95b2be" strokeWidth="3" tabIndex={0}/></Hint>}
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
  const segments = model.segments ?? [];
  const [selection,setSelection] = useState(null);
  const [segmentPick,setSegmentPick] = useState(null);
  const floor = floors.find(item => item.id === selection) ?? floors[0];
  const activeSegment = segments.find(item => item.id === (segmentPick ?? floor?.segment_id)) ?? segments[0];
  const segFloors = activeSegment ? floors.filter(item => item.segment_id === activeSegment.id) : floors;
  const enabled = model.project_floor_enabled !== false;
  const active = !!floor && floorActive(model,floor);
  const design = floor && floorDesign(model,floor);
  const specified = design?.mode === "specified_u_v1";
  const activeSegIdx = activeSegment ? segments.indexOf(activeSegment) : 0;
  const activeSegTitle = activeSegment ? safeName(activeSegment.name, `舱段 ${activeSegIdx + 1}`) : "";
  /** Add a new instance with an explicit zero area until measured. @param {object} segment */
  function add(segment) {
    const id = nextId(floors,"floor");
    const item = {id,name:segment.name+" 地板 "+(floors.length+1),segment_id:segment.id,area_m2:0,model:modes[0][0],
      segment_floor_enabled:true,branch_enabled:true,project_floor_enabled:true,insulation_m:0.0508,
      insulation_conductivity_w_m_k:0.038,carpet_enabled:false,carpet_thickness_m:0.006,carpet_conductivity_w_m_k:0.043};
    onChangeModel({...model,floors:[...floors,item]});
    setSegmentPick(segment.id);
    setSelection(id);
  }
  /** Switch segment while selecting its first floor if available. @param {string} nextSegId */
  function pickSegment(nextSegId) {
    setSegmentPick(nextSegId);
    const match = floors.find(item => item.segment_id === nextSegId);
    if (match) setSelection(match.id);
  }
  /** Commit a physical input or drawing preference through a single immutable update. @param {object} changes @param {object} patch */
  function edit(changes,patch) {
    onChangeModel(editFloor(model,floor,changes,patch));
  }
  const visibleFloors = segFloors.length ? segFloors : (!activeSegment ? floors : []);
  const orphanFloors = activeSegment ? floors.filter(item => !segments.some(seg => seg.id === item.segment_id)) : [];
  const listedFloors = [...visibleFloors, ...orphanFloors];
  return <div className="tc tc-editor" data-testid="floor-editor">
    <div className="tc-path-card" data-testid="floor-path-selector">
      <div className="tc-path-seg">
        <span className="tc-path-label"><Power size={13}/>全局地板</span>
        <span className="tc-path-state" data-bound={enabled ? "true" : "false"}>{enabled ? "已启用" : "已停用"}</span>
        <Switch className="tc-ml-auto" size="sm" aria-label="全局地板" checked={enabled} disabled={busy}
          onCheckedChange={project_floor_enabled => onChangeModel({...model,project_floor_enabled})}/>
      </div>
      {segments.length > 0 ? <>
        <div className="tc-path-seg">
          <span className="tc-path-label"><Layers size={13}/>舱段</span>
          {segments.length > 1 ? <WorkflowSelect compact aria-label="选择地板所属舱段" className="tc-path-select"
            value={activeSegment?.id ?? ""}
            options={segments.map((seg, idx) => ({value: seg.id, label: safeName(seg.name, `舱段 ${idx + 1}`)}))}
            onChange={pickSegment}/> : <strong className="tc-path-seg-name">{activeSegTitle}</strong>}
          <Button type="button" variant="outline" size="xs" className="tc-add-btn" aria-label={"新增地板 " + activeSegTitle}
            disabled={busy || !activeSegment} onClick={() => activeSegment && add(activeSegment)}>
            <Plus size={13}/><span>新增地板</span>
          </Button>
        </div>
        {listedFloors.length > 0 ? <div className="tc-floor-list" role="group" aria-label="地板实例">
          {listedFloors.map((item, flIdx) => {
            const itemActive = floorActive(model,item);
            const selected = floor?.id === item.id;
            const flTitle = safeName(item.name, `${activeSegTitle || "舱段"} 地板 ${flIdx + 1}`);
            return <div className="tc-floor-item" data-selected={selected ? "true" : "false"} key={item.id}>
              <Button type="button" variant="ghost" size="sm" className="tc-floor-select-btn"
                aria-pressed={selected} onClick={() => { setSegmentPick(item.segment_id); setSelection(item.id); }}>
                <span className="tc-path-dot" data-state={itemActive ? "active" : "draft"} aria-hidden="true"/>
                <span className="tc-path-title">{flTitle}</span>
                <small className="tc-path-meta">{fmt(item.area_m2 ?? 0, 2)} m²</small>
              </Button>
              <Switch size="sm" checked={item.segment_floor_enabled !== false} disabled={busy} aria-label={flTitle+" 舱段地板"}
                onCheckedChange={segment_floor_enabled => onChangeModel(update(model,"floors",item.id,{segment_floor_enabled}))}/>
            </div>;
          })}
        </div> : <div className="tc-empty-inline"><CircleSlash size={13}/>当前舱段暂无地板实例</div>}
      </> : <div className="tc-empty-inline"><CircleSlash size={13}/>请先添加舱段</div>}
    </div>

    {floor && <div key={floor.id} className="tc-fields">
      <section className="tc-panel-card">
        <header className="tc-card-head">
          <div><SquareStack size={14}/><strong>地板建模口径</strong></div>
          <div className="tc-head-actions">
            {!active && <span className="tc-path-state" data-bound="false" role="status">已停用</span>}
            <Label className="tc-inline-switch">分支
              <Switch size="sm" aria-label="地板分支" checked={floor.branch_enabled !== false} disabled={busy}
                onCheckedChange={branch_enabled => edit({},{branch_enabled})}/>
            </Label>
            {floor.project_floor_enabled === false && <Label className="tc-inline-switch">实例
              <Switch size="sm" aria-label="地板实例" checked={false} disabled={busy}
                onCheckedChange={project_floor_enabled => edit({},{project_floor_enabled})}/>
            </Label>}
            <Action label="删除地板" icon={Trash2} disabled={busy} onClick={() => {
              const sections = {...model.metadata?.floor_sections};
              delete sections[floor.id];
              onChangeModel({...model,floors:floors.filter(item => item.id !== floor.id),metadata:{...model.metadata,floor_sections:sections}});
            }}/>
          </div>
        </header>
        <div className="tc-card-body tc-stack-gap">
          <SlidingTabContainer activeKey={design.mode} variant="pill" className="tc-mode-tabs" role="group" aria-label="地板模型">
            {modes.map(([id,text,Icon]) => <Button key={id} type="button" variant="ghost" size="sm"
              aria-pressed={design.mode === id} disabled={busy}
              onClick={() => edit({mode:id})}>
              <Icon size={13}/><span>{text}</span>
            </Button>)}
          </SlidingTabContainer>
          <div className="tc-part-grid">
            {parts.map(([key,title]) => {
              const drawingOnly = specified || key === "ceiling" || key === "deck";
              const checked = !!design[key];
              return <Hint key={key} text={drawingOnly ? "仅显示在剖面中" : "计入传热计算"}>
                <Label className="tc-part-chip" data-checked={checked ? "true" : "false"} data-drawing-only={drawingOnly ? "true" : "false"}>
                  <Checkbox aria-label={title} checked={checked} disabled={busy} onCheckedChange={value => edit({[key]:value,
                    ...(key === "carpet" && value && !design.carpet_m ? {carpet_m:0.006} : {})})}/>
                  <span>{title}</span>
                  <small>{drawingOnly ? "剖面" : "计算"}</small>
                </Label>
              </Hint>;
            })}
          </div>
        </div>
      </section>

      <FloorSection {...{design,active}}/>

      <section className="tc-panel-card">
        <header className="tc-card-head">
          <div><Ruler size={14}/><strong>面积与材料层</strong></div>
        </header>
        <div className="tc-card-body">
          <div className="tc-form-grid">
            <div className="tc-field">
              <span className="tc-field-label">面积 (m²)</span>
              <Numeric label="地板面积 m²" value={floor.area_m2} disabled={busy} onChange={area_m2 => edit({},{area_m2})}/>
            </div>
            {["insulation","carpet"].map(key => {
              const title = key === "carpet" ? "毛毡" : "隔热层";
              const conductivity = key + "_conductivity_w_m_k";
              return <React.Fragment key={key}>
                <div className="tc-field">
                  <span className="tc-field-label">{title}厚度 (mm)</span>
                  <Numeric label={title + " 厚度 mm"} scale={1000} value={design[key+"_m"]} disabled={busy || !design[key]}
                    onChange={v => edit({[key+"_m"]:v})}/>
                </div>
                <div className="tc-field">
                  <span className="tc-field-label">{title} <MathSymbol text="\lambda"/></span>
                  <Numeric label={title + " 导热系数"} value={floor[conductivity] ?? (key === "carpet" ? 0.043 : 0.038)}
                    disabled={busy || !design[key]} onChange={v => edit({},{[conductivity]:v})}/>
                </div>
              </React.Fragment>;
            })}
          </div>
        </div>
      </section>

      <section className="tc-panel-card">
        <header className="tc-card-head">
          <div><Columns2 size={14}/><strong>地板梁参数</strong></div>
          {specified && design.beam_u == null && <span className="tc-status-chip tc-error"><TriangleAlert size={13}/>需指定 U 值</span>}
        </header>
        <div className="tc-card-body">
          <div className="tc-form-grid">
            {beamFields.map(([key,,title]) => {
              const used = beamUsed(design,key,active);
              const meaning = key === "beam_u" ? specified ? "U W/(m² K)" : design.mode === "layered_floor_v1" ? "u 面积比" : "u 周缘 (m)" : title;
              const symSpec = key === "beam_u"
                ? (specified ? ["U", "W/(m² K)"] : design.mode === "layered_floor_v1" ? ["u", "面积比"] : ["u", "周缘 (m)"])
                : BEAM_SYMBOLS[key];
              return <div className="tc-field" key={key}>
                <span className="tc-field-label">
                  <Hint text={used ? "参与计算" : "未启用"}>
                    <span tabIndex={0} className="tc-field-dot" data-active={used ? "true" : "false"} aria-hidden="true"/>
                  </Hint>
                  {symSpec ? <><MathSymbol text={symSpec[0]}/> {symSpec[1]}</> : meaning}
                </span>
                <Numeric label={meaning} optional disabled={busy} value={design[key]} onChange={v => edit({[key]:v})}/>
              </div>;
            })}
          </div>
        </div>
      </section>
    </div>}
  </div>;
}
