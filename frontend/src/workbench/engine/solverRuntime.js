import {
  buildWorkbenchRun, canSolveLocally, compareSchemes, getWorkbenchNodeTrace,
} from "../../../../packages/thermal-core/src/index.ts";

export {canSolveLocally};

/** @typedef {import("./solverWorker.ts").SolverRequest} SolverRequest */
/** @typedef {import("../../../../packages/thermal-core/src/index.ts").WorkbenchRunPayload} Run */
/** @typedef {import("../../../../packages/thermal-core/src/index.ts").WorkbenchTracePayload} Trace */
/** @typedef {import("../../../../packages/thermal-core/src/index.ts").SchemeComparisonInput} Scheme */
/** @typedef {import("../../../../packages/thermal-core/src/index.ts").SchemeComparisonResult} Comparison */
/** @typedef {import("../../../../packages/thermal-core/src/index.ts").WorkbenchRunOptions & {signal?: AbortSignal}} SolveOptions */
/** @typedef {import("../../../../packages/thermal-core/src/index.ts").WorkbenchTraceOptions & {signal?: AbortSignal}} TraceOptions */
/** @typedef {Record<string, unknown>} Project */
/** @typedef {{resolve: (value: unknown) => void, reject: (reason: unknown) => void, cleanup: () => void}} Pending */

/** @type {Worker | null} */
let worker = null;
let sequence = 0;
/** @type {Map<number, Pending>} */
const pending = new Map();
/** Keep the original input alive only while a returned envelope is reachable. @type {WeakMap<Run["cases"], Project>} */
const snapshots = new WeakMap();

/** Remove a request and release its abort listener exactly once. @param {number} id @returns {Pending | undefined} */
function take(id) {
  const entry = pending.get(id);
  if (entry) {
    pending.delete(id);
    entry.cleanup();
  }
  return entry;
}

/** Retire a failed or disposed worker and settle all outstanding calls. @param {unknown} reason @returns {void} */
function stop(reason) {
  const previous = worker;
  worker = null;
  previous?.terminate();
  for (const id of pending.keys()) take(id)?.reject(reason);
}

/** Create the Vite module worker on demand. Ignore late events from a previous generation. @returns {Worker} */
function ensureWorker() {
  if (worker) return worker;
  const instance = new Worker(new URL("./solverWorker.ts", import.meta.url), {type: "module"});
  instance.onmessage = ({data}) => {
    if (worker !== instance) return;
    const entry = take(data.id);
    if (!entry) return;
    if (data.error) {
      const error = new Error(data.error.message);
      error.name = data.error.name;
      if (data.error.stack) error.stack = data.error.stack;
      entry.reject(error);
    } else entry.resolve(data.result);
  };
  instance.onerror = (event) => {
    if (worker === instance) stop(event.error ?? new Error(event.message || "Local solver worker failed"));
  };
  instance.onmessageerror = () => {
    if (worker === instance) stop(new Error("Cannot decode local solver response"));
  };
  worker = instance;
  return instance;
}

/**
 * A cancelled call cannot consume a later response. Synchronous environments use the same core directly.
 * @template T
 * @param {SolverRequest} request
 * @param {() => T} local
 * @param {AbortSignal} [signal]
 * @returns {Promise<T>}
 */
async function dispatch(request, local, signal) {
  signal?.throwIfAborted();
  if (typeof Worker === "undefined") return local();
  const instance = ensureWorker(), id = ++sequence;
  return new Promise((resolve, reject) => {
    const abort = () => take(id)?.reject(signal?.reason);
    pending.set(id, {
      resolve: (value) => resolve(/** @type {T} */ (value)), reject,
      cleanup: () => signal?.removeEventListener("abort", abort),
    });
    signal?.addEventListener("abort", abort, {once: true});
    try {
      instance.postMessage({...request, id});
    } catch (error) {
      take(id)?.reject(error);
    }
  });
}

/**
 * Solve an envelope using either the named options or positional scenario set and focus ids.
 * @param {Project} project
 * @param {SolveOptions | string} [selection]
 * @param {string} [activeCaseId]
 * @param {string} [signature]
 * @returns {Promise<Run>}
 */
export async function solveWorkflowLocally(project, selection, activeCaseId, signature) {
  const {signal, ...options} = typeof selection === "object" && selection !== null
    ? selection : {scenarioSetId: selection, activeCaseId, signature, signal: undefined};
  const snapshot = structuredClone(project);
  const run = await dispatch({type: "solve", project: snapshot, options},
    () => buildWorkbenchRun(snapshot, options), signal);
  snapshots.set(run.cases, snapshot);
  return run;
}

/**
 * Resolve a trace from the retained run snapshot or a supplied project. The focused trace is already available.
 * @param {Project | Run} source
 * @param {TraceOptions | string} selection Scenario id for a run, or trace options for a project.
 * @param {string} [nodeId] Node id, or scenario id when a fourth positional argument is supplied.
 * @param {string} [instanceId] Node id for the project, set id, scenario id, node id form.
 * @returns {Promise<Trace>}
 */
export async function getLocalNodeTrace(source, selection, nodeId, instanceId) {
  const {signal, ...options} = typeof selection === "object" ? selection :
    instanceId === undefined ? {scenarioId: selection, nodeId: nodeId ?? "", signal: undefined} :
      {scenarioSetId: selection, scenarioId: nodeId ?? "", nodeId: instanceId, signal: undefined};
  signal?.throwIfAborted();
  let project = /** @type {Project} */ (source);
  if (source.engine === "thermal-core-ts") {
    const run = /** @type {Run} */ (source);
    if (run.active_case_id === options.scenarioId) {
      const records = run.active_case_detail.node_traces;
      const trace = Object.hasOwn(records, options.nodeId) ? records[options.nodeId] :
        Object.values(records).find((entry) => entry.node_type === options.nodeId);
      if (trace) return trace;
    }
    const snapshot = snapshots.get(run.cases);
    if (!snapshot) throw new Error("Missing local run snapshot. Supply the original project for this trace.");
    project = snapshot;
    options.scenarioSetId = run.scenario_set_id;
  }
  return dispatch({type: "trace", project, options}, () => getWorkbenchNodeTrace(project, options), signal);
}

/**
 * Compare two independently solved snapshots at one shared scenario.
 * @param {Scheme} base
 * @param {Scheme} target
 * @param {{caseId?: string, signal?: AbortSignal}} [selection]
 * @returns {Promise<Comparison>}
 */
export function compareSchemesLocally(base, target, selection = {}) {
  const {signal, ...options} = selection;
  return dispatch({type: "compare", base, target, options}, () => compareSchemes(base, target, options), signal);
}

/** Reject pending calls, terminate the worker and allow a fresh worker on the next request. @returns {void} */
export function disposeLocalSolver() {
  stop(new DOMException("Local solver disposed", "AbortError"));
}
