/** Pure, immutable strategy edit transactions and validation shared by Inspector and Canvas Quick Editor. */
import {
  effectiveStrategyId, readStrategyFieldValue, strategyContext, strategyFieldSpecs,
} from "./strategyModel.js";

import {fieldError, writeBinding} from "../../workbench/forms/bindings.js";

/** Validate one numeric companion field against its backend-aligned bounds. @param {object} spec @param {unknown} raw */
export function validateStrategyField(spec, raw) {
  return fieldError(spec, raw);
}

/** Collect all companion field specs needed by active strategy A and optional comparison strategy B.
 * @param {object} slot @param {string} strategyId @param {object|null} compare */
export function requiredFieldSpecsForDraft(slot, strategyId, compare) {
  const fields = new Map();
  const ids = [strategyId];
  if (compare?.interface_id === slot.interface_id && compare.strategy_b) ids.push(compare.strategy_b);
  for (const id of ids) {
    for (const spec of strategyFieldSpecs(slot, id)) {
      if (!fields.has(spec.fieldKey)) fields.set(spec.fieldKey, spec);
    }
  }
  return [...fields.values()];
}

/** Validate active strategy A and optional strategy B companion fields. @param {object} args */
export function validateStrategyDraft({project, draft, slot, strategyId, fieldValues = {}, compare = null}) {
  const errors = {};
  const specs = requiredFieldSpecsForDraft(slot, strategyId, compare);
  for (const spec of specs) {
    const value = Object.hasOwn(fieldValues, spec.fieldKey)
      ? fieldValues[spec.fieldKey]
      : readStrategyFieldValue(draft, slot, spec, project);
    const err = validateStrategyField(spec, value);
    if (err) errors[spec.fieldKey] = err;
  }
  if (compare?.interface_id === slot.interface_id) {
    if (!compare.strategy_b || compare.strategy_b === strategyId) {
      errors._compare = "请选择与主策略不同的对比策略 B";
    }
  }
  return {valid: Object.keys(errors).length === 0, errors};
}

/** Build an aligned A/B comparison object when toggling A/B for one interface slot.
 * @param {object} slot @param {string} selectedStrategyId @param {object|null} currentCompare @param {Record<string,string>} [originalStrategies] */
export function toggleSlotComparison(slot, selectedStrategyId, currentCompare, originalStrategies) {
  if (currentCompare?.interface_id === slot.interface_id) return null;
  const others = (slot.strategies || []).filter(item => item.id !== selectedStrategyId);
  if (!others.length) return currentCompare;
  const preferred = others.find(item => item.id === originalStrategies?.[slot.interface_id])
    || others.find(item => item.id === slot.default_strategy_id)
    || others[0];
  return {
    interface_id: slot.interface_id,
    strategy_a: selectedStrategyId,
    strategy_b: preferred.id,
  };
}

/** Keep comparison aligned when changing strategy A on the compared interface.
 * @param {object} slot @param {string} nextStrategyId @param {string} previousStrategyId @param {object|null} compare */
export function alignComparisonForChoice(slot, nextStrategyId, previousStrategyId, compare) {
  if (compare?.interface_id !== slot.interface_id) return compare;
  let nextB = compare.strategy_b;
  if (!nextB || nextB === nextStrategyId) {
    nextB = previousStrategyId && previousStrategyId !== nextStrategyId
      ? previousStrategyId
      : slot.strategies?.find(item => item.id !== nextStrategyId)?.id;
  }
  return nextB ? {...compare, strategy_a: nextStrategyId, strategy_b: nextB} : null;
}

/** Produce an immutable workflow + comparison update for one slot edit transaction. @param {object} args */
export function applyStrategyTransaction({project, draft, slot, strategyId, fieldValues = {}, compare = null}) {
  const prevStrategy = effectiveStrategyId(slot, draft?.strategies);
  const nextStrategies = {...(draft.strategies || {}), [slot.interface_id]: strategyId};
  const check = validateStrategyDraft({project, draft, slot, strategyId, fieldValues, compare});
  if (!check.valid) throw new RangeError(Object.values(check.errors).join(" / "));
  let next = {...project, workflow: {...draft, strategies: nextStrategies}};
  for (const spec of requiredFieldSpecsForDraft(slot, strategyId, compare)) {
    const value = Object.hasOwn(fieldValues, spec.fieldKey) ? fieldValues[spec.fieldKey] : readStrategyFieldValue(draft, slot, spec, project);
    next = writeBinding(next, spec.binding, value === "" ? null : value, strategyContext(draft, slot, spec));
  }
  return {project: next, workflow: next.workflow, compare: alignComparisonForChoice(slot, strategyId, prevStrategy, compare)};
}

/** Seed a local quick-editor draft from the current committed document. @param {object} draft @param {object} slot @param {object|null} compare @param {object} [project] */
export function createSlotDraft(draft, slot, compare, project) {
  const strategyId = effectiveStrategyId(slot, draft?.strategies);
  const fieldValues = {};
  for (const option of slot.strategies || []) {
    for (const spec of strategyFieldSpecs(slot, option.id)) {
      if (!Object.hasOwn(fieldValues, spec.fieldKey)) fieldValues[spec.fieldKey] = readStrategyFieldValue(draft, slot, spec, project);
    }
  }
  return {
    interfaceId: slot.interface_id,
    strategyId,
    fieldValues,
    compare: compare ? {...compare} : null,
  };
}
