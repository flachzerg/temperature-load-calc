import React, {useState} from "react";
import {Plus} from "lucide-react";
import {Button} from "@/components/ui/button";
import {Popover, PopoverContent, PopoverTrigger} from "@/components/ui/popover";
import {measure, records} from "../../workflow/values";
import {readBinding, writeBinding} from "../forms/bindings";
import {activeSet, appendEntity, collectionRows, primaryField, stepProps} from "./productionModel";
import {DefaultDomainSilhouette} from "./DefaultDomainSilhouette";
import {TnoLineCard} from "./TnoLineCard";
import {TnoSegmentedMeter} from "./TnoSegmentedMeter";
import {TnoSlotGrid} from "./TnoSlotGrid";
import {TnoStepControl} from "./TnoStepControl";

/** Edit a single scalar through the same binding address used by the parameter form. @param {object} props */
function Quantity({project, field, context, busy, onCommitProject, testId}) {
  const props = stepProps(project, field, context);
  return <>
    <span className="tno-field-label">{props.label}</span>
    <TnoStepControl {...props} testId={testId} disabled={busy}
      onChange={value => onCommitProject(writeBinding(project, field.binding, value, context))}/>
  </>;
}

/** Show field completion and readings from the current projection without recomputing results. @param {object} props */
function ModelLine({catalog, project, current, stale, busy, onCommitProject, onNavigateEditor}) {
  const fields = catalog.model_fields;
  const field = primaryField(fields);
  const inputs = fields.map(item => ({...item, value: readBinding(project, item.binding) ?? item.default}));
  const filled = inputs.filter(item => item.value != null && item.value !== "").length;
  const metrics = (catalog.view_projection?.metrics ?? []).map(metric => ({
    label: metric.label || metric.key, value: measure({...metric, value: current?.[metric.key]}), tone: stale ? "amber" : "emerald",
  }));
  const title = catalog.model_label || "模型参数";
  const rows = inputs.map(item => ({label: item.label || item.name, value: measure(item), tone: "cyan"}));
  return <TnoLineCard index={1} title={title} testId="model" badge={filled + " / " + fields.length}
    onClick={() => onNavigateEditor?.("params")} visual={<DefaultDomainSilhouette preset={catalog}/>}
    breakdown={{title, headline: metrics[0]?.value, subtitle: stale && metrics.length ? "上次计算" : undefined,
      rows: [...rows, ...metrics.slice(1)], footer: metrics[0]}}
    controls={<>
      <TnoSegmentedMeter label="参数填写比例" ratio={filled / fields.length}/>
      {field && <Quantity {...{project, field, busy, onCommitProject}} testId="generic-model-step"/>}
    </>}/>;
}

/** Match trace inputs by stable ID and unit, without deriving an equation from the field name. @param {object} current @param {object[]} rows @param {string} key @param {object} field */
function collectionTrace(current, rows, key, field) {
  if (!field || !rows.length) return;
  const ids = new Set(rows.map(row => row[key]));
  const matches = Object.values(current?.node_traces ?? {}).map(trace => {
    const inputs = records(trace.inputs).filter(input => ids.has(input.name) && Number.isFinite(input.value)
      && (input.unit ?? "") === (field.unit ?? ""));
    return {trace, inputs: new Map(inputs.map(item => [item.name, item]))};
  }).filter(match => match.inputs.size);
  return matches.length === 1 ? matches[0] : undefined;
}

/** Bind the first active row, retaining all entries in the breakdown. @param {object} props */
function CollectionLine({index, project, schema, set, current, stale, busy, onCommitProject, onSelectNode, onNavigateEditor}) {
  const key = schema.key || "id";
  const rows = collectionRows(project, schema, set);
  const active = rows.filter(row => row.enabled !== false && row.active !== false);
  const selected = schema.scope === "scenario" ? active.find(row => row[key] === current?.scenario_id) ?? active[0] : active[0];
  const field = primaryField(schema.fields, key);
  const context = {rowKey: key, rowId: selected?.[key], scenarioSetId: set?.id};
  const match = !stale && collectionTrace(current, rows, key, field);
  const title = schema.label || schema.id;
  const count = active.length + " / " + rows.length;
  const readings = rows.map(row => {
    const input = match?.inputs?.get(row[key]);
    const label = row.name || row.label || String(row[key]);
    const value = field ? measure({...field, value: row[field.binding.field] ?? field.default}) : String(row[key]);
    return {label, value: input ? (input.value > 0 ? "+" : "") + measure(input) : value,
      detail: input ? field.label + " " + value : undefined, tone: row === selected ? "emerald" : "neutral"};
  });
  const slots = Math.max(15, Math.ceil(rows.length / 5) * 5);
  const variant = schema.scope === "scenario" ? "wave"
    : schema.fields?.some(f => f.unit === "m" || f.unit === "W/(m K)") ? "stack" : "chassis";
  return <TnoLineCard index={index} title={title} testId={schema.id} badge={count}
    onClick={() => {
      if (match?.trace?.node_id) onSelectNode?.(match.trace.node_id);
      onNavigateEditor?.("params");
    }}
    visual={<DefaultDomainSilhouette rows={rows} variant={variant}/>}
    breakdown={{title, headline: count, subtitle: field?.label, rows: readings}}
    controls={<>
      <TnoSlotGrid label={title} active={active.length} total={slots} tone="emerald"/>
      {selected && field && <Quantity {...{project, field, context, busy, onCommitProject}} testId={"generic-step-" + schema.id}/>}
    </>}/>;
}

/** Offer every declared collection and close after one immutable insert. @param {object} props */
function AddEntity({schemas, project, set, busy, onCommitProject, onNavigateEditor}) {
  const [open, setOpen] = useState(false);
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild><Button type="button" variant="ghost" className="tno-add-card" disabled={busy}
      data-testid="tno-add-entity-card" aria-label="新增实体"><Plus/></Button></PopoverTrigger>
    <PopoverContent side="right" align="end" className="tno-add-popover" aria-label="新增实体">
      <div className="tno-add-title">新增实体</div>
      <div className="tno-add-actions">{schemas.map(schema =>
        <Button type="button" variant="ghost" size="sm" data-tno-add-kind={schema.id} key={schema.id}
          disabled={busy || (schema.scope === "scenario" && !set)} onClick={() => {
            onCommitProject(appendEntity(project, schema, set));
            setOpen(false);
            onNavigateEditor?.("params");
          }}><Plus/>{schema.label || schema.id}</Button>)}</div>
    </PopoverContent>
  </Popover>;
}

/** Generate the entire fallback rail from the active manifest and document. @param {object} props */
export function GenericProductionLines({project, catalog, current, scenarioSetId, stale, busy, onCommitProject, onSelectNode, onNavigateEditor}) {
  const schemas = catalog.entity_schemas ?? [];
  const hasModel = !!catalog.model_fields?.length;
  const set = scenarioSetId !== undefined
    ? project.scenario_sets?.find(item => item.id === scenarioSetId) ?? null
    : activeSet(project, current);
  const common = {project, current, stale, busy, onCommitProject, onNavigateEditor};
  return <div className="tno-lines-stack" data-testid="generic-production-lines">
    {hasModel && <ModelLine catalog={catalog} {...common}/>}
    {schemas.map((schema, i) => <CollectionLine key={schema.id} index={i + (hasModel ? 2 : 1)}
      {...common} {...{schema, set, onSelectNode}}/>)}
    {!!schemas.length && <AddEntity {...{schemas, project, set, busy, onCommitProject, onNavigateEditor}}/>}
  </div>;
}
