import React, {useEffect, useMemo, useRef, useState} from "react";
import {Trash2} from "lucide-react";
import {AppTooltip, Badge, Button} from "@/design-system/index.js";
import {AgentComposer} from "./AgentComposer.jsx";
import {ChangePlanCard} from "./ChangePlanCard.jsx";
import {OFFLINE_PRESETS, planOfflinePrompt} from "./offlinePlanner.js";
import {createWorkbenchToolBus, executeAgentPlanApply} from "./toolBus.js";
import "./agent.css";

/** Resolve human-readable active scenario label from project scenario_sets without decorative separators. */
function findActiveCaseLabel(project, activeCaseId) {
  if (!activeCaseId) return "未选工况";
  for (const pack of project?.scenario_sets ?? []) {
    const found = (pack.scenarios ?? []).find((c) => c.id === activeCaseId);
    if (found) return String(found.label || found.id).replace(/\s*[|\u00b7]\s*/g, " ").trim();
  }
  return String(activeCaseId);
}

/** Generate a lightweight transaction id for atomic undo integration. */
function nextTxId() {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return `tx-${globalThis.crypto.randomUUID().slice(0, 8)}`;
  }
  return `tx-${Date.now().toString(36).slice(-6)}`;
}

const STALE_REFRESH_NOTICE = "工程在预览生成后已发生变更，已基于当前最新状态重新生成预览，请再次确认";
const DOMAIN_UNSUPPORTED_MESSAGE = "当前领域暂无专用 AI 变更工具";

/**
 * Placeholder Agent sidebar dock wired to the Workbench Tool Bus.
 * Runs Dry-Run validation before presenting Diff ChangePlanCards for human approval.
 * @param {{
 *   project?: object,
 *   resolved?: object,
 *   current?: object,
 *   activeCaseId?: string | null,
 *   activeScenarioSetId?: string | null,
 *   domainId?: string | null,
 *   schemaVersion?: string | null,
 *   baseTxId?: string | null,
 *   sessionKey?: string | null,
 *   canUndoTx?: (txId: string | null) => boolean,
 *   designDirty?: boolean,
 *   calcStale?: boolean,
 *   busy?: boolean,
 *   onCommitProject?: (nextProject: object, meta?: object) => ({ok?: boolean, stale?: boolean, message?: string} | void),
 *   onUndo?: (txId: string | null, plan: object) => ({ok?: boolean, reason?: string} | void),
 *   onFocusEntity?: (entity: object) => void,
 *   onHoverEntity?: (entity: object | null) => void,
 *   onSaveAndCalculate?: (nextProject: object, meta?: object) => Promise<{ok?: boolean, reason?: string, stale?: boolean} | boolean | void> | ({ok?: boolean, reason?: string, stale?: boolean} | boolean | void),
 *   resolveRemote?: (project: object) => Promise<object>,
 * }} props
 * @returns {React.JSX.Element}
 */
export function AgentDock({
  project,
  resolved,
  current,
  activeCaseId = null,
  activeScenarioSetId = null,
  domainId = null,
  schemaVersion = null,
  baseTxId = null,
  sessionKey = null,
  canUndoTx = null,
  isTxCommitted = null,
  isCurrentTx = null,
  designDirty = false,
  calcStale = false,
  busy = false,
  onCommitProject,
  onUndo,
  onFocusEntity,
  onHoverEntity,
  onSaveAndCalculate,
  onConvertToVNext,
  resolveRemote,
}) {
  const toolBus = useMemo(() => createWorkbenchToolBus(), []);
  const byokRef = useRef({baseUrl: "", model: "", apiKey: ""});
  const streamEndRef = useRef(null);
  const msgSeqRef = useRef(0);
  const sessionGenRef = useRef(0);
  const latestRef = useRef({
    project,
    resolved,
    current,
    activeCaseId,
    activeScenarioSetId,
    domainId,
    schemaVersion,
    baseTxId,
    sessionKey,
    isTxCommitted,
    isCurrentTx,
    designDirty,
    calcStale,
    resolveRemote,
  });
  latestRef.current = {
    project,
    resolved,
    current,
    activeCaseId,
    activeScenarioSetId,
    domainId,
    schemaVersion,
    baseTxId,
    sessionKey,
    isTxCommitted,
    isCurrentTx,
    designDirty,
    calcStale,
    resolveRemote,
  };

  const [messages, setMessages] = useState([]);
  const [planning, setPlanning] = useState(false);

  const isCabinDomain = !domainId || domainId === "thermal_cabin";
  const isVNextEditable = !project || project?.model?.model_version === "vnext-1";
  const activePresets = isCabinDomain
    ? (isVNextEditable ? OFFLINE_PRESETS : OFFLINE_PRESETS.filter((p) => !p.requiresVNext))
    : [];
  const modelName = project?.model?.name || project?.aircraft?.name || (isCabinDomain ? "未命名机型" : "当前工程");
  const revision = project?.model?.revision ?? 1;
  const activeCaseLabel = useMemo(
    () => findActiveCaseLabel(project, activeCaseId),
    [project, activeCaseId],
  );

  useEffect(() => {
    streamEndRef.current?.scrollIntoView?.({block: "end"});
  }, [messages.length]);

  useEffect(() => {
    return () => {
      byokRef.current = {baseUrl: "", model: "", apiKey: ""};
    };
  }, []);

  /** Append one message object with a monotonically unique id. */
  function appendMessage(entry) {
    msgSeqRef.current += 1;
    const id = `msg-${msgSeqRef.current}`;
    setMessages((prev) => [...prev, {...entry, id}]);
    return id;
  }

  /** Update a ChangePlan state embedded in the message stream. */
  function updatePlanState(planId, patch) {
    setMessages((prev) =>
      prev.map((msg) =>
        msg.plan?.planId === planId
          ? {...msg, plan: {...msg.plan, ...patch}}
          : msg,
      ),
    );
  }

  /** Replace a plan card entirely while preserving message identity (used on stale refresh). */
  function replacePlan(oldPlanId, nextPlan) {
    setMessages((prev) =>
      prev.map((msg) =>
        msg.plan?.planId === oldPlanId
          ? {...msg, plan: nextPlan}
          : msg,
      ),
    );
  }

  /** Build the latest workbench snapshot passed to offline planner and Dry-Run Tool Bus. */
  function buildSnapshot() {
    const cur = latestRef.current;
    return {
      project: cur.project,
      resolved: cur.resolved,
      current: cur.current,
      activeCaseId: cur.activeCaseId,
      activeScenarioSetId: cur.activeScenarioSetId,
      domainId: cur.domainId,
      schemaVersion: cur.schemaVersion,
      baseTxId: cur.baseTxId,
      sessionKey: cur.sessionKey,
      designDirty: cur.designDirty,
      calcStale: cur.calcStale,
    };
  }

  /** Re-run Dry-Run against the latest project & baseTxId when an older proposal became stale. */
  async function refreshStalePlan(stalePlan) {
    const gen = sessionGenRef.current;
    setPlanning(true);
    try {
      const latestSnapshot = buildSnapshot();
      const refreshed = await toolBus.dryRunToolCalls(stalePlan.toolCalls, latestSnapshot, {
        intentLabel: stalePlan.intentLabel,
        source: stalePlan.source,
        resolveRemote: latestRef.current.resolveRemote,
        baseTxId: latestSnapshot.baseTxId,
        sessionKey: latestSnapshot.sessionKey,
        activeScenarioSetId: latestSnapshot.activeScenarioSetId,
        domainId: latestSnapshot.domainId,
        schemaVersion: latestSnapshot.schemaVersion,
        staleNotice: STALE_REFRESH_NOTICE,
      });
      if (gen !== sessionGenRef.current) return;
      replacePlan(stalePlan.planId, refreshed);
    } catch (error) {
      if (gen !== sessionGenRef.current) return;
      updatePlanState(stalePlan.planId, {
        applyError: `重新生成预览失败：${error instanceof Error ? error.message : String(error)}`,
      });
    } finally {
      if (gen === sessionGenRef.current) setPlanning(false);
    }
  }

  /** Plan user text via offline planner and run Dry-Run gate verification. */
  async function handleSubmit({text, files = []}) {
    const trimmed = String(text ?? "").trim();
    if (!trimmed || planning || busy) return;
    const gen = sessionGenRef.current;

    appendMessage({
      role: "user",
      text: trimmed,
      files: files.map((f) => f.name),
    });

    const snapshot = buildSnapshot();
    const planned = planOfflinePrompt(trimmed, snapshot);

    if (!planned.ok || !planned.toolCalls.length) {
      appendMessage({
        role: "assistant",
        text: planned.message,
        requiresDerive: Boolean(planned.requiresDerive),
        suggestions: planned.suggestions ?? activePresets,
      });
      return;
    }

    setPlanning(true);
    try {
      const hasApiKey = Boolean(byokRef.current.apiKey.trim());
      const plan = await toolBus.dryRunToolCalls(planned.toolCalls, snapshot, {
        intentLabel: planned.intentLabel,
        source: hasApiKey ? "byok_planner" : "offline_planner",
        resolveRemote,
        baseTxId: snapshot.baseTxId,
        sessionKey: snapshot.sessionKey,
        activeScenarioSetId: snapshot.activeScenarioSetId,
        domainId: snapshot.domainId,
        schemaVersion: snapshot.schemaVersion,
      });
      if (gen !== sessionGenRef.current) return;
      appendMessage({
        role: "assistant",
        text: planned.message,
        plan,
      });
      if (plan.focusTarget && !plan.mutatedModel && !plan.mutatedScenarios) {
        onFocusEntity?.(plan.focusTarget);
      }
    } catch (error) {
      if (gen !== sessionGenRef.current) return;
      appendMessage({
        role: "assistant",
        text: `校验发生异常：${error instanceof Error ? error.message : String(error)}`,
        suggestions: activePresets,
      });
    } finally {
      if (gen === sessionGenRef.current) setPlanning(false);
    }
  }

  /** Commit a validated non-hard-fail ChangePlan atomically, rejecting stale proposals and awaiting save_and_calculate. */
  async function handleApplyPlan(plan) {
    await executeAgentPlanApply(plan, {
      baseTxId: latestRef.current.baseTxId ?? null,
      sessionKey: latestRef.current.sessionKey ?? null,
      busy,
      planning,
      nextTxId,
      isTxCommitted: latestRef.current.isTxCommitted,
      isCurrentTx: latestRef.current.isCurrentTx,
      onRefreshStale: refreshStalePlan,
      onCommitProject,
      onSaveAndCalculate,
      onUpdatePlanState: updatePlanState,
      onSetPlanning: setPlanning,
    });
  }

  /** Cancel a pending ChangePlan without modifying the workbench state. */
  function handleCancelPlan(plan) {
    if (!plan) return;
    updatePlanState(plan.planId, {state: "cancelled"});
  }

  /** Revert an applied ChangePlan only if it is still undoable at history top. */
  function handleUndoPlan(plan) {
    if (!plan || !plan.appliedTxId) return;
    if (typeof canUndoTx === "function" && !canUndoTx(plan.appliedTxId)) {
      updatePlanState(plan.planId, {undoHint: "后续已有新编辑，请用右侧栏「撤销」"});
      return;
    }
    const res = onUndo?.(plan.appliedTxId, plan);
    if (res && res.ok === false) {
      updatePlanState(plan.planId, {
        undoHint: res.reason || "后续已有新编辑，请用右侧栏「撤销」",
      });
      return;
    }
    updatePlanState(plan.planId, {state: "pending", changesCommitted: false, appliedTxId: null, applyError: null, undoHint: ""});
  }

  /** Focus the first blocking error path or affected entity for a hard_fail plan. */
  function handleLocateConflict(plan) {
    if (!plan) return;
    const firstError = (plan.warnings ?? []).find((w) => w.severity === "error");
    const targetEntity = (plan.affectedEntities ?? [])[0];
    onFocusEntity?.({
      id: targetEntity?.id ?? firstError?.path ?? "conflict",
      type: targetEntity?.type ?? "field",
      label: targetEntity?.label ?? "冲突字段",
      path: firstError?.path ?? targetEntity?.path ?? "",
      step: firstError?.step ?? targetEntity?.step ?? 1,
    });
  }

  /** Clear conversation history without altering aircraft or BYOK state, invalidating in-flight planning calls. */
  function handleClearSession() {
    sessionGenRef.current += 1;
    setPlanning(false);
    setMessages([]);
  }

  const gateHintLabel = (gate) =>
    gate === "hard_fail" ? "无法应用" : gate === "soft_warn" ? "告警" : "通过";

  return (
    <aside
      className="wb-agent-dock"
      data-slot="agent-dock"
      data-testid="agent-dock"
      aria-label="AI 助手"
    >
      <div className="wb-agent-microbar" data-slot="agent-microbar">
        <div className="wb-agent-microbar-info">
          <span className="wb-agent-microbar-name">
            {modelName}
          </span>
          <AppTooltip label={activeCaseLabel} side="bottom">
            <Badge variant="secondary" size="sm" className="wb-agent-microbar-case">
              {activeCaseLabel}
            </Badge>
          </AppTooltip>
          {designDirty && (
            <AppTooltip label="机体设计有未保存修改" side="bottom">
              <span
                className="wb-agent-dot"
                data-tone="dirty"
                data-testid="agent-dirty-dot"
                aria-label="机体未保存"
              />
            </AppTooltip>
          )}
          {calcStale && (
            <AppTooltip label="当前计算结果已过期" side="bottom">
              <span
                className="wb-agent-dot"
                data-tone="stale"
                data-testid="agent-stale-dot"
                aria-label="结果过期"
              />
            </AppTooltip>
          )}
        </div>
        <AppTooltip label="清空会话" side="bottom">
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            disabled={messages.length === 0}
            aria-label="清空会话"
            data-testid="agent-clear-session"
            onClick={handleClearSession}
          >
            <Trash2 className="size-3.5" aria-hidden="true" />
          </Button>
        </AppTooltip>
      </div>

      <div className="wb-agent-stream" data-slot="agent-stream" data-testid="agent-stream">
        {messages.length === 0 ? (
          <div className="wb-agent-empty" data-slot="agent-empty">
            <p className="wb-agent-empty-desc">
              {!isCabinDomain
                ? DOMAIN_UNSUPPORTED_MESSAGE
                : isVNextEditable
                  ? "输入指令调整机型或工况，确认后写入草稿"
                  : "当前为内置模板，可直接调整工况，或先解锁分舱编辑"}
            </p>
            {isCabinDomain && !isVNextEditable && typeof onConvertToVNext === "function" && (
              <Button
                type="button"
                variant="outline"
                size="xs"
                className="wb-agent-preset-btn"
                disabled={planning || busy}
                data-testid="agent-unlock-vnext"
                onClick={() => onConvertToVNext()}
              >
                <span className="wb-agent-preset-label">解锁分舱自由编辑</span>
              </Button>
            )}
            {activePresets.length > 0 && (
              <div className="wb-agent-preset-list" data-slot="agent-presets">
                {activePresets.map((preset) => (
                  <Button
                    key={preset.id}
                    type="button"
                    variant="outline"
                    size="xs"
                    className="wb-agent-preset-btn"
                    disabled={planning || busy}
                    data-testid={`agent-preset-${preset.id}`}
                    onClick={() => handleSubmit({text: preset.prompt, files: []})}
                  >
                    <span className="wb-agent-preset-label">{preset.label}</span>
                    <Badge
                      variant="outline"
                      size="sm"
                      className={`wb-cp-badge-${preset.expectedGate}`}
                    >
                      {gateHintLabel(preset.expectedGate)}
                    </Badge>
                  </Button>
                ))}
              </div>
            )}
          </div>
        ) : (
          messages.map((msg) => {
            const cardPlan = msg.plan;
            const isApplied = cardPlan?.state === "applied";
            const isCommittedTxUndone = Boolean(
              cardPlan?.state === "pending"
              && cardPlan?.changesCommitted
              && cardPlan?.appliedTxId
              && typeof isTxCommitted === "function"
              && !isTxCommitted(cardPlan.appliedTxId),
            );
            const isCommittedTxSuperseded = Boolean(
              !isCommittedTxUndone
              && cardPlan?.state === "pending"
              && cardPlan?.changesCommitted
              && cardPlan?.appliedTxId
              && typeof isCurrentTx === "function"
              && !isCurrentTx(cardPlan.appliedTxId),
            );
            const isCommittedPending = cardPlan?.state === "pending"
              && Boolean(cardPlan?.changesCommitted)
              && !isCommittedTxUndone
              && !isCommittedTxSuperseded;
            const isCardUndoable = Boolean(
              (isApplied || isCommittedPending)
              && cardPlan.appliedTxId
              && (typeof canUndoTx === "function" ? canUndoTx(cardPlan.appliedTxId) : true),
            );
            const cardUndoHint = (isApplied || isCommittedPending)
              ? (cardPlan.undoHint
                || (!cardPlan.appliedTxId
                  ? (cardPlan.postCommitAction === "save_and_calculate" ? "已执行保存计算" : "不可撤销")
                  : !isCardUndoable
                    ? "后续已有新编辑，请用右侧栏「撤销」"
                    : ""))
              : "";
            return (
              <div key={msg.id} className="wb-agent-msg" data-role={msg.role}>
                {msg.role === "user" ? (
                  <>
                    <div className="wb-agent-msg-bubble">{msg.text}</div>
                    {msg.files?.length > 0 && (
                      <div className="wb-agent-msg-files">附件：{msg.files.join(", ")}</div>
                    )}
                  </>
                ) : (
                  <>
                    {msg.text && <div className="wb-agent-msg-text">{msg.text}</div>}
                    {msg.requiresDerive && !isVNextEditable && typeof onConvertToVNext === "function" && (
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        className="wb-agent-preset-btn"
                        disabled={planning || busy}
                        onClick={() => onConvertToVNext()}
                      >
                        <span className="wb-agent-preset-label">解锁分舱自由编辑</span>
                      </Button>
                    )}
                    {cardPlan && (
                      <ChangePlanCard
                        plan={cardPlan}
                        disabled={busy || planning}
                        canUndo={isCardUndoable}
                        txUndone={isCommittedTxUndone}
                        txSuperseded={isCommittedTxSuperseded}
                        undoHint={cardUndoHint}
                        onApply={handleApplyPlan}
                        onCancel={handleCancelPlan}
                        onUndo={handleUndoPlan}
                        onLocateConflict={handleLocateConflict}
                        onHoverEntity={onHoverEntity}
                        onFocusEntity={onFocusEntity}
                      />
                    )}
                    {msg.suggestions?.length > 0 && (
                      <div className="wb-agent-preset-list">
                        {msg.suggestions.map((preset) => (
                          <Button
                            key={preset.id}
                            type="button"
                            variant="outline"
                            size="xs"
                            className="wb-agent-preset-btn"
                            onClick={() => handleSubmit({text: preset.prompt, files: []})}
                          >
                            <span className="wb-agent-preset-label">{preset.label}</span>
                          </Button>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </div>
            );
          })
        )}
        <div ref={streamEndRef} />
      </div>

      <AgentComposer
        disabled={planning || busy}
        presets={activePresets}
        placeholder={isCabinDomain ? undefined : DOMAIN_UNSUPPORTED_MESSAGE}
        byokRef={byokRef}
        onSubmit={handleSubmit}
      />
    </aside>
  );
}
