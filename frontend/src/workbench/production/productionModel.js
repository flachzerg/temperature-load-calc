/** Shared schema operations for the production rail. */
import {readBinding} from "../forms/bindings.js";

/** Mirror EntityTable defaults, leaving unresolved references unset. @param {object} field */
function initialValue(field) {
  if (field.default != null) return field.default;
  if (field.required === false) return null;
  if (field.type === "boolean") return false;
  if (field.type === "enum") return field.choices[0]?.value ?? field.choices[0];
  if (field.type === "string") return field.label;
  if (field.type === "entity_ref") return null;
  return Math.min(field.max ?? Infinity, Math.max(field.min ?? 0, 1));
}

/** Resolve a unique set, avoiding writes to the wrong set when row IDs repeat. @param {object} project @param {object} current */
export function activeSet(project, current) {
  const sets = project.scenario_sets ?? [];
  if (sets.length === 1) return sets[0];
  if (current?.scenario_set_id) return sets.find(set => set.id === current.scenario_set_id);
  const matches = sets.filter(set => set.scenarios.some(row => row.id === current?.scenario_id));
  return matches.length === 1 ? matches[0] : undefined;
}

/** Get the rows owned by this collection in document order. @param {object} project @param {object} schema @param {object} [set] */
export function collectionRows(project, schema, set) {
  return (schema.scope === "scenario" ? set?.scenarios : project.model?.[schema.id]) ?? [];
}

/** Append one uniquely keyed row in a single history transaction. @param {object} project @param {object} schema @param {object} [set] */
export function appendEntity(project, schema, set) {
  const rows = collectionRows(project, schema, set);
  const key = schema.key || "id";
  const row = Object.fromEntries(schema.fields.map(field => [field.binding.field, initialValue(field)]));
  const ids = new Set(rows.map(item => item[key]));
  let index = 1;
  while (ids.has(schema.id + "-" + index)) index++;
  const next = [...rows, {...row, [key]: schema.id + "-" + index}];
  if (schema.scope === "scenario") {
    if (!set) throw new RangeError("Missing current scenario set");
    return {...project, scenario_sets: project.scenario_sets.map(item => item.id === set.id ? {...item, scenarios: next} : item)};
  }
  return {...project, model: {...project.model, [schema.id]: next}};
}

/** Find a writable quantity, preserving the schema order and stable row key. @param {object[]} fields @param {string} [key] */
export function primaryField(fields, key) {
  return fields.find(field => !field.readonly && field.binding.field !== key && ["number", "integer"].includes(field.type));
}

/** Derive a readable increment when the manifest omits one, including fractional quantities. @param {object} project @param {object} field @param {object} [context] */
export function stepProps(project, field, context) {
  const value = readBinding(project, field.binding, context) ?? field.default;
  const integer = field.type === "integer";
  const magnitude = Math.abs(value || field.default || 1);
  const step = field.step ?? (integer || magnitude >= 1 ? 1 : 10 ** Math.floor(Math.log10(magnitude)));
  const precision = field.precision ?? Math.max(0, ...[step, value].filter(Number.isFinite).map(number => {
    const [decimal, exponent] = String(number).split("e");
    return (decimal.split(".")[1]?.length ?? 0) - Number(exponent ?? 0);
  }));
  return {value, label: field.label || field.name, unit: field.unit, step, precision,
    min: field.min ?? -Infinity, max: field.max ?? Infinity};
}
