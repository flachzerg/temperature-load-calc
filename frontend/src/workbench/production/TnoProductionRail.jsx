import React from "react";
import {ArrowDownToLine, ArrowUpToLine, Layers, ListTree, PanelLeftClose, PanelLeftOpen, Snowflake, Sun, ThermometerSun} from "lucide-react";
import {Badge} from "@/components/ui/badge";
import {Button} from "@/components/ui/button";
import {Tooltip, TooltipContent, TooltipTrigger} from "@/components/ui/tooltip";
import {formatValue, formatWatts, measure} from "../../workflow/values";

/** Attach a keyboard-readable label and tooltip to an icon action. @param {object} props */
function Shortcut({label, children, ...props}) {
  return <Tooltip><TooltipTrigger asChild>
    <Button type="button" variant="ghost" size="icon-xs" aria-label={label} {...props}>{children}</Button>
  </TooltipTrigger><TooltipContent side="right">{label}</TooltipContent></Tooltip>;
}

/** Summarize the current scenario and jump to server or host supplied extremes. @param {object} props */
function ActiveCase({current, view, generic, stale, busy, extremes, extremeLabels, onChooseCase, onRailTabChange}) {
  const metric = view?.metrics?.[0];
  const name = current?.short_label || current?.label || current?.scenario_id || "工况";
  const rawVal = metric ? current?.[metric.key] : current?.total_w;
  const isLoad = (!metric || metric.unit === "W") && Number.isFinite(rawVal) && !current?.pending;
  const value = Number.isFinite(rawVal)
    ? (!metric || metric.unit === "W" ? formatWatts(rawVal) : formatValue(rawVal, 2) + (metric.unit ? " " + metric.unit : ""))
    : metric && current?.[metric.key] != null ? measure({...metric, value: current[metric.key]}) : "—";
  return <div className="tno-active-case" data-testid="tno-active-case-bar" data-stale={stale || undefined}>
    <Button type="button" variant="ghost" size="xs" title={name} onClick={() => onRailTabChange?.("cases")}>
      <span>{name}</span><strong data-low={isLoad ? rawVal < 0 : undefined}>
        {current?.pending ? "待算" : (stale ? "上次 " : "") + value}
      </strong>
    </Button>
    {Object.entries(extremes ?? {}).map(([id, item]) => {
      if (!item?.scenario_id) return null;
      const spec = view?.extremes?.find(entry => entry.id === id);
      const low = spec?.op === "min" || id.includes("cold");
      const Icon = generic ? (low ? ArrowDownToLine : ArrowUpToLine)
        : low ? Snowflake : id.includes("ground") ? Sun : ThermometerSun;
      return <Shortcut key={id} label={extremeLabels?.[id] || spec?.label || item.label || id}
        data-tno-extreme={id} data-low={low} disabled={busy || (stale && generic)}
        onClick={() => onChooseCase?.(item.scenario_id)}><Icon/></Shortcut>;
    })}
  </div>;
}

/** Switch between two mounted panes while the host controls width, tab and active case. @param {object} props */
export function TnoProductionRail({collapsed = false, onToggle, railTab = "lines", onRailTabChange, cases = [], current, view, generic,
  stale, busy, onChooseCase, extremes, extremeLabels, fleetContent, casesContent, productionContent}) {
  const primaryContent = fleetContent ?? productionContent;
  const tabs = [["lines", "机型方案", Layers], ["cases", "工况", ListTree]];
  const Toggle = collapsed ? PanelLeftOpen : PanelLeftClose;
  return <aside className="workflow-case-list tno-rail" data-testid="tno-production-rail" data-collapsed={collapsed}
    data-rail-mode={railTab} aria-label="机型方案与工况">
    <div className="tno-rail-top">
      <div className="tno-rail-tabs" role="group" aria-label="切换左栏">
        {tabs.map(([id, label, Icon]) => collapsed
          ? <Shortcut label={label} key={id} data-rail-tab={id} aria-pressed={railTab === id}
            onClick={() => { onRailTabChange?.(id); onToggle?.(); }}><Icon/></Shortcut>
          : <Button type="button" variant="ghost" size="xs" key={id} data-rail-tab={id} aria-pressed={railTab === id}
            onClick={() => onRailTabChange?.(id)}>{label}
            {id === "cases" && <Badge variant="outline">{cases.length}</Badge>}
          </Button>)}
      </div>
      <Shortcut label={collapsed ? "展开工况栏" : "收起工况栏"} data-testid="toggle-case-rail"
        aria-expanded={!collapsed} onClick={onToggle}><Toggle/></Shortcut>
    </div>
    {!collapsed && railTab === "lines" && <ActiveCase {...{current, view, generic, stale, busy, onChooseCase, extremes, extremeLabels, onRailTabChange}}/>}
    <div className="tno-lines-scroll" hidden={collapsed || railTab !== "lines"}>{primaryContent}</div>
    <div className="tno-cases-pane" hidden={collapsed || railTab !== "cases"}>{casesContent}</div>
  </aside>;
}
