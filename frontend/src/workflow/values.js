/** Format a finite result with bounded precision, including small residuals. @param {unknown} value @param {number} digits */
export function formatValue(value, digits = 0) {
  if (value == null || value === "" || !Number.isFinite(Number(value))) return "—";
  const number = Number(value) || 0;
  if (digits > 0 && number !== 0 && Math.abs(number) < 10 ** -digits) return number.toExponential(2);
  return number.toLocaleString("en-US", {maximumFractionDigits: digits});
}

/** Show a signed heat load in watts. @param {number} value */
export function formatWatts(value) {
  return value == null || !Number.isFinite(Number(value)) ? "—"
    : `${value < 0 ? "−" : "+"}${formatValue(Math.abs(value))} W`;
}

/** Normalize alternate trace list and record shapes. @param {object|object[]} values */
export function records(values) {
  if (Array.isArray(values)) return values.map(v => typeof v === "object" && v !== null ? v : {value: v});
  return Object.entries(values || {}).map(([name, v]) => typeof v === "object" && v !== null ? {name, ...v} : {name, value: v});
}

/** Render a measurement with its declared unit. @param {object} item */
export function measure(item) {
  const raw = item?.value ?? item?.value_text ?? item?.text;
  const text = typeof raw === "number" ? formatValue(raw, 4) : raw == null ? "—" : String(raw);
  return item?.unit ? `${text} ${item.unit}` : text;
}

/** Resolve only the requested instance, even when multiple nodes share its type. @param {object} traces @param {object} node */
export function traceFor(traces, node) {
  if (!node) return null;
  return traces?.[node.id] ?? null;
}

/** Identify the measurement supplied by the case overlay. @param {object} overlay @param {object} trace */
export function reading(overlay, trace) {
  return overlay?.hover_card?.value_text || overlay?.badge_value || measure(records(trace?.outputs)[0]);
}

const DIAGNOSTIC_SEGMENT_LABELS = Object.freeze({
  frame_stations: "隔框",
  stringer_stations: "长桁",
  zones: "温区",
  segments: "舱段",
  partitions: "隔板",
  windows: "窗组",
  stringers: "典型桁",
  bands: "分带",
  materials: "材料",
  internal_loads: "内热源",
  scenarios: "工况",
  scenario_sets: "工况包",
});

/** Turn a diagnostic path like `model.segments[0].bounds.end_frame_id` into a short Chinese prefix. @param {unknown} rawPath */
function formatDiagnosticLocation(rawPath) {
  const path = String(rawPath ?? "").trim().replace(/\[(\d+)\]/g, ".$1");
  if (!path) return "";
  const parts = Array.from(path.matchAll(/([a-z_]+)\.(\d+)/g), ([, key, idx]) =>
    DIAGNOSTIC_SEGMENT_LABELS[key] ? `${DIAGNOSTIC_SEGMENT_LABELS[key]} ${Number(idx) + 1}` : "",
  ).filter(Boolean);
  return parts.join(" ");
}

/**
 * Convert a single diagnostic entry (string or structured `{path, message, severity}` object)
 * into clean human-readable text, never returning `"[object Object]"`.
 * @param {unknown} item
 * @returns {string}
 */
export function formatDiagnosticEntry(item) {
  if (item == null) return "";
  if (typeof item === "string") return item.trim();
  if (typeof item === "number" || typeof item === "boolean") return String(item);
  if (typeof item === "object") {
    const rawMsg = item.message ?? item.error ?? item.detail ?? item.text ?? item.reason;
    const msg = typeof rawMsg === "string" ? rawMsg.trim() : rawMsg != null ? String(rawMsg).trim() : "";
    const loc = formatDiagnosticLocation(item.path ?? item.field_path);
    if (msg) {
      return loc && !msg.startsWith(loc) ? `${loc}：${msg}` : msg;
    }
    if (loc) return `${loc}参数无效`;
    return "参数校验未通过";
  }
  return String(item).trim();
}

/**
 * Summarize a list of diagnostics/errors safely into a concise, deduplicated Chinese string.
 * Prioritizes `severity === "error"` items over warnings and never leaks `[object Object]`.
 * @param {unknown} rawList
 * @param {{maxItems?: number, separator?: string}} [options]
 * @returns {string}
 */
export function formatDiagnosticSummary(rawList, {maxItems = 3, separator = "；"} = {}) {
  const list = Array.isArray(rawList) ? rawList : rawList == null ? [] : [rawList];
  if (!list.length) return "";
  const errorsOnly = list.filter(item => item && typeof item === "object" && item.severity === "error");
  const source = errorsOnly.length ? errorsOnly : list;
  const seen = new Set();
  const formatted = [];
  for (const item of source) {
    const text = formatDiagnosticEntry(item);
    if (!text || seen.has(text)) continue;
    seen.add(text);
    formatted.push(text);
  }
  if (!formatted.length) return "";
  if (formatted.length <= maxItems) return formatted.join(separator);
  const shown = formatted.slice(0, maxItems).join(separator);
  return `${shown}（共 ${formatted.length} 项）`;
}
