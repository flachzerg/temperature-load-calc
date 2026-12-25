/** Immutable field addresses shared by forms and strategy transactions. */
const scopes = new Set(["model", "entity", "scenario", "workflow_solver", "node_config", "strategy_parameters"]);
const reserved = new Set(["__proto__", "constructor", "prototype", "__class__", "__dict__"]);

/** Mirror the public binding contract, including reserved segments. @param {object} binding */
export function validateBinding(binding) {
  if (!binding || !scopes.has(binding.scope) || !Object.hasOwn(binding, "field") ||
      !Object.hasOwn(binding, "scope") || Object.keys(binding).some(k => !["scope", "owner_type", "field"].includes(k)) ||
      (binding.owner_type != null && typeof binding.owner_type !== "string")) throw new TypeError("Invalid field binding");
  const parts = binding.owner_type == null ? [] : binding.owner_type.split(".");
  for (const key of [binding.field, ...parts]) {
    if (typeof key !== "string" || reserved.has(key) || !/^[A-Za-z_][A-Za-z0-9_-]*$/.test(key)) {
      throw new TypeError("Invalid binding identifier " + key);
    }
  }
  return binding;
}

/** Resolve one stable row, refusing ambiguous or missing owners. @param {object[]} rows @param {Function} predicate */
function uniqueIndex(rows, predicate) {
  const index = rows?.findIndex(predicate) ?? -1;
  if (index < 0 || rows.findLastIndex(predicate) !== index) throw new RangeError("Expected one binding owner");
  return index;
}

/** Convert a checked binding to own-property keys and concrete row indices. @param {object} project @param {object} binding @param {object} context */
function address(project, binding, {rowId, nodeId, scenarioSetId, rowKey = "id"} = {}) {
  const {scope, field, owner_type: owner} = validateBinding(binding);
  switch (scope) {
    case "model": return ["model", ...(owner?.split(".") ?? []), field];
    case "workflow_solver": return ["workflow", "solver", field];
    case "strategy_parameters": return ["workflow", "strategy_parameters", ...(owner ? [owner] : []), field];
    case "node_config": {
      const index = uniqueIndex(project.workflow.nodes, n => n.type === owner && (!nodeId || n.id === nodeId));
      return ["workflow", "nodes", index, "config", field];
    }
    case "entity": {
      const index = uniqueIndex(project.model[owner], row => Object.hasOwn(row, rowKey) && row[rowKey] === rowId);
      return ["model", owner, index, field];
    }
    case "scenario": {
      const group = uniqueIndex(project.scenario_sets, set => set.id === scenarioSetId);
      const index = uniqueIndex(project.scenario_sets[group].scenarios, row => row.id === rowId);
      return ["scenario_sets", group, "scenarios", index, field];
    }
  }
}

/** Read without creating sparse owners or traversing prototypes. @param {object} project @param {object} binding @param {object} [context] */
export function readBinding(project, binding, context) {
  return address(project, binding, context).reduce((value, key) =>
    value != null && Object.hasOwn(value, key) ? value[key] : undefined, project);
}

/** Copy only changed ancestors and preserve all unrelated data. @param {object} project @param {object} binding @param {unknown} value @param {object} [context] */
export function writeBinding(project, binding, value, context) {
  const keys = address(project, binding, context);
  /** Replace a scalar at the resolved address. @param {object} parent @param {number} depth */
  function replace(parent, depth) {
    if (depth === keys.length) return value;
    if (parent != null && typeof parent !== "object") throw new TypeError("Invalid binding owner");
    const key = keys[depth];
    const current = parent && Object.hasOwn(parent, key) ? parent[key] : undefined;
    const next = replace(current, depth + 1);
    if (Object.is(current, next)) return parent;
    const copy = Array.isArray(parent) ? [...parent] : {...parent};
    copy[key] = next;
    return copy;
  }
  return replace(project, 0);
}

/** Validate a typed draft before committing it to the document. @param {object} field @param {unknown} value */
export function fieldError(field, value) {
  const label = field.label || field.name;
  if (value == null || value === "") return field.required === false ? "" : "请填写" + label;
  if (field.type === "boolean") return typeof value === "boolean" ? "" : label + "须为布尔值";
  if (field.type === "enum") return field.choices.some(item => (item.value ?? item) === value) ? "" : label + "选项无效";
  if (["string", "entity_ref"].includes(field.type)) return typeof value === "string" && value.trim() ? "" : label + "无效";
  if (typeof value !== "number" || !Number.isFinite(value)) return label + "须为有限数值";
  if (field.type === "integer" && !Number.isInteger(value)) return label + "须为整数";
  if (field.min != null && value < field.min) return label + "不能小于 " + field.min;
  if (field.max != null && value > field.max) return label + "不能大于 " + field.max;
  return "";
}
