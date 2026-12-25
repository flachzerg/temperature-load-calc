import {displayLabel} from "../production/fleetModel.js";
import {formatValue, formatWatts} from "../../workflow/values.js";

const modes = {flight: "空中", ground: "地面"};

/** Keep opaque identifiers out of visible names while retaining the original label for lookup.
 * @param {object} row @returns {string} */
export function safeCaseLabel(row) {
  const name = String(row.short_label || row.label || "").trim();
  return name && !/^[A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)+$/.test(name) ? displayLabel(name) : "工况";
}

/** Choose the table's boundary and primary result from the manifest, in input order.
 * @param {object[]} cases @param {object} view @param {object} extremes @param {object} labels @returns {object} */
export function normalizeCaseModel(cases, view = {}, extremes = {}, labels = {}) {
  const metrics = view.metrics ?? [];
  const columns = view.case_columns ?? [];
  const altitude = cases.length > 0 && cases.every(row => Number.isFinite(row.altitude_m));
  const first = altitude ? {key: "altitude_m", label: "高度", unit: "m"} : {key: "label", label: "工况"};
  const boundary = columns.find(col => col.key === "t_skin_c" || col.key === "outer_temp_c") ??
    columns.find(col => col.unit && col.key !== first.key && !metrics.some(metric => metric.key === col.key));
  const metric = metrics[0] ?? (cases.some(row => "total_w" in row) ? {key: "total_w", label: "总载荷", unit: "W"} : null);
  const rows = cases.map(row => {
    const name = safeCaseLabel(row);
    const group = [modes[row.mode], displayLabel(row.weather)].filter(Boolean).join(" ");
    const search = [name, row.label, row.scenario_id, row.altitude_m, group, boundary && row[boundary.key]].join(" ").toLowerCase();
    return {...row, name, group, search};
  });
  const byId = new Map(rows.map(row => [row.scenario_id, row]));
  const specs = view.extremes?.length ? view.extremes : Object.keys(labels).map(id => ({id, key: metric?.key, op: id.includes("cold") ? "min" : "max"}));
  const bookmarks = specs.map(spec => {
    const winner = extremes?.[spec.id];
    const row = byId.get(winner?.scenario_id);
    const unit = metrics.find(item => item.key === spec.key)?.unit ?? metric?.unit;
    const value = winner?.[spec.key] ?? row?.[spec.key];
    return {id: spec.id, label: displayLabel(labels[spec.id] || spec.label), low: spec.op === "min",
      row: row && !row.pending ? row : null,
      text: unit === "W" ? formatWatts(value) : [formatValue(value, 2), unit].filter(Boolean).join(" ")};
  });
  return {rows, bookmarks, columns: [first, boundary, metric].filter(Boolean), metric,
    hasMode: rows.some(row => Object.hasOwn(modes, row.mode))};
}

/** Format a cell without repeating the unit printed in its heading.
 * @param {object} row @param {object} column @returns {string} */
export function caseValue(row, column) {
  const value = row[column.key];
  if (column.key === "label") return row.name;
  if (column.unit === "W") return formatWatts(value).replace(" W", "");
  return typeof value === "number" ? formatValue(value, column.key === "altitude_m" ? 4 : 2) : displayLabel(value ?? "—");
}
