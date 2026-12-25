import React, {useEffect, useRef, useState} from "react";
import {CopyPlus, FolderOpen, Plus, Search} from "lucide-react";
import {Button} from "@/components/ui/button";
import {Input} from "@/components/ui/input";
import {Popover, PopoverContent, PopoverTrigger} from "@/components/ui/popover";
import {DefaultDomainSilhouette} from "./DefaultDomainSilhouette";
import {filterFleet, fleetBreakdown, fleetDomains, fleetItems, fleetTopology, metricCoverage, readingTone} from "./fleetModel";
import {TnoLineCard} from "./TnoLineCard";
import {TnoSegmentedMeter} from "./TnoSegmentedMeter";

/** Keep both document actions inside the portal and close it before switching projects. @param {object} props */
function AddProject({disabled, onClone, onOpenFile}) {
  const [open, setOpen] = useState(false);
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild>
      <Button type="button" variant="ghost" className="tno-add-card" data-testid="fleet-add-card" disabled={disabled}>
        <Plus/>新建或克隆机型方案
      </Button>
    </PopoverTrigger>
    <PopoverContent side="right" align="end" collisionPadding={10} className="tno-add-popover" aria-label="新建或克隆机型方案">
      <div className="tno-add-actions">
        <Button type="button" variant="ghost" size="sm" data-fleet-action="clone" disabled={disabled || !onClone}
          onClick={() => { setOpen(false); onClone?.(); }}><CopyPlus/>克隆当前方案对比</Button>
        <Button type="button" variant="ghost" size="sm" data-fleet-action="open" disabled={disabled || !onOpenFile}
          onClick={() => { setOpen(false); onOpenFile?.(); }}><FolderOpen/>打开本地工程 JSON</Button>
      </div>
    </PopoverContent>
  </Popover>;
}

/** Keep the live drawing independent of the card's selection target. @param {object} props */
function FleetItem({item, index, selected, disabled, summary, onSelect, activeOverview, getSilhouette, getBreakdown}) {
  const topology = fleetTopology(item);
  const chips = summary?.chips ?? item.metaChips ?? topology.map(row => row.value + " " + row.label);
  const version = item.default_project?.schema_version ?? item.schema_version;
  const badge = summary?.badgeText || (version != null ? "v" + version : undefined);
  const visual = selected && activeOverview
    ? <div className="tno-cad-inset is-live" onClick={event => event.stopPropagation()}>{activeOverview}</div>
    : <div className="tno-cad-inset">{getSilhouette?.(item) ?? <DefaultDomainSilhouette preset={item}/>}</div>;
  return <TnoLineCard fleetKey={item.key} index={index} title={item.title || item.label || item.key}
    active={selected} disabled={disabled} badge={badge} badgeTone={summary?.badgeText ? readingTone(badge) : "neutral"}
    onClick={() => onSelect?.(item.key)} fullVisual visual={visual}
    breakdown={getBreakdown?.(item, summary) ?? fleetBreakdown(item, summary, topology)}
    controls={<div className="fleet-telemetry">
      <div className="fleet-chips">{chips.map((chip, i) => <span key={i}>{chip}</span>)}</div>
      <TnoSegmentedMeter total={10} label="当前工况指标完成率"
        ratio={metricCoverage(item.view_projection?.metrics ?? [], summary)}/>
    </div>}/>;
}

/** List one card per preset or session file, with domain-owned drawings and calculation details. @param {object} props */
export function FleetRail({presets = [], files = {}, selectedId, disabled = false, sessionSummaries = {},
  onSelect, onClone, onOpenFile, activeOverview, getSilhouette, getBreakdown}) {
  const [query, setQuery] = useState("");
  const [domain, setDomain] = useState("");
  const railRef = useRef(null);
  useEffect(() => {
    railRef.current?.querySelector('[data-fleet-item][data-active="true"]')?.scrollIntoView({block: "nearest"});
  }, [selectedId]);
  const items = fleetItems(presets, files);
  const domains = fleetDomains(items);
  const filter = domains.has(domain) ? domain : "";
  const visible = filterFleet(items, domains, filter, query);
  return <div ref={railRef} className="fleet-rail" data-testid="fleet-rail">
    <div className="fleet-search"><Search size={15}/>
      <Input type="search" aria-label="搜索机型方案或领域" placeholder="搜索机型方案或领域" value={query}
        onChange={event => setQuery(event.target.value)}/>
    </div>
    <div className="tno-filters" role="group" aria-label="筛选领域">
      {[["", "全部"], ...domains].map(([id, label]) =>
        <Button type="button" variant="ghost" size="xs" key={id} data-fleet-domain={id} aria-pressed={filter === id}
          onClick={() => setDomain(id)}>{label}</Button>)}
    </div>
    {visible.map((item, i) => {
      const summary = sessionSummaries instanceof Map
        ? sessionSummaries.get(item.key) ?? sessionSummaries.get(item.sessionKey)
        : sessionSummaries[item.key] ?? sessionSummaries[item.sessionKey];
      return <FleetItem key={item.key} index={i + 1} selected={item.key === selectedId}
        {...{item, disabled, summary, onSelect, activeOverview, getSilhouette, getBreakdown}}/>;
    })}
    {!visible.length && <p role="status">没有匹配的方案</p>}
    <AddProject {...{disabled, onClone, onOpenFile}}/>
  </div>;
}
