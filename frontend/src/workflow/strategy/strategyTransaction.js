/** Pure, immutable strategy edit transactions and validation shared by Inspector and Canvas Quick Editor. */
import {
  effectiveStrategyId, readStrategyFieldValue, resolveSlotOwnerNode, strategyFieldSpecs,
} from "./strategyModel.js";

/** Validate one numeric companion field against its backend-aligned bounds. @param {object} spec @param {unknown} raw */
export function validateStrategyField(spec, raw) {
  if (raw === "" || raw === null || raw === undefined) {
    return spec.required ? `请填写${spec.fullLabel || spec.label}` : `请输入有效的${spec.fullLabel || spec.label}`;
  }
  const num = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(num)) return `${spec.fullLabel || spec.label}须为有限数值`;
  if (spec.min != null && num < spec.min) return `${spec.fullLabel || spec.label}不能小于 ${spec.min}`;
  if (spec.max != null && num > spec.max) return `${spec.fullLabel || spec.label}不能大于 ${spec.max}`;
  return "";
}

/** Collect all companion field specs needed by active strategy A and optional comparison strategy B.
 * @param {object} slot @param {string} strategyId @param {object|null} compare */
export function requiredFieldSpecsForDraft(slot, strategyId, compare) {
  const seen = new Set();
  const list = [];
  for (const spec of strategyFieldSpecs(slot.interface_id, strategyId)) {
    if (!seen.has(spec.name)) {
      seen.add(spec.name);
      list.push(spec);
    }
  }
  if (compare?.interface_id === slot.interface_id && compare.strategy_b) {
    for (const spec of strategyFieldSpecs(slot.interface_id, compare.strategy_b)) {
      if (!seen.has(spec.name)) {
        seen.add(spec.name);
        list.push(spec);
      }
    }
  }
  return list;
}

/** Validate active strategy A and optional strategy B companion fields. @param {object} args */
export function validateStrategyDraft({draft, slot, strategyId, fieldValues = {}, compare = null}) {
  const errors = {};
  const specs = requiredFieldSpecsForDraft(slot, strategyId, compare);
  for (const spec of specs) {
    const value = Object.hasOwn(fieldValues, spec.name)
      ? fieldValues[spec.name]
      : readStrategyFieldValue(draft, slot, spec);
    const err = validateStrategyField(spec, value);
    if (err) errors[spec.name] = err;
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
export function applyStrategyTransaction({draft, slot, strategyId, fieldValues = {}, compare = null}) {
  const prevStrategy = effectiveStrategyId(slot, draft?.strategies);
  const nextStrategies = {...(draft.strategies || {}), [slot.interface_id]: strategyId};
  let nextSolver = draft.solver || {};
  let solverChanged = false;
  const nodePatches = new Map();

  const specs = requiredFieldSpecsForDraft(slot, strategyId, compare);
  for (const spec of specs) {
    const raw = Object.hasOwn(fieldValues, spec.name)
      ? fieldValues[spec.name]
      : readStrategyFieldValue(draft, slot, spec);
    const num = typeof raw === "number" ? raw : Number(raw);
    if (!Number.isFinite(num)) continue;
    if (spec.storage === "solver") {
      if (nextSolver[spec.name] !== num) {
        nextSolver = {...nextSolver, [spec.name]: num};
        solverChanged = true;
      }
    } else {
      const owner = resolveSlotOwnerNode(draft, slot, spec);
      if (owner) {
        const currentPatch = nodePatches.get(owner.id) || {};
        currentPatch[spec.name] = num;
        nodePatches.set(owner.id, currentPatch);
      }
    }
  }

  let nextNodes = draft.nodes;
  if (nodePatches.size > 0) {
    nextNodes = draft.nodes.map(node => {
      const patch = nodePatches.get(node.id);
      return patch ? {...node, config: {...(node.config || {}), ...patch}} : node;
    });
  }

  const nextCompare = alignComparisonForChoice(slot, strategyId, prevStrategy, compare);
  const workflow = {
    ...draft,
    strategies: nextStrategies,
    ...(solverChanged ? {solver: nextSolver} : {}),
    ...(nextNodes !== draft.nodes ? {nodes: nextNodes} : {}),
  };
  return {workflow, compare: nextCompare};
}

/** Seed a local quick-editor draft from the current committed document. @param {object} draft @param {object} slot @param {object|null} compare */
export function createSlotDraft(draft, slot, compare) {
  const strategyId = effectiveStrategyId(slot, draft?.strategies);
  const fieldValues = {};
  for (const option of slot.strategies || []) {
    for (const spec of strategyFieldSpecs(slot.interface_id, option.id)) {
      fieldValues[spec.name] = readStrategyFieldValue(draft, slot, spec);
    }
  }
  return {
    interfaceId: slot.interface_id,
    strategyId,
    fieldValues,
    compare: compare ? {...compare} : null,
  };
}
