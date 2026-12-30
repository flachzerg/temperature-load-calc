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
    case "materials":return {id,name:"材料 "+order,conductivity_w_m_k:null,kind:"metal"};
    case "internal_loads":return {zone_id:"",people_count:0,per_person_w:115,equipment_w:0};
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

const FRAME_LABEL_RE=/^(\d+)([A-Za-z]*)$/;
const INTERPOLATED_FRAME_REQ=["height_m","thickness_m","root_width_m","perimeter_m","perimeter_factor"];
const INTERPOLATED_FRAME_OPT=["section_width_m","section_height_m","z_center_m"];

/** Resolve a frame station's effective forward spacing in metres. @param {object} row @returns {?number} */
export function frameSpacing(row){
  const direct=row?.spacing_to_next_m;
  if(Number.isFinite(direct)&&direct>0) return Number(direct);
  if(row?.spacing_source==="segment_length"){
    const interp=row?.interpolated_spacing_m;
    if(Number.isFinite(interp)&&interp>0) return Number(interp);
  }
  return null;
}

/** Shift a numeric frame label (preserving any legacy letter suffix such as 5a -> 7a). @param {string} label @param {number} delta @returns {string} */
function shiftNumericLabel(label,delta){
  const raw=String(label??"").trim();
  const match=FRAME_LABEL_RE.exec(raw);
  if(!match) return String(label??"");
  const shifted=Number(match[1])+delta;
  if(!Number.isFinite(shifted)||shifted<0) return String(label??"");
  return `${shifted}${match[2]}`;
}

/** Build consecutive pure-numeric labels for newly inserted frames without creating 15a/15b suffixes. @param {string} prevLabel @param {number} count @returns {string[]} */
function buildNumericLabels(prevLabel,count){
  const raw=String(prevLabel??"").trim();
  const match=FRAME_LABEL_RE.exec(raw);
  if(match){
    const base=Number(match[1]);
    return Array.from({length:count},(_,k)=>String(base+k+1));
  }
  const prefix=raw||"框";
  return Array.from({length:count},(_,k)=>`${prefix}-${k+1}`);
}

/** Core pure transaction implementing UUID-preserving frame insertion and numeric renumbering.
 * @param {object[]} rows @param {number} afterIndex
 * @param {{count?:number,spacingMode?:"split_interval"|"insert_spacing",customSpacingM?:?number,inheritGeometry?:boolean}} [options]
 * @returns {{nextRows:object[],insertedIds:string[],renumbered:Array<{id:string,oldLabel:string,newLabel:string}>,deltaLengthM:number}} */
function runInsertFramesShift(rows,afterIndex,{count=1,spacingMode="split_interval",customSpacingM=null,inheritGeometry=true}={}){
  if(!Array.isArray(rows)||!rows.length||!Number.isInteger(afterIndex)||afterIndex<0||afterIndex>=rows.length){
    throw new RangeError("目标隔框索引无效");
  }
  if(!Number.isInteger(count)||count<1){
    throw new RangeError("插入数量须为正整数");
  }
  const mode=spacingMode==="insert_spacing"?"insert_spacing":"split_interval";
  const cloned=structuredClone(rows);
  const existingIds=new Set(cloned.map(f=>f.id).filter(Boolean));
  const hasStationRole=cloned.some(f=>f.station_role!=null);
  const prev=cloned[afterIndex];
  const nxt=afterIndex+1<cloned.length?cloned[afterIndex+1]:null;
  const prevPitch=frameSpacing(prev);

  let deltaLengthM=0;
  let insertedSpacings=[];
  const useSegmentSource=prev.spacing_to_next_m==null&&prev.spacing_source==="segment_length";

  if(mode==="split_interval"){
    if(!nxt||!(prevPitch>0)){
      throw new RangeError("目标区间缺少有效框间距，无法等分插入");
    }
    const sub=prevPitch/(count+1);
    if(useSegmentSource) prev.interpolated_spacing_m=sub;
    else{
      prev.spacing_to_next_m=sub;
      if(prev.spacing_source==="segment_length") prev.interpolated_spacing_m=sub;
    }
    insertedSpacings=Array.from({length:count},()=>sub);
    deltaLengthM=0;
  }else{
    const fallbackPitch=prevPitch??(afterIndex>0?frameSpacing(cloned[afterIndex-1]):null);
    const step=Number.isFinite(customSpacingM)&&customSpacingM>0?Number(customSpacingM):fallbackPitch;
    deltaLengthM=Number.isFinite(step)&&step>0?Number((count*step).toPrecision(12)):0;
    if(nxt){
      if(prevPitch==null&&step!=null) prev.spacing_to_next_m=step;
      insertedSpacings=Array.from({length:count},()=>step??null);
    }else{
      const tail=prev.spacing_to_next_m===0?0:null;
      prev.spacing_to_next_m=step??null;
      if(prev.spacing_source==="segment_length") prev.interpolated_spacing_m=step??null;
      insertedSpacings=Array.from({length:count},(_,k)=>(k===count-1?tail:(step??null)));
    }
  }

  const newLabels=buildNumericLabels(prev.label,count);
  const insertedIds=[];
  const insertedRows=newLabels.map((label,k)=>{
    let uid=crypto.randomUUID();
    while(existingIds.has(uid)) uid=crypto.randomUUID();
    existingIds.add(uid);
    insertedIds.push(uid);

    const row={
      id:uid,
      label,
      order:0,
      spacing_to_next_m:useSegmentSource&&mode==="split_interval"?null:insertedSpacings[k],
      perimeter_factor:1,
    };
    if(prev.spacing_source==="segment_length"&&insertedSpacings[k]!=null){
      row.spacing_source="segment_length";
      row.interpolated_spacing_m=insertedSpacings[k];
    }
    if(inheritGeometry){
      if(prev.material_id!==undefined) row.material_id=prev.material_id;
      const t=(k+1)/(count+1);
      for(const key of [...INTERPOLATED_FRAME_REQ,...INTERPOLATED_FRAME_OPT]){
        const pv=prev[key],nv=nxt?.[key];
        if(key==="perimeter_m"&&pv==null&&prev.perimeter_mode==="segment_equivalent"){
          row.perimeter_m=null;
          row.perimeter_mode="segment_equivalent";
        }else if(nxt&&Number.isFinite(pv)&&Number.isFinite(nv)){
          row[key]=Number((pv+t*(nv-pv)).toPrecision(12));
        }else if(pv!==undefined){
          row[key]=structuredClone(pv);
        }
      }
      if(hasStationRole||prev.station_role!=null) row.station_role="interpolated";
    }
    return row;
  });

  const renumbered=[];
  for(let i=afterIndex+1;i<cloned.length;i++){
    const f=cloned[i];
    const oldLabel=String(f.label??"");
    const newLabel=shiftNumericLabel(oldLabel,count);
    if(newLabel!==oldLabel){
      f.label=newLabel;
      renumbered.push({id:f.id,oldLabel,newLabel});
    }
  }

  const baseOrder=Number.isInteger(cloned[0]?.order)?cloned[0].order:1;
  const nextRows=[...cloned.slice(0,afterIndex+1),...insertedRows,...cloned.slice(afterIndex+1)];
  nextRows.forEach((f,i)=>{f.order=baseOrder+i;});
  return {nextRows,insertedIds,renumbered,deltaLengthM};
}

/** Preview a UUID-preserving numeric-shift frame insertion without mutating source rows.
 * @param {object[]} rows @param {number} afterIndex
 * @param {{count?:number,spacingMode?:"split_interval"|"insert_spacing",customSpacingM?:?number,inheritGeometry?:boolean}} [options]
 * @returns {{nextRows:object[],insertedIds:string[],renumbered:Array<{id:string,oldLabel:string,newLabel:string}>,deltaLengthM:number}} */
export function previewInsertFramesShift(rows,afterIndex,options={}){
  return runInsertFramesShift(rows,afterIndex,options);
}

/** Insert frames after afterIndex while preserving all existing UUIDs and shifting numeric labels.
 * @param {object[]} rows @param {number} afterIndex
 * @param {{count?:number,spacingMode?:"split_interval"|"insert_spacing",customSpacingM?:?number,inheritGeometry?:boolean}} [options]
 * @returns {{nextRows:object[],insertedIds:string[],renumbered:Array<{id:string,oldLabel:string,newLabel:string}>,deltaLengthM:number}} */
export function insertFramesShift(rows,afterIndex,options={}){
  return runInsertFramesShift(rows,afterIndex,options);
}

const ENVELOPE_FRAME_REF_KEYS=new Set([
  "frame_id","fwd_frame_id","aft_frame_id","start_frame_id","end_frame_id",
  "root_frame_id","tip_frame_id","attach_frame_id","spar_fwd_frame_id","spar_aft_frame_id",
]);

/** Recursively gather frame reference hits inside model.airframe_envelope.
 * @param {unknown} node @param {string} path @param {Set<string>} targetIds @param {string[]} hits */
function collectEnvelopeFrameRefs(node,path,targetIds,hits){
  if(Array.isArray(node)){
    node.forEach((item,idx)=>collectEnvelopeFrameRefs(item,`${path}[${idx}]`,targetIds,hits));
    return;
  }
  if(!node||typeof node!=="object") return;
  for(const [key,value] of Object.entries(node)){
    const subPath=`${path}.${key}`;
    if(ENVELOPE_FRAME_REF_KEYS.has(key)&&typeof value==="string"&&targetIds.has(value)){
      hits.push(`${subPath} -> ${value}`);
    }else{
      collectEnvelopeFrameRefs(value,subPath,targetIds,hits);
    }
  }
}

/** Find all foreign-key paths referencing any frame UUID in targetIds (segments, bulkheads, stringer stations, airframe_envelope).
 * @param {object} model @param {Set<string>} targetIds @returns {string[]} */
function findFrameReferences(model,targetIds){
  const hits=[];
  for(const [i,seg] of (model?.segments??[]).entries()){
    const bounds=seg?.bounds;
    if(bounds&&typeof bounds==="object"){
      for(const key of ["start_frame_id","end_frame_id"]){
        const val=bounds[key];
        if(typeof val==="string"&&targetIds.has(val)){
          hits.push(`model.segments[${i}].bounds.${key} -> ${val}`);
        }
      }
    }
  }
  for(const [i,part] of (model?.partitions??[]).entries()){
    const val=part?.frame_id;
    if(typeof val==="string"&&targetIds.has(val)){
      hits.push(`model.partitions[${i}].frame_id -> ${val}`);
    }
  }
  for(const [i,st] of (model?.stringer_stations??[]).entries()){
    for(const key of ["start_frame_id","end_frame_id"]){
      const val=st?.[key];
      if(typeof val==="string"&&targetIds.has(val)){
        hits.push(`model.stringer_stations[${i}].${key} -> ${val}`);
      }
    }
  }
  if(model?.airframe_envelope&&typeof model.airframe_envelope==="object"){
    collectEnvelopeFrameRefs(model.airframe_envelope,"model.airframe_envelope",targetIds,hits);
  }
  return hits;
}

/** Sum finite positive bay spacings across ordered frames. @param {object[]} rows @returns {number} */
function totalFrameSpanLength(rows){
  let total=0;
  for(let i=0;i<rows.length-1;i++){
    const sp=frameSpacing(rows[i]);
    if(sp!=null) total+=sp;
  }
  return Number(total.toPrecision(12));
}

/** Core pure transaction mirroring Python `frame_ops.delete_frames_and_renumber`.
 * Enforces >= 2 frames and reference integrity, merges spacing (`spacing_to_next_m` + `interpolated_spacing_m` or
 * advances `origin_x_m` / `reference_datum_m` on first-frame delete), reverse-shifts subsequent labels by -1,
 * preserves all remaining frame UUIDs, and decrements crossings on spanning segment stringers.
 * @param {object} model @param {string|string[]} frameId
 * @param {{mergeSpacing?:boolean,renumberPolicy?:"shift_following_numeric"|"keep_labels"}} [options]
 * @returns {{
 *   ok:boolean,
 *   error:?string,
 *   references:string[],
 *   nextModel:?object,
 *   nextRows:?object[],
 *   deletedIds:string[],
 *   deletedLabels:string[],
 *   renumbered:Array<{id:string,oldLabel:string,newLabel:string}>,
 *   affectedSegmentIds:string[],
 *   oldLengthM:number,
 *   newLengthM:number,
 *   deltaLengthM:number,
 * }} */
/** Shrink or drop custom UI frame_groups entries against a set of surviving frame IDs.
 * @param {object[]} oldFrames @param {object[]|undefined} frameGroups @param {Set<string>} survivingIds
 * @returns {object[]|undefined} */
export function syncFrameGroups(oldFrames,frameGroups,survivingIds){
  if(!Array.isArray(frameGroups)||!frameGroups.length) return frameGroups;
  const idToIdx=new Map((oldFrames??[]).map((f,i)=>[f.id,i]));
  const nextGroups=[];
  for(const grp of frameGroups){
    if(!grp||typeof grp!=="object") continue;
    const sIdx=idToIdx.get(grp.start_frame_id);
    const eIdx=idToIdx.get(grp.end_frame_id);
    if(sIdx==null||eIdx==null) continue;
    const lo=Math.min(sIdx,eIdx);
    const hi=Math.max(sIdx,eIdx);
    const surviving=[];
    for(let k=lo;k<=hi;k++){
      const fid=oldFrames[k]?.id;
      if(fid&&survivingIds.has(fid)) surviving.push(fid);
    }
    if(surviving.length){
      nextGroups.push({...grp,start_frame_id:surviving[0],end_frame_id:surviving[surviving.length-1]});
    }
  }
  return nextGroups;
}

function runDeleteFrameShift(model,frameId,{mergeSpacing=true,renumberPolicy="shift_following_numeric"}={}){
  const fail=(error,references=[])=>({
    ok:false,
    error,
    references,
    nextModel:null,
    nextRows:null,
    deletedIds:[],
    deletedLabels:[],
    renumbered:[],
    affectedSegmentIds:[],
    oldLengthM:0,
    newLengthM:0,
    deltaLengthM:0,
  });
  if(!model||typeof model!=="object"||!Array.isArray(model.frame_stations)){
    return fail("模型不包含有效的隔框站位列表");
  }
  const rawList=Array.isArray(frameId)?frameId:[frameId];
  const orderedIds=[];
  const seen=new Set();
  for(const fid of rawList){
    if(typeof fid!=="string"||!fid.trim()) return fail("待删除的隔框 ID 无效");
    if(!seen.has(fid)){
      orderedIds.push(fid);
      seen.add(fid);
    }
  }
  if(!orderedIds.length) return fail("请指定要删除的隔框 ID");

  const nextModel=structuredClone(model);
  const frames=nextModel.frame_stations
    .map((f,idx)=>({f,idx}))
    .sort((a,b)=>(Number.isFinite(a.f.order)?a.f.order:a.idx)-(Number.isFinite(b.f.order)?b.f.order:b.idx))
    .map(item=>item.f);
  const idToIdx=new Map(frames.map((f,i)=>[f.id,i]));
  const missing=orderedIds.filter(fid=>!idToIdx.has(fid));
  if(missing.length) return fail(`未找到指定隔框：${missing.join("、")}`);
  if(frames.length-seen.size<2) return fail("删除后至少需要保留两道隔框");

  const refs=findFrameReferences(nextModel,seen);
  if(refs.length) return fail("无法删除被结构引用的隔框："+refs.join("；"),refs);

  const oldLengthM=totalFrameSpanLength(frames);
  const origBaseOrder=Number.isInteger(frames[0]?.order)?frames[0].order:1;
  const deletedIndices=orderedIds.map(fid=>idToIdx.get(fid)).sort((a,b)=>a-b);
  const deletedLabels=deletedIndices.map(i=>String(frames[i].label??frames[i].id));
  const affectedSegmentIds=[];

  // Update spanning segment stringers before removing frames so indices match the original array.
  for(const seg of nextModel.segments??[]){
    const bounds=seg?.bounds;
    if(!bounds||typeof bounds!=="object") continue;
    const sIdx=idToIdx.get(bounds.start_frame_id);
    const eIdx=idToIdx.get(bounds.end_frame_id);
    if(sIdx==null||eIdx==null) continue;
    const enclosed=deletedIndices.filter(d=>sIdx<d&&d<eIdx);
    if(!enclosed.length) continue;
    affectedSegmentIds.push(seg.id);
    const removedLen=enclosed.reduce((acc,d)=>acc+(frameSpacing(frames[d])??0),0);
    for(const str of seg.stringers??[]){
      const sCount=Number.isInteger(str.count)?str.count:1;
      if(Number.isInteger(str.crossings)){
        str.crossings=Math.max(0,str.crossings-sCount*enclosed.length);
      }
      if(!mergeSpacing&&Number.isFinite(str.total_length_m)){
        str.total_length_m=Math.max(0,Number((str.total_length_m-sCount*removedLen).toPrecision(12)));
      }
    }
  }

  const survivingIdSet=new Set(frames.filter(f=>!seen.has(f.id)).map(f=>f.id));
  if(Array.isArray(nextModel.frame_groups)&&nextModel.frame_groups.length){
    nextModel.frame_groups=syncFrameGroups(frames,nextModel.frame_groups,survivingIdSet);
  }

  // Remove from highest index downward so consecutive merges propagate cleanly into the surviving predecessor.
  for(let k=deletedIndices.length-1;k>=0;k--){
    const dIdx=deletedIndices[k];
    const [removed]=frames.splice(dIdx,1);
    const delSpacing=frameSpacing(removed)??0;
    if(mergeSpacing&&dIdx>0&&dIdx<=frames.length){
      if(dIdx<frames.length){
        const prev=frames[dIdx-1];
        const prevSpacing=frameSpacing(prev);
        if(prevSpacing!=null||delSpacing>0){
          const merged=Number(((prevSpacing??0)+delSpacing).toPrecision(12));
          prev.spacing_to_next_m=merged;
          if(prev.spacing_source==="segment_length"||Number.isFinite(prev.interpolated_spacing_m)){
            prev.interpolated_spacing_m=merged;
          }
        }
      }else{
        const tailVal=removed.spacing_to_next_m===0?0:null;
        frames[dIdx-1].spacing_to_next_m=tailVal;
        if(frames[dIdx-1].spacing_source==="segment_length"||Number.isFinite(frames[dIdx-1].interpolated_spacing_m)){
          frames[dIdx-1].interpolated_spacing_m=tailVal;
        }
      }
    }else if(mergeSpacing&&dIdx===0){
      if(Number.isFinite(nextModel.origin_x_m)){
        nextModel.origin_x_m=Number((nextModel.origin_x_m+delSpacing).toPrecision(12));
      }
      if(Number.isFinite(nextModel.reference_datum_m)){
        nextModel.reference_datum_m=Number((nextModel.reference_datum_m+delSpacing).toPrecision(12));
      }
    }
  }

  // Reverse-shift surviving numeric/alphanumeric labels based on how many deleted frames preceded each.
  const renumbered=[];
  if(renumberPolicy==="shift_following_numeric"){
    for(const f of frames){
      const origI=idToIdx.get(f.id);
      const shift=deletedIndices.filter(d=>d<origI).length;
      if(shift>0){
        const oldLabel=String(f.label??f.id);
        const newLabel=shiftNumericLabel(oldLabel,-shift);
        if(newLabel!==oldLabel){
          f.label=newLabel;
          renumbered.push({id:f.id,oldLabel,newLabel});
        }
      }
    }
  }

  frames.forEach((f,i)=>{f.order=origBaseOrder+i;});
  nextModel.frame_stations=frames;
  const newLengthM=totalFrameSpanLength(frames);
  return {
    ok:true,
    error:null,
    references:[],
    nextModel,
    nextRows:frames,
    deletedIds:orderedIds,
    deletedLabels,
    renumbered,
    affectedSegmentIds,
    oldLengthM,
    newLengthM,
    deltaLengthM:Number((newLengthM-oldLengthM).toPrecision(12)),
  };
}

/** Preview a UUID-preserving reverse-shift frame deletion without mutating source model.
 * @param {object} model @param {string|string[]} frameId
 * @param {{mergeSpacing?:boolean,renumberPolicy?:"shift_following_numeric"|"keep_labels"}} [options] */
export function previewDeleteFrameShift(model,frameId,options={}){
  return runDeleteFrameShift(model,frameId,options);
}

/** Delete unreferenced frame(s), merge adjacent spacing, reverse-shift labels, and update stringer crossings.
 * @param {object} model @param {string|string[]} frameId
 * @param {{mergeSpacing?:boolean,renumberPolicy?:"shift_following_numeric"|"keep_labels"}} [options] */
export function deleteFrameShift(model,frameId,options={}){
  return runDeleteFrameShift(model,frameId,options);
}

/** Recompute typical stringer effective length (L_seg * count) and frame crossings (count * N_owned).
 * @param {object} model @param {?string} [segmentId]
 * @returns {{nextModel:object,updatedCount:number}} */
export function recomputeSegmentStringers(model,segmentId=null){
  const nextModel=structuredClone(model??{});
  const frames=nextModel.frame_stations??[];
  const segments=nextModel.segments??[];
  const indexById=new Map(frames.map((f,i)=>[f.id,i]));
  const endpoints=new Set(segments.map(s=>s.bounds?.end_frame_id));
  let updatedCount=0;

  for(const seg of segments){
    if(segmentId!=null&&seg.id!==segmentId) continue;
    const a=indexById.get(seg.bounds?.start_frame_id);
    const b=indexById.get(seg.bounds?.end_frame_id);
    if(a==null||b==null||b<=a) continue;
    const span=frames.slice(a,b+1);
    const owned=endpoints.has(seg.bounds?.start_frame_id)?span.slice(1):span;
    const spacings=span.slice(0,-1).map(frameSpacing);
    const spanLength=spacings.every(Number.isFinite)?spacings.reduce((acc,v)=>acc+v,0):null;

    for(const str of seg.stringers??[]){
      if(!Number.isInteger(str.count)||str.count<=0) continue;
      let changed=false;
      const nextCrossings=str.count*owned.length;
      if(str.crossings!==nextCrossings){
        str.crossings=nextCrossings;
        changed=true;
      }
      if(spanLength!=null){
        const nextTotal=Math.round(spanLength*str.count*1e6)/1e6;
        if(str.total_length_m==null||Math.abs(str.total_length_m-nextTotal)>1e-9){
          str.total_length_m=nextTotal;
          changed=true;
        }
      }
      if(changed) updatedCount+=1;
    }
  }
  return {nextModel,updatedCount};
}

/** Find actual foreign keys, including disabled floor and scenario bindings. @param {object} model @param {string} id @returns {boolean} */
export function referenced(model,id){
  return !!id&&Object.entries(model??{}).some(([key,value])=>{
    if(key==="frame_groups") return false;
    return typeof value==="object"&&value!==null?
      key==="zone_temperatures"&&Object.hasOwn(value,id)||referenced(value,id):key.endsWith("_id")&&value===id;
  });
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
      const rawVal=options?options.find(([k,v])=>v===raw||k===raw)?.[0]:col.text?raw:raw===""?null:Number(raw);
      if(raw&&(rawVal==null||(!options&&!col.text&&!Number.isFinite(rawVal)))) throw new TypeError("第 "+(r+1)+" 行第 "+(j+1)+" 列无效");
      const value=!options&&!col.text&&rawVal!=null&&col.scale?rawVal/col.scale:rawVal;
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

/** Normalize optional workflow physics switches and methods with handoff_compat defaults. @param {object} project */
export function effectivePhysicsOptions(project){
  const raw=project?.workflow?.options??{};
  const profile=typeof raw.profile==="string"?raw.profile:"handoff_compat";
  const ch=profile==="ch3_steady_full"||profile==="ch3_transient";
  const transient=profile==="ch3_transient";
  const switches={
    wall:true,floor:true,partitions:true,glazing_conduction:true,solar_radiation:true,
    personnel:true,equipment:true,internal_radiation:ch,anti_icing:ch,leakage:ch,
    ventilated_gap:ch,transient,
    ...(raw.switches&&typeof raw.switches==="object"?raw.switches:{}),
  };
  const methods={
    skin_boundary:ch?"coupled_balance_3_67":"handoff_table",
    exterior_h:ch?"turbulent_plate_3_76p":"none",
    interior_h:ch?"density_corrected_3_71":"direct",
    air_gap:transient?"ventilated_gap_3_36_39":ch?"textbook_cavity_3_15_20":"handoff_legacy",
    partition:ch?"textbook_edge_fin_3_43":"simple_1d",
    glazing_optics:ch?"multilayer_reflection_3_41":"single_transmittance",
    transient_solver:transient?"implicit_fdm_profile":"lumped_bi_lt_01",
    ...(raw.methods&&typeof raw.methods==="object"?raw.methods:{}),
  };
  return {profile,switches,methods};
}

/** Resolve stations, segment areas, both sections and field diagnostics on the current draft. @param {object} project @returns {object} */
export function resolveEditor(project){
  const m=project.model,d=m.thermal_defaults,diagnostics=[];
  const {switches,methods}=effectivePhysicsOptions(project);
  const wallOn=switches.wall!==false,floorSwitch=switches.floor!==false,partitionsOn=switches.partitions!==false;
  const glazingOn=switches.glazing_conduction!==false,solarOn=switches.solar_radiation!==false;
  const personnelOn=switches.personnel!==false,equipmentOn=switches.equipment!==false;
  const needsInteriorH=wallOn||floorSwitch||partitionsOn||switches.internal_radiation===true;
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
  m.zones.forEach((z,i)=>optional(1,"model.zones."+i,z,["volume_m3","pressure_pa"],[],["equipment_thermal_mass_j_k","thermal_mass_j_k"]));
  m.materials.forEach((mat,i)=>optional(3,"model.materials."+i,mat,["density_kg_m3","specific_heat_j_kg_k"],["emissivity_ir","solar_absorptivity"]));
  if(switches.internal_radiation) m.internal_radiations?.forEach((r,i)=>optional(1,"model.internal_radiations."+i,r,["area_m2"],["view_factor","emissivity_eff"]));
  if(switches.anti_icing) m.deicing_systems?.forEach((r,i)=>optional(1,"model.deicing_systems."+i,r,["heat_area_m2","slot_width_b_m","jet_length_x_m"],["inward_fraction"],["max_power_density_w_m2"]));
  if(switches.leakage) m.leakage_paths?.forEach((r,i)=>optional(1,"model.leakage_paths."+i,r,[],[],["equivalent_orifice_area_m2","allowable_leak_rate_kg_s","ref_delta_p_pa"]));
  if(personnelOn||equipmentOn){
    m.internal_loads?.forEach((l,i)=>{
      const path="model.internal_loads."+i;
      const hasAltSpec=l?.rated_power_w!=null||l?.activity_level!=null||l?.sensible_w_per_person!=null;
      if(!m.zones.some(z=>z.id===l?.zone_id)) fault(1,path+".zone_id","温区待补");
      if(personnelOn){
        if(!hasAltSpec||l?.people_count!=null){
          required(1,path,l,"people_count","人数",true);
          if(l?.people_count!=null&&Number.isFinite(l.people_count)&&l.people_count>=0&&!Number.isInteger(l.people_count))
            fault(1,path+".people_count","人数须为非负整数");
        }
        if(!hasAltSpec||l?.per_person_w!=null) required(1,path,l,"per_person_w","人均热量",true);
        optional(1,path,l,[],[],["cold_factor"]);
      }
      if(equipmentOn){
        if(!hasAltSpec||l?.equipment_w!=null) required(1,path,l,"equipment_w","设备功耗",true);
        optional(1,path,l,[],[],["temperature_slope_w_k"]);
      }
    });
  }
  if(!m.name?.trim()) fault(1,"model.name","机型名待补");
  if(m.reference_datum_m==null) fault(1,"model.reference_datum_m","基准站位待补");
  if(!m.zones.length) fault(1,"model.zones","温区待补");
  const hasSolarWindow=(m.segments??[]).some(s=>(s.windows??[]).some(w=>Number.isFinite(w?.transmittance)&&w.transmittance>0));
  if(solarOn&&hasSolarWindow&&m.solar_policy.mode==="direct"){
    if(!Number.isFinite(m.solar_policy.azimuth_deg)) fault(5,"model.solar_policy.azimuth_deg","方位角待补");
    if(!Number.isFinite(m.solar_policy.elevation_deg)||Math.abs(m.solar_policy.elevation_deg)>90) fault(5,"model.solar_policy.elevation_deg","高度角无效");
  }
  if(m.frame_stations.length<2) fault(1,"model.frame_stations","起止框待补");
  if(!m.segments.length) fault(1,"model.segments","舱段待补");
  let x=m.reference_datum_m??0;
  const frames=m.frame_stations.map((f,i)=>{
    const base="model.frame_stations."+i;
    if(!String(f.label??"").trim()) fault(1,base+".label","框号待补");
    const frame={...f,x_m:x,spacing_to_next_m:f.spacing_to_next_m??(f.spacing_source==="segment_length"?f.interpolated_spacing_m:null)};
    if(i<m.frame_stations.length-1){
      required(1,base,frame,"spacing_to_next_m","框间距");
      x=x==null||frame.spacing_to_next_m==null?null:x+frame.spacing_to_next_m;
    }
    if(wallOn){
      if(!m.materials.some(mat=>mat.id===f.material_id)) fault(2,base+".material_id","框材料待补");
      required(2,base,f,"perimeter_factor","周长系数");
      if(f.perimeter_mode!=="segment_equivalent"||f.perimeter_m!=null) required(2,base,f,"perimeter_m","框周长");
      for(const [key,label] of [["root_width_m","根宽"],["height_m","框高"],["thickness_m","框厚"]]) required(2,base,f,key,label);
    }
    return frame;
  });
  const index=new Map(frames.map((f,i)=>[f.id,i]));
  if(partitionsOn){
    const edgeFinPartition=methods.partition==="textbook_edge_fin_3_43";
    for(const [i,p] of m.partitions.entries()){
      const path="model.partitions."+i;
      if(edgeFinPartition) optional(1,path,p,["adjacent_h_w_m2_k","metal_conductivity_w_m_k","insulation_conductivity_w_m_k"],[],["perimeter_m"]);
      if(!index.has(p.frame_id)) fault(1,path+".frame_id","隔板框位待补");
      if(p.left_zone_id===p.right_zone_id||!p.left_zone_id&&!p.right_zone_id) fault(1,path+".left_zone_id","隔板温区无效");
      for(const zk of ["left_zone_id","right_zone_id"]){
        if(p[zk]&&!m.zones.some(z=>z.id===p[zk])) fault(1,path+"."+zk,"隔板温区不存在");
      }
      required(1,path,p,"area_m2","隔板面积");
      for(const [key,k] of [["thickness_m","conductivity_w_m_k"],["insulation_m","insulation_k"]]){
        required(1,path,p,key,"厚度",true);
        if(p[key]>0) required(1,path,p,k,"导热系数");
      }
    }
  }
  for(const [i,t] of m.stringer_stations.entries()){
    for(const key of ["start_frame_id","end_frame_id"]) if(!index.has(t[key])) fault(1,"model.stringer_stations."+i+"."+key,"桁框位待补");
  }
  if(m.segments.length){
    if(wallOn){
      for(const [key,name] of solids){
        for(const [prop,label] of [["thickness_m","厚度"],["conductivity_w_m_k","导热系数"]]){
          required(3,"model.thermal_defaults",d,key+"_"+prop,name+label,prop==="thickness_m");
        }
      }
      for(const key of ["emissivity_hot","emissivity_cold"]) if(!(d[key]>0&&d[key]<=1)) fault(3,"model.thermal_defaults."+key,"发射率无效");
    }
    if(needsInteriorH){
      const velocity=d.cabin_convection_mode==="velocity";
      required(3,"model.thermal_defaults",d,velocity?"cabin_velocity_m_s":"cabin_h_w_m2_k",velocity?"风速":"舱内换热系数",velocity);
    }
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
    if(area.area_opaque_m2<0||(wallOn&&area.area_net_m2<0)) fault(2,base+".skin_area.value_m2","净面积为负");
    const fins=[...owned,...s.stringers];
    const ownedWidthSum=owned.length?sum(owned.map(f=>f.root_width_m)):null;
    const meanWidth=ownedWidthSum!=null?ownedWidthSum/owned.length:null;
    const spanLength=span.length>=2?sum(span.slice(0,-1).map(f=>f.spacing_to_next_m)):null;
    const sections={};
    if(wallOn){
      for(const [j,t] of s.stringers.entries()){
        const path=base+".stringers."+j;
        for(const [field,label] of [["count","根数"],["height_m","桁高"],["thickness_m","桁厚"],["root_width_m","桁根宽"],["conductivity_w_m_k","导热系数"]])
          required(2,path,t,field,label);
        if(t.crossings!=null&&(!Number.isInteger(t.crossings)||t.crossings<0||t.crossings>t.count*owned.length)){
          const maxCross=Number.isInteger(t.count)?t.count*owned.length:null;
          fault(2,path+".crossings",maxCross!=null&&Number.isInteger(t.crossings)&&t.crossings>maxCross
            ? `交叉数 ${t.crossings} 超过上限 ${maxCross}（${t.count} 根 × ${owned.length} 框），可点「按框距重算」`
            : "交叉数无效");
        }else{
          const crosses=t.crossings??(Number.isInteger(t.count)&&t.count>0?t.count*owned.length:null);
          const totalLen=t.total_length_m??(spanLength!=null&&Number.isFinite(t.count)&&t.count>0?spanLength*t.count:null);
          if(Number.isFinite(crosses)&&Number.isFinite(meanWidth)&&Number.isFinite(totalLen)&&Number.isFinite(t.root_width_m)&&t.root_width_m>0
            &&crosses*meanWidth*t.root_width_m>totalLen*t.root_width_m){
            fault(2,path+".crossings",`交叉数 ${crosses} 导致重叠面积超过长桁有效总长，请调小交叉数或重算有效总长`);
          }
        }
      }
      const fixedGapSum=(wallSec,includeOuter)=>{
        let total=0;
        for(const gk of includeOuter?["outer_gap","inner_gap"]:["inner_gap"]){
          const g=wallSec?.[gk];
          if(g?.enabled&&g.thickness_mode==="fixed"&&Number.isFinite(g.thickness_m)&&g.thickness_m>0) total+=g.thickness_m;
        }
        return total;
      };
      const netFixedGap=fixedGapSum(s.wall.net_skin,true);
      const ribFixedGap=fixedGapSum(s.wall.rib,false);
      for(const [j,band] of (s.wall.bands??[]).entries()){
        const path=base+".wall.bands."+j;
        required(3,path,band,"fraction","分带占比");
        const badBandClearance=band.clearance_m!=null&&(!Number.isFinite(band.clearance_m)||band.clearance_m<0);
        if(badBandClearance) fault(3,path+".clearance_m","分带壁板腔深无效");
        if(band.clearance_offset_m!=null&&!Number.isFinite(band.clearance_offset_m))
          fault(3,path+".clearance_offset_m","分带腔深偏移无效");
        if(!badBandClearance&&(band.clearance_m!=null||band.clearance_offset_m!=null)){
          const offset=Number.isFinite(band.clearance_offset_m)?band.clearance_offset_m:0;
          const netFace=s.wall.net_skin?.clearance_m;
          const ribFace=s.wall.rib?.clearance_m;
          const netDepth=Number.isFinite(band.clearance_m)?band.clearance_m:(Number.isFinite(netFace)?netFace+offset:null);
          const ribDepth=Number.isFinite(band.clearance_m)?band.clearance_m:(Number.isFinite(ribFace)?ribFace+offset:null);
          const netConflict=netDepth!=null&&netDepth-netFixedGap<-1e-12;
          const ribConflict=ribDepth!=null&&(fins.length
            ? fins.some(f=>ribDepth-(f.height_m??0)-ribFixedGap<-1e-12)
            : ribDepth-ribFixedGap<-1e-12);
          if(netConflict||ribConflict) fault(3,path+".clearance_m","分带净空与刚性结构发生干涉");
        }
      }
      if(methods.skin_boundary==="adiabatic_radiation_3_68"||methods.skin_boundary==="coupled_balance_3_67"){
        optional(3,base+".wall.outer_surface",s.wall.outer_surface,["characteristic_length_x_m"],["emissivity_ir","solar_absorptivity","projected_area_ratio"]);
      }
      if(switches.ventilated_gap){
        optional(3,base+".wall.ventilation",s.wall.ventilation,["channel_width_m","flow_length_m","rib_fin_height_m"]);
      }
      for(const key of ["rib","net_skin"]){
        const w=s.wall[key]??{},path=base+".wall."+key;
        required(3,path,w,"clearance_m",key==="rib"?"隔框处腔深":"纯蒙皮处腔深",true);
        const heights=key==="rib"?fins.map(f=>f.height_m??0):[undefined];
        const views=(heights.length?heights:[0]).map(h=>wallPreview(d,w,h));
        sections[key]=views;
        const issue=views.find(v=>v.residual<0||v.conflict.includes("只能启用一个"))??views.find(v=>v.conflict);
        if(w.clearance_m!=null&&issue) fault(3,path+".clearance_m",issue.conflict,issue.residual>0&&!issue.conflict.includes("只能启用一个")?"warning":"error");
        for(const g of key==="rib"?["inner_gap"]:["inner_gap","outer_gap"]){
          const gap=w[g];
          if(!gap?.enabled) continue;
          if(gap.thickness_mode==="fixed") required(3,path+"."+g,gap,"thickness_m","气隙厚度");
          if(gap.thickness_mode==="equivalent_r"){
            required(3,path+"."+g,gap,"equivalent_r_m2_k_w","等效热阻");
            continue;
          }
          optional(3,path+"."+g,gap,["cavity_height_m"]);
          if(gap.tilt_deg!=null&&(!Number.isFinite(gap.tilt_deg)||gap.tilt_deg<0||gap.tilt_deg>180))
            fault(3,path+"."+g+".tilt_deg","倾角须在 0 至 180 度之间");
          for(const field of ["emissivity_hot","emissivity_cold"]){
            const n=gap[field]??d[field];
            if(!(n>0&&n<=1)) fault(3,path+"."+g+"."+field,"发射率无效");
          }
        }
      }
    }
    const floor=s.floor;
    if(floorSwitch&&m.floor_enabled&&floor.enabled){
      required(4,base+".floor",floor,"area_m2","地板面积");
      const adj=floor.adjacent??{};
      if(floor.position?.mode==="stringer"&&!m.stringer_stations.some(t=>t.id===floor.position.stringer_id))
        fault(4,base+".floor.position.stringer_id","地板桁位待补");
      if(adj.kind==="zone"){
        if(!m.zones.some(z=>z.id===adj.zone_id&&z.id!==s.zone_id))
          fault(4,base+".floor.adjacent.zone_id","邻接温区无效");
        if(adj.temp_mode&&adj.temp_mode!=="adjacent")
          fault(4,base+".floor.adjacent.temp_mode","邻接温区温度模式须为跟随邻舱");
      }else if(adj.kind==="external"&&adj.temp_mode==="adjacent"){
        fault(4,base+".floor.adjacent.temp_mode","外部邻接不能设为跟随邻舱");
      }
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
      for(const [key,label] of [["count","窗数"],["area_m2","单片面积"]]) required(5,path,w,key,label);
      if(glazingOn) required(5,path,w,"u_w_m2_k","窗传热系数");
      if(solarOn){
        if(w.transmittance==null||w.transmittance<0||w.transmittance>1) fault(5,path+".transmittance","透射率无效");
        if(w.optical_override){
          required(5,path,w,"optical_count","光学数量",true);
          required(5,path,w,"optical_area_m2","光学面积",true);
        }
        const effOptArea=w.optical_override?((w.optical_count??0)*(w.optical_area_m2??0)):((w.count??0)*(w.area_m2??0));
        if(Number.isFinite(w.transmittance)&&w.transmittance>0&&effOptArea>0){
          if(w.normal?.length!==3||!w.normal.every(Number.isFinite)||Math.abs(Math.hypot(...w.normal)-1)>.005)
            fault(5,path+".normal","法向量须为单位向量");
        }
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
