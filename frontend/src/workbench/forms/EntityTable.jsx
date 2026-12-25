import React, {useState} from "react";
import {ArrowDown, ArrowUp, ArrowUpDown, Calculator, Copy, Lock, Pencil, Plus, Ruler, Trash2} from "lucide-react";
import {Table, TableBody, TableCell, TableHead, TableHeader, TableRow} from "@/components/ui/table";
import {ScrollArea, ScrollBar} from "@/components/ui/scroll-area";
import {Button} from "@/components/ui/button";
import {FieldControl, Hint} from "./SchemaForm";
import {readBinding, writeBinding} from "./bindings";

/** Seed a legal typed value without manufacturing an entity reference. @param {object} field */
function initialValue(field) {
  if (field.default != null) return field.default;
  if (field.required === false) return null;
  if (field.type === "boolean") return false;
  if (field.type === "enum") return field.choices[0]?.value ?? field.choices[0];
  if (field.type === "string") return field.label;
  if (field.type === "entity_ref") return null;
  return Math.min(field.max ?? Infinity, Math.max(field.min ?? 0, 1));
}

/** Find declared references by target collection before deleting a stable row. @param {object} project @param {object[]} schemas @param {string} target @param {string} key */
export function referencesTo(project, schemas, target, key) {
  const references = [];
  for (const schema of schemas) {
    const fields = schema.fields.filter(f => f.type === "entity_ref" && (f.ref ?? f.entity_type ?? f.target) === target);
    const rows = schema.scope === "scenario" ? project.scenario_sets.flatMap(s => s.scenarios) : project.model[schema.id];
    for (const row of rows || []) {
      for (const field of fields) if (row[field.binding.field] === key) references.push(schema.label + " / " + row.id);
    }
  }
  return references;
}

/** Edit a variable-length collection without confusing presentation sort and persisted order. @param {object} props */
export function EntityTable({project, schema, schemas = [], scenarioSetId, disabled, onChange}) {
  const [sort, setSort] = useState(null);
  const scenario = schema.scope === "scenario";
  const rows = scenario ? project.scenario_sets.find(set => set.id === scenarioSetId).scenarios : project.model[schema.id] ?? [];
  const key = schema.key || "id";
  const ordered = sort ? [...rows].sort((a, b) => sort.direction * String(a[sort.field] ?? "").localeCompare(
    String(b[sort.field] ?? ""), "zh-CN", {numeric: true})) : rows;
  /** Apply a complete table update in one history operation. @param {object[]} next */
  function commit(next) {
    onChange(scenario ? {...project, scenario_sets: project.scenario_sets.map(set => set.id === scenarioSetId ? {...set, scenarios: next} : set)}
      : {...project, model: {...project.model, [schema.id]: next}});
  }
  /** Generate a unique key for new and duplicated rows. @param {object} [source] */
  function add(source) {
    const data = source ? structuredClone(source) : Object.fromEntries(schema.fields.map(f => [f.binding.field, initialValue(f)]));
    const prefix = (source?.[key] ?? schema.id) + "-";
    let n = 1;
    while (rows.some(row => row[key] === prefix + n)) n++;
    commit([...rows, {...data, [key]: prefix + n}]);
  }
  return <section className="wb-entities" data-entity-table={schema.id}>
    <header><h3>{schema.label} <small>{rows.length}</small></h3>
      <Hint text={"新增" + schema.label}><Button variant="outline" size="icon-xs" disabled={disabled}
        aria-label={"新增" + schema.label} onClick={() => add()}><Plus/></Button></Hint></header>
    <ScrollArea><Table>
      <TableHeader><TableRow>{schema.fields.map(field => {
        const name = field.binding.field;
        const Icon = sort?.field !== name ? ArrowUpDown : sort.direction === 1 ? ArrowUp : ArrowDown;
        return <TableHead key={name}><Button variant="ghost" size="xs" onClick={() => setSort(
          sort?.field !== name ? {field: name, direction: 1} : sort.direction === 1 ? {field: name, direction: -1} : null)}>
          {field.label} {field.unit}<Icon/></Button></TableHead>;
      })}<TableHead>操作</TableHead></TableRow></TableHeader>
      <TableBody>{ordered.map(row => {
        const rowId = row[key];
        const context = {rowId, rowKey: key, scenarioSetId};
        const refs = referencesTo(project, schemas, schema.id, rowId);
        const reason = refs.length ? "被引用 / " + refs.join("、") : scenario && rows.length === 1 ? "请保留一个工况" : "";
        return <TableRow key={rowId} data-entity-id={rowId}>{schema.fields.map(field => {
          const name = field.binding.field;
          const source = row.sources?.[name] ?? row[name + "_source"];
          const Icon = {computed: Calculator, measured: Ruler, override: Pencil}[source];
          return <TableCell key={name}><div className="wb-cell">
            {name === key ? <code>{rowId}</code> : <FieldControl field={field} project={project} disabled={disabled}
              aria-label={[schema.label, rowId, field.label].join(" ")} value={readBinding(project, field.binding, context)}
              onChange={value => onChange(writeBinding(project, field.binding, value, context))}/>}
            {Icon && <Hint text={{computed: "推导", measured: "实测", override: "指定"}[source]}><Icon size={14}/></Hint>}
          </div></TableCell>;
        })}<TableCell><div className="wb-cell">
          <Hint text="复制"><Button size="icon-xs" variant="ghost" disabled={disabled} aria-label={"复制 " + rowId}
            onClick={() => add(row)}><Copy/></Button></Hint>
          <Hint text={reason || "删除"}><span><Button size="icon-xs" variant="ghost" disabled={disabled || !!reason}
            aria-label={reason || "删除 " + rowId} onClick={() => commit(rows.filter(item => item !== row))}>
            {reason ? <Lock/> : <Trash2/>}</Button></span></Hint>
        </div></TableCell></TableRow>;
      })}</TableBody>
    </Table><ScrollBar orientation="horizontal"/></ScrollArea>
  </section>;
}
