import React, {useEffect, useState} from "react";
import {AlertTriangle, CopyPlus, GitBranch, Play} from "lucide-react";
import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
} from "@/design-system/index.js";

/**
 * Pre-calculation save decision modal shown when editing a read-only built-in baseline aircraft.
 * Offers 3 explicit paths: save as derived variant (recommended), trial-only run (no disk save),
 * or save as an independent new aircraft (root entry without parent lineage).
 *
 * @param {{
 *   open: boolean,
 *   baseTitle: string,
 *   suggestedName: string,
 *   summary: {changedCount: number, topologyChanged: boolean, topologyHints: string[], chips: string[], summaryText: string},
 *   busy?: boolean,
 *   error?: string,
 *   onClose: () => void,
 *   onSaveVariant: (name: string) => void,
 *   onTrialOnly: () => void,
 *   onSaveStandalone: (name: string) => void,
 * }} props
 * @returns {React.JSX.Element}
 */
export function SaveBeforeCalculateDialog({
  open,
  baseTitle,
  suggestedName,
  summary,
  busy = false,
  error = "",
  onClose,
  onSaveVariant,
  onTrialOnly,
  onSaveStandalone,
}) {
  const [name, setName] = useState(suggestedName || "");

  useEffect(() => {
    if (open) {
      setName(suggestedName || `${baseTitle || "自定义机型"} 改型`);
    }
  }, [open, suggestedName, baseTitle]);

  const resolvedName = name.trim() || suggestedName || `${baseTitle || "自定义机型"} 改型`;
  const chips = summary?.chips || [];

  function handleSubmit(event) {
    event.preventDefault();
    if (busy) return;
    onSaveVariant(resolvedName);
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next && !busy) onClose(); }}>
      <DialogContent className="wb-save-decision-dialog" data-testid="save-before-calc-dialog">
        <DialogHeader className="wb-save-decision-head">
          <DialogTitle>内置模板不可直接修改，请选择保存方式</DialogTitle>
          <DialogDescription>
            当前基于内置模板「{baseTitle}」修改了 {Math.max(1, summary?.changedCount || 0)} 项参数。保存后，刷新或重启不会丢失。
          </DialogDescription>
        </DialogHeader>

        <form className="wb-save-decision-body" onSubmit={handleSubmit}>
          {chips.length > 0 && (
            <div className="wb-save-diff-chips" data-testid="save-dialog-diff-chips">
              {chips.slice(0, 5).map((chip, idx) => (
                <Badge key={idx} variant="outline" size="sm" className="wb-save-diff-chip">
                  {chip}
                </Badge>
              ))}
            </div>
          )}

          {summary?.topologyChanged && (
            <div className="wb-save-topology-hint" data-testid="save-dialog-topology-hint" role="note">
              <AlertTriangle size={13} aria-hidden="true" />
              <span>
                检测到分舱或隔框结构变更（{summary.topologyHints.join("、")}），如属全新机型也可选择下方「另存为独立新机型」。
              </span>
            </div>
          )}

          <div className="wb-save-name-field">
            <Label htmlFor="save-decision-name">新机型 / 改型名称</Label>
            <Input
              id="save-decision-name"
              data-testid="save-dialog-name-input"
              value={name}
              disabled={busy}
              autoComplete="off"
              placeholder="输入名称（留空自动命名）"
              onChange={(event) => setName(event.target.value)}
            />
          </div>

          {error && (
            <p className="wb-save-decision-error" role="alert">
              {error}
            </p>
          )}

          <div className="wb-save-choice-stack">
            <Button
              type="submit"
              variant="default"
              size="sm"
              className="wb-save-choice-btn is-primary"
              data-testid="save-choice-variant"
              disabled={busy}
            >
              <GitBranch size={14} aria-hidden="true" />
              <span className="wb-save-choice-copy">
                <strong>保存为改型并计算（推荐）</strong>
                <small>关联到「{baseTitle}」下并保存到本地机型库</small>
              </span>
            </Button>

            <Button
              type="button"
              variant="outline"
              size="sm"
              className="wb-save-choice-btn"
              data-testid="save-choice-trial"
              disabled={busy}
              onClick={onTrialOnly}
            >
              <Play size={14} aria-hidden="true" />
              <span className="wb-save-choice-copy">
                <strong>仅试算（不保存）</strong>
                <small>仅计算当前修改，不写入本地机型库</small>
              </span>
            </Button>

            <Button
              type="button"
              variant="outline"
              size="sm"
              className="wb-save-choice-btn"
              data-testid="save-choice-standalone"
              disabled={busy}
              onClick={() => onSaveStandalone(resolvedName)}
            >
              <CopyPlus size={14} aria-hidden="true" />
              <span className="wb-save-choice-copy">
                <strong>另存为独立新机型并计算</strong>
                <small>作为独立新机型保存到本地机型库</small>
              </span>
            </Button>
          </div>

          <DialogFooter className="wb-save-decision-footer">
            <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onClose}>
              取消
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
