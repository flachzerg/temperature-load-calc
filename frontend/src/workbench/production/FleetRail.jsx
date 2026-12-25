import React, {useEffect, useRef, useState} from "react";
import {ChevronRight, FolderOpen, Pencil, Plus, Search} from "lucide-react";
import {Button} from "@/components/ui/button";
import {Input} from "@/components/ui/input";
import {AppTooltip} from "../ui/AppTooltip";
import {DefaultDomainSilhouette} from "./DefaultDomainSilhouette";
import {displayLabel, filterFleet, fleetBreakdown, fleetDomains, fleetEnvelope, fleetItems} from "./fleetModel";
import {TnoLineCard} from "./TnoLineCard";

/** Render current extrema only while the result still matches the model.
 * @param {object} props @returns {React.JSX.Element} */
function EnvelopeStrip({envelope}) {
  return <div className="fleet-envelope" data-envelope-state={envelope.state}>
    {envelope.state === "current" ? envelope.rows.map(row =>
      <span key={row.tone} data-tone={row.tone}>{row.label} {row.value}</span>)
      : envelope.state === "stale" ? "待重算" : "未计算"}
  </div>;
}

/** Route the whole card through a single host action, including its drawing.
 * @param {object} props @returns {React.JSX.Element} */
function FleetItem({item, index, selected, disabled, summary, onSelect, onEnterCases, onEditAircraft,
  getSilhouette, getBreakdown}) {
  const breakdown = getBreakdown?.(item, summary) ?? fleetBreakdown(item, summary);
  const envelope = breakdown.envelope ?? fleetEnvelope(summary);
  const title = displayLabel(item.title || item.label || breakdown.title || "机型方案");
  const enter = onEnterCases ?? onSelect;
  return <TnoLineCard fleetKey={item.key} index={index} title={title}
    active={selected} disabled={disabled} onClick={enter && (() => enter(item.key))}
    actions={<>
      {onEditAircraft && <AppTooltip label="编辑机型"><Button type="button" size="icon-xs" variant="ghost" data-fleet-edit={item.key}
        aria-label={"编辑机型 " + title} disabled={disabled}
        onClick={() => onEditAircraft(item.key)}><Pencil/></Button></AppTooltip>}
      <ChevronRight size={15} aria-hidden="true"/>
    </>}
    fullVisual visual={<div className="tno-cad-inset">
      {getSilhouette?.(item) ?? <DefaultDomainSilhouette preset={item}/>}
    </div>} breakdown={{...breakdown, title: breakdown.title || title, envelope}}
    controls={<div className="fleet-telemetry">
      <EnvelopeStrip envelope={envelope}/>
    </div>}/>;
}

/** List one card per preset or session file, with domain-owned drawings and calculation details. @param {object} props */
export function FleetRail({presets = [], files = {}, selectedId, disabled = false, sessionSummaries = {},
  onSelect, onClone, onCreateAircraft, onEditAircraft, onOpenFile, onEnterCases, getSilhouette, getBreakdown}) {
  const [query, setQuery] = useState("");
  const [domain, setDomain] = useState("");
  const railRef = useRef(null);
  useEffect(() => {
    railRef.current?.querySelector('[data-fleet-item][data-active="true"]')?.scrollIntoView({block: "nearest"});
  }, [selectedId]);
  const items = fleetItems(presets, files);
  const domains = fleetDomains(items);
  const create = onCreateAircraft ?? onClone;
  const filter = domains.size > 1 && domains.has(domain) ? domain : "";
  const visible = filterFleet(items, domains, filter, query);
  return <div ref={railRef} className="fleet-rail" data-testid="fleet-rail">
    <div className="fleet-actions">
      <Button type="button" size="sm" data-testid="fleet-create-btn" disabled={disabled || !create}
        onClick={() => create()}><Plus/>新建机型</Button>
      <Button type="button" variant="outline" size="sm" data-testid="fleet-import-btn" disabled={disabled || !onOpenFile}
        onClick={() => onOpenFile()}><FolderOpen/>导入工程</Button>
    </div>
    <div className="fleet-search"><Search size={15}/>
      <Input type="search" aria-label="搜索机型方案或领域" placeholder="搜索机型方案或领域" value={query}
        onChange={event => setQuery(event.target.value)}/>
    </div>
    {domains.size > 1 && <div className="tno-filters" role="group" aria-label="筛选领域">
      {[["", "全部"], ...domains].map(([id, label]) =>
        <Button type="button" variant="ghost" size="xs" key={id} data-fleet-domain={id} aria-pressed={filter === id}
          onClick={() => setDomain(id)}>{label}</Button>)}
    </div>}
    {visible.map((item, i) => {
      const summary = sessionSummaries instanceof Map
        ? sessionSummaries.get(item.key) ?? sessionSummaries.get(item.sessionKey)
        : sessionSummaries[item.key] ?? sessionSummaries[item.sessionKey];
      return <FleetItem key={item.key} index={i + 1} selected={item.key === selectedId}
        {...{item, disabled, summary, onSelect, onEnterCases, onEditAircraft, getSilhouette, getBreakdown}}/>;
    })}
    {!visible.length && <p role="status">没有匹配的方案</p>}
  </div>;
}
