/** Anchored canvas quick strategy editor sharing the unified StrategySection and transaction model. */
import React, {useEffect, useLayoutEffect, useMemo, useRef, useState} from "react";
import {createPortal} from "react-dom";
import {ArrowUpRight, SlidersHorizontal, X} from "lucide-react";
import {request} from "../../model";
import {
  cleanStrategyText, effectiveStrategyId, PARAM_LINK_FOR_SLOT, strategyFieldSpecs,
} from "./strategyModel";
import {
  applyStrategyTransaction, createSlotDraft, requiredFieldSpecsForDraft, validateStrategyDraft,
} from "./strategyTransaction";
import {StrategyInfoCard, StrategySection} from "./StrategySection";

/** Position an anchored screen-scale popover beside its trigger without clipping off-screen. @param {HTMLElement} element @param {HTMLElement} anchor */
function placeAnchoredPopover(element, anchor) {
  if (!element || !anchor?.isConnected) return;
  const rect = anchor.getBoundingClientRect();
  const width = element.offsetWidth || 344;
  const height = element.offsetHeight || 220;
  const gap = 8;
  const belowSpace = window.innerHeight - rect.bottom - gap;
  const aboveSpace = rect.top - gap;
  const placeBelow = belowSpace >= height || belowSpace >= aboveSpace;
  const rawTop = placeBelow ? rect.bottom + gap : rect.top - height - gap;
  const top = Math.max(8, Math.min(window.innerHeight - height - 8, rawTop));
  const rawLeft = rect.left + width <= window.innerWidth - 8 ? rect.left : rect.right - width;
  const left = Math.max(8, Math.min(window.innerWidth - width - 8, rawLeft));
  element.style.left = `${Math.round(left)}px`;
  element.style.top = `${Math.round(top)}px`;
}

/** Lightweight anchored editor for 1-click parameterless switches and atomic parameterized updates. @param {object} props */
export function StrategyQuickEditor({
  anchor,
  slot,
  nodeId,
  moduleTitle,
  project,
  scenarioSetId,
  compare,
  serializePayload,
  locked,
  onClose,
  onCommit,
  onOpenInspector,
  onNavigateParamGroup,
}) {
  const draft = project?.workflow;
  const ref = useRef(null);
  const submittingReq = useRef(null);
  const [local, setLocal] = useState(() => createSlotDraft(draft, slot, compare));
  const [errors, setErrors] = useState({});
  const [serverError, setServerError] = useState("");
  const [saving, setSaving] = useState(false);

  const strategies = slot?.strategies || [];
  const isFixed = strategies.length <= 1;
  const fixedSpec = strategies[0] || null;
  const paramLink = PARAM_LINK_FOR_SLOT[slot?.interface_id];
  const baseStrategyId = effectiveStrategyId(slot, draft?.strategies);
  const compareChanged = JSON.stringify(local.compare || null) !== JSON.stringify(compare || null);
  const strategyChanged = local.strategyId !== baseStrategyId;
  const activeSpecs = useMemo(
    () => requiredFieldSpecsForDraft(slot, local.strategyId, local.compare),
    [slot, local.strategyId, local.compare],
  );
  const initialDraft = useMemo(() => createSlotDraft(draft, slot, compare), [draft, slot, compare]);
  const fieldsChanged = activeSpecs.some(spec => local.fieldValues[spec.name] !== initialDraft.fieldValues[spec.name]);
  const dirty = strategyChanged || compareChanged || fieldsChanged;
  const needsFooter = !isFixed && (activeSpecs.length > 0 || compareChanged || dirty);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || !anchor) return;
    const reposition = () => placeAnchoredPopover(element, anchor);
    reposition();
    const observer = new ResizeObserver(reposition);
    observer.observe(element);
    window.addEventListener("resize", reposition);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", reposition);
    };
  }, [anchor]);

  useEffect(() => () => { submittingReq.current?.abort(); }, []);

  useEffect(() => {
    /** Close on outside click (ignoring WorkflowSelect portal menus) and Escape. */
    function onPointerDown(event) {
      if (saving) return;
      const target = event.target;
      if (ref.current?.contains(target)) return;
      if (target?.closest?.(".wf-select-menu")) return;
      if (anchor?.contains?.(target)) return;
      onClose();
    }
    function onKeyDown(event) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (!saving) onClose();
      }
    }
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [anchor, onClose, saving]);

  /** Validate via local checks + /api/workflow/plan and commit one undoable revision. @param {object} candidate */
  async function commitCandidate(candidate) {
    if (locked || saving) return;
    const check = validateStrategyDraft({
      draft,
      slot,
      strategyId: candidate.strategyId,
      fieldValues: candidate.fieldValues,
      compare: candidate.compare,
    });
    if (!check.valid) {
      setErrors(check.errors);
      setServerError("");
      return;
    }
    const {workflow, compare: nextCompare} = applyStrategyTransaction({
      draft,
      slot,
      strategyId: candidate.strategyId,
      fieldValues: candidate.fieldValues,
      compare: candidate.compare,
    });
    const nextProject = {...project, workflow};
    setSaving(true);
    setErrors({});
    setServerError("");
    const controller = new AbortController();
    submittingReq.current = controller;
    try {
      const report = await request(
        "/api/workflow/plan",
        serializePayload(nextProject, scenarioSetId, nextCompare),
        false,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      if (!report.valid) throw new Error(report.errors?.join(" / ") || "执行计划校验未通过");
      onCommit(nextProject, nextCompare);
      onClose();
    } catch (cause) {
      if (controller.signal.aborted) return;
      setServerError(cause.message || "策略校验失败");
      setSaving(false);
    }
  }

  /** Handle strategy click: parameterless 1-click commit when no pending local form edits, otherwise stage locally. */
  function handleSelectStrategy(nextId, nextCompare) {
    const nextState = {...local, strategyId: nextId, compare: nextCompare};
    setLocal(nextState);
    setErrors({});
    setServerError("");
    const nextSpecs = requiredFieldSpecsForDraft(slot, nextId, nextCompare);
    const hasCompareWork = JSON.stringify(nextCompare || null) !== JSON.stringify(compare || null);
    if (!nextSpecs.length && !hasCompareWork) {
      commitCandidate(nextState);
    }
  }

  return createPortal(<div
    ref={ref}
    className="strat-quick-popover nodrag nopan nowheel"
    data-testid="strategy-quick-editor"
    data-quick-slot={slot.interface_id}
    role="dialog"
    aria-label={cleanStrategyText(slot.label)}
  >
    <header className="strat-quick-head">
      <div className="strat-quick-title">
        <strong>{cleanStrategyText(slot.label)}</strong>
        {moduleTitle && <small>{cleanStrategyText(moduleTitle)}</small>}
      </div>
      <div className="strat-quick-tools">
        <button
          type="button"
          className="strat-detail-link"
          data-quick-action="open-inspector"
          disabled={saving}
          onClick={() => onOpenInspector(nodeId, slot.interface_id, dirty ? local : null)}
        >
          <span>完整详情</span><ArrowUpRight size={13}/>
        </button>
        <button type="button" className="strat-close-btn" aria-label="关闭" disabled={saving} onClick={onClose}>
          <X size={15}/>
        </button>
      </div>
    </header>

    <div className="strat-quick-body">
      {isFixed ? <>
        <StrategyInfoCard spec={fixedSpec}/>
        {paramLink && onNavigateParamGroup && <div className="strat-quick-footer is-fixed">
          <button type="button" className="button" onClick={() => {
            onClose();
            onNavigateParamGroup(paramLink.category, paramLink.group, nodeId);
          }}>
            <SlidersHorizontal size={13}/><span>{paramLink.label}</span>
          </button>
        </div>}
      </> : <form onSubmit={event => { event.preventDefault(); commitCandidate(local); }}>
        <StrategySection
          slot={slot}
          draft={draft}
          selectedId={local.strategyId}
          originalStrategies={draft?.strategies}
          fieldValues={local.fieldValues}
          fieldErrors={errors}
          compare={local.compare}
          disabled={locked || saving}
          compact
          showCompare
          onSelectStrategy={handleSelectStrategy}
          onChangeField={(name, value) => {
            setServerError("");
            setErrors(prev => {
              if (!prev[name]) return prev;
              const copy = {...prev};
              delete copy[name];
              return copy;
            });
            setLocal(prev => ({...prev, fieldValues: {...prev.fieldValues, [name]: value}}));
          }}
          onChangeCompare={nextCompare => {
            setServerError("");
            setLocal(prev => ({...prev, compare: nextCompare}));
          }}
        />
        {serverError && <p className="wf-error strat-quick-error" role="alert">{cleanStrategyText(serverError)}</p>}
        {needsFooter && <footer className="strat-quick-footer">
          <button type="button" className="button button-quiet" disabled={saving} onClick={onClose}>取消</button>
          <button type="submit" className="button button-primary" data-quick-action="apply" disabled={saving || !dirty}>
            {saving ? "校验中…" : "应用"}
          </button>
        </footer>}
      </form>}
    </div>
  </div>, document.body);
}
