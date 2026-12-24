import {fmt, geometry} from "../geometry/model.js";
import {formatValue, formatWatts} from "../../../workflow/values.js";

/** Return no reading when the solver supplied no terms. @param {number[]} terms @returns {number|undefined} */
function total(terms) {
  const values = terms.filter(Number.isFinite);
  return values.length ? values.reduce((sum, value) => sum + value, 0) : undefined;
}

/** Apply sparse aircraft edits over the catalog's SI defaults. @param {object} table @param {object[]} edits @returns {object[]} */
function tableRows(table, edits = []) {
  const rows = new Map((table?.rows ?? []).map(row => [row.id, {id:row.id, ...Object.fromEntries(
    row.items.map(cell => [cell.binding?.field ?? cell.column, cell.value ?? cell.default]))}]));
  for (const row of edits) rows.set(row.id, {...rows.get(row.id), ...row});
  return [...rows.values()];
}

/** Resolve station and thermal counts from the live document or its self-contained catalog manifest. @param {object} item @param {object} [resolved] @returns {object} */
export function catalogGeometry(item, resolved) {
  const project = item?.project ?? item?.default_project ?? item ?? {};
  const model = project.aircraft ?? project.model ?? {};
  const historical = !!project.aircraft || !!model.frame_range;
  const tables = item?.parameter_catalog?.table_schemas;
  const drawing = historical ? null : geometry(model, resolved);
  const segments = drawing?.segments ?? tableRows(tables?.segments, model.segments);
  const windows = drawing ? model.windows ?? [] : tableRows(tables?.glazing_conduction, model.glazing_conduction);
  const first = model.frame_range?.first ?? segments[0]?.frame_range?.[0];
  const last = model.frame_range?.last ?? segments.at(-1)?.frame_range?.[1];
  const frames = drawing?.frames ?? (Number.isInteger(first) && Number.isInteger(last)
    ? Array.from({length:last - first + 1}, (_, i) => ({id:first+i,label:String(first+i)})) : model.frames ?? []);
  const lengthM = drawing?.length || model.length_m ||
    (segments.length && segments.every(s => Number.isFinite(s.length_m)) ? total(segments.map(s => s.length_m)) : undefined);
  const zones = model.zones ?? [...new Set(segments.map(s => s.zone_id ?? s.aggregate).filter(Boolean))].map(id => ({id}));
  const caseCount = project.scenario_sets?.reduce((n, group) => n + (group.scenarios?.length ?? 0), 0)
    ?? project.scenarios?.length ?? item?.case_count ?? 0;
  return {model, frames, segments, windows, zones, lengthM, caseCount, drawing};
}

/** Format a signed branch or zone without coercing missing values to zero. @param {string} label @param {number} value @returns {object} */
function reading(label, value) {
  return {label,value:formatWatts(value),tone:Number.isFinite(value) ? value >= 0 ? "amber" : "cyan" : "neutral"};
}

/** Read the historical signed source ledger, counting applied equipment exactly once. @param {object} current @returns {object} */
function historicalLoads(current) {
  const sources = current.sankey.sources;
  const sum = (...ids) => total(sources.filter(row => ids.includes(row.id)).map(row => row.total_w));
  const equipment = current.equipment_applied_w ?? total(sources.filter(row => row.category === "equipment").map(row => row.total_w));
  return {
    rows:[
      reading("外壁层栈与框桁",sum("skin_band","frame_stringer")),
      reading("气密地板与端隔板",sum("floor","endwall")),
      reading("透明面与太阳辐射",sum("glazing","solar")),
      reading("人员与设备",total([sum("personnel"),equipment])),
      reading("驾驶舱",current.cockpit_w), reading("客舱",current.cabin_w),
    ],
    footer:{label:"等效 UA",value:Number.isFinite(current.ua_total_w_k) ? formatValue(current.ua_total_w_k,2)+" W/K" : "—"},
  };
}

/** Prefer published branches. Older runs store signed wall-only segment totals and applied contributions. @param {object} current @param {object[]} zones @returns {object} */
function parametricLoads(current, zones) {
  const applied = current.applied_contributions ?? [];
  const physical = current.physical_outputs ?? {};
  const sum = (...kinds) => total(applied.filter(row => kinds.includes(row.kind)).map(row => row.heat_w));
  const heat = rows => total(Object.values(rows ?? {}).filter(row => row.status !== "skipped").map(row => row.heat_w));
  const partitions = total(Object.values(physical.partitions_by_id ?? {}).flatMap(row => Object.values(row.contributions ?? {})));
  const wall = current.wall_w ?? total(Object.values(current.final_totals?.by_segment ?? {})) ?? sum("segment_wall") ?? heat(physical.segments);
  const floor = current.floor_bulkhead_w ?? sum("floor","bulkhead") ?? total([heat(physical.floors_by_id),partitions]);
  const glazing = current.glazing_solar_w ?? sum("window") ?? heat(physical.windows_by_id);
  const byZone = current.final_totals?.by_zone ?? current.by_zone ?? {};
  const names = new Map(zones.map(zone => [zone.id,zone.name || zone.label || zone.id]));
  const internal = current.internal_w ?? sum("internal_load") ?? heat(physical.internal_loads_by_id);
  return {rows:[
    reading("外壁层栈与框桁",wall),
    reading("气密地板与端隔板",floor),
    reading("透明面与太阳辐射",glazing),
    ...(internal ? [reading("内部热源",internal)] : []),
    ...Object.entries(byZone).map(([id, value]) => reading(names.get(id) ?? id,value)),
  ]};
}

/** Provide the fleet hover card with model counts before a run and signed solver readings afterwards. @param {object} item @param {object} [summary] @returns {object} */
export function buildThermalBreakdown(item, summary) {
  const {model,frames,segments,zones,lengthM,caseCount} = catalogGeometry(item);
  const title = item.title || model.name || "座舱";
  const current = summary?.current;
  if (!current || current.pending) return {title,headline:"未计算",headlineTone:"neutral",rows:[
    {label:"机身隔框",value:frames.length+" 框"},
    {label:"总长度",value:lengthM > 0 ? fmt(lengthM)+" m" : "—"},
    {label:"舱段",value:segments.length+" 舱段"},
    {label:"温区",value:zones.length+" 温区"},
    {label:"材料层栈",value:(model.layer_stacks?.length ?? 0)+" 层栈"},
    {label:"工况",value:caseCount+" 工况"},
  ]};
  const power = current.total_w ?? current.final_totals?.total_w ?? total(Object.values(current.final_totals?.by_zone ?? current.by_zone ?? {}));
  return {title:title+" 热载荷分解", headline:formatWatts(power), headlineTone:power < 0 ? "cyan" : "amber",
    subtitle:[summary.stale && "上次计算", current.label ?? current.scenario?.label, frames.length+" 框",zones.length+" 温区"].filter(Boolean).join(" / "),
    ...(Array.isArray(current.sankey?.sources) ? historicalLoads(current) : parametricLoads(current,zones))};
}
