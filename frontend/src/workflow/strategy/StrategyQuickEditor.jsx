import {Button} from "@/components/ui/button";
/** Anchored canvas quick strategy editor sharing the unified StrategySection and transaction model. */
import React, {useEffect, useMemo, useRef, useState} from "react";
import {Popover, PopoverAnchor, PopoverContent} from "@/components/ui/popover";
import {ArrowUpRight, SlidersHorizontal, X} from "lucide-react";
import {request} from "../../model";
import {
  cleanStrategyText, effectiveStrategyId, PARAM_LINK_FOR_SLOT, strategyFieldSpecs,
} from "./strategyModel";
import {
  applyStrategyTransaction, createSlotDraft, requiredFieldSpecsForDraft, validateStrategyDraft,
} from "./strategyTransaction";
import {StrategyInfoCard, StrategySection} from "./StrategySection";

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
  const [local, setLocal] = useState(() => createSlotDraft(draft, slot, compare, project));
  const [errors, setErrors] = useState({});
  const [serverError, setServerError] = useState("");
  const [saving, setSaving] = useState(false);

  const strategies = slot?.strategies || [];
  const isFixed = strategies.length <= 1 && !strategyFieldSpecs(slot, strategies[0]?.id).length;
  const fixedSpec = strategies[0] || null;
  const paramLink = PARAM_LINK_FOR_SLOT[slot?.interface_id];
  const baseStrategyId = effectiveStrategyId(slot, draft?.strategies);
  const compareChanged = JSON.stringify(local.compare || null) !== JSON.stringify(compare || null);
  const strategyChanged = local.strategyId !== baseStrategyId;
  const activeSpecs = useMemo(
    () => requiredFieldSpecsForDraft(slot, local.strategyId, local.compare),
    [slot, local.strategyId, local.compare],
  );
  const initialDraft = useMemo(() => createSlotDraft(draft, slot, compare, project), [draft, slot, compare, project]);
  const fieldsChanged = activeSpecs.some(spec => local.fieldValues[spec.fieldKey] !== initialDraft.fieldValues[spec.fieldKey]);
  const dirty = strategyChanged || compareChanged || fieldsChanged;
  const needsFooter = !isFixed && (activeSpecs.length > 0 || compareChanged || dirty);

  useEffect(() => () => { submittingReq.current?.abort(); }, []);

  /** Validate via local checks + /api/workflow/plan and commit one undoable revision. @param {object} candidate */
  async function commitCandidate(candidate) {
    if (locked || saving) return;
    const check = validateStrategyDraft({
      project, draft,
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
    const {project: nextProject, compare: nextCompare} = applyStrategyTransaction({
      project, draft,
      slot,
      strategyId: candidate.strategyId,
      fieldValues: candidate.fieldValues,
      compare: candidate.compare,
    });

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

  return <Popover open onOpenChange={next => { if (!next && !saving) onClose(); }}>
    <PopoverAnchor virtualRef={{current: anchor}}/>
    <PopoverContent side="right" align="start" collisionPadding={10} onCloseAutoFocus={event => { event.preventDefault(); anchor?.focus(); }}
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
        <Button variant="ghost" size="sm"
          type="button"
          className="strat-detail-link"
          data-quick-action="open-inspector"
          disabled={saving}
          onClick={() => onOpenInspector(nodeId, slot.interface_id, dirty ? local : null)}
        >
          <span>完整详情</span><ArrowUpRight size={13}/>
        </Button>
        <Button variant="ghost" size="sm" type="button" className="strat-close-btn" aria-label="关闭" disabled={saving} onClick={onClose}>
          <X size={15}/>
        </Button>
      </div>
    </header>

    <div className="strat-quick-body">
      {isFixed ? <>
        <StrategyInfoCard spec={fixedSpec}/>
        {paramLink && onNavigateParamGroup && <div className="strat-quick-footer is-fixed">
          <Button variant="ghost" size="sm" type="button" className="button" onClick={() => {
            onClose();
            onNavigateParamGroup(paramLink.category, paramLink.group, nodeId);
          }}>
            <SlidersHorizontal size={13}/><span>{paramLink.label}</span>
          </Button>
        </div>}
      </> : <div onKeyDown={event => { if (event.key === "Enter" && event.target.tagName === "INPUT" && dirty) commitCandidate(local); }}>
        <StrategySection
          slot={slot}
          project={project} draft={draft}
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
          <Button variant="ghost" size="sm" type="button" className="button button-quiet" disabled={saving} onClick={onClose}>取消</Button>
          <Button variant="ghost" size="sm" type="button" onClick={() => commitCandidate(local)} className="button button-primary" data-quick-action="apply" disabled={saving || !dirty}>
            {saving ? "校验中…" : "应用"}
          </Button>
        </footer>}
      </div>}
    </div>
  </PopoverContent></Popover>;
}
