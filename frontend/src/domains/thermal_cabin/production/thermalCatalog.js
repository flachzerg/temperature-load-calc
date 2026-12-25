import {fmt, geometry} from "../geometry/model.js";
import {defaultCaseCount, displayLabel, fleetEnvelope} from "../../../workbench/production/fleetModel.js";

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
  const windows = drawing ? (model.windows ?? segments.flatMap(s => s.windows ?? [])) : tableRows(tables?.glazing_conduction, model.glazing_conduction);
  const first = model.frame_range?.first ?? segments[0]?.frame_range?.[0];
  const last = model.frame_range?.last ?? segments.at(-1)?.frame_range?.[1];
  const frames = drawing?.frames ?? (Number.isInteger(first) && Number.isInteger(last)
    ? Array.from({length:last - first + 1}, (_, i) => ({id:first+i,label:String(first+i)})) : model.frames ?? model.frame_stations ?? []);
  const lengthM = drawing?.length || model.length_m ||
    (segments.length && segments.every(s => Number.isFinite(s.length_m)) ? total(segments.map(s => s.length_m)) : undefined);
  const zones = model.zones ?? [...new Set(segments.map(s => s.zone_id ?? s.aggregate).filter(Boolean))].map(id => ({id}));
  const caseCount = defaultCaseCount(item ?? {});
  return {model, frames, segments, windows, zones, lengthM, caseCount, drawing};
}

/** Keep model chips compact and omit measurements missing from the document.
 * @param {object} item @returns {string[]} */
export function buildThermalSpecChips(item) {
  const {frames, segments, caseCount} = catalogGeometry(item);
  return [
    frames.length > 0 && frames.length + " 框",
    segments.length > 0 && segments.length + " 舱段",
    caseCount != null && caseCount + " 工况",
  ].filter(Boolean);
}

/** Describe the configuration even before the first envelope calculation.
 * @param {object} item @param {object} [summary] @returns {object} */
export function buildThermalBreakdown(item, summary) {
  const {model, frames, segments, windows, zones, lengthM, caseCount} = catalogGeometry(item);
  const floor = model.floor_enabled !== false && segments.some(segment => segment.has_airtight_floor || segment.floors?.length || segment.floor?.enabled);
  const stackCount = model.layer_stacks?.length || (model.model_version === "vnext-1" && segments.length ? segments.length * 2 : 0);
  const hasInsulation = Boolean(model.insulation || model.thermal_defaults?.insulation_thickness_m > 0);
  const rows = [
    {label: "隔框", value: frames.length > 0 && frames.length + " 框"},
    {label: "舱长", value: lengthM > 0 && fmt(lengthM) + " m"},
    {label: "温区", value: zones.length > 0 && zones.length + " 个"},
    {label: "舱段", value: segments.length > 0 && segments.length + " 段"},
    {label: "默认工况", value: caseCount != null && caseCount + " 个"},
    {label: "壁面层栈", value: stackCount > 0 && stackCount + " 组"},
    {label: "隔热层", value: hasInsulation && "有"},
    {label: "透明面", value: windows.length > 0 && windows.length + " 组"},
    {label: "气密地板", value: floor && "有"},
  ].filter(row => row.value);
  return {
    title: displayLabel(item.title || item.label || model.name || "座舱"),
    rows, envelope: fleetEnvelope(summary, caseCount),
  };
}
