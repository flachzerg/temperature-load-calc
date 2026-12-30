import React, {useRef, useState} from "react";
import {Check, Download, Palette, RotateCcw, Upload} from "lucide-react";
import {Button} from "@/components/ui/button";
import {Input} from "@/components/ui/input";
import {Popover, PopoverContent, PopoverTrigger} from "@/components/ui/popover";
import {Separator} from "@/components/ui/separator";
import {AppTooltip} from "@/workbench/ui/AppTooltip";
import {cn} from "@/lib/utils";
import {useTheme} from "../themes/ThemeProvider.jsx";
import {SegmentedControl} from "./SegmentedControl.jsx";

const DENSITY_OPTIONS = [
  {value: "compact", label: "紧凑"},
  {value: "default", label: "标准"},
];

/** Trigger an offline client-side JSON file download without touching the network. */
function downloadThemeFile(filename, content) {
  const blob = new Blob([content], {type: "application/json;charset=utf-8"});
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

/**
 * L2 Workbench ThemeSwitcher powered by Radix Popover and ThemeEngine.
 * Supports switching built-in/custom themes, compact/default density, .theme.json import/export, and reset.
 * @param {{
 *   compact?: boolean,
 *   side?: "top" | "right" | "bottom" | "left",
 *   align?: "start" | "center" | "end",
 *   className?: string,
 * }} props
 * @returns {React.JSX.Element}
 */
export function ThemeSwitcher({compact = false, side = "bottom", align = "end", className = ""}) {
  const {
    theme,
    themeId,
    density,
    themes,
    applyTheme,
    setDensity,
    exportThemeJson,
    importThemeJson,
    resetTheme,
  } = useTheme();
  const [open, setOpen] = useState(false);
  const [feedback, setFeedback] = useState({tone: "", message: ""});
  const fileInputRef = useRef(null);

  /** Export the currently active theme manifest as a .theme.json file. */
  function handleExport() {
    try {
      const json = exportThemeJson(themeId);
      downloadThemeFile(`${themeId}.theme.json`, json);
      setFeedback({tone: "pass", message: `已导出 ${themeId}.theme.json`});
    } catch (cause) {
      setFeedback({tone: "fail", message: cause.message});
    }
  }

  /** Validate and import a user-selected .theme.json file with anti-XSS schema guards. */
  async function handleImportChange(event) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      const raw = await file.text();
      const next = importThemeJson(raw);
      setFeedback({tone: "pass", message: `已导入并切换至「${next.label}」`});
    } catch (cause) {
      setFeedback({tone: "fail", message: cause.message});
    }
  }

  /** Reset theme and density back to Bauhaus Flat Light defaults. */
  function handleReset() {
    resetTheme();
    setFeedback({tone: "info", message: "已恢复默认包豪斯平面亮色主题"});
  }

  const triggerButton = (
    <Button
      type="button"
      variant="ghost"
      size={compact ? "icon-sm" : "sm"}
      data-slot="theme-switcher-trigger"
      data-testid="theme-switcher-trigger"
      aria-label={`切换界面主题（当前：${theme.label}）`}
      className={cn("gap-1.5 text-[var(--wb-ink-secondary)]", className)}
    >
      <Palette className="size-3.5 shrink-0" aria-hidden="true" />
      {!compact && <span className="truncate">{theme.label}</span>}
    </Button>
  );

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setFeedback({tone: "", message: ""});
      }}
    >
      {compact ? (
        <AppTooltip label={`界面主题：${theme.label}`} side="right">
          <PopoverTrigger asChild>{triggerButton}</PopoverTrigger>
        </AppTooltip>
      ) : (
        <PopoverTrigger asChild>{triggerButton}</PopoverTrigger>
      )}
      <PopoverContent
        side={side}
        align={align}
        data-slot="theme-switcher-popover"
        data-testid="theme-switcher-popover"
        className="w-72 p-3"
      >
        <div className="grid gap-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="grid gap-0.5">
              <strong className="text-[length:var(--wb-text-sm)] font-semibold text-[var(--wb-ink-primary)]">
                工作台主题
              </strong>
              <span className="text-[length:var(--wb-text-xs)] text-[var(--wb-ink-muted)]">
                切换配色、平面几何与控件密度
              </span>
            </div>
            <AppTooltip label="恢复默认主题与密度" side="top">
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                data-testid="theme-reset-btn"
                aria-label="重置主题"
                onClick={handleReset}
              >
                <RotateCcw className="size-3.5" aria-hidden="true" />
              </Button>
            </AppTooltip>
          </div>

          <div className="grid gap-1" role="radiogroup" aria-label="内置与自定义主题">
            {themes.map((item) => {
              const active = item.id === themeId;
              return (
                <Button
                  key={item.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  variant={active ? "secondary" : "ghost"}
                  size="sm"
                  data-theme-option={item.id}
                  className={cn(
                    "h-auto w-full justify-between px-2 py-1.5 text-left",
                    active && "border border-[var(--wb-border-strong)]",
                  )}
                  onClick={() => {
                    applyTheme(item.id);
                    setFeedback({tone: "", message: ""});
                  }}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <span
                      className="inline-flex shrink-0 items-center overflow-hidden rounded-[var(--wb-radius-control)] border border-[var(--wb-border-strong)]"
                      aria-hidden="true"
                    >
                      <span
                        className="h-3.5 w-2.5"
                        style={{backgroundColor: item.colors["wb.bg.surface"]}}
                      />
                      <span
                        className="h-3.5 w-2.5"
                        style={{backgroundColor: item.colors["wb.bg.subtle"]}}
                      />
                      <span
                        className="h-3.5 w-2.5"
                        style={{backgroundColor: item.colors["wb.brand.primary"]}}
                      />
                    </span>
                    <span className="grid min-w-0">
                      <span className="truncate text-[length:var(--wb-text-sm)] font-medium text-[var(--wb-ink-primary)]">
                        {item.label}
                      </span>
                      <span className="truncate font-mono text-[10px] text-[var(--wb-ink-muted)]">
                        {item.id}
                      </span>
                    </span>
                  </span>
                  {active && <Check className="size-3.5 shrink-0 text-[var(--wb-brand-primary)]" aria-hidden="true" />}
                </Button>
              );
            })}
          </div>

          <Separator />

          <div className="flex items-center justify-between gap-2">
            <span className="text-[length:var(--wb-text-xs)] font-medium text-[var(--wb-ink-secondary)]">
              界面密度
            </span>
            <SegmentedControl
              aria-label="界面密度"
              size="xs"
              value={density}
              options={DENSITY_OPTIONS}
              onValueChange={(next) => {
                setDensity(next);
                setFeedback({tone: "", message: ""});
              }}
            />
          </div>

          <Separator />

          <div className="grid grid-cols-2 gap-1.5">
            <Input
              ref={fileInputRef}
              type="file"
              accept=".json,.theme.json,application/json"
              hidden
              data-testid="theme-import-input"
              onChange={handleImportChange}
            />
            <Button
              type="button"
              variant="outline"
              size="xs"
              data-testid="theme-import-btn"
              onClick={() => fileInputRef.current?.click()}
            >
              <Upload className="size-3" aria-hidden="true" />
              <span>导入 JSON</span>
            </Button>
            <Button
              type="button"
              variant="outline"
              size="xs"
              data-testid="theme-export-btn"
              onClick={handleExport}
            >
              <Download className="size-3" aria-hidden="true" />
              <span>导出 JSON</span>
            </Button>
          </div>

          {feedback.message && (
            <p
              role={feedback.tone === "fail" ? "alert" : "status"}
              data-testid="theme-switcher-feedback"
              className={cn(
                "rounded-[var(--wb-radius-control)] border px-2 py-1 text-[length:var(--wb-text-xs)] leading-snug",
                feedback.tone === "fail"
                  ? "border-[var(--wb-status-fail-border)] bg-[var(--wb-status-fail-bg)] text-[var(--wb-status-fail)]"
                  : feedback.tone === "pass"
                    ? "border-[var(--wb-status-pass-border)] bg-[var(--wb-status-pass-bg)] text-[var(--wb-status-pass)]"
                    : "border-[var(--wb-status-info-border)] bg-[var(--wb-status-info-bg)] text-[var(--wb-status-info)]",
              )}
            >
              {feedback.message}
            </p>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
