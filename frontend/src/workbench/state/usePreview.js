import {useEffect, useRef, useState} from "react";
import {canonicalModelSignature, extractProjectModel} from "./workbenchHistory.js";
import {request} from "../../model";
import {formatDiagnosticSummary, traceFor} from "../../workflow/values";

/** Keep-previous-data preview state machine: never clears inputs, formula, or blueprint while refreshing. @param {object} args */
export function useNodePreview({scopeKey, requestedKey, payload, debounceMs, baseTrace, basePoint, node, onIssue}) {
  const seqRef = useRef(0);
  const [state, setState] = useState(() => ({
    scopeKey,
    snapshot: baseTrace ? {trace: baseTrace, point: basePoint, resolvedKey: "base"} : null,
    phase: payload ? "debouncing" : "idle",
    showSpinner: false,
    error: "",
  }));

  // Reset immediately on node/case scope switch; seed base snapshot when official trace loads.
  useEffect(() => {
    setState(prev => {
      if (prev.scopeKey !== scopeKey) {
        return {
          scopeKey,
          snapshot: baseTrace ? {trace: baseTrace, point: basePoint, resolvedKey: "base"} : null,
          phase: payload ? "debouncing" : "idle",
          showSpinner: false,
          error: "",
        };
      }
      if (!payload && baseTrace && prev.snapshot?.resolvedKey === "base" && prev.snapshot.trace !== baseTrace) {
        return {...prev, snapshot: {trace: baseTrace, point: basePoint, resolvedKey: "base"}};
      }
      if (!prev.snapshot && baseTrace) {
        return {...prev, snapshot: {trace: baseTrace, point: basePoint, resolvedKey: "base"}};
      }
      return prev;
    });
  }, [scopeKey, baseTrace, basePoint, payload]);

  useEffect(() => {
    if (!payload) {
      seqRef.current += 1;
      setState(prev => ({
        scopeKey,
        snapshot: baseTrace ? {trace: baseTrace, point: basePoint, resolvedKey: "base"} : prev.snapshot,
        phase: "idle",
        showSpinner: false,
        error: "",
      }));
      return undefined;
    }
    const seq = ++seqRef.current;
    const controller = new AbortController();
    let spinnerTimer = null;
    setState(prev => ({
      ...prev,
      scopeKey,
      snapshot: prev.scopeKey === scopeKey
        ? (prev.snapshot || (baseTrace ? {trace: baseTrace, point: basePoint, resolvedKey: "base"} : null))
        : (baseTrace ? {trace: baseTrace, point: basePoint, resolvedKey: "base"} : null),
      phase: "debouncing",
      showSpinner: false,
      error: "",
    }));
    const debounceTimer = setTimeout(async () => {
      if (controller.signal.aborted || seq !== seqRef.current) return;
      setState(prev => prev.scopeKey === scopeKey ? {...prev, phase: "refreshing"} : prev);
      spinnerTimer = setTimeout(() => {
        if (!controller.signal.aborted && seq === seqRef.current) {
          setState(prev => prev.scopeKey === scopeKey && prev.phase === "refreshing"
            ? {...prev, showSpinner: true} : prev);
        }
      }, 150);
      try {
        const body = await request("/api/workflow/calculate", payload, false, controller.signal);
        if (controller.signal.aborted || seq !== seqRef.current) return;
        const point = body.active_case_detail || body.cases?.[0];
        const nextTrace = traceFor(point?.node_traces, node);
        if (!nextTrace) throw new Error("当前工况没有返回此节点的计算记录");
        clearTimeout(spinnerTimer);
        setState({
          scopeKey,
          snapshot: {trace: nextTrace, point, resolvedKey: requestedKey},
          phase: "idle",
          showSpinner: false,
          error: "",
        });
      } catch (error) {
        if (controller.signal.aborted || seq !== seqRef.current) return;
        clearTimeout(spinnerTimer);
        onIssue(error);
        setState(prev => ({
          ...prev,
          scopeKey,
          phase: "error",
          showSpinner: false,
          error: error.message || "预览计算失败",
        }));
      }
    }, debounceMs);
    return () => {
      clearTimeout(debounceTimer);
      clearTimeout(spinnerTimer);
      controller.abort();
    };
  }, [scopeKey, requestedKey, payload, debounceMs, node, onIssue]);

  const sameScope = state.scopeKey === scopeKey;
  const snapshot = sameScope ? state.snapshot : (baseTrace ? {trace: baseTrace, point: basePoint, resolvedKey: "base"} : null);
  const pending = Boolean(payload) && (state.phase === "debouncing" || state.phase === "refreshing");
  const initialLoading = !snapshot?.trace && pending;
  return {
    trace: snapshot?.trace ?? null,
    point: snapshot?.point ?? basePoint ?? null,
    pending,
    refreshing: pending && state.showSpinner,
    initialLoading,
    error: sameScope ? state.error : "",
  };
}


/** Resolve edited models without leaking stale remote geometry onto newer local drafts. @param {object} project */
export function useResolvedModel(project) {
  const modelSig = project?.schema_version === 3
    ? canonicalModelSignature({model: extractProjectModel(project), options: project?.workflow?.options ?? null})
    : "";
  const [state, setState] = useState({resolved: null, error: "", modelSig: ""});
  useEffect(() => {
    if (project?.schema_version !== 3) {
      setState({resolved: null, error: "", modelSig: ""});
      return;
    }
    const abort = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const response = await request("/api/workflow/resolve", {project}, false, abort.signal);
        if (!abort.signal.aborted) {
          setState({
            resolved: response.resolved,
            error: response.valid ? "" : (formatDiagnosticSummary(response.diagnostics) || "模型校验未通过"),
            modelSig,
          });
        }
      } catch (error) {
        if (!abort.signal.aborted) setState({resolved: null, error: error.message, modelSig});
      }
    }, 130);
    return () => { clearTimeout(timer); abort.abort(); };
  }, [project, modelSig]);
  return state.modelSig === modelSig ? state : {resolved: null, error: state.error, modelSig: ""};
}
