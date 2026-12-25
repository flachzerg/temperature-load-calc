import React, {useEffect, useRef, useState} from "react";
import {Calculator, CircleSlash, Columns3, Copy, Cylinder, Frame, Link2, LockKeyhole, PanelTop, PenLine, Plus, Ruler,
  Scan, SeparatorVertical, SquareDashed, Thermometer, Trash2, Unlink} from "lucide-react";
import {Button} from "@/components/ui/button";
import {Checkbox} from "@/components/ui/checkbox";
import {Input} from "@/components/ui/input";
import {Switch} from "@/components/ui/switch";
import {Table, TableBody, TableCell, TableHead, TableHeader, TableRow} from "@/components/ui/table";
import {SlidingTabContainer} from "../../../workflow/TabsBar";
import {displayLabel} from "../../../workbench/production/fleetModel";
import {MathSymbol} from "../../../workflow/MathSymbol";
import {Action, Choice, Hint, Numeric} from "../controls";
import {StationDrawing} from "../views/DynamicCabinBlueprint";
import {fmt, geometry, nextId, referencedBy, update} from "./model";
import {useEntityPick} from "./selection";

const tabs = [
  ["segments","舱段",Cylinder,["segments","bands"]], ["frames","隔框",Columns3,["frames"]],
  ["stringers","长桁",Frame,["stringer_profiles","stringer_runs"]], ["bulkheads","隔板",SeparatorVertical,["bulkheads"]],
  ["windows","透明面",PanelTop,["windows"]], ["zones","温区",Thermometer,["zones"]],
];
const titles = {...Object.fromEntries(tabs.map(([id,title]) => [id,title])), bands:"分带", stringer_profiles:"典型截面",stringer_runs:"长桁分布"};
const name = ["name","名称","text"], start = ["start_frame_id","起始框","frames"], end = ["end_frame_id","终止框","frames"];
const segment = ["segment_id","舱段","segments"], area = ["area_m2","面积 m²"], height = ["height_m","高度 mm","mm"];
const thickness = ["thickness_m","厚度 mm","mm"], conductivity = ["conductivity_w_m_k","λ W/(m K)"];
const columns = {
  segments:[name,start,end,["zone_id","温区","zones"],["area_mode","面积模式","mode"],area,["length","段长 m","derived"],
    ["width_m","宽 m","optional"],["height_m","高 m","optional"]],
  bands:[name,segment,["kind","分带","band"],["fraction","占比","ratio"],["area_m2","面积 m²","optional"]],
  frames:[["label","框号","text"],["x_m","站位 m","derived"],["spacing_to_next_m","至下一框 m"],height,thickness,["perimeter_m","周长 m"]],
  stringer_profiles:[name,height,thickness,conductivity,["pitch_m","桁距 m","optional"],["area_m2","截面积 m²","optional"]],
  stringer_runs:[name,start,end,["profile_id","截面","stringer_profiles"],["count","根数","count"],["source","来源","source"],
    ["area_m2","面积 m²","optional"],["per_string_overrides","逐根覆盖","overrides"]],
  bulkheads:[name,["frame_id","所在框","frames"],["kind","边界","partition"],["left_zone_id","所属温区","zones"],
    ["right_zone_id","相邻温区","zones"],["specified_ambient_c","边温 °C","temperature"],area,thickness,["insulation_m","隔热 mm","mm"],conductivity,["emissivity","ε","ratio"]],
  windows:[name,segment,["count","数量","count"],["area_m2","单片 m²"],["optics","独立光学","optics"],["optical_count","光学数量","count"],
    ["optical_area_m2","光学单片 m²"],["transmittance","透射率","ratio"],["emissivity","ε","ratio"]],
  zones:[name,["cabin_temperature_c","舱温 °C","temperature"],["ambient_temperature_c","环境 °C","temperature"]],
};
const choices = {
  mode:[["gross","总面积扣除透明面",Scan],["opaque_given","直接指定净面积",SquareDashed]],
  source:[["computed","计算值",Calculator],["measured","实测值",Ruler],["override","手动覆盖",PenLine]],
  partition:[["exterior","外端"],["interzone","舱间"],["specified","指定边温"]],
  band:[["skin","净蒙皮"],["fin","肋片"]],
};

/** Seed new rows only from valid live references and supported entity fields. @param {string} group @param {object} model @param {object[]} frames */
function defaults(group,model,frames) {
  const rows = model[group] ?? [];
  const id = nextId(rows,group);
  const order = Math.max(-1,...rows.map(row => row.order ?? 0)) + 1;
  const bounds = {start_frame_id:frames[0]?.id,end_frame_id:frames.at(-1)?.id};
  const zone = model.zones?.[0]?.id, target = model.segments?.[0]?.id;
  const values = {
    zones:{order,cabin_temperature_c:24}, segments:{...bounds,zone_id:zone,area_mode:"gross"},
    bands:{segment_id:target,kind:"skin",fraction:1},
    stringer_profiles:{height_m:0,thickness_m:0,conductivity_w_m_k:0},
    stringer_runs:{...bounds,profile_id:model.stringer_profiles?.[0]?.id,count:1,source:"computed"},
    windows:{segment_id:target,count:1,area_m2:0,transmittance:0,emissivity:0.5},
    bulkheads:{frame_id:frames.at(-1)?.id,left_zone_id:zone,kind:"exterior",area_m2:0,emissivity:0.5},
  };
  if (group === "frames") return {id,order,label:"F" + (order+1),spacing_to_next_m:frames.at(-1)?.spacing_to_next_m || 0.5,
    height_m:0,thickness_m:0,perimeter_m:0};
  return {id,name:titles[group] + " " + (rows.length+1),...values[group]};
}

/** Explain missing prerequisites without committing invalid rows. @param {string} group @param {object} model */
function prerequisite(group,model) {
  if (["bands","windows"].includes(group) && !model.segments?.length) return "请先添加舱段";
  if (["segments","bulkheads"].includes(group) && !model.zones?.length) return "请先添加温区";
  if (["segments","stringer_runs"].includes(group) && !(model.frames?.length >= 2)) return "至少需要两个隔框";
  if (group === "bulkheads" && !model.frames?.length) return "请先添加隔框";
  if (group === "stringer_runs" && !model.stringer_profiles?.length) return "请先添加典型截面";
  return "";
}

/** Resolve the row name for field labels and reference pickers. @param {object} row @param {string} fallback @returns {string} */
function safeRowLabel(row, fallback = "项目") {
  const raw = String(row?.name || row?.label || "").trim();
  if (raw && !/^[A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)+$/.test(raw)) return displayLabel(raw);
  return fallback;
}

/** Edit one typed field, applying dependent reference updates atomically. @param {object} props */
function Cell({group,row,column,model,drawing,busy,patch}) {
  const [key,title,kind] = column;
  const value = row[key], label = safeRowLabel(row, titles[group] || "项目") + " " + title;
  const optical = row.optical_area_m2 != null || row.optical_count != null;
  const info = group === "segments" && drawing.segments.find(item => item.id === row.id);
  if (kind === "text") return <Input aria-label={label} disabled={busy} value={value ?? ""} onChange={event => patch({[key]:event.target.value})}/>;
  if (kind === "derived" || (info && key === "area_m2" && row.area_mode !== "opaque_given")) {
    const result = info ? (key === "area_m2" ? info.net : info.length) : drawing.byId.get(row.id).x_m;
    return <Hint text={info ? "按起止框和面积模式计算" : "按框间距累加"}><span className="tc-inline tc-derived"><Calculator size={14}/>{fmt(result,5)}</span></Hint>;
  }
  if (kind === "mode" || kind === "source") {
    const modeOptions = choices[kind].map(([id, text]) => ({id, name: text}));
    return <Choice label={label} options={modeOptions} value={value ?? modeOptions[0].id} disabled={busy}
      onChange={v => v && patch({[key]:v,...(v === "opaque_given" && row.area_m2 == null ? {area_m2:info.net} : {})})}/>;
  }
  if (kind === "optics") {
    const Icon = optical ? Unlink : Link2;
    return <span className="tc-inline"><Hint text={optical ? "光学几何独立指定" : "光学与导热共用数量和面积"}><Icon size={15}/></Hint>
      <Switch aria-label={label} checked={optical} disabled={busy}
        onCheckedChange={checked => patch({optical_count:checked ? row.count : null,optical_area_m2:checked ? row.area_m2 : null})}/></span>;
  }
  if (kind === "overrides") {
    const values = value ?? [];
    return <div className="tc-inline"><Checkbox checked={!!values.length} aria-label={label} disabled={busy || !row.count}
      onCheckedChange={checked => patch({per_string_overrides:checked ? Array(row.count).fill(0) : []})}/>
      {values.map((number,i) => <Numeric key={i} label={label + " " + (i+1)} value={number} disabled={busy}
        onChange={v => patch({[key]:values.with(i,v)})}/>)}</div>;
  }
  if (["zones","frames","segments","stringer_profiles","partition","band"].includes(kind)) {
    let options = choices[kind]?.map(([id,name]) => ({id,name,disabled:id === "interzone" && model.zones?.length < 2})) ??
      (kind === "frames" ? drawing.frames : model[kind] ?? []);
    if (key === "start_frame_id") options = options.filter(f => f.x_m <= drawing.byId.get(row.end_frame_id)?.x_m);
    if (key === "end_frame_id") options = options.filter(f => f.x_m >= drawing.byId.get(row.start_frame_id)?.x_m);
    if (key === "right_zone_id") options = options.filter(z => z.id !== row.left_zone_id);
    return <Choice label={label} options={options.map((item,i) => ({...item,
      name:safeRowLabel(item, (titles[kind] || "项目") + " " + (i+1))}))} value={key === "left_zone_id" ? value ?? row.right_zone_id : value}
      disabled={busy || (key === "right_zone_id" && row.kind !== "interzone")} onChange={v => {
        if (kind === "partition" || (group === "bulkheads" && key === "left_zone_id")) {
          const left = key === "left_zone_id" ? v : row.left_zone_id ?? row.right_zone_id ?? model.zones[0].id;
          const boundary = kind === "partition" ? v : row.kind;
          const right = row.right_zone_id && row.right_zone_id !== left ? row.right_zone_id : model.zones.find(z => z.id !== left)?.id;
          patch({kind:boundary,left_zone_id:left,right_zone_id:boundary === "interzone" ? right : null});
        } else patch({[key]:v});
      }}/>;
  }
  const shared = key.startsWith("optical_") && !optical;
  return <Numeric {...{label}} disabled={busy || shared || (key === "specified_ambient_c" && row.kind !== "specified")}
    scale={kind === "mm" ? 1000 : 1} value={key.startsWith("optical_") ? value ?? row[key.slice(8)] : value}
    min={kind === "temperature" ? null : 0} max={kind === "ratio" ? 1 : undefined} integer={kind === "count"}
    optional={kind === "optional" || key === "ambient_temperature_c"} onChange={v => {
      const values = row.per_string_overrides;
      if (key === "count" && values?.length) patch({count:v,per_string_overrides:Array.from({length:v},(_,i) => values[i] ?? 0)});
      else patch({[key]:v});
    }}/>;
}

/** Render editable model rows with stable IDs and guarded removal. @param {object} props */
function EntityGrid({group,model,drawing,onChangeModel,busy,active,onSelect}) {
  const rows = group === "frames" ? drawing.frames : model[group] ?? [];
  const blocked = prerequisite(group,model);
  /** Append an independent entity with a new ID and ordering key. @param {object} [source] */
  function append(source) {
    const initial = defaults(group,model,drawing.frames);
    const row = source ? {...source,id:initial.id,...(group === "frames" ? {label:initial.label,x_m:null} : {name:source.name + " 副本"}),
      ...(initial.order == null ? {} : {order:initial.order})} : initial;
    onChangeModel({...model,[group]:[...(model[group] ?? []),row]});
    onSelect(group,row);
  }
  return <section className="tc-panel-card tc-grid-card" data-collection={group}>
    <header className="tc-card-head">
      <div><strong>{titles[group]}</strong><span className="tc-count-pill">{rows.length}</span></div>
      <Hint text={blocked || "新增" + titles[group]}><span tabIndex={blocked ? 0 : undefined}>
        <Button type="button" variant="outline" size="xs" className="tc-add-btn" disabled={busy || !!blocked} onClick={() => append()}>
          <Plus size={13}/><span>新增{titles[group]}</span>
        </Button>
      </span></Hint>
    </header>
    {rows.length ? <Table><TableHeader><TableRow>{columns[group].map(([key,title]) => <TableHead key={key}>
      {title === "λ W/(m K)" ? <><MathSymbol text="\lambda"/> W/(m K)</> : title === "ε" ? <MathSymbol text="\varepsilon"/> : title}
    </TableHead>)}
      <TableHead>操作</TableHead></TableRow></TableHeader>
      <TableBody>{rows.map(row => {
        const ref = referencedBy(model,group,row.id);
        return <TableRow key={row.id} data-entity={row.id} data-state={row.id === active ? "selected" : undefined}>
          {columns[group].map(column => <TableCell key={column[0]}><Cell {...{group,row,column,model,drawing,busy}}
            patch={patch => onChangeModel(update(model,group,row.id,patch))}/></TableCell>)}
          <TableCell><div className="tc-inline tc-row-actions">
            <Action label="复制" icon={Copy} disabled={busy} onClick={() => append(row)}/>
            <Action label="删除" icon={ref ? LockKeyhole : Trash2} disabled={busy} blocked={ref && "被「" + displayLabel(ref) + "」引用"}
              onClick={() => onChangeModel({...model,[group]:model[group].filter(item => item.id !== row.id)})}/>
          </div></TableCell>
        </TableRow>;
      })}</TableBody>
    </Table> : <div className="tc-empty-inline tc-empty-padded"><CircleSlash size={13}/>暂无{titles[group]}</div>}
  </section>;
}

/** Link station picks to the corresponding live entity table. @param {object} props */
export function GeometryEditor({project,resolved,busy,onChangeModel}) {
  const model = project.model;
  const [tab,setTab] = useState("segments");
  const [active,setActive] = useState(null);
  const root = useRef(null);
  const drawing = geometry(model,resolved);
  const pick = useEntityPick(model);
  useEffect(() => {
    if (pick) select(pick.group,pick);
  },[pick]);
  /** Reveal a picked row once Radix has mounted the requested tab. @param {string} group @param {object} row */
  function select(group,row) {
    setTab(tabs.find(item => item[3].includes(group))[0]);
    setActive(row.id);
    requestAnimationFrame(() => {
      const rows = root.current?.querySelectorAll("[data-entity]") ?? [];
      Array.from(rows).find(item => item.dataset.entity === row.id)?.scrollIntoView({block:"nearest",inline:"nearest"});
    });
  }
  return <div className="tc tc-editor" ref={root} data-testid="geometry-editor">
    <div className="tc-drawing tc-ruler-card"><StationDrawing {...{model,resolved,active}} compact onPick={select}/></div>
    <SlidingTabContainer activeKey={tab} variant="pill" className="tc-subtabs" role="tablist" aria-label="几何实体分类">
      {tabs.map(([id,title,Icon]) => <Button key={id} type="button" variant="ghost" size="xs" role="tab"
        aria-selected={tab === id} aria-pressed={tab === id} onClick={() => setTab(id)}><Icon size={12}/><span>{title}</span></Button>)}
    </SlidingTabContainer>
    {tabs.filter(([id]) => id === tab).map(([id,,,groups]) => <div key={id} className="tc-subtab-panel">
      {groups.map(group => <EntityGrid key={group} {...{group,model,drawing,onChangeModel,busy,active}} onSelect={select}/>)}
    </div>)}
  </div>;
}
