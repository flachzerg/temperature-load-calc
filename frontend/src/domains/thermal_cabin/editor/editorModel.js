import {previewStack} from "../layers/preview.js";

export const sides=[["full","整周"],["left","左侧"],["right","右侧"]];
export const floorLayers=[["ceiling","天花板"],["insulation","隔热层"],["deck","地板面板"],["felt","毛毡"]];
export const beamFields=[
  ["perimeter_m","周缘","u","m"],["fin_length_m","梁长","L","m"],["conductivity_w_m_k","导热系数","λ","W/(m K)"],
  ["top_area_m2","上表面积","A_1"],["bottom_area_m2","下表面积","A_2"],["side_area_m2","侧面积","A_3"],["conduction_area_m2","导热截面","A_4"],
].map(([key,label,symbol,unit="m²"])=>({key,label,symbol,unit}));
export const areaKeys=["gross","glass","opaque","root","net"];
export const solids=[["skin","蒙皮","s"],["insulation","隔热层","ins"],["liner","内饰板","d"]];

/** Create a unique unbound record. No measurements are inferred from its ordinal. @param {string} type @param {number} i @returns {object} */
export function makeRow(type,i){
  const id=crypto.randomUUID(),order=i+1,label=String(order);
  switch(type){
    case "frame_stations":return {id,label,order,spacing_to_next_m:null,perimeter_factor:1};
    case "stringer_stations":return {id,label,order,side:"full",spacing_to_next_m:null};
    case "zones":return {id,name:"温区 "+order,group:"cabin"};
    case "partitions":return {id,name:"隔板 "+order,side:"full"};
    case "internal_radiations":return {id,name:"辐射偶对 "+order};
    case "deicing_systems":return {id,name:"防冰系统 "+order,type:"hot_air_jet",geometry:"flat"};
    case "leakage_paths":return {id,name:"泄漏通道 "+order,direction:"outflow"};
    case "segments":return {id,name:"舱段 "+order,bounds:{coverage:"full"},skin_area:{basis:"gross_given"},
      stringers:[],windows:[],wall:{rib:{fin_height_source:"geometry"},net_skin:{},bands:[]},
      floor:{enabled:false,position:{mode:"height"},adjacent:{kind:"external",label:"货舱",temp_mode:"ambient"},
        method:"layered_beam",beam:{},...Object.fromEntries(floorLayers.map(([key])=>[key,{enabled:false}]))}};
    case "windows":return {id,name:"窗组 "+order,normal:[null,null,null],symmetric:false,optical_override:false};
    case "stringers":return {id,name:"典型桁 "+order};
    case "bands":return {id,name:"分带 "+order};
    case "scenario_sets":return {id,name:"自定义工况",scenarios:[]};
    case "scenarios":return {id,label:"工况 "+order,mode:"flight"};
    default:throw new RangeError("未知记录类型 "+type);
  }
}

/** Build a local editing shell with empty physical tables. @returns {object} */
export function blankProject(){
  return {schema_version:3,domain_id:"thermal_cabin",physics_profile:"parametric_cabin_v1",scenario_sets:[makeRow("scenario_sets",0)],
    model:{model_version:"vnext-1",id:crypto.randomUUID(),name:"",revision:1,reference_datum_m:null,floor_enabled:false,
      materials:[],thermal_defaults:{cabin_convection_mode:"direct"},solar_policy:{mode:"max_projection"},
      frame_stations:[],stringer_stations:[],zones:[{...makeRow("zones",0),name:"客舱"}],segments:[],partitions:[],internal_loads:[]}};
}

/** Detach the new editing session while retaining server IDs, workflow and extra properties. @param {object} project @param {object[]} materials @returns {object} */
export function prepareProject(project,materials=[]){
  const empty=blankProject(),source=structuredClone(project??{}),m={...empty.model,...source.model};
  const library=new Map([...materials,...m.materials].map(row=>[row.id,row]));
  m.materials=structuredClone([...library.values()]);
  m.segments=m.segments.map((s,i)=>{
    const base=makeRow("segments",i);
    return {...base,...s,bounds:{...base.bounds,...s.bounds},skin_area:{...base.skin_area,...s.skin_area},
      wall:{...base.wall,...s.wall},floor:{...base.floor,...s.floor}};
  });
  for(const s of m.segments) for(const part of [s.wall.rib,s.wall.net_skin]){
    for(const [key] of solids) for(const field of ["thickness_m","conductivity_w_m_k"]){
      if(part[key]?.[field]!=null&&part[key][field]===m.thermal_defaults[key+"_"+field]) delete part[key][field];
    }
    for(const gap of [part.inner_gap,part.outer_gap]) for(const field of ["emissivity_hot","emissivity_cold"]){
      if(gap?.[field]!=null&&gap[field]===m.thermal_defaults[field]) delete gap[field];
    }
  }
  return {...empty,...source,model:m,scenario_sets:source.scenario_sets??empty.scenario_sets};
}

/** Match the Envelope editor's initial ground point when no library is available. @returns {object} */
function groundScenarioSet(){
  return {id:crypto.randomUUID(),name:"标准地面工况",scenarios:[{
    id:crypto.randomUUID(),label:"地面 15 °C",mode:"ground",altitude_m:0,ambient_c:15,cabin_c:24,cold:false,
  }]};
}

/** Resolve inherited fields and attach a detached pack only for a calculation without cases.
 * @param {object} project @param {{calculate?:boolean,defaultScenarioSet?:object}} [options] @returns {object} */
export function exportProject(project,{calculate=false,defaultScenarioSet}={}){
  const out=structuredClone(project),m=out.model,d=m.thermal_defaults;
  for(const s of m.segments) for(const key of ["rib","net_skin"]){
    const part=s.wall[key];
    if(key==="rib") part.fin_height_source="geometry";
    for(const [layer] of solids){
      part[layer]??={};
      for(const prop of ["thickness_m","conductivity_w_m_k"]) part[layer][prop]??=d[layer+"_"+prop];
    }
    for(const name of key==="rib"?["inner_gap"]:["inner_gap","outer_gap"]){
      const gap=part[name]??={};
      gap.enabled??=false;
      for(const field of ["emissivity_hot","emissivity_cold"]) gap[field]??=d[field];
    }
  }
  out.scenario_sets??=[];
  if(calculate&&!out.scenario_sets.some(pack=>pack.scenarios?.length)){
    out.scenario_sets=[defaultScenarioSet?.scenarios?.length?structuredClone(defaultScenarioSet):groundScenarioSet()];
  }
  return out;
}

/** Clear empty optional objects without removing the owning wall section. @param {object} row @param {string} path @param {unknown} value @returns {object} */
export function put(row,path,value){
  const [key,...rest]=path.split(".");
  const result=Array.isArray(row)?row.slice():{...row};
  const next=rest.length?put(row?.[key]??(/^\d+$/.test(rest[0])?[]:{}),rest.join("."),value):value;
  const optionalBranch=["inner_gap","outer_gap","ventilation","outer_surface"].includes(key);
  if(value===undefined&&!Array.isArray(row)&&(!rest.length||optionalBranch&&!Object.keys(next).length)) delete result[key];
  else result[key]=next;
  return result;
}

/** Read a nested editor field. @param {object} row @param {string} path @returns {unknown} */
export function get(row,path){return path.split(".").reduce((obj,key)=>obj?.[key],row);}

/** Resize and optionally respacing stations, preserving existing identities. @param {object[]} rows @param {number} count @param {?number} spacing @param {string} type @param {boolean} symmetric @returns {object[]} */
export function stations(rows,count,spacing,type="frame_stations",symmetric=false){
  return Array.from({length:count},(_,i)=>{
    const row={...(rows[i]??makeRow(type,i)),order:i+1};
    if(spacing!=null) row.spacing_to_next_m=i===count-1?null:spacing;
    if(symmetric) row.side=i<Math.floor(count/2)?"left":i>=Math.ceil(count/2)?"right":"full";
    return row;
  });
}

/** Split one interval without moving downstream frames. @param {object[]} rows @param {number} index @returns {object[]} */
export function insertFrame(rows,index){
  const row=rows[index],pitch=row.spacing_to_next_m??(row.spacing_source==="segment_length"?row.interpolated_spacing_m:null);
  const spacing=pitch==null?null:pitch/2;
  const base=row.label.replace(/[a-z]+$/i,"");
  let suffix=0,label;
  do {label=base+String.fromCharCode(97+suffix%26).repeat(1+Math.floor(suffix/26));suffix++;}
  while(rows.some(f=>f.label===label));
  const result=rows.slice();
  const interval=row.spacing_to_next_m==null&&pitch!=null?{spacing_source:"segment_length",interpolated_spacing_m:spacing}:{spacing_to_next_m:spacing};
  result.splice(index,1,{...row,...interval},{...makeRow("frame_stations",index),label,...interval});
  return stations(result,result.length);
}

/** Find actual foreign keys, including disabled floor and scenario bindings. @param {object} model @param {string} id @returns {boolean} */
export function referenced(model,id){
  return !!id&&Object.entries(model??{}).some(([key,value])=>typeof value==="object"&&value!==null?
    key==="zone_temperatures"&&Object.hasOwn(value,id)||referenced(value,id):key.endsWith("_id")&&value===id);
}

/** A segment removal would also remove any windshields linked to its deicing systems. @param {object} project @param {object} row @returns {boolean} */
export function rowReferenced(project,row){
  return referenced(project,row.id)||!!row.windows?.some(w=>w.id&&project.model.deicing_systems?.some(d=>d.surface_ref_id===w.id));
}

/** Decode spreadsheet text including escaped quotes, embedded newlines and trailing blank fields. @param {string} text @returns {string[][]} */
export function parseGrid(text){
  const data=text.replace(/^\uFEFF/,"").replace(/\r\n?/g,"\n");
  const sep=data.split("\n")[0].includes("\t")?"\t":",";
  const rows=[];
  let row=[],cell="",quoted=false;
  for(let i=0;i<data.length;i++){
    const c=data[i];
    if(c==='"'&&quoted&&data[i+1]==='"'){cell+='"';i++;}
    else if(c==='"'&&(quoted||!cell)) quoted=!quoted;
    else if(!quoted&&(c===sep||c==="\n")){
      row.push(cell.trim());cell="";
      if(c==="\n"){rows.push(row);row=[];}
    }else cell+=c;
  }
  if(quoted) throw new SyntaxError("引号未闭合");
  if(cell||row.length) rows.push([...row,cell.trim()]);
  return rows.filter(r=>r.some(Boolean));
}

/** Apply an atomic rectangular edit, matching optional CSV headers by label or stable key. @param {object[]} rows @param {string} text @param {object[]} columns @param {Function} [create] @param {number} start @param {number} offset @returns {object[]} */
export function applyGrid(rows,text,columns,create,start=0,offset=0){
  const grid=parseGrid(text),next=rows.slice();
  const header=grid[0]?.map(label=>columns.find(c=>[c.key,c.label,...(c.aliases??[])].includes(label)));
  let fields=columns.slice(offset);
  if(header?.every(Boolean)){fields=header;grid.shift();}
  else if(header?.some(Boolean)&&grid.length>1&&header[0]) throw new SyntaxError("表头无效 "+grid[0][header.findIndex(c=>!c)]);
  for(const [r,cells] of grid.entries()){
    const index=start+r;
    let row=next[index]??create?.(index);
    if(!row||cells.length>fields.length) throw new RangeError("第 "+(r+1)+" 行超出表格范围");
    for(const [j,raw] of cells.entries()){
      const col=fields[j],options=col.options;
      const value=options?options.find(([k,v])=>v===raw||k===raw)?.[0]:col.text?raw:raw===""?null:Number(raw);
      if(raw&&(value==null||(!options&&!col.text&&!Number.isFinite(value)))) throw new TypeError("第 "+(r+1)+" 行第 "+(j+1)+" 列无效");
      row=put(row,col.key,value??null);
    }
    next[index]=row;
  }
  return next;
}

/** Match the handoff envelope interpolation, including the discontinuity at 7620 m. @param {object} row @returns {object} */
export function scenarioPreview(row){
  const h=row.altitude_m??0,t=row.ambient_c,ma=row.mach,cold=!!row.cold;
  const flux=cold?0:-19*h*h/7569000+.05*h+1130;
  let skin=null;
  if(row.skin_mode==="specified") skin=row.skin_c;
  else if(row.skin_mode==="ambient") skin=t;
  else if(t!=null&&row.mode==="ground") skin=cold?t:t+(17.136-.0009*h/.3048)/1.8;
  else if(t!=null&&ma!=null&&row.mode==="flight"){
    const points=[[-.305,.384905],[0,.378172],[1000,.380903],[2000,.324639],[3000,.295183],
      [4000,.257798],[5000,.225643],[6000,.200409],[7000,.199531],[7620,.196410]];
    let factor=.18;
    if(!cold&&h<7620){
      const i=points.findIndex(([x])=>h<=x);
      const [b,y]=points[i],[a,x]=points[Math.max(i-1,0)];
      factor=i?x+(h-a)*(y-x)/(b-a):y;
    }
    skin=(t+273.15)*(1+factor*ma*ma)-273.15;
  }
  return {skin,flux:row.solar_irradiance_w_m2??flux};
}

/** Construct the section in physical order and delegate rigid reservation and compression. @param {object} defaults @param {object} wall @param {number} [height] @returns {object} */
export function wallPreview(defaults,wall={},height){
  const layers=[];
  /** Append a gap only when explicitly enabled. @param {string} key */
  function gap(key){
    const g=wall[key];
    if(!g?.enabled) return;
    const equivalent=g.thickness_mode==="equivalent_r";
    layers.push({...g,id:key,kind:equivalent?"equivalent_resistance":"air_gap",
      name:key==="outer_gap"?"外气隙":"内气隙",resistance_m2_k_w:g.equivalent_r_m2_k_w});
  }
  // H is measured between the inner face of the skin and the outer face of the liner.
  if(height!=null) layers.push({id:"fin",kind:"fin",thickness_mode:"derived"});
  else gap("outer_gap");
  layers.push({id:"insulation",name:"隔热层",kind:"solid",thickness_mode:"compressible",
    thickness_m:wall.insulation?.thickness_m??defaults.insulation_thickness_m});
  gap("inner_gap");
  return previewStack({layers,net_clearance_m:wall.clearance_m},height);
}

/** Return null for any partly specified aggregate. @param {number[]} values @returns {?number} */
function sum(values){return values.every(Number.isFinite)?values.reduce((a,b)=>a+b,0):null;}

/** Resolve area bases separately, preserving negative results. @param {object} s @param {object[]} span @param {object[]} owned @returns {object} */
function areas(s,span,owned){
  const coverage=s.bounds.coverage;
  const fraction=coverage==="sector"?s.bounds.sector_fraction:coverage==="full"?1:.5;
  const glass=sum(s.windows.map(w=>w.count!=null&&w.area_m2!=null?w.count*w.area_m2:null));
  const {basis,value_m2:value}=s.skin_area;
  let gross=value??null;
  if(basis==="geometry") gross=span.length<2||fraction==null?null:sum(span.slice(1).map((f,i)=>{
    const prev=span[i];
    return prev.spacing_to_next_m==null||prev.perimeter_m==null||f.perimeter_m==null?null:
      prev.spacing_to_next_m*(prev.perimeter_m+f.perimeter_m)*.5*fraction;
  }));
  if(basis==="opaque_given") gross=sum([value,glass]);
  const opaque=basis==="opaque_given"?value??null:gross==null||glass==null?null:gross-glass;
  const widths=owned.map(f=>f.root_width_m);
  const mean=owned.length?sum(widths)/owned.length:0;
  const length=sum(span.slice(0,-1).map(f=>f.spacing_to_next_m));
  const root=span.length<2||fraction==null||sum(widths)==null?null:sum([
    ...owned.map((f,i)=>{
      const arc=f.perimeter_m!=null?f.perimeter_m*fraction:f.perimeter_mode==="segment_equivalent"&&length&&opaque!=null?opaque/length:null;
      return arc==null?null:arc*widths[i];
    }),
    ...s.stringers.map(t=>{
      const total=t.total_length_m??(length!=null&&t.count!=null?length*t.count:null);
      const crosses=t.crossings??(t.count!=null?t.count*owned.length:null);
      return total==null||crosses==null||t.root_width_m==null?null:t.root_width_m*(total-crosses*mean);
    }),
  ]);
  return {area_gross_m2:gross,area_glass_m2:glass,area_opaque_m2:opaque,area_root_m2:root,area_net_m2:opaque==null||root==null?null:opaque-root};
}

/** Resolve stations, segment areas, both sections and field diagnostics on the current draft. @param {object} project @returns {object} */
export function resolveEditor(project){
  const m=project.model,d=m.thermal_defaults,diagnostics=[];
  /** Record a navigable field fault. @param {number} step @param {string} path @param {string} message @param {string} severity */
  function fault(step,path,message,severity="error"){diagnostics.push({step,path,message,severity});}
  /** Check required numbers without conflating zero with absence. @param {number} step @param {string} base @param {object} row @param {string} key @param {string} label @param {boolean} zero */
  function required(step,base,row,key,label,zero=false){
    const n=row?.[key];
    const integer=["count","optical_count","beam_count","cavity_count"].includes(key);
    if(!Number.isFinite(n)||(zero?n<0:n<=0)||integer&&!Number.isInteger(n)) fault(step,base+"."+key,label+(n==null?"待补":"无效"));
  }
  /** Validate only supplied physical properties. @param {number} step @param {string} base @param {object} row @param {string[]} positive @param {string[]} ratios @param {string[]} nonnegative */
  function optional(step,base,row,positive=[],ratios=[],nonnegative=[]){
    for(const key of [...positive,...ratios,...nonnegative]){
      const n=row?.[key];
      if(n==null) continue;
      if(!Number.isFinite(n)||n<0||positive.includes(key)&&n===0||ratios.includes(key)&&n>1)
        fault(step,base+"."+key,ratios.includes(key)?"比例须在 0 至 1 之间":positive.includes(key)?"请输入正数":"请输入非负数");
    }
  }
  m.zones.forEach((z,i)=>optional(1,"model.zones."+i,z,["volume_m3","pressure_pa"],[],["equipment_thermal_mass_j_k"]));
  m.materials.forEach((mat,i)=>optional(3,"model.materials."+i,mat,["density_kg_m3","specific_heat_j_kg_k"],["emissivity_ir","solar_absorptivity"]));
  m.internal_radiations?.forEach((r,i)=>optional(1,"model.internal_radiations."+i,r,["area_m2"],["view_factor","emissivity_eff"]));
  m.deicing_systems?.forEach((r,i)=>optional(1,"model.deicing_systems."+i,r,["heat_area_m2","slot_width_b_m","jet_length_x_m"],["inward_fraction"],["max_power_density_w_m2"]));
  m.leakage_paths?.forEach((r,i)=>optional(1,"model.leakage_paths."+i,r,[],[],["equivalent_orifice_area_m2","allowable_leak_rate_kg_s","ref_delta_p_pa"]));
  if(!m.name?.trim()) fault(1,"model.name","机型名待补");
  if(m.reference_datum_m==null) fault(1,"model.reference_datum_m","基准站位待补");
  if(!m.zones.length) fault(1,"model.zones","温区待补");
  if(m.solar_policy.mode==="direct"){
    if(!Number.isFinite(m.solar_policy.azimuth_deg)) fault(5,"model.solar_policy.azimuth_deg","方位角待补");
    if(!Number.isFinite(m.solar_policy.elevation_deg)||Math.abs(m.solar_policy.elevation_deg)>90) fault(5,"model.solar_policy.elevation_deg","高度角无效");
  }
  if(m.frame_stations.length<2) fault(1,"model.frame_stations","起止框待补");
  if(!m.segments.length) fault(1,"model.segments","舱段待补");
  let x=m.reference_datum_m??0;
  const frames=m.frame_stations.map((f,i)=>{
    const base="model.frame_stations."+i;
    if(!String(f.label??"").trim()) fault(1,base+".label","框号待补");
    if(!m.materials.some(mat=>mat.id===f.material_id)) fault(2,base+".material_id","框材料待补");
    required(2,base,f,"perimeter_factor","周长系数");
    const frame={...f,x_m:x,spacing_to_next_m:f.spacing_to_next_m??(f.spacing_source==="segment_length"?f.interpolated_spacing_m:null)};
    if(i<m.frame_stations.length-1){
      required(1,base,frame,"spacing_to_next_m","框间距");
      x=x==null||frame.spacing_to_next_m==null?null:x+frame.spacing_to_next_m;
    }
    if(f.perimeter_mode!=="segment_equivalent"||f.perimeter_m!=null) required(2,base,f,"perimeter_m","框周长");
    for(const [key,label] of [["root_width_m","根宽"],["height_m","框高"],["thickness_m","框厚"]]) required(2,base,f,key,label);
    return frame;
  });
  const index=new Map(frames.map((f,i)=>[f.id,i]));
  for(const [i,p] of m.partitions.entries()){
    const path="model.partitions."+i;
    optional(1,path,p,["adjacent_h_w_m2_k","metal_conductivity_w_m_k","insulation_conductivity_w_m_k"],[],["perimeter_m"]);
    if(!index.has(p.frame_id)) fault(1,path+".frame_id","隔板框位待补");
    if(p.left_zone_id===p.right_zone_id||!p.left_zone_id&&!p.right_zone_id) fault(1,path+".left_zone_id","隔板温区无效");
    required(1,path,p,"area_m2","隔板面积");
    for(const [key,k] of [["thickness_m","conductivity_w_m_k"],["insulation_m","insulation_k"]]){
      required(1,path,p,key,"厚度",true);
      if(p[key]>0) required(1,path,p,k,"导热系数");
    }
  }
  for(const [i,t] of m.stringer_stations.entries()){
    for(const key of ["start_frame_id","end_frame_id"]) if(!index.has(t[key])) fault(1,"model.stringer_stations."+i+"."+key,"桁框位待补");
  }
  if(m.segments.length){
    for(const [key,name] of solids){
      for(const [prop,label] of [["thickness_m","厚度"],["conductivity_w_m_k","导热系数"]]){
        required(3,"model.thermal_defaults",d,key+"_"+prop,name+label,prop==="thickness_m");
      }
    }
    const velocity=d.cabin_convection_mode==="velocity";
    for(const key of ["emissivity_hot","emissivity_cold"]) if(!(d[key]>0&&d[key]<=1)) fault(3,"model.thermal_defaults."+key,"发射率无效");
    required(3,"model.thermal_defaults",d,velocity?"cabin_velocity_m_s":"cabin_h_w_m2_k",velocity?"风速":"舱内换热系数",velocity);
  }
  const endpoints=new Set(m.segments.map(s=>s.bounds.end_frame_id));
  const segments=m.segments.map((s,i)=>{
    const base="model.segments."+i,a=index.get(s.bounds.start_frame_id),b=index.get(s.bounds.end_frame_id);
    if(a==null) fault(1,base+".bounds.start_frame_id","起框待补");
    if(b==null||b<=a) fault(1,base+".bounds.end_frame_id","止框无效");
    if(!m.zones.some(z=>z.id===s.zone_id)) fault(1,base+".zone_id","温区待补");
    if(s.bounds.coverage==="sector"&&!(s.bounds.sector_fraction>0&&s.bounds.sector_fraction<=1)) fault(1,base+".bounds.sector_fraction","扇区占比无效");
    const span=a<b?frames.slice(a,b+1):[],owned=endpoints.has(s.bounds.start_frame_id)?span.slice(1):span,area=areas(s,span,owned);
    if(s.skin_area.basis!=="geometry") required(2,base+".skin_area",s.skin_area,"value_m2","蒙皮面积");
    if(area.area_opaque_m2<0||area.area_net_m2<0) fault(2,base+".skin_area.value_m2","净面积为负");
    const fins=[...owned,...s.stringers];
    for(const [j,t] of s.stringers.entries()){
      const path=base+".stringers."+j;
      for(const [field,label] of [["count","根数"],["height_m","桁高"],["thickness_m","桁厚"],["root_width_m","桁根宽"],["conductivity_w_m_k","导热系数"]])
        required(2,path,t,field,label);
      if(t.crossings!=null&&(!Number.isInteger(t.crossings)||t.crossings<0||t.crossings>t.count*owned.length)) fault(2,path+".crossings","交叉数无效");
    }
    for(const [j,band] of (s.wall.bands??[]).entries()){
      const path=base+".wall.bands."+j;
      required(3,path,band,"fraction","分带占比");
      if(band.clearance_m!=null&&fins.some(f=>f.height_m>band.clearance_m)) fault(3,path+".clearance_m","分带净空不足");
    }
    const sections={};
    optional(3,base+".wall.outer_surface",s.wall.outer_surface,["characteristic_length_x_m"],["emissivity_ir","solar_absorptivity","projected_area_ratio"]);
    optional(3,base+".wall.ventilation",s.wall.ventilation,["channel_width_m","flow_length_m","rib_fin_height_m"]);
    for(const key of ["rib","net_skin"]){
      const w=s.wall[key]??{},path=base+".wall."+key;
      required(3,path,w,"clearance_m",key==="rib"?"肋片净空":"净蒙皮净空",true);
      const heights=key==="rib"?fins.map(f=>f.height_m??0):[undefined];
      const views=(heights.length?heights:[0]).map(h=>wallPreview(d,w,h));
      sections[key]=views;
      const issue=views.find(v=>v.residual<0||v.conflict.includes("多个"))??views.find(v=>v.conflict);
      if(w.clearance_m!=null&&issue) fault(3,path+".clearance_m",issue.conflict,issue.residual>0&&!issue.conflict.includes("多个")?"warning":"error");
      for(const g of ["inner_gap","outer_gap"]){
        const gap=w[g];
        optional(3,path+"."+g,gap,["cavity_height_m"]);
        if(gap?.tilt_deg!=null&&(!Number.isFinite(gap.tilt_deg)||gap.tilt_deg<0||gap.tilt_deg>180))
          fault(3,path+"."+g+".tilt_deg","倾角须在 0 至 180 度之间");
        if(!gap?.enabled) continue;
        if(gap.thickness_mode==="fixed") required(3,path+"."+g,gap,"thickness_m","气隙厚度");
        if(gap.thickness_mode==="equivalent_r") required(3,path+"."+g,gap,"equivalent_r_m2_k_w","等效热阻");
        if(gap.thickness_mode==="equivalent_r") continue;
        for(const field of ["emissivity_hot","emissivity_cold"]){
          const n=gap[field]??d[field];
          if(!(n>0&&n<=1)) fault(3,path+"."+g+"."+field,"发射率无效");
        }
      }
    }
    const floor=s.floor;
    if(m.floor_enabled&&floor.enabled){
      required(4,base+".floor",floor,"area_m2","地板面积");
      const adj=floor.adjacent??{};
      if(floor.position?.mode==="stringer"&&!m.stringer_stations.some(t=>t.id===floor.position.stringer_id))
        fault(4,base+".floor.position.stringer_id","地板桁位待补");
      if(adj.kind==="zone"&&!m.zones.some(z=>z.id===adj.zone_id&&z.id!==s.zone_id))
        fault(4,base+".floor.adjacent.zone_id","邻接温区无效");
      if(adj.temp_mode==="fixed"&&(!Number.isFinite(adj.fixed_temp_c)||adj.fixed_temp_c< -273.15))
        fault(4,base+".floor.adjacent.fixed_temp_c","邻接温度无效");
      if(floor.method==="specified_u") required(4,base+".floor",floor,"specified_u_w_m2_k","地板传热系数");
      if(floor.method==="handoff_wingbox"){
        for(const key of ["length_m","beam_height_m","beam_thickness_m","beam_spacing_m","beam_count","cavity_count","outside_h_w_m2_k","effective_emissivity"])
          required(4,base+".floor.wingbox",floor.wingbox,key,"翼盒参数");
        for(const [key,name] of floorLayers.slice(0,3)){
          required(4,base+".floor."+key,floor[key],"thickness_m",name+"厚度");
          required(4,base+".floor."+key,floor[key],"conductivity_w_m_k",name+"导热系数");
        }
      }
      if(floor.method==="layered_beam"){
        for(const c of [...beamFields,{key:"count",label:"梁数"}]) required(4,base+".floor.beam",floor.beam,c.key,c.label);
        for(const [key,name] of floorLayers) if(floor[key]?.enabled){
          required(4,base+".floor."+key,floor[key],"thickness_m",name+"厚度");
          required(4,base+".floor."+key,floor[key],"conductivity_w_m_k",name+"导热系数");
        }
      }
    }
    for(const [j,w] of s.windows.entries()){
      const path=base+".windows."+j;
      optional(5,path,w,[],["secondary_inward_fraction"]);
      if(w.normal?.length!==3||!w.normal.every(Number.isFinite)||Math.abs(Math.hypot(...w.normal)-1)>.005) fault(5,path+".normal","法向量须为单位向量");
      for(const [key,label] of [["count","窗数"],["area_m2","单片面积"],["u_w_m2_k","窗传热系数"]]) required(5,path,w,key,label);
      if(w.transmittance==null||w.transmittance<0||w.transmittance>1) fault(5,path+".transmittance","透射率无效");
      if(w.optical_override){
        required(5,path,w,"optical_count","光学数量",true);
        required(5,path,w,"optical_area_m2","光学面积",true);
      }
    }
    return {...s,...area,...s.bounds,sections,fins};
  });
  const totals=Object.fromEntries(areaKeys.map(key=>{
    const field="area_"+key+"_m2";
    return [field,segments.length?sum(segments.map(s=>s[field])):null];
  }));
  return {frames,segments,totals,length_m:frames.length<2||x==null?null:x-frames[0].x_m,diagnostics};
}
