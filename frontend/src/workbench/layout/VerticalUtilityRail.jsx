import React from "react";
import {
  FileDown,
  FolderCog,
  Layers,
  Maximize2,
  Minimize2,
  Plane,
  Redo2,
  Save,
  SlidersHorizontal,
  Undo2,
  Workflow,
} from "lucide-react";
import {Button, Popover, PopoverContent, PopoverTrigger, Separator} from "@/design-system/index.js";
import {AppTooltip} from "../ui/AppTooltip";
import {ThemeSwitcher} from "../../design-system/index.js";
import "./vertical-utility-rail.css";

/**
 * Far-right 38px vertical icon utility rail consolidating global low-frequency workbench controls
 * (options, undo/redo, save, project/version actions, report export, layers, focus expand, orchestration, exterior contour settings, theme)
 * so the bottom primary tab strip remains clean navigation.
 *
 * @param {{
 *   physicsOptionsSlot?: React.ReactNode,
 *   canUndo?: boolean,
 *   canRedo?: boolean,
 *   undoLabel?: string,
 *   redoLabel?: string,
 *   onUndo?: () => void,
 *   onRedo?: () => void,
 *   canSave?: boolean,
 *   saveLabel?: string,
 *   onSave?: () => void,
 *   projectPopoverOpen?: boolean,
 *   onProjectPopoverChange?: (open: boolean) => void,
 *   projectPopoverContent?: React.ReactNode,
 *   exportPopoverOpen?: boolean,
 *   onExportPopoverChange?: (open: boolean) => void,
 *   exportPopoverContent?: React.ReactNode,
 *   hasBlueprint?: boolean,
 *   layersPopoverContent?: React.ReactNode,
 *   layersCountText?: string,
 *   focusHero?: boolean,
 *   onToggleFocusHero?: () => void,
 *   canOrchestrate?: boolean,
 *   onOpenOrchestration?: () => void,
 *   exteriorPopoverContent?: React.ReactNode,
 *   locked?: boolean,
 * }} props
 * @returns {React.JSX.Element}
 */
export function VerticalUtilityRail({
  physicsOptionsSlot = null,
  canUndo = false,
  canRedo = false,
  undoLabel = "撤销",
  redoLabel = "重做",
  onUndo,
  onRedo,
  canSave = false,
  saveLabel = "保存当前方案",
  onSave,
  projectPopoverOpen = false,
  onProjectPopoverChange,
  projectPopoverContent = null,
  exportPopoverOpen = false,
  onExportPopoverChange,
  exportPopoverContent = null,
  hasBlueprint = false,
  layersPopoverContent = null,
  layersCountText = "",
  focusHero = false,
  onToggleFocusHero,
  canOrchestrate = false,
  onOpenOrchestration,
  exteriorPopoverContent = null,
  locked = false,
}) {
  return (
    <aside
      className="wb-vrail"
      data-testid="vertical-utility-rail"
      aria-label="全局工具栏"
    >
      <div className="wb-vrail-group">
        {physicsOptionsSlot && (
          <div className="wb-vrail-slot" data-testid="rail-physics-slot">
            {physicsOptionsSlot}
          </div>
        )}

        <AppTooltip label={canUndo ? `撤销：${undoLabel}` : "无可撤销步骤"} shortcut="Ctrl+Z" side="left">
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className="wb-vrail-btn"
            aria-label="撤销"
            data-testid="topbar-undo"
            disabled={!canUndo || locked}
            onClick={() => onUndo?.()}
          >
            <Undo2 size={15}/>
          </Button>
        </AppTooltip>

        <AppTooltip label={canRedo ? `重做：${redoLabel}` : "无可重做步骤"} shortcut="Ctrl+Shift+Z" side="left">
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className="wb-vrail-btn"
            aria-label="重做"
            data-testid="topbar-redo"
            disabled={!canRedo || locked}
            onClick={() => onRedo?.()}
          >
            <Redo2 size={15}/>
          </Button>
        </AppTooltip>

        {onSave && (
          <AppTooltip label={saveLabel} side="left">
            <Button
              type="button"
              variant={canSave ? "secondary" : "ghost"}
              size="icon-xs"
              className={`wb-vrail-btn${canSave ? " is-accent" : ""}`}
              aria-label={saveLabel}
              data-testid="rail-save-btn"
              disabled={!canSave || locked}
              onClick={() => onSave()}
            >
              <Save size={15}/>
            </Button>
          </AppTooltip>
        )}

        {projectPopoverContent && (
          <Popover
            open={onProjectPopoverChange ? projectPopoverOpen : undefined}
            onOpenChange={onProjectPopoverChange}
          >
            <AppTooltip label="机型管理" side="left">
              <PopoverTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  className="wb-vrail-btn"
                  data-testid="project-actions-trigger"
                  aria-label="机型管理"
                  disabled={locked}
                >
                  <FolderCog size={15}/>
                </Button>
              </PopoverTrigger>
            </AppTooltip>
            {projectPopoverContent}
          </Popover>
        )}

        {exportPopoverContent && (
          <Popover
            open={onExportPopoverChange ? exportPopoverOpen : undefined}
            onOpenChange={onExportPopoverChange}
          >
            <AppTooltip label="导出计算报告" side="left">
              <PopoverTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  className="wb-vrail-btn"
                  data-testid="secondary-actions-trigger"
                  aria-label="导出计算报告"
                  disabled={locked}
                >
                  <FileDown size={15}/>
                </Button>
              </PopoverTrigger>
            </AppTooltip>
            {exportPopoverContent}
          </Popover>
        )}

        <Separator className="wb-vrail-sep"/>

        {hasBlueprint && layersPopoverContent && (
          <Popover>
            <AppTooltip label={layersCountText ? `蓝图图层 (${layersCountText})` : "蓝图图层"} side="left">
              <PopoverTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  className="wb-vrail-btn"
                  data-testid="rail-layers-trigger"
                  aria-label="蓝图图层"
                >
                  <Layers size={15}/>
                </Button>
              </PopoverTrigger>
            </AppTooltip>
            {layersPopoverContent}
          </Popover>
        )}

        {onToggleFocusHero && (
          <AppTooltip label={focusHero ? "显示顶部视图" : "隐藏顶部视图"} side="left">
            <Button
              type="button"
              variant={focusHero ? "secondary" : "ghost"}
              size="icon-xs"
              className="wb-vrail-btn"
              data-testid="toggle-right-wide"
              aria-pressed={focusHero}
              aria-label={focusHero ? "显示顶部视图" : "隐藏顶部视图"}
              onClick={onToggleFocusHero}
            >
              {focusHero ? <Minimize2 size={15}/> : <Maximize2 size={15}/>}
            </Button>
          </AppTooltip>
        )}

        {canOrchestrate && onOpenOrchestration && (
          <AppTooltip label="高级流程设置" side="left">
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="wb-vrail-btn"
              data-testid="rail-orchestration-btn"
              aria-label="高级流程设置"
              onClick={onOpenOrchestration}
            >
              <Workflow size={15}/>
            </Button>
          </AppTooltip>
        )}
      </div>

      <div className="wb-vrail-group wb-vrail-bottom">
        {exteriorPopoverContent && (
          <Popover>
            <AppTooltip label="飞机外形设置" side="left">
              <PopoverTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  className="wb-vrail-btn"
                  data-testid="rail-exterior-trigger"
                  aria-label="飞机外形设置"
                >
                  <Plane size={15}/>
                </Button>
              </PopoverTrigger>
            </AppTooltip>
            <PopoverContent
              side="left"
              align="end"
              className="wb-vrail-exterior-popover"
              data-testid="rail-exterior-popover"
              aria-label="飞机外形设置"
            >
              {exteriorPopoverContent}
            </PopoverContent>
          </Popover>
        )}

        <ThemeSwitcher compact side="left" align="end"/>
      </div>
    </aside>
  );
}

/** Optional compact trigger icon helper for physics options inside the vertical rail. */
export {SlidersHorizontal};
