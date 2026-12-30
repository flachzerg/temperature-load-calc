import React from "react";
import {AlertTriangle, ChevronDown, LoaderCircle, Play} from "lucide-react";
import {Badge, Button, Popover, PopoverContent, PopoverTrigger} from "@/design-system/index.js";
import "./solver-action-strip.css";

/** Format Watts into compact engineering readout with explicit sign. @param {number|null|undefined} value @returns {string} */
function fmtWatts(value) {
  if (!Number.isFinite(value)) return "—";
  const sign = value > 0 ? "+" : value < 0 ? "-" : "";
  return `${sign}${Math.round(Math.abs(value)).toLocaleString("en-US")} W`;
}

/**
 * Dedicated 36px Solver Action Strip positioned directly beneath the top Blueprint + Flowchart band.
 * Surfaces active spatial focus / A-B comparison delta, live extreme load summary, convergence status,
 * and the single high-salience primary calculation button.
 *
 * @param {{
 *   active?: boolean,
 *   focusLabel?: string,
 *   hotExtremeW?: number|null,
 *   coldExtremeW?: number|null,
 *   compareSummary?: {
 *     baseName: string,
 *     targetName: string,
 *     coolingDeltaW: number|null,
 *     coolingDeltaPct: number|null,
 *     heatingDeltaW: number|null,
 *     heatingDeltaPct: number|null,
 *     insulationDeltaMm: number|null,
 *   }|null,
 *   statusState: "ok"|"dirty"|"error"|"normal",
 *   statusText: string,
 *   caseCount?: number,
 *   stale?: boolean,
 *   busy?: boolean,
 *   error?: string,
 *   designDirty?: boolean,
 *   trialDraft?: boolean,
 *   validationCount?: number,
 *   onFocusValidation?: () => void,
 *   pendingChanges?: Array<object>,
 *   pendingOpen?: boolean,
 *   onPendingOpenChange?: (open: boolean) => void,
 *   onInspectPending?: (item: object) => void,
 *   ctaKind?: string,
 *   ctaLabel?: string,
 *   ctaDisabled?: boolean,
 *   onPrimaryCalculate?: () => void,
 *   solveElapsedMs?: number|null,
 *   solverEngine?: string|null,
 * }} props
 * @returns {React.JSX.Element}
 */
export function SolverActionStrip({
  active = true,
  focusLabel = "",
  hotExtremeW = null,
  coldExtremeW = null,
  compareSummary = null,
  statusState = "ok",
  statusText = "",
  caseCount = 0,
  stale = false,
  busy = false,
  error = "",
  designDirty = false,
  validationCount = 0,
  onFocusValidation,
  pendingChanges = [],
  pendingOpen = false,
  onPendingOpenChange,
  onInspectPending,
  ctaKind = "start_calculate",
  ctaLabel = "运行计算",
  ctaDisabled = false,
  onPrimaryCalculate,
  solveElapsedMs = null,
  solverEngine = null,
}) {
  return (
    <div
      className="wb-solver-strip"
      data-testid="solver-action-strip"
      data-compare={compareSummary ? "true" : undefined}
      data-state={statusState}
    >
      <div className="wb-solver-strip-left">
        {compareSummary ? (
          <span className="wb-solver-compare-line" data-testid="solver-compare-summary">
            <strong>方案对比：{compareSummary.baseName} vs {compareSummary.targetName}</strong>
            {Number.isFinite(compareSummary.coolingDeltaW) && (
              <span className="wb-solver-metric" data-tone={compareSummary.coolingDeltaW > 0 ? "hot" : "cold"}>
                制冷极值 {fmtWatts(compareSummary.coolingDeltaW)}
                {Number.isFinite(compareSummary.coolingDeltaPct)
                  ? ` (${compareSummary.coolingDeltaPct > 0 ? "+" : ""}${compareSummary.coolingDeltaPct.toFixed(1)}%)`
                  : ""}
              </span>
            )}
            {Number.isFinite(compareSummary.heatingDeltaW) && (
              <span className="wb-solver-metric" data-tone={compareSummary.heatingDeltaW < 0 ? "cold" : "hot"}>
                制热极值 {fmtWatts(compareSummary.heatingDeltaW)}
                {Number.isFinite(compareSummary.heatingDeltaPct)
                  ? ` (${compareSummary.heatingDeltaPct > 0 ? "+" : ""}${compareSummary.heatingDeltaPct.toFixed(1)}%)`
                  : ""}
              </span>
            )}
            {Number.isFinite(compareSummary.insulationDeltaMm) && Math.abs(compareSummary.insulationDeltaMm) >= 0.05 && (
              <span className="wb-solver-metric">
                绝热 {compareSummary.insulationDeltaMm > 0 ? "+" : ""}{compareSummary.insulationDeltaMm.toFixed(1)} mm
              </span>
            )}
          </span>
        ) : (
          <span className="wb-solver-context-line">
            {focusLabel && <strong className="wb-solver-focus">{focusLabel}</strong>}
            {Number.isFinite(hotExtremeW) && (
              <span className="wb-solver-metric">
                热极值 <em data-tone="hot">{fmtWatts(hotExtremeW)}</em>
              </span>
            )}
            {Number.isFinite(coldExtremeW) && (
              <span className="wb-solver-metric">
                冷极值 <em data-tone="cold">{fmtWatts(coldExtremeW)}</em>
              </span>
            )}
          </span>
        )}

        <div className="wb-solver-status-cluster" data-testid="dirty-status-group">
          {designDirty && (
            <Badge
              variant="outline"
              className="wb-dirty-badge is-design"
              data-testid="design-dirty-badge"
            >
              设计未保存
            </Badge>
          )}
          {validationCount > 0 && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="wb-dirty-badge is-error"
              data-testid="validation-error-badge"
              onClick={onFocusValidation}
            >
              <AlertTriangle size={12}/>
              <span>{validationCount} 项错误</span>
            </Button>
          )}

          <div className="workflow-status-anchor">
            <Popover open={pendingOpen} onOpenChange={onPendingOpenChange}>
              {stale && pendingChanges.length > 0 && !busy && !error ? (
                <PopoverTrigger asChild>
                  <Button
                    variant="ghost"
                    size="xs"
                    id={active ? "status" : undefined}
                    type="button"
                    role="status"
                    className="wb-solver-status-pill is-clickable"
                    data-state={statusState}
                    aria-expanded={pendingOpen}
                    aria-haspopup="dialog"
                    aria-label="待重算修改项"
                  >
                    <span className="wb-solver-dot is-warn" aria-hidden="true"/>
                    <span>{statusText}</span>
                    <span className="wf-count-badge is-amber">{pendingChanges.length}</span>
                    <ChevronDown size={11} className={pendingOpen ? "is-flipped" : ""}/>
                  </Button>
                </PopoverTrigger>
              ) : (
                <span
                  id={active ? "status" : undefined}
                  role="status"
                  className="wb-solver-status-pill"
                  data-state={statusState}
                  aria-label={error || statusText}
                >
                  {busy ? (
                    <LoaderCircle className="spin" size={12}/>
                  ) : error ? (
                    <AlertTriangle size={12}/>
                  ) : (
                    <span className={`wb-solver-dot ${statusState === "ok" ? "is-ok" : "is-warn"}`} aria-hidden="true"/>
                  )}
                  <span>
                    {statusState === "ok"
                      ? (caseCount > 0 ? `已收敛 ${caseCount} 工况` : "已收敛")
                      : statusText}
                  </span>
                  {statusState === "ok" && solverEngine === "thermal-core-ts" && Number.isFinite(solveElapsedMs) && (
                    <span className="wb-solver-timing" data-testid="solver-timing-ms">
                      {solveElapsedMs < 1 ? "<1 ms" : `${Math.round(solveElapsedMs)} ms`}
                    </span>
                  )}
                </span>
              )}

              {pendingOpen && stale && pendingChanges.length > 0 && (
                <PopoverContent
                  align="start"
                  className="workflow-pending-popover"
                  data-testid="pending-changes-banner"
                  role="dialog"
                  aria-label="待重算修改列表"
                >
                  <header>
                    <strong>待重算修改</strong>
                    <span className="wf-count-badge is-amber">{pendingChanges.length}</span>
                    <Button
                      variant="default"
                      size="xs"
                      type="button"
                      className="wf-pending-run"
                      disabled={busy}
                      onClick={onPrimaryCalculate}
                    >
                      <Play size={11} fill="currentColor"/>
                      <span>立即重算</span>
                    </Button>
                  </header>
                  <div className="wf-pending-rows">
                    {pendingChanges.map((item) => (
                      <Button
                        variant="ghost"
                        size="sm"
                        key={item.id}
                        type="button"
                        className="wf-pending-row"
                        data-pending-change={item.id}
                        onClick={() => onInspectPending?.(item)}
                      >
                        <span className="wf-pending-name">{item.label}</span>
                        <span className="wf-pending-val">
                          {item.beforeText} → {item.afterText}{item.unit ? " " + item.unit : ""}
                        </span>
                      </Button>
                    ))}
                  </div>
                </PopoverContent>
              )}
            </Popover>
          </div>
        </div>
      </div>

      <div className="wb-solver-strip-right">
        <Button
          type="button"
          variant="default"
          size="sm"
          className="wb-primary-cta wb-solver-cta"
          data-testid="primary-calc-cta"
          data-workflow-action="primary-cta"
          data-cta-kind={ctaKind}
          disabled={ctaDisabled}
          onClick={onPrimaryCalculate}
        >
          {busy ? <LoaderCircle className="spin" size={13}/> : <Play size={11} fill="currentColor"/>}
          <span>{ctaLabel}</span>
        </Button>
      </div>
    </div>
  );
}
