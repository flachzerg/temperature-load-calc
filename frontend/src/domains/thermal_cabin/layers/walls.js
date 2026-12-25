import {nextId, update} from "../geometry/model.js";

/** Separate the structural path from the unreinforced skin. @param {object} stack */
export function ribbed(stack) {
  return ["rib","fin","fin_region"].includes(stack.category) || stack.layers?.some(layer => layer.kind === "fin") || false;
}

/** Construct an uncommitted, editable wall with nominal material data. @param {object} model @param {object} segment @param {boolean} rib */
export function wallDraft(model, segment, rib) {
  const frame = model.frames?.find(row => row.id === segment.start_frame_id);
  const metal = frame?.thickness_m || 0.0013;
  const height = rib ? frame?.height_m || 0 : 0;
  const layers = [{id:"skin",name:"外蒙皮",kind:"solid",thickness_m:metal,conductivity_w_m_k:120.8}];
  if (rib) layers.push({id:"fin",name:"框桁肋片",kind:"fin",thickness_mode:"derived",thickness_m:height,conductivity_w_m_k:120.8});
  layers.push({id:"insulation",name:"隔热棉",kind:"solid",thickness_m:0.0508,conductivity_w_m_k:0.038,
    thickness_mode:"compressible",metadata:{compressible:true}},
    {id:"lining",name:"内装饰板",kind:"solid",thickness_m:0.0015,conductivity_w_m_k:0.15});
  return {id:nextId(model.layer_stacks ?? [],"wall"),name:segment.name + (rib ? " 肋片区" : " 净蒙皮区"),
    category:rib ? "rib" : "skin",net_clearance_m:metal + height + 0.0508 + 0.0015,layers,metadata:{segment_id:segment.id}};
}

/** Group all bound and alternative stacks, providing drafts only for missing paths. @param {object} model */
export function wallRows(model) {
  const stacks = model.layer_stacks ?? [];
  const frames = new Map((model.frames ?? []).map(frame => [frame.id,frame]));
  return (model.segments ?? []).flatMap(segment => [false,true].flatMap(rib => {
    const binding = rib ? model.metadata?.rib_stacks?.[segment.id] : segment.layer_stack_id;
    const matches = stacks.filter(stack => stack.id === binding ||
      (ribbed(stack) === rib && stack.metadata?.segment_id === segment.id));
    const rows = matches.length ? matches : [wallDraft(model,segment,rib)];
    return rows.map(stack => {
      const reference = stack.metadata?.reference_frame_id;
      const frame = (reference && frames.get(reference)) || frames.get(segment.start_frame_id);
      return {segment,stack,rib,binding,draft:!matches.length,
        key:JSON.stringify([segment.id,rib,matches.length ? stack.id : null]),
        height:Math.max(0,frame?.height_m ?? 0)};
    });
  }));
}

/** Bind only the selected solver path. @param {object} model @param {object} row @param {string} id */
export function bindWall(model,row,id) {
  if (!row.rib) return update(model,"segments",row.segment.id,{layer_stack_id:id});
  const metadata = model.metadata ?? {};
  return {...model,metadata:{...metadata,rib_stacks:{...metadata.rib_stacks,[row.segment.id]:id}}};
}

/** Save edits while keeping unrelated alternatives and explicit solver bindings intact. @param {object} model @param {object} row @param {object} stack @param {boolean} bind */
export function saveWall(model,row,stack,bind) {
  const stacks = model.layer_stacks ?? [];
  const next = {...model,layer_stacks:row.draft ? [...stacks,stack] : stacks.map(item => item.id === stack.id ? stack : item)};
  return bind || (!row.rib && !row.binding) ? bindWall(next,row,stack.id) : next;
}

/** Supply missing air switches in fixed physical order (outer to inner), without reordering layers. @param {object[]} layers @param {boolean} rib */
export function gapControls(layers, rib) {
  const soft = layers.findIndex(layer => layer.thickness_mode === "compressible" || layer.metadata?.compressible);
  const split = soft < 0 ? Math.max(0,layers.length-2) : soft;
  const order = rib ? ["空气夹层"] : ["外侧第二气隙","内侧气隙"];
  const result = layers.flatMap((layer,i) => layer.kind === "air_gap" ?
    [{layer,index:i,side:rib ? "空气夹层" : i < split ? "外侧第二气隙" : "内侧气隙"}] : []);
  for (const side of order) {
    if (result.some(item => item.side === side)) continue;
    const outer = side === "外侧第二气隙";
    const index = outer ? split : Math.min(layers.length,split+1);
    const layer = {id:nextId(layers,outer ? "outer" : "inner"),name:side,kind:"air_gap",
      thickness_mode:"fixed",thickness_m:0.004,enabled:false};
    result.push({index,layer,side,missing:true});
  }
  const rank = item => {
    const idx = order.indexOf(item.side);
    return idx < 0 ? order.length : idx;
  };
  return result.sort((a,b) => rank(a) - rank(b) || a.index - b.index);
}
