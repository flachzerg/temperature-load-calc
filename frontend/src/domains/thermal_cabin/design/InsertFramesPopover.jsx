import React, {useEffect, useMemo, useState} from "react";
import {ArrowRight, Plus} from "lucide-react";
import {
  Badge,
  Button,
  Checkbox,
  Input,
  Label,
  Popover,
  PopoverContent,
  PopoverTrigger,
  SegmentedControl,
} from "@/design-system/index.js";
import {frameSpacing, previewInsertFramesShift} from "../editor/editorModel.js";

/** Resolve a sensible default bay spacing for the insert_spacing input box. @param {object[]} rows @param {number} index @returns {string} */
function defaultSpacingText(rows, index) {
  const cur = frameSpacing(rows[index]);
  if (cur != null) return String(Number(cur.toPrecision(6)));
  const prev = index > 0 ? frameSpacing(rows[index - 1]) : null;
  if (prev != null) return String(Number(prev.toPrecision(6)));
  return "0.5";
}

/**
 * Inline Bauhaus popover for UUID-preserving numeric-shift frame insertion.
 * Displays live renumbering Diff preview (e.g. 16 -> 18) and guarantees zero 1a/1b suffixes.
 *
 * @param {{
 *   rows: object[],
 *   afterIndex: number,
 *   disabled?: boolean,
 *   onConfirm: (payload: {
 *     afterIndex: number,
 *     count: number,
 *     spacingMode: "split_interval" | "insert_spacing",
 *     customSpacingM: number | null,
 *     inheritGeometry: boolean,
 *   }) => void,
 * }} props
 * @returns {React.JSX.Element}
 */
export function InsertFramesPopover({
  rows,
  afterIndex,
  disabled = false,
  onConfirm,
  open: controlledOpen,
  onOpenChange: onControlledOpenChange,
  hideTrigger = false,
}) {
  const isLastFrame = afterIndex >= rows.length - 1;
  const targetRow = rows[afterIndex];
  const effectivePitch = frameSpacing(targetRow);
  const canSplitInterval = !isLastFrame && effectivePitch != null && effectivePitch > 0;
  const [internalOpen, setInternalOpen] = useState(false);
  const open = controlledOpen !== undefined ? controlledOpen : internalOpen;
  const setOpen = onControlledOpenChange ?? setInternalOpen;
  const [countDraft, setCountDraft] = useState("1");
  const [spacingMode, setSpacingMode] = useState(canSplitInterval ? "split_interval" : "insert_spacing");
  const [spacingDraft, setSpacingDraft] = useState(() => defaultSpacingText(rows, afterIndex));
  const [inheritGeometry, setInheritGeometry] = useState(true);

  useEffect(() => {
    if (!open) return;
    setCountDraft("1");
    setSpacingMode(canSplitInterval ? "split_interval" : "insert_spacing");
    setSpacingDraft(defaultSpacingText(rows, afterIndex));
    setInheritGeometry(true);
  }, [open, canSplitInterval, afterIndex, rows]);

  const parsedCount = Number.parseInt(countDraft, 10);
  const validCount = Number.isInteger(parsedCount) && parsedCount >= 1 && parsedCount <= 50;
  const count = validCount ? parsedCount : 1;

  const parsedSpacing = Number(spacingDraft);
  const validSpacing = spacingMode === "split_interval"
    ? canSplitInterval
    : (Number.isFinite(parsedSpacing) && parsedSpacing > 0);
  const customSpacingM = spacingMode === "insert_spacing" && Number.isFinite(parsedSpacing) && parsedSpacing > 0
    ? parsedSpacing
    : null;

  const preview = useMemo(() => {
    if (!open || !targetRow) return null;
    try {
      return previewInsertFramesShift(rows, afterIndex, {
        count,
        spacingMode,
        customSpacingM,
        inheritGeometry,
      });
    } catch {
      return null;
    }
  }, [open, targetRow, rows, afterIndex, count, spacingMode, customSpacingM, inheritGeometry]);

  const insertedIdSet = useMemo(() => new Set(preview?.insertedIds ?? []), [preview]);
  const insertedLabels = useMemo(
    () => (preview ? preview.nextRows.filter((r) => insertedIdSet.has(r.id)).map((r) => r.label) : []),
    [preview, insertedIdSet],
  );

  const renumbered = preview?.renumbered ?? [];
  const headShifts = renumbered.slice(0, 4);
  const tailShift = renumbered.length > 4 ? renumbered[renumbered.length - 1] : null;
  const canConfirm = !disabled && validCount && validSpacing && Boolean(preview);

  function handleConfirm() {
    if (!canConfirm) return;
    onConfirm({
      afterIndex,
      count,
      spacingMode,
      customSpacingM,
      inheritGeometry,
    });
    setOpen(false);
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        {hideTrigger ? (
          <span className="ad-insert-anchor" aria-hidden="true" />
        ) : (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={disabled}
            className="ad-row-insert-btn"
            data-testid={`insert-frames-trigger-${afterIndex}`}
            aria-label={`在框 ${targetRow?.label ?? afterIndex + 1} 后插入`}
          >
            <Plus size={12} aria-hidden="true" />
            插入
          </Button>
        )}
      </PopoverTrigger>
      <PopoverContent align="end" className="ad-insert-popover" data-testid="insert-frames-popover">
        <div className="ad-popover-head">
          <strong className="ad-popover-title">在第 {targetRow?.label ?? afterIndex + 1} 框后插入隔框</strong>
        </div>

        <div className="ad-popover-body">
          <div className="ad-popover-row">
            <Label className="ad-popover-label" htmlFor={`ad-ins-count-${afterIndex}`}>
              插入数量 (1–50)
            </Label>
            <Input
              id={`ad-ins-count-${afterIndex}`}
              type="number"
              min={1}
              max={50}
              step={1}
              value={countDraft}
              aria-invalid={!validCount}
              aria-label="插入框数量"
              className="ad-popover-num"
              onChange={(e) => setCountDraft(e.target.value)}
            />
          </div>

          <div className="ad-popover-block">
            <span className="ad-popover-label">间距分配方式</span>
            <SegmentedControl
              size="xs"
              value={spacingMode}
              onValueChange={setSpacingMode}
              aria-label="插入间距模式"
              className="ad-popover-segment"
              options={[
                {value: "split_interval", label: "等分当前框距（总长不变）", disabled: !canSplitInterval},
                {value: "insert_spacing", label: "指定新框距（机身加长）"},
              ]}
            />
          </div>

          {spacingMode === "insert_spacing" && (
            <div className="ad-popover-row">
              <Label className="ad-popover-label" htmlFor={`ad-ins-spacing-${afterIndex}`}>
                新框间距 (m)
              </Label>
              <Input
                id={`ad-ins-spacing-${afterIndex}`}
                type="number"
                step="any"
                min={0.001}
                value={spacingDraft}
                aria-invalid={!validSpacing}
                aria-label="指定新框间距"
                className="ad-popover-num"
                onChange={(e) => setSpacingDraft(e.target.value)}
              />
            </div>
          )}

          <Label className="ad-popover-check">
            <Checkbox
              checked={inheritGeometry}
              onCheckedChange={(checked) => setInheritGeometry(Boolean(checked))}
              aria-label="沿用相邻框截面与材料"
            />
            <span>沿用相邻框截面与材料（线性插值）</span>
          </Label>

          {preview && (
            <div className="ad-insert-preview" data-testid="insert-frames-preview">
              <div className="ad-insert-preview-line">
                <span className="ad-muted">新增框号</span>
                <span className="ad-mono-strong">
                  {insertedLabels.slice(0, 6).join(", ")}
                  {insertedLabels.length > 6 ? ` … 共 ${insertedLabels.length} 框` : ""}
                </span>
              </div>

              <div className="ad-insert-preview-line">
                <span className="ad-muted">机身总长变化</span>
                <span className="ad-mono-strong">
                  {preview.deltaLengthM > 0
                    ? `+${Number(preview.deltaLengthM.toFixed(4))} m（机身加长）`
                    : "0 m（机身总长不变）"}
                </span>
              </div>

              {renumbered.length > 0 && (
                <div className="ad-insert-diff-list" aria-label="后续框号重排预览">
                  <span className="ad-muted">后续框号重排预览（共 {renumbered.length} 框）</span>
                  <div className="ad-insert-diff-chips">
                    {headShifts.map((item) => (
                      <Badge key={item.id} variant="outline" size="sm" className="ad-diff-chip">
                        {item.oldLabel}
                        <ArrowRight size={10} aria-hidden="true" />
                        {item.newLabel}
                      </Badge>
                    ))}
                    {tailShift && (
                      <Badge variant="outline" size="sm" className="ad-diff-chip">
                        … {tailShift.oldLabel}
                        <ArrowRight size={10} aria-hidden="true" />
                        {tailShift.newLabel}
                      </Badge>
                    )}
                  </div>
                </div>
              )}

              <div className="ad-insert-guard-note">
                <span>原有隔框编号自动后移，已关联的舱段、隔板与长桁保持绑定。</span>
              </div>
            </div>
          )}
        </div>

        <div className="ad-popover-foot">
          <Button type="button" variant="outline" size="xs" onClick={() => setOpen(false)}>
            取消
          </Button>
          <Button
            type="button"
            variant="default"
            size="xs"
            disabled={!canConfirm}
            data-testid="insert-frames-confirm"
            onClick={handleConfirm}
          >
            确认插入 {count} 框
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
