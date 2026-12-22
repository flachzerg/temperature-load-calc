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
