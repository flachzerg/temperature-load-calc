import React, {useState} from "react";
import {BookOpen, Search, X} from "lucide-react";
import {Badge} from "@/components/ui/badge";
import {Button} from "@/components/ui/button";
import {Input} from "@/components/ui/input";
import {Popover, PopoverContent, PopoverTrigger} from "@/components/ui/popover";
import {Tooltip, TooltipContent, TooltipTrigger} from "@/components/ui/tooltip";
import {DefaultDomainSilhouette} from "./DefaultDomainSilhouette";

/** Prefer the opened document over its template and retain its switcher identity. @param {object} files */
function fileEntries(files) {
  return Object.entries(files).map(([key, file]) => {
    const preset = file.preset ?? file;
    const project = file.project ?? preset.default_project;
    return {...preset, key, title: file.label ?? preset.title ?? key, default_project: project,
      domain_id: project?.domain_id ?? preset.domain_id, schema_version: project?.schema_version ?? preset.schema_version};
  });
}

/** Summarize actual project topology, using manifest counts for definitions. @param {object} props */
function CatalogMetrics({item}) {
  const project = item.default_project;
  const nodes = project?.workflow?.nodes?.length ?? item.workflow?.nodes?.length ?? item.node_catalog?.length;
  const tables = item.entity_schemas?.length ?? (project?.model && Object.values(project.model).filter(Array.isArray).length);
  const cases = project?.scenario_sets?.reduce((n, set) => n + (set.scenarios?.length ?? 0), 0) ?? project?.scenarios?.length;
  const version = project?.schema_version ?? item.schema_version;
  return <span className="tno-catalog-metrics">
    {version != null && <b>v{version}</b>}
    {nodes != null && <span>{nodes} 节点</span>}
    {tables != null && <span>{tables} 实体表</span>}
    {cases != null && <span>{cases} 工况</span>}
  </span>;
}

/** Browse discovered manifests and session files using the same selection keys as the host. @param {object} props */
export function TnoFleetCatalog({presets = [], files = {}, selectedId, onSelect, getSilhouette, compact = false, disabled = false}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("");
  const items = [...presets, ...fileEntries(files)];
  const domains = new Map();
  for (const item of items) {
    const id = item.domain_id;
    if (id) domains.set(id, item.domain_label || item.domain_title || item.domain_name || domains.get(id) || id.replaceAll("_", " "));
  }
  const needle = query.trim().toLowerCase();
  const visible = items.filter(item => (!filter || item.domain_id === filter) &&
    [item.title, item.subtitle, item.id, item.domain_id, domains.get(item.domain_id), item.key].join(" ").toLowerCase().includes(needle));

  /** Reset filters between visits so newly opened files remain discoverable. @param {boolean} next */
  function changeOpen(next) {
    setOpen(next);
    if (next) { setQuery(""); setFilter(""); }
  }

  const trigger = <PopoverTrigger asChild><Button type="button" variant="ghost" size={compact ? "icon-xs" : "xs"}
    className="tno-catalog-trigger" data-testid="tno-fleet-catalog-trigger" aria-label="模型图谱" disabled={disabled}>
    <BookOpen/>{!compact && "图谱"}
  </Button></PopoverTrigger>;
  return <Popover open={open} onOpenChange={changeOpen}>
    {compact ? <Tooltip><TooltipTrigger asChild>{trigger}</TooltipTrigger><TooltipContent side="right">模型图谱</TooltipContent></Tooltip> : trigger}
    <PopoverContent side="right" align="start" className="tno-catalog-popover" collisionPadding={10}
      data-testid="tno-fleet-catalog" aria-label="模型图谱">
      <div className="tno-catalog-head"><BookOpen size={16}/>模型图谱
        <Button type="button" variant="ghost" size="icon-xs" aria-label="关闭图谱" onClick={() => changeOpen(false)}><X/></Button>
      </div>
      <div className="tno-catalog-search"><Search size={15}/>
        <Input type="search" placeholder="搜索模型或领域" aria-label="搜索模型或领域" value={query}
          onChange={event => setQuery(event.target.value)}/>
      </div>
      <div className="tno-filters">{[["", "全部"], ...domains].map(([id, name]) =>
        <Button type="button" variant="ghost" size="xs" key={id} data-catalog-domain={id} aria-pressed={filter === id}
          onClick={() => setFilter(id)}>{name}</Button>)}</div>
      <div className="tno-catalog-list">
        {visible.map(item => <Button type="button" variant="ghost" className="tno-catalog-item" key={item.key}
          data-catalog-preset={item.key} aria-pressed={item.key === selectedId} disabled={disabled}
          onClick={() => { if (!disabled) { onSelect(item.key); changeOpen(false); } }}>
          <span className="tno-catalog-title">{item.title || item.label || item.key}</span>
          {item.key === selectedId && <Badge variant="outline">当前</Badge>}
          <span className="tno-silhouette"><Silhouette {...{item, getSilhouette}}/></span>
          <CatalogMetrics item={item}/>
        </Button>)}
        {!visible.length && <p role="status">没有匹配的模型</p>}
      </div>
    </PopoverContent>
  </Popover>;
}

/** Defer drawing until the popover actually mounts its list. @param {object} props */
function Silhouette({item, getSilhouette}) {
  return getSilhouette?.(item) ?? <DefaultDomainSilhouette preset={item}/>;
}
