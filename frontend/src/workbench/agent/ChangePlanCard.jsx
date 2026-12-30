import React, {useState} from "react";
import {AlertTriangle, Ban, ChevronDown, ChevronRight, Crosshair, RotateCcw} from "lucide-react";
import {Badge, Button} from "@/design-system/index.js";

const GATE_META = Object.freeze({
  pass: {label: "校验通过", cls: "wb-cp-badge-pass"},
  soft_warn: {label: "存在告警", cls: "wb-cp-badge-soft_warn"},
  hard_fail: {label: "校验未通过", cls: "wb-cp-badge-hard_fail"},
});

const SOURCE_LABELS = Object.freeze({
  offline: "离线",
  offline_planner: "离线",
  byok: "自定义模型",
  byok_planner: "自定义模型",
  tool_bus: "系统工具",
});

const ENUM_VALUE_LABELS = Object.freeze({
  geometry: "几何推导",
  opaque_given: "给定蒙皮面积",
  gross_given: "给定毛面积",
  split_interval: "等分间距",
  insert_spacing: "指定间距",
  handoff_table: "按高度查表",
  handoff_poly: "曲线拟合",
  fixed: "固定值",
  handoff_wingbox: "中央翼盒",
  layered_beam: "货舱与分层梁",
  specified_u: "指定 U 值",
  max_projection: "最大投影扫描",
  side_independent: "侧向独立照射",
  direct: "给定太阳方向",
  flight: "空中",
  ground: "地面",
});

/** Format a field value safely for monospace Diff presentation without leaking raw enum keys. */
function formatValue(value, unit = "") {
  if (value === null || value === undefined || value === "") return "—";
  const raw = typeof value === "object" ? JSON.stringify(value) : String(value);
  const base = ENUM_VALUE_LABELS[raw] ?? raw;
  return unit ? `${base} ${unit}` : base;
}

/**
 * Bauhaus flat ChangePlanCard mirroring yhlo change_plan_view.js.
 * Renders the 2px left gate bar, gate badge, hoverable/clickable affected entity capsules,
 * monospace old→new Diff rows, warning/blocker diagnostics, and state-aware actions.
 * @param {{
 *   plan: object,
 *   disabled?: boolean,
 *   canUndo?: boolean,
 *   undoHint?: string,
 *   onApply?: (plan: object) => void,
 *   onCancel?: (plan: object) => void,
 *   onUndo?: (plan: object) => void,
 *   onLocateConflict?: (plan: object) => void,
 *   onHoverEntity?: (entity: object | null) => void,
 *   onFocusEntity?: (entity: object) => void,
 * }} props
 * @returns {React.JSX.Element}
 */
export function ChangePlanCard({
  plan = {},
  disabled = false,
  canUndo = true,
  txUndone = false,
  txSuperseded = false,
  undoHint = "",
  onApply,
  onCancel,
  onUndo,
  onLocateConflict,
  onHoverEntity,
  onFocusEntity,
}) {
  const [showTech, setShowTech] = useState(false);
  const gate = GATE_META[plan.gateStatus] ? plan.gateStatus : "pass";
  const state = plan.state === "applied" || plan.state === "cancelled" ? plan.state : "pending";
  const barGate = state === "pending" ? gate : state;
  const gateMeta = GATE_META[gate];
  const sourceLabel = SOURCE_LABELS[plan.source] ?? plan.source ?? "";
  const entities = Array.isArray(plan.affectedEntities) ? plan.affectedEntities : [];
  const patches = Array.isArray(plan.patches) ? plan.patches : [];
  const technicalPatches = patches.filter((p) => Boolean(p?.path));
  const warnings = Array.isArray(plan.warnings) ? plan.warnings : [];
  const needsRePreview = Boolean(txUndone || txSuperseded);
  const confirmLabel = needsRePreview
    ? "重新预览"
    : plan.changesCommitted
      ? "重试保存并计算"
      : gate === "soft_warn"
        ? "仍要应用"
        : "确认应用";
  const confirmDisabled = disabled || gate === "hard_fail";
  const isSaveAndCalc = plan.postCommitAction === "save_and_calculate" && !plan.appliedTxId;
  const undoButtonDisabled = !canUndo || !plan.appliedTxId || disabled;
  const effectiveUndoHint = undoHint
    || (isSaveAndCalc
      ? "已执行保存计算"
      : !plan.appliedTxId
        ? "不可撤销"
        : !canUndo
          ? "后续已有新编辑，请用右侧栏「撤销」"
          : "");

  return (
    <section
      className="wb-cp"
      data-slot="change-plan-card"
      data-testid="change-plan-card"
      data-plan-id={plan.planId ?? ""}
      data-gate={barGate}
      data-plan-state={state}
    >
      <div className="wb-cp-head">
        <span className="wb-cp-intent">{plan.intentLabel || "修改预览"}</span>
        <Badge
          variant="outline"
          size="sm"
          data-slot="change-plan-gate"
          className={gateMeta.cls}
        >
          {gateMeta.label}
        </Badge>
        {sourceLabel && (
          <span className="wb-cp-source" data-slot="change-plan-source">
            {sourceLabel}
          </span>
        )}
      </div>

      {entities.length > 0 && (
        <div className="wb-cp-entities" data-slot="change-plan-entities">
          {entities.map((entity, idx) => {
            const label = typeof entity === "string"
              ? entity
              : String(entity?.label ?? entity?.name ?? entity?.id ?? "");
            if (!label) return null;
            const target = typeof entity === "string"
              ? {id: entity, label, type: "entity"}
              : entity;
            return (
              <Button
                key={`${target.type ?? "e"}-${target.id ?? idx}`}
                type="button"
                variant="outline"
                size="xs"
                className="wb-cp-entity-btn"
                data-slot="change-plan-entity"
                onMouseEnter={() => onHoverEntity?.(target)}
                onMouseLeave={() => onHoverEntity?.(null)}
                onClick={() => onFocusEntity?.(target)}
              >
                {label}
              </Button>
            );
          })}
        </div>
      )}

      <div className="wb-cp-patches" data-slot="change-plan-patches">
        {patches.length === 0 ? (
          <div className="wb-cp-patch-empty">
            {plan.focusTarget ? `定位到：${plan.focusTarget.label}` : "无参数修改"}
          </div>
        ) : (
          patches.map((patch, idx) => (
            <div
              key={`${patch.path ?? "p"}-${idx}`}
              className="wb-cp-patch"
              data-slot="change-plan-patch"
              onMouseEnter={() => onHoverEntity?.({
                id: patch.entityId ?? patch.path,
                type: patch.entityType ?? "field",
                label: patch.entityLabel ?? patch.label,
                path: patch.path,
              })}
              onMouseLeave={() => onHoverEntity?.(null)}
            >
              <span className="wb-cp-patch-label">{patch.label || patch.path}</span>
              <span className="wb-cp-patch-values">
                <span className="wb-cp-old">{formatValue(patch.oldValue, "")}</span>
                <span className="wb-cp-arrow" aria-hidden="true">→</span>
                <span>{formatValue(patch.newValue, patch.unit)}</span>
              </span>
              {patch.reason && (
                <span className="wb-cp-patch-reason">{patch.reason}</span>
              )}
            </div>
          ))
        )}
      </div>

      {technicalPatches.length > 0 && (
        <div className="wb-cp-tech" data-slot="change-plan-tech">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="wb-cp-tech-toggle"
            data-testid="change-plan-tech-toggle"
            aria-expanded={showTech}
            onClick={() => setShowTech((prev) => !prev)}
          >
            {showTech ? (
              <ChevronDown className="size-3 shrink-0" aria-hidden="true" />
            ) : (
              <ChevronRight className="size-3 shrink-0" aria-hidden="true" />
            )}
            <span>技术明细（{technicalPatches.length} 项）</span>
          </Button>
          {showTech && (
            <div className="wb-cp-tech-list" data-slot="change-plan-tech-list">
              {technicalPatches.map((patch, idx) => (
                <div key={`${patch.path}-${idx}`} className="wb-cp-tech-row">
                  <span className="wb-cp-tech-name">{patch.label || "字段"}</span>
                  <span className="wb-cp-patch-path" data-technical="true">{patch.path}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {state === "pending" && (plan.staleNotice || needsRePreview) && (
        <div
          className="wb-cp-warning"
          data-severity="warning"
          data-testid="change-plan-stale-notice"
          role="status"
        >
          <AlertTriangle className="size-3 shrink-0 mt-0.5" aria-hidden="true" />
          <span>
            {plan.staleNotice || (txSuperseded
              ? "原草稿提交后工程已有新的手工修改，点击将基于当前最新状态重新生成预览。"
              : "原草稿变更已被撤销，点击将基于当前最新状态重新生成预览。")}
          </span>
        </div>
      )}

      {state === "pending" && plan.applyError && (
        <div
          className="wb-cp-warning"
          data-severity="error"
          data-testid="change-plan-apply-error"
          role="alert"
        >
          <Ban className="size-3 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{plan.applyError}</span>
        </div>
      )}

      {warnings.length > 0 && (
        <div className="wb-cp-warnings" data-slot="change-plan-warnings">
          {warnings.map((w, idx) => {
            const severity = w?.severity === "error" ? "error" : "warning";
            const message = typeof w === "string" ? w : w?.message ?? "";
            if (!message) return null;
            return (
              <div
                key={`${severity}-${idx}`}
                className="wb-cp-warning"
                data-severity={severity}
                role={severity === "error" ? "alert" : "status"}
              >
                {severity === "error" ? (
                  <Ban className="size-3 shrink-0 mt-0.5" aria-hidden="true" />
                ) : (
                  <AlertTriangle className="size-3 shrink-0 mt-0.5" aria-hidden="true" />
                )}
                <span>{message}</span>
              </div>
            );
          })}
        </div>
      )}

      <div className="wb-cp-actions" data-slot="change-plan-actions">
        {state === "pending" && (
          <>
            <Button
              type="button"
              variant="default"
              size="xs"
              data-slot="change-plan-confirm"
              data-testid="change-plan-confirm"
              disabled={confirmDisabled}
              onClick={() => {
                if (!confirmDisabled) onApply?.(plan);
              }}
            >
              {confirmLabel}
            </Button>
            {gate === "hard_fail" && (
              <Button
                type="button"
                variant="outline"
                size="xs"
                data-slot="change-plan-locate"
                data-testid="change-plan-locate"
                onClick={() => onLocateConflict?.(plan)}
              >
                <Crosshair className="size-3" aria-hidden="true" />
                <span>定位冲突</span>
              </Button>
            )}
            {plan.changesCommitted && !needsRePreview && plan.appliedTxId && onUndo && (
              <Button
                type="button"
                variant="outline"
                size="xs"
                data-slot="change-plan-undo"
                data-testid="change-plan-undo"
                disabled={undoButtonDisabled}
                title={effectiveUndoHint || "撤销已写入的草稿修改"}
                onClick={() => {
                  if (!undoButtonDisabled) onUndo?.(plan);
                }}
              >
                <RotateCcw className="size-3" aria-hidden="true" />
                <span>撤销草稿</span>
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="xs"
              data-slot="change-plan-cancel"
              data-testid="change-plan-cancel"
              onClick={() => onCancel?.(plan)}
            >
              取消
            </Button>
          </>
        )}

        {state === "applied" && (
          <div className="wb-cp-status" data-slot="change-plan-status">
            <span>
              {isSaveAndCalc
                ? "已执行保存计算"
                : `已应用 ${patches.length} 项修改`}
            </span>
            {effectiveUndoHint && !isSaveAndCalc && (
              <span data-testid="change-plan-undo-hint">{effectiveUndoHint}</span>
            )}
            {onUndo && (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                data-slot="change-plan-undo"
                data-testid="change-plan-undo"
                disabled={undoButtonDisabled}
                title={effectiveUndoHint || "撤销本次变更"}
                onClick={() => {
                  if (!undoButtonDisabled) onUndo?.(plan);
                }}
              >
                <RotateCcw className="size-3" aria-hidden="true" />
                <span>撤销</span>
              </Button>
            )}
          </div>
        )}

        {state === "cancelled" && (
          <div className="wb-cp-status" data-slot="change-plan-status">
            <span>已取消</span>
          </div>
        )}
      </div>
    </section>
  );
}
