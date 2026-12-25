import React, {useContext, useLayoutEffect, useMemo, useRef, useState} from "react";
import {Bookmark, Check, ChevronDown, Package, Search} from "lucide-react";
import {Button} from "@/components/ui/button";
import {Input} from "@/components/ui/input";
import {Label} from "@/components/ui/label";
import {Popover, PopoverContent, PopoverTrigger} from "@/components/ui/popover";
import {SlidingTabContainer} from "../../workflow/TabsBar";
import {ariaSort, nextSingleSort, SortButton, sortRows} from "../../workflow/TableSort";
import {RailCaseContext} from "../production/TnoProductionRail";
import {displayLabel} from "../production/fleetModel";
import {AppTooltip} from "../ui/AppTooltip";
import {caseValue, normalizeCaseModel} from "./normalizeCaseModel";

/** Switch compatible scenario libraries without replacing the current aircraft.
 * @param {object} props @returns {React.JSX.Element|null} */
export function ScenarioPackPicker({libraries = [], scenarioSetId, onSwitch, busy, compact = false}) {
  const [open, setOpen] = useState(false);
  if (libraries.length < 2) return null;
  const active = libraries.find(set => set.id === scenarioSetId);
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild>
      <Button type="button" variant="ghost" size="xs" className="case-pack-trigger" disabled={busy}
        aria-label="切换工况包" data-testid={compact ? "scenario-pack-trigger" : "envelope-pack-trigger"}>
        <Package size={15}/>{!compact && <><span>{displayLabel(active?.name || "工况包")}</span><ChevronDown size={13}/></>}
      </Button>
    </PopoverTrigger>
    <PopoverContent className="case-pack-options" align={compact ? "end" : "start"} aria-label="选择工况包">
      {libraries.map(set => <Button key={set.id} type="button" size="sm" variant="ghost"
        data-scenario-pack={set.id} aria-pressed={set.id === scenarioSetId} disabled={busy}
        onClick={() => { setOpen(false); onSwitch(set.id); }}>
        {set.id === scenarioSetId && <Check size={14}/>}<span>{displayLabel(set.name || "工况包")}</span>
        <small>{set.own === false && "公共包线 "}{set.scenarios?.length ?? 0} 工况</small>
      </Button>)}
    </PopoverContent>
  </Popover>;
}

/** Render one searchable, grouped case table across all workbench domains.
 * @param {object} props @returns {React.JSX.Element} */
export function UnifiedCaseList({cases, current, onChoose, view, extremes, extremeLabels, busy, stale, notify,
  collapsed, libraries, scenarioSetId, onSwitch, run, project, embedded = true}) {
  const rail = useContext(RailCaseContext);
  const winners = extremes ?? run?.envelope_summary?.extremes ?? rail.extremes;
  const model = useMemo(() => normalizeCaseModel(cases, view, winners, extremeLabels), [cases, view, winners, extremeLabels]);
  const [filter, setFilter] = useState("");
  const [scope, setScope] = useState("all");
  const [sort, setSort] = useState(null);
  const [folded, setFolded] = useState(new Set());
  const [bookmarks, setBookmarks] = useState(true);
  const active = useRef(null);
  const query = filter.trim().toLowerCase();
  const groups = new Map();
  for (const row of model.rows) {
    if (!row.search.includes(query) || (model.hasMode && scope !== "all" && scope !== row.mode)) continue;
    if (!groups.has(row.group)) groups.set(row.group, []);
    groups.get(row.group).push(row);
  }
  useLayoutEffect(() => {
    if (!collapsed && rail.visible !== false) active.current?.scrollIntoView({block: "nearest"});
  }, [current?.scenario_id, collapsed, rail.visible, sort, bookmarks]);

  /** Reveal hidden bookmarks and reopen only the corresponding weather group. @param {object} row */
  function jump(row) {
    if (!groups.get(row.group)?.includes(row)) {
      setFilter("");
      setScope("all");
      notify?.("已清除工况筛选，显示选中的极值工况");
    }
    const next = new Set(folded);
    next.delete(row.group);
    setFolded(next);
    onChoose(row.scenario_id);
    requestAnimationFrame(() => active.current?.scrollIntoView({block: "nearest"}));
  }

  /** Keep the complete case name accessible in a narrow numerical row. @param {object} row */
  function renderRow(row) {
    const selected = row.scenario_id === current?.scenario_id;
    const label = displayLabel(row.label || row.name);
    const altitude = Number.isFinite(row.altitude_m) ? row.altitude_m + " m" : "";
    const prefix = altitude && row.name.endsWith(altitude) ? row.name.slice(0, -altitude.length).trim() : row.name;
    const button = <Button key={row.scenario_id} type="button" variant="ghost" size="sm" className="workflow-case-row"
      ref={selected ? active : null} aria-label={embedded ? label : row.label || label}
      data-case-id={row.scenario_id} data-workflow-case={row.scenario_id}
      aria-current={selected ? "true" : undefined} aria-pressed={selected} onClick={() => onChoose(row.scenario_id)}>
      {model.columns.map(col => col === model.metric
        ? <strong key={col.key}>{row.pending ? "待算" : caseValue(row, col)}</strong>
        : col.key === "altitude_m" ? <span className="case-altitude" key={col.key}>
          <span>{prefix}</span>{caseValue(row, col)}
        </span> : <span key={col.key}>{caseValue(row, col)}</span>)}
    </Button>;
    return embedded ? <AppTooltip key={row.scenario_id} label={label} side="top">{button}</AppTooltip> : button;
  }

  const outdated = stale ?? rail.stale;
  return <div className="case-tree unified-case-list" hidden={collapsed} data-columns={model.columns.length}
    data-named={model.columns[0].key === "label"}>
    <div className="case-search-row">
      <Label><Search size={14}/><Input type="search" aria-label="搜索工况" placeholder="搜索工况、天气或高度"
        value={filter} onChange={event => setFilter(event.target.value)}/></Label>
      <ScenarioPackPicker compact libraries={libraries ?? project?.scenario_sets} {...{scenarioSetId, busy, onSwitch}}/>
    </div>
    {model.hasMode && <SlidingTabContainer activeKey={scope} variant="pill" className="case-scopes" role="group" aria-label="工况模式">
      {Object.entries({all: "全部", flight: "空中", ground: "地面"}).map(([id, label]) =>
        <Button variant="ghost" size="sm" key={id} type="button" data-case-scope={id}
          aria-pressed={id === scope} onClick={() => setScope(id)}>{label}</Button>)}
    </SlidingTabContainer>}
    {!!model.bookmarks.length && <div className="case-extremes">
      <Button variant="ghost" size="sm" type="button" aria-expanded={bookmarks} onClick={() => setBookmarks(!bookmarks)}>
        <Bookmark size={14}/>包线极值<ChevronDown size={14}/></Button>
      {bookmarks && model.bookmarks.map(({id, label, row, low, text}) =>
        <Button variant="ghost" size="sm" type="button" key={id} data-case-extreme={id} data-low={low}
          disabled={busy || outdated || !row} aria-pressed={!!row && row.scenario_id === current?.scenario_id} onClick={() => jump(row)}>
          <i/>{label}<strong>{outdated ? "待重算" : !row ? "未计算" : text}</strong>
        </Button>)}
    </div>}
    <div className="case-scroll">
      <div className="case-head" role="row">{model.columns.map(col => {
        const direction = sort?.key === col.key ? sort.direction : undefined;
        return <span key={col.key} role="columnheader" aria-sort={ariaSort(direction)}>
          <SortButton direction={direction} align={col.key === "label" ? "left" : "right"} data-case-sort={col.key}
            onClick={() => setSort(previous => nextSingleSort(previous, col.key))}>
            {displayLabel(col.label)}{col.unit && " " + col.unit}
          </SortButton>
        </span>;
      })}</div>
      {[...groups].map(([key, rows]) => <section key={key}>
        {key && <Button variant="ghost" size="sm" className="weather-group" type="button"
          aria-expanded={!folded.has(key)} onClick={() => {
            const next = new Set(folded);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            setFolded(next);
          }}><ChevronDown size={13}/><span>{key}</span><span className="wf-count-badge">{rows.length}</span></Button>}
        {!folded.has(key) && sortRows(rows, sort, (row, field) => field === "label" ? row.name :
          field === model.metric?.key && row.pending ? null : row[field]).map(renderRow)}
      </section>)}
      {!groups.size && <p className="empty-state">没有匹配的工况</p>}
    </div>
  </div>;
}
