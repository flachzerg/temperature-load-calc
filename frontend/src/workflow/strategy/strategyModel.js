/** Shared strategy display metadata, companion parameter specs and state helpers. */
import {readBinding, validateBinding} from "../../workbench/forms/bindings.js";
import {formatValue} from "../values.js";

export const SHORT_STRATEGY_TITLES = {
  flight_recovery_table_v1: "飞行恢复系数",
  ambient_equal: "等于环境温度",
  prescribed: "指定蒙皮温度",
  compressed_effective_thickness: "压缩有效厚度",
  nominal_thickness: "名义隔热厚度",
  natural_radiation_v1: "自然对流+辐射",
  pure_conduction: "纯导热",
  fixed_h: "给定系数",
  double_cavity_fin_v1: "双空腔与肋片",
  double_cavity_no_fin: "双空腔无肋片",
  endwall_b1_26frame_pressurized: "4 框+26 框增压",
  endwall_b1_4frame: "仅 4 框端隔板",
  max_projection_scan_1deg: "最大扫描 1°",
  side_independent: "侧向独立",
  direct_projection: "指定方向",
  layer_reflection_absorption: "反射吸收模型",
  handoff_cold_factor_0_2: "冷天 0.2 修正",
  constant_no_cold_factor: "不作冷天修正",
  per_case_structural_delta_t: "结构温差 UA",
};

export const PARAM_LINK_FOR_SLOT = {
  "solar.transmittance": {category: "glazing_solar", group: "glazing_optical", label: "查看光学参数"},
  "solar.effective_area": {category: "glazing_solar", group: "glazing_optical", label: "查看光学参数"},
  "ua.definition": {category: "solver_settings", group: "solver", label: "查看求解参数"},
  "gap.transfer": {category: "solver_settings", group: "solver", label: "查看求解参数"},
  "skin.boundary": {category: "envelope_wall", group: "boundary", label: "查看边界参数"},
  "insulation.effective": {category: "envelope_wall", group: "wall", label: "查看围护参数"},
  "floor.transfer": {category: "floor_bulkheads", group: "floor", label: "查看地板参数"},
  "partition.transfer": {category: "floor_bulkheads", group: "bulkheads", label: "查看端隔板参数"},
  "personnel.sensible": {category: "internal_loads", group: "personnel", label: "查看人员参数"},
};

/** Normalize presentation separators without interpreting business identifiers. @param {unknown} value */
export function cleanStrategyText(value) {
  return typeof value === "string" ? value.replace(/\u00b7/g, " ").trim() : "";
}

/** Return the effective selected strategy ID for an interface slot. @param {object} slot @param {Record<string,string>} [strategies] */
export function effectiveStrategyId(slot, strategies) {
  return strategies?.[slot.interface_id] || slot.default_strategy_id || slot.strategies?.[0]?.id || "";
}

/** Return true when the active strategy differs from the slot default. @param {object} slot @param {Record<string,string>} [strategies] */
export function isNonDefaultStrategy(slot, strategies) {
  const active = effectiveStrategyId(slot, strategies);
  return Boolean(active && slot.default_strategy_id && active !== slot.default_strategy_id);
}

/** Return a concise display label for segmented controls and canvas strips. @param {object|string} strategyOrId @param {object} [slot] */
export function shortStrategyTitle(strategyOrId, slot) {
  const id = typeof strategyOrId === "string" ? strategyOrId : strategyOrId?.id;
  const spec = typeof strategyOrId === "object" && strategyOrId
    ? strategyOrId
    : slot?.strategies?.find(item => item.id === id);
  const legacy = slot?.legacyThermal || ["handoff-cabin-20261220","legacy-v1-compat"].includes(slot?.workflow_id);
  const fallback = legacy && Object.hasOwn(SHORT_STRATEGY_TITLES,id) ? SHORT_STRATEGY_TITLES[id] : "";
  return cleanStrategyText(spec?.short_title || spec?.title || fallback || id || slot?.label || "");
}

/** Normalize only fields declared by the selected registry entry. @param {object} slot @param {string} strategyId */
export function strategyFieldSpecs(slot, strategyId) {
  const strategy = slot?.strategies?.find(option => option.id === strategyId);
  return (strategy?.params_schema?.fields ?? []).map(field => {
    const binding = validateBinding(field.binding);
    const fieldKey = `${binding.scope}:${binding.owner_type || ""}:${binding.field}`;
    return {...field, binding, fieldKey, name: field.name || binding.field, defaultValue: field.default ?? "",
      storage: binding.scope, nodeType: binding.owner_type};
  });
}

/** Find a config field owned by a strategy in this document. @param {string} nodeType @param {string} key @param {Iterable} slots */
export function isStrategyConfigKey(nodeType, key, slots) {
  return [...slots].some(slot => slot.strategies.some(option => strategyFieldSpecs(slot, option.id).some(
    spec => spec.binding.scope === "node_config" && spec.nodeType === nodeType && spec.binding.field === key)));
}

/** Disambiguate repeated node types using the selected owner. @param {object} draft @param {object} slot @param {object} spec */
export function strategyContext(draft, slot, spec) {
  const owner = draft.nodes.find(node => node.id === slot.nodeId && node.type === spec.binding.owner_type);
  return {nodeId: owner?.id};
}

/** Resolve companion values using the same owner as the immutable transaction. @param {object} draft @param {object} slot @param {object} spec @param {object} [project] */
export function readStrategyFieldValue(draft, slot, spec, project) {
  return readBinding({...project, workflow: draft}, spec.binding, strategyContext(draft, slot, spec)) ?? spec.defaultValue;
}

/** Collect the selected method's typed controls. @param {object} draft @param {object} slot @param {string} strategyId @param {object} [project] */
export function strategyFieldsWithValues(draft, slot, strategyId, project) {
  return strategyFieldSpecs(slot, strategyId).map(spec => ({...spec, value: readStrategyFieldValue(draft, slot, spec, project)}));
}

/** Show compact companion values and units without assuming specific methods. @param {object} slot @param {object} draft @param {object} [project] */
export function formatStripStrategyValue(slot, draft, project) {
  const active = effectiveStrategyId(slot, draft?.strategies);
  const values = strategyFieldsWithValues(draft, slot, active, project).filter(f => f.value !== "")
    .map(f => typeof f.value === "number" ? formatValue(f.value, 2) + (f.unit?.length <= 2 ? f.unit : "") : String(f.value));
  return [shortStrategyTitle(active, slot), values.join("/")].filter(Boolean).join(" ");
}

/** List all nodes in the workflow that share an interface slot. @param {object} slot @param {object} draft */
export function sharedOwnersForSlot(slot, draft) {
  if (!slot?.interface_id || !draft?.nodes) return [];
  const owners = [];
  for (const node of draft.nodes) {
    if (node.strategy_slots?.some(item => item.interface_id === slot.interface_id)) {
      owners.push({id: node.id, title: cleanStrategyText(node.config?.label || node.title || node.type)});
    }
  }
  return owners;
}

/** Choose the adaptive UI control based on registered strategy count. @param {object[]} strategies */
export function strategyControlMode(strategies) {
  const count = strategies?.length ?? 0;
  if (count === 0) return "empty";
  if (count === 1) return "fixed";
  if (count <= 3) return "segmented";
  if (count <= 6) return "grid";
  return "select";
}

/** Prioritize visible slots when a future module exposes more than two interfaces. @param {object[]} slots @param {object} opts */
export function prioritizeSlots(slots, {strategies, compare, issues} = {}) {
  if (!slots || slots.length <= 2) return {visible: slots || [], overflow: []};
  const scored = slots.map((slot, index) => {
    const hasIssue = Boolean(issues && (slot.nodeIds || [slot.nodeId]).some(id => issues[id]));
    const isCompare = compare?.interface_id === slot.interface_id;
    const isCustom = isNonDefaultStrategy(slot, strategies);
    const rank = (hasIssue ? 100 : 0) + (isCompare ? 50 : 0) + (isCustom ? 25 : 0);
    return {slot, index, rank};
  });
  scored.sort((a, b) => b.rank - a.rank || a.index - b.index);
  return {
    visible: scored.slice(0, 2).map(item => item.slot),
    overflow: scored.slice(2).map(item => item.slot),
  };
}
