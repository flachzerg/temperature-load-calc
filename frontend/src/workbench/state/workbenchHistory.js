/**
 * Unified 100-step workbench history stack and dual dirty-state (designDirty / calcStale) pure state machine.
 * Covers aircraft geometry edits, scenario updates, workflow topology/option changes, and atomic agent batches.
 */

export const HISTORY_LIMIT = 100;

export const HISTORY_DOMAINS = Object.freeze([
  "aircraft",
  "scenarios",
  "workflow",
  "agent_batch",
]);

const VALID_DOMAINS = new Set(HISTORY_DOMAINS);
const IGNORED_TOP_LEVEL_MODEL_KEYS = new Set(["revision"]);

let txSequence = 0;

/** Generate a deterministic-safe unique transaction identifier for history entries. @returns {string} */
function createTxId() {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return `tx-${globalThis.crypto.randomUUID().slice(0, 12)}`;
  }
  txSequence += 1;
  return `tx-${Date.now().toString(36)}-${txSequence}`;
}

/** Generate a distinct transaction identifier for `mark_saved` transitions so pre-save Agent proposals fail freshness.
 * @param {string|null|undefined} prevTxId
 * @returns {string} */
function createSaveTxId(prevTxId = null) {
  let next;
  do {
    if (typeof globalThis.crypto?.randomUUID === "function") {
      next = `tx-save-${globalThis.crypto.randomUUID().slice(0, 12)}`;
    } else {
      txSequence += 1;
      next = `tx-save-${Date.now().toString(36)}-${txSequence}`;
    }
  } while (next === prevTxId);
  return next;
}

/**
 * Guard an asynchronous aircraft derivation (e.g. v2/v3 -> vnext-1) with a monotonic request counter
 * and captured active `selectedId`. Discards stale responses (returning `null`) whenever the active
 * selection changes or a newer derivation/selection occurs while the async call is in flight.
 * @template T
 * @param {{
 *   deriveSeqRef: {current: number},
 *   getSelectedId: () => string,
 *   isStillValid?: () => boolean,
 *   derive: (expectedSelectedId: string, isCurrent: () => boolean) => Promise<T | null>,
 *   commit?: (result: T, expectedSelectedId: string) => void,
 * }} options
 * @returns {Promise<T | null>}
 */
export async function runGuardedDerivation({deriveSeqRef, getSelectedId, isStillValid, derive, commit}) {
  const deriveSeq = ++deriveSeqRef.current;
  const expectedSelectedId = getSelectedId();
  const isCurrent = () => (
    deriveSeq === deriveSeqRef.current
    && getSelectedId() === expectedSelectedId
    && (typeof isStillValid === "function" ? Boolean(isStillValid()) : true)
  );
  const result = await derive(expectedSelectedId, isCurrent);
  if (!isCurrent() || result === null || result === undefined) {
    return null;
  }
  commit?.(result, expectedSelectedId);
  return result;
}

/** Extract the editable physical model object from either v3/vNext (`model`) or v2 (`aircraft`) projects.
 * @param {object|null|undefined} project
 * @returns {object|null} */
export function extractProjectModel(project) {
  if (!project || typeof project !== "object") return null;
  if (project.model !== undefined) return project.model ?? null;
  if (project.aircraft !== undefined) return project.aircraft ?? null;
  return null;
}

/** Return true when `model` is a vnext-1 editable model payload.
 * @param {unknown} model
 * @returns {boolean} */
function isVNextModel(model) {
  return Boolean(model && typeof model === "object" && model.model_version === "vnext-1");
}

/** Return true when `project` uses the legacy v2 `aircraft` branch without a `model` branch.
 * @param {unknown} project
 * @returns {boolean} */
function isLegacyAircraftProject(project) {
  return Boolean(
    project
    && typeof project === "object"
    && !Object.hasOwn(project, "model")
    && Object.hasOwn(project, "aircraft"),
  );
}

/** Check whether `nextModel` is schema-compatible with `project`'s physical model branch.
 * Prevents writing a vnext-1 model into a legacy v2 `aircraft` branch or vice versa.
 * @param {object|null|undefined} project
 * @param {object|null|undefined} nextModel
 * @returns {boolean} */
function isModelSchemaCompatible(project, nextModel) {
  if (!project || typeof project !== "object") return false;
  if (isLegacyAircraftProject(project) && isVNextModel(nextModel)) return false;
  if (
    Object.hasOwn(project, "model")
    && isVNextModel(project.model)
    && nextModel
    && typeof nextModel === "object"
    && !isVNextModel(nextModel)
  ) {
    return false;
  }
  return true;
}

/** Replace only the physical model branch on a project while preserving scenarios and workflow intact.
 * Refuses cross-schema replacement (e.g. writing a vnext-1 model into a legacy `aircraft` branch).
 * @param {object} project
 * @param {object|null} nextModel
 * @returns {object} */
export function replaceProjectModel(project, nextModel) {
  if (!project || typeof project !== "object") return project;
  if (!isModelSchemaCompatible(project, nextModel)) {
    return project;
  }
  const cloned = nextModel && typeof nextModel === "object" ? structuredClone(nextModel) : nextModel;
  if (Object.hasOwn(project, "model")) {
    return {...project, model: cloned};
  }
  if (Object.hasOwn(project, "aircraft")) {
    return {...project, aircraft: cloned};
  }
  return {...project, model: cloned};
}

/** Return true if a single history entry represents `txId` directly or via pre-save alias identity.
 * @param {object|null|undefined} entry
 * @param {string|null|undefined} txId
 * @returns {boolean} */
function entryMatchesTx(entry, txId) {
  if (!entry || !txId) return false;
  if (entry.txId === txId) return true;
  return Array.isArray(entry.aliasTxIds) && entry.aliasTxIds.includes(txId);
}

/** Check whether a specific transaction ID is strictly at the top of the history stack and safely undoable.
 * Matches both the direct `present.txId` and any pre-save alias preserved on `present.aliasTxIds`.
 * @param {object|null|undefined} state
 * @param {string|null|undefined} txId
 * @returns {boolean} */
export function canUndoTx(state, txId) {
  return Boolean(txId && entryMatchesTx(state?.present, txId) && Array.isArray(state?.past) && state.past.length > 0);
}

/** Check whether `txId` represents the current top-of-stack document (directly or via `mark_saved` alias).
 * Unlike `isTxCommitted`, returns `false` once a subsequent manual edit lands on top of `txId`.
 * @param {object|null|undefined} state
 * @param {string|null|undefined} txId
 * @returns {boolean} */
export function isCurrentTx(state, txId) {
  if (!txId || !state) return false;
  return entryMatchesTx(state.present, txId);
}

/** Check whether a transaction ID is still present in the committed history chain (present or past, not undone).
 * Preserves edit transaction identity across `mark_saved` via `aliasTxIds`.
 * @param {object|null|undefined} state
 * @param {string|null|undefined} txId
 * @returns {boolean} */
export function isTxCommitted(state, txId) {
  if (!txId || !state) return false;
  if (entryMatchesTx(state.present, txId)) return true;
  return Array.isArray(state.past) && state.past.some((entry) => entryMatchesTx(entry, txId));
}

/** Recursively canonicalize a model subtree for deterministic comparison without dropping explicit booleans.
 * @param {unknown} value
 * @param {number} [depth]
 * @returns {unknown} */
function canonicalizeModelNode(value, depth = 0) {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") {
    if (Object.is(value, -0)) return 0;
    if (!Number.isFinite(value)) return String(value);
    return value;
  }
  if (typeof value !== "object") return value;
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeModelNode(item, depth + 1));
  }
  const out = {};
  for (const key of Object.keys(value).sort()) {
    if (depth === 0 && IGNORED_TOP_LEVEL_MODEL_KEYS.has(key)) continue;
    const entry = value[key];
    if (entry === undefined) continue;
    out[key] = canonicalizeModelNode(entry, depth + 1);
  }
  return out;
}

const modelSignatureCache = new WeakMap();

/** Compute a deterministic canonical signature for an aircraft / domain model.
 * Sensitive strictly to physical/design model fields; ignores key order, `undefined`, and top-level `revision`.
 * Memoized by immutable model object reference so repeated dirty checks are O(1).
 * @param {object|null|undefined} model
 * @returns {string} */
export function canonicalModelSignature(model) {
  if (model && typeof model === "object") {
    const cached = modelSignatureCache.get(model);
    if (cached !== undefined) return cached;
    const sig = JSON.stringify(canonicalizeModelNode(model, 0));
    modelSignatureCache.set(model, sig);
    return sig;
  }
  return JSON.stringify(canonicalizeModelNode(model ?? null, 0));
}

/** Compute the dual dirty-state flags (`designDirty` vs `calcStale`) and resulting primary CTA kind.
 * @param {{
 *   project?: object|null,
 *   draftModel?: object|null,
 *   savedModel?: object|null,
 *   runSignature?: string|null,
 *   currentSignature?: string|null,
 * }} args
 * @returns {{
 *   designDirty: boolean,
 *   calcStale: boolean,
 *   anyDirty: boolean,
 *   requiresSaveBeforeCalculate: boolean,
 *   ctaKind: "save_and_calculate"|"start_calculate"|"recalculate"|"up_to_date",
 * }} */
export function computeDirtyFlags({
  project = null,
  draftModel = undefined,
  savedModel = undefined,
  runSignature = null,
  currentSignature = null,
} = {}) {
  const effectiveDraft = draftModel !== undefined ? draftModel : extractProjectModel(project);
  const designDirty = savedModel === undefined
    ? false
    : canonicalModelSignature(effectiveDraft) !== canonicalModelSignature(savedModel);
  const calcStale = !runSignature || runSignature !== currentSignature;
  const anyDirty = designDirty || calcStale;
  const ctaKind = designDirty
    ? "save_and_calculate"
    : !runSignature
      ? "start_calculate"
      : calcStale
        ? "recalculate"
        : "up_to_date";

  return {
    designDirty,
    calcStale,
    anyDirty,
    requiresSaveBeforeCalculate: designDirty,
    ctaKind,
  };
}

/** Infer the history domain when a caller dispatches a legacy or untagged edit action.
 * @param {object} action
 * @param {object|null} previous
 * @returns {"aircraft"|"scenarios"|"workflow"|"agent_batch"} */
function resolveDomain(action, previous) {
  if (VALID_DOMAINS.has(action?.domain)) return action.domain;
  if (!previous) return "workflow";
  const prevModel = extractProjectModel(previous.project);
  const nextModel = extractProjectModel(action?.project);
  if (canonicalModelSignature(nextModel) !== canonicalModelSignature(prevModel)) {
    return "aircraft";
  }
  const prevSets = previous.project?.scenario_sets;
  const nextSets = action?.project?.scenario_sets;
  const scenarioSetChanged = action?.scenarioSetId !== undefined && action.scenarioSetId !== previous.scenarioSetId;
  if (scenarioSetChanged || prevSets !== nextSets) {
    return "scenarios";
  }
  return "workflow";
}

/** Normalize one unified HistoryEntry snapshot.
 * @param {object} payload
 * @param {object|null} [fallback]
 * @returns {{
 *   txId: string,
 *   domain: "aircraft"|"scenarios"|"workflow"|"agent_batch",
 *   label: string,
 *   timestamp: number,
 *   project: object|null,
 *   scenarioSetId: string|null,
 *   compare: object|null,
 *   uiAnchor: object|null,
 * }} */
function createHistoryEntry(payload = {}, fallback = null) {
  const project = payload.project !== undefined ? payload.project : (fallback?.project ?? null);
  const scenarioSetId = payload.scenarioSetId !== undefined ? payload.scenarioSetId : (fallback?.scenarioSetId ?? null);
  const compare = payload.compare !== undefined ? payload.compare : (fallback?.compare ?? null);
  const domain = resolveDomain({...payload, project, scenarioSetId}, fallback);
  const defaultLabel = !fallback
    ? "初始快照"
    : domain === "aircraft"
      ? "更新机体设计"
      : domain === "scenarios"
        ? "更新工况输入"
        : domain === "agent_batch"
          ? "应用 AI 提案"
          : "更新流程配置";
  return {
    txId: typeof payload.txId === "string" && payload.txId ? payload.txId : createTxId(),
    domain,
    label: typeof payload.label === "string" && payload.label ? payload.label : defaultLabel,
    timestamp: Number.isFinite(payload.timestamp) ? payload.timestamp : Date.now(),
    project,
    scenarioSetId,
    compare,
    uiAnchor: payload.uiAnchor ?? null,
  };
}

/** Create the initial unified workbench history state with saved-model baseline tracking.
 * @param {object} initial
 * @returns {{
 *   past: object[],
 *   present: object,
 *   future: object[],
 *   savedModel: object|null,
 *   savedRevision: number,
 * }} */
export function createHistoryState(initial = {}) {
  const source = initial.present && typeof initial.present === "object" ? initial.present : initial;
  const present = createHistoryEntry(
    {
      ...source,
      domain: VALID_DOMAINS.has(source.domain) ? source.domain : "workflow",
      label: source.label || "初始快照",
    },
    null,
  );
  const savedModel = initial.savedModel !== undefined
    ? initial.savedModel
    : extractProjectModel(present.project);
  const rawRev = initial.savedRevision ?? savedModel?.revision ?? 1;
  const savedRevision = Number.isInteger(rawRev) && rawRev > 0 ? rawRev : 1;
  return {
    past: Array.isArray(initial.past) ? initial.past.slice(-HISTORY_LIMIT) : [],
    present,
    future: Array.isArray(initial.future) ? initial.future.slice(0, HISTORY_LIMIT) : [],
    savedModel,
    savedRevision,
  };
}

/** Reduce unified workbench history transitions across undo, redo, commit, save pointer advance, and draft discard.
 * Advancing `savedModel` on save NEVER clears `past`, so pressing Ctrl+Z after saving re-activates `designDirty`.
 * @param {object} state
 * @param {object} action
 * @returns {object} */
export function historyReducer(state, action) {
  if (!action || typeof action !== "object") return state;
  const {past, present, future} = state;

  if (action.type === "undo") {
    if (!past.length) return state;
    const previous = past[past.length - 1];
    return {
      ...state,
      past: past.slice(0, -1),
      present: previous,
      future: [present, ...future].slice(0, HISTORY_LIMIT),
    };
  }

  if (action.type === "redo") {
    if (!future.length) return state;
    const next = future[0];
    return {
      ...state,
      past: [...past, present].slice(-HISTORY_LIMIT),
      present: next,
      future: future.slice(1),
    };
  }

  if (action.type === "undo_tx") {
    if (!canUndoTx(state, action.txId)) {
      return state;
    }
    return historyReducer(state, {type: "undo"});
  }

  if (action.type === "mark_saved") {
    const nextProject = action.project !== undefined ? action.project : present.project;
    const nextSavedModel = action.savedModel !== undefined
      ? action.savedModel
      : extractProjectModel(nextProject);
    const inferredRev = Number.isInteger(nextSavedModel?.revision) && nextSavedModel.revision > 0
      ? nextSavedModel.revision
      : (state.savedRevision || 1) + 1;
    const nextRevision = Number.isInteger(action.savedRevision) && action.savedRevision > 0
      ? action.savedRevision
      : inferredRev;
    // Always advance present.txId to a distinct save txId so pre-save Agent proposals fail freshness (R2-06),
    // while retaining prior edit txId(s) in `aliasTxIds` so a saved-but-uncalculated compound plan is not misclassified as undone.
    const nextTxId = typeof action.txId === "string" && action.txId && action.txId !== present.txId
      ? action.txId
      : createSaveTxId(present.txId);
    const prevAliases = Array.isArray(present.aliasTxIds) ? present.aliasTxIds : [];
    const aliasTxIds = present.txId && !prevAliases.includes(present.txId)
      ? [...prevAliases, present.txId]
      : prevAliases;
    const nextPresent = action.project !== undefined
      ? {...present, txId: nextTxId, aliasTxIds, project: nextProject}
      : {...present, txId: nextTxId, aliasTxIds};
    return {
      ...state,
      // Explicitly retain `past` and `future` so Ctrl+Z after saving restores the pre-save state and lights up designDirty.
      present: nextPresent,
      savedModel: nextSavedModel,
      savedRevision: nextRevision,
    };
  }

  if (action.type === "discard_model_draft") {
    if (!isModelSchemaCompatible(present.project, state.savedModel)) {
      return state;
    }
    const currentModel = extractProjectModel(present.project);
    if (canonicalModelSignature(currentModel) === canonicalModelSignature(state.savedModel)) {
      return state;
    }
    const restoredProject = replaceProjectModel(present.project, state.savedModel);
    if (restoredProject === present.project) {
      return state;
    }
    const entry = createHistoryEntry(
      {
        txId: action.txId,
        domain: "aircraft",
        label: action.label || `放弃机体草稿恢复 v${state.savedRevision || 1}`,
        timestamp: action.timestamp,
        project: restoredProject,
        scenarioSetId: present.scenarioSetId,
        compare: present.compare,
        uiAnchor: action.uiAnchor ?? null,
      },
      present,
    );
    return {
      ...state,
      past: [...past, present].slice(-HISTORY_LIMIT),
      present: entry,
      future: [],
    };
  }

  if (action.type === "reset") {
    return createHistoryState(action);
  }

  if (action.type === "push" || action.type === "edit" || action.type === "commit") {
    const nextEntry = createHistoryEntry(action, present);
    return {
      ...state,
      past: [...past, present].slice(-HISTORY_LIMIT),
      present: nextEntry,
      future: [],
    };
  }

  return state;
}
