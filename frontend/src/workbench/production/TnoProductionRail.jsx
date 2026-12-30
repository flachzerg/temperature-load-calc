import React, {useEffect, useRef} from "react";
import {ArrowDownToLine, ArrowLeft, ArrowUpToLine, ChevronRight, Layers, ListTree, PanelLeftClose, PanelLeftOpen, Pencil, Snowflake, Sun, ThermometerSun} from "lucide-react";
import {Badge} from "@/components/ui/badge";
import {Button} from "@/components/ui/button";
import {AppTooltip} from "../ui/AppTooltip";
import {formatValue, formatWatts, measure} from "../../workflow/values";
import {displayLabel} from "./fleetModel";

/** Share the host's server-selected extrema with the embedded case list. */
export const RailCaseContext = React.createContext({});

/** Attach a keyboard-readable label and tooltip to an icon action. @param {object} props */
function Shortcut({label, children, shortcut, ...props}) {
  return <AppTooltip label={label} shortcut={shortcut}>
    <Button type="button" variant="ghost" size="icon-xs" aria-label={label} {...props}>{children}</Button>
  </AppTooltip>;
}

/** Summarize the current scenario and jump to server or host supplied extremes. @param {object} props */
function ActiveCase({current, view, generic, stale, busy, extremes, extremeLabels, onChooseCase, onRailTabChange}) {
  const metric = view?.metrics?.[0];
  const name = displayLabel(current?.short_label || current?.label || "当前工况");
  const rawVal = metric ? current?.[metric.key] : current?.total_w;
  const isLoad = (!metric || metric.unit === "W") && Number.isFinite(rawVal) && !current?.pending;
  const value = Number.isFinite(rawVal)
    ? (!metric || metric.unit === "W" ? formatWatts(rawVal) : formatValue(rawVal, 2) + (metric.unit ? " " + metric.unit : ""))
    : metric && current?.[metric.key] != null ? measure({...metric, value: current[metric.key]}) : "—";
  return <div className="tno-active-case" data-testid="tno-active-case-bar" data-stale={stale || undefined}>
    <Button type="button" variant="ghost" size="xs" aria-label={"查看工况 " + name} onClick={() => onRailTabChange?.("cases")}>
      <span>{name}</span><strong data-low={isLoad ? rawVal < 0 : undefined}>
        {current?.pending ? "待算" : (stale ? "上次 " : "") + value}
      </strong><ChevronRight aria-hidden="true"/>
    </Button>
    {Object.entries(extremes ?? {}).map(([id, item]) => {
      if (!item?.scenario_id) return null;
      const spec = view?.extremes?.find(entry => entry.id === id);
      const low = spec?.op === "min" || id.includes("cold");
      const Icon = generic ? (low ? ArrowDownToLine : ArrowUpToLine)
        : low ? Snowflake : id.includes("ground") ? Sun : ThermometerSun;
      return <Shortcut key={id} label={displayLabel(extremeLabels?.[id] || spec?.label || item.label || (low ? "最冷极值" : "最热极值"))}
        data-tno-extreme={id} data-low={low} disabled={busy || (stale && generic)}
        onClick={() => onChooseCase?.(item.scenario_id)}><Icon/></Shortcut>;
    })}
  </div>;
}

/** Keep the fleet and case lists mounted so drilling down preserves filters, folds and scroll.
 * @param {object} props @returns {React.JSX.Element} */
export function TnoProductionRail({collapsed = false, onToggle, railTab = "lines", onRailTabChange, current, view, generic,
  stale, busy, onChooseCase, extremes, extremeLabels, fleetContent, casesContent, productionContent,
  fleetCount, activeTitle, activeId = fleetContent?.props?.selectedId, onEditAircraft = fleetContent?.props?.onEditAircraft,
  revision = fleetContent?.props?.activeRevision, designDirty = fleetContent?.props?.activeDesignDirty,
  showActiveCaseBar = true}) {
  const detail = railTab === "cases";
  const rail = useRef(null);
  const previous = useRef(railTab);
  const title = displayLabel(activeTitle || "当前机型");
  const count = fleetCount ?? (fleetContent?.props?.presets?.length ?? 0) + Object.keys(fleetContent?.props?.files ?? {}).length;
  useEffect(() => {
    if (!collapsed && previous.current !== railTab && document.body === document.activeElement) {
      const target = detail ? "[data-rail-back]" : "[data-fleet-item][data-active] .tno-line-title";
      const control = rail.current?.querySelector(target) ?? rail.current?.querySelector(".tno-active-case button");
      control?.focus({preventScroll: true});
    }
    previous.current = railTab;
  }, [collapsed, railTab, detail]);
  const toggle = <Shortcut shortcut="[" label={collapsed ? "展开左栏" : "收起左栏"} data-testid="toggle-case-rail"
    aria-expanded={!collapsed} onClick={onToggle}>{collapsed ? <PanelLeftOpen/> : <PanelLeftClose/>}</Shortcut>;
  return <aside id="workflow-left-pane" ref={rail} className="workflow-case-list tno-rail" data-testid="tno-production-rail" data-collapsed={collapsed}
    data-rail-mode={railTab} data-workbench-page={detail ? "detail" : "fleet"} aria-label="机型与工况">
    <div className="tno-rail-top">
      {collapsed ? <>
        {toggle}
        <Shortcut label="机型" data-rail-tab="lines" aria-pressed={!detail}
          onClick={() => { onRailTabChange?.("lines"); onToggle?.(); }}><Layers/></Shortcut>
        <Shortcut label="当前工况" data-rail-tab="cases" aria-pressed={detail}
          onClick={() => { onRailTabChange?.("cases"); onToggle?.(); }}><ListTree/></Shortcut>
      </> : <>
        {detail ? <>
          <Button type="button" variant="ghost" size="xs" data-rail-back="lines"
            onClick={() => onRailTabChange?.("lines")}><ArrowLeft/>机型</Button>
          <AppTooltip label={title}><b className="tno-active-title">{title}</b></AppTooltip>
          {revision != null && <Badge variant="outline" data-testid="rail-active-version">v{revision}</Badge>}
          {designDirty && <Badge variant="secondary" data-testid="rail-active-dirty" data-tone="amber">草稿</Badge>}
          {onEditAircraft && <Shortcut label="编辑机型" data-rail-edit="active" disabled={busy || fleetContent?.props?.disabled}
            onClick={() => onEditAircraft(activeId)}><Pencil/></Shortcut>}
        </> : <>
          <b>机型</b><Badge variant="outline">{count}</Badge>
        </>}
        {toggle}
      </>}
    </div>
    <div className="tno-fleet-pane" hidden={collapsed || detail}>
      {!collapsed && !detail && showActiveCaseBar && <ActiveCase {...{current, view, generic, stale, busy, onChooseCase, extremes, extremeLabels, onRailTabChange}}/>}
      <div className="tno-lines-scroll">{fleetContent ?? productionContent}</div>
    </div>
    <div className="tno-cases-pane" hidden={collapsed || !detail}>
      <RailCaseContext.Provider value={{extremes, stale, visible: detail && !collapsed}}>
        {casesContent}
      </RailCaseContext.Provider>
    </div>
  </aside>;
}
