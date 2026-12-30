import React, {memo, useEffect, useMemo, useRef, useState} from "react";
import {FolderOpen, Lock, Plus, Search} from "lucide-react";
import {Button} from "@/components/ui/button";
import {Input} from "@/components/ui/input";
import {AppTooltip} from "../ui/AppTooltip";
import {DefaultDomainSilhouette} from "./DefaultDomainSilhouette";
import {displayLabel, filterFleet, fleetBreakdown, fleetDomains, fleetEnvelope, fleetItems} from "./fleetModel";
import {TnoLineCard} from "./TnoLineCard";

/** Render each fleet item as a rounded white blueprint card with tree-branch lineage and hover breakdown.
 * @param {object} props @returns {React.JSX.Element} */
const FleetItem = memo(function FleetItem({item, index, selected, disabled, summary, activeRevision, activeDesignDirty,
  onSelect, onEnterCases, getSilhouette, getBreakdown}) {
  const breakdown = useMemo(
    () => getBreakdown?.(item, summary) ?? fleetBreakdown(item, summary),
    [getBreakdown, item, summary],
  );
  const silhouette = useMemo(
    () => getSilhouette?.(item) ?? <DefaultDomainSilhouette preset={item}/>,
    [getSilhouette, item],
  );
  const envelope = breakdown.envelope ?? fleetEnvelope(summary);
  const title = displayLabel(item.title || item.label || breakdown.title || "方案模板");
  const enter = onEnterCases ?? onSelect;
  const fallbackRevision = summary?.revision ?? item.revision ?? item.project?.model?.revision ?? item.default_project?.model?.revision ?? 1;
  const revision = selected && activeRevision != null ? activeRevision : fallbackRevision;
  const dirty = Boolean(selected ? (activeDesignDirty ?? summary?.designDirty) : summary?.designDirty);
  const isLockedBaseline = !item.sessionKey && !item.persisted && !item.libraryId && !item.isUserAircraft;
  const statusRows = [
    {
      label: "保存状态",
      value: dirty ? "草稿未保存" : item.persisted ? "已保存" : !isLockedBaseline ? "当前会话" : "内置模板",
      tone: dirty ? "amber" : item.persisted ? "emerald" : "neutral",
    },
    ...(item.parentName || item.parentId ? [{label: "基于模板", value: item.parentName || item.parentId, tone: "neutral"}] : []),
    ...(item.changeSummary ? [{label: "修改说明", value: item.changeSummary, tone: "cyan"}] : []),
  ];
  const lockIndicator = isLockedBaseline ? (
    <AppTooltip label="内置模板（修改后可另存为新方案）" side="right">
      <span className="tno-lock-badge" data-testid="fleet-baseline-lock" aria-label="内置模板">
        <Lock size={12} aria-hidden="true"/>
      </span>
    </AppTooltip>
  ) : null;
  return <TnoLineCard fleetKey={item.key} index={index} title={title} revision={revision}
    active={selected} modified={dirty} disabled={disabled} onClick={enter && (() => enter(item.key))}
    overlayTitle fullVisual lineageChild={item.lineageDepth > 0} lockedBaseline={isLockedBaseline}
    actions={lockIndicator}
    visual={<div className="tno-cad-inset is-bleed">{silhouette}</div>}
    breakdown={{...breakdown, title: breakdown.title || title, statusRows, envelope}}/>;
});

/** List one rounded card per baseline or derived session file, with domain-owned silhouettes and tree lineage. @param {object} props */
export const FleetRail = memo(function FleetRail({presets = [], files = {}, selectedId, disabled = false, sessionSummaries = {},
  activeRevision, activeDesignDirty,
  onSelect, onClone, onCreateAircraft, onOpenFile, onEnterCases, getSilhouette, getBreakdown}) {
  const [query, setQuery] = useState("");
  const [domain, setDomain] = useState("");
  const railRef = useRef(null);
  useEffect(() => {
    railRef.current?.querySelector('[data-fleet-item][data-active="true"]')?.scrollIntoView({block: "nearest"});
  }, [selectedId]);
  const items = useMemo(() => fleetItems(presets, files), [presets, files]);
  const domains = useMemo(() => fleetDomains(items), [items]);
  const create = onCreateAircraft ?? onClone;
  const filter = domains.size > 1 && domains.has(domain) ? domain : "";
  const visible = useMemo(() => filterFleet(items, domains, filter, query), [items, domains, filter, query]);
  return <div ref={railRef} className="fleet-rail" data-testid="fleet-rail">
    <div className="fleet-actions">
      <Button type="button" size="sm" data-testid="fleet-create-btn" disabled={disabled || !create}
        onClick={() => create()}><Plus/>新建方案</Button>
      <Button type="button" variant="outline" size="sm" data-testid="fleet-import-btn" disabled={disabled || !onOpenFile}
        onClick={() => onOpenFile()}><FolderOpen/>导入</Button>
    </div>
    {items.length > 4 && <div className="fleet-search"><Search size={14}/>
      <Input type="search" aria-label="搜索方案或领域" placeholder="搜索方案…" value={query}
        onChange={event => setQuery(event.target.value)}/>
    </div>}
    {domains.size > 1 && <div className="tno-filters" role="group" aria-label="筛选领域">
      {[["", "全部"], ...domains].map(([id, label]) =>
        <Button type="button" variant="ghost" size="xs" key={id} data-fleet-domain={id} aria-pressed={filter === id}
          onClick={() => setDomain(id)}>{label}</Button>)}
    </div>}
    <div className="fleet-cards-list">
      {visible.map((item, i) => {
        const summary = sessionSummaries instanceof Map
          ? sessionSummaries.get(item.key) ?? sessionSummaries.get(item.sessionKey)
          : sessionSummaries[item.key] ?? sessionSummaries[item.sessionKey];
        return <FleetItem key={item.key} index={i + 1} selected={item.key === selectedId}
          {...{item, disabled, summary, activeRevision, activeDesignDirty, onSelect, onEnterCases, getSilhouette, getBreakdown}}/>;
      })}
    </div>
    {!visible.length && <p role="status">没有匹配的方案</p>}
  </div>;
});
