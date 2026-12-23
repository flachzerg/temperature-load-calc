import React from "react";
import {BookOpen, ChartNoAxesCombined, Layers, PanelLeftClose, PanelLeftOpen, PanelRightClose,
  PanelRightOpen, Play, Ruler, SlidersHorizontal, SquareStack} from "lucide-react";
import {Button} from "@/components/ui/button";
import {Card, CardContent} from "@/components/ui/card";
import {Badge} from "@/components/ui/badge";
import {Separator} from "@/components/ui/separator";
import {Tabs, TabsContent, TabsList, TabsTrigger} from "@/components/ui/tabs";
import {Table, TableBody, TableCell, TableHead, TableHeader, TableRow} from "@/components/ui/table";
import {WorkflowSelect} from "../../workflow/Select";
import {TraceDetail} from "../../workflow/Formula";
import {formatValue, measure, records} from "../../workflow/values";
import {Hint, SchemaForm} from "../forms/SchemaForm";
import {EntityTable} from "../forms/EntityTable";

const editorIcons = {geometry: Ruler, layer_stack: Layers, floor: SquareStack};
const editorLabels = {geometry: "计算区域", layer_stack: "壁面层栈", floor: "地板结构"};

/** Join only unchanged input rows with matching results, retaining order and stable identities. @param {object[]} inputs @param {object[]} prior @param {object[]} results */
export function joinResults(inputs, prior, results) {
  const before = new Map(prior.map(row => [row.id, JSON.stringify(row)]));
  const byId = new Map(results.map(row => [row.scenario_id, row]));
  return inputs.map(row => {
    const result = before.get(row.id) === JSON.stringify(row) && byId.get(row.id);
    return {...row, ...result, scenario_id: row.id, pending: !result};
  });
}

/** Format only finite numeric metrics and leave categorical data as text. @param {unknown} value */
function display(value) {
  return typeof value === "number" ? formatValue(value, 3) : String(value ?? "—");
}

/** Select an operating point independently of its display name. @param {object} props */
export function GenericCases({cases, current, collapsed, onChoose, onToggle, view, project, scenarioSetId, onSwitch, busy, blueprint, embedded = false}) {
  const metric = view.metrics[0];
  const list = !collapsed && <div className="case-scroll wb-case-list">
    {project.scenario_sets.length > 1 && <WorkflowSelect value={scenarioSetId} disabled={busy} aria-label="工况集"
      options={project.scenario_sets.map(set => ({value: set.id, label: set.name || set.id}))} onChange={onSwitch}/>}
    {cases.map(row => <Button key={row.scenario_id} variant="ghost" data-case-id={row.scenario_id}
      aria-pressed={row === current} onClick={() => onChoose(row.scenario_id)}>
      <span>{display(row.label || row.scenario_id)}</span><b>{row.pending ? "待计算" : metric && display(row[metric.key]) + " " + metric.unit}</b>
    </Button>)}
  </div>;
  if (embedded) return list;
  return <aside className="workflow-case-list" aria-label="工况记录">
    <header>{!collapsed && <><b>工况</b><Badge variant="secondary">{cases.length}</Badge></>}
      <Button variant="ghost" size="icon-sm" data-testid="toggle-case-rail" aria-expanded={!collapsed}
        aria-label={collapsed ? "展开工况栏" : "收起工况栏"} onClick={onToggle}>
        {collapsed ? <PanelLeftOpen/> : <PanelLeftClose/>}
      </Button>
    </header>
    {!collapsed && blueprint && <div className="left-rail-blueprint">{blueprint}</div>}
    {list}
  </aside>;
}

/** Display current results in manifest order and keep stale values identifiable. @param {object} props */
function Metrics({view, current, stale}) {
  return <div className="wb-metrics" data-stale={stale}>
    {view.metrics.map(({key, label, unit}) => <div key={key} data-metric={key}>
      <small>{label}</small><strong>{display(current?.[key])} <small>{unit}</small></strong>
    </div>)}
  </div>;
}

/** Show the data actually passed to the selected node and the formula supplied by the run. @param {object} props */
function NodeTrace({trace, traceError, selectedNode}) {
  if (!selectedNode) return <p>请选择流程节点</p>;
  return <section id="workflow-formula-trace">
    <h3>{display(selectedNode.title || selectedNode.type)}</h3>
    {records(trace?.inputs).map((item, i) => <div className="wb-field" key={i}>
      <span>{display(item.label || item.name)}</span><b>{measure(item)}</b>
    </div>)}
    <TraceDetail trace={trace} error={traceError} pending={!trace && !traceError} formatText={display}/>
  </section>;
}

/** Share the collapsible dock between plugin editors and standard schema forms. @param {object} props */
export function GenericDomainPanels({project, catalog, resolved, current, scenarioSetId, busy, stale, onChange,
  editors = {}, tab, setTab, lastTab, trace, traceError, selectedNode, run}) {
  const view = catalog.view_projection;
  const custom = Object.keys(editors).filter(key => editors[key]);
  const tabs = custom.length ? custom.map(key => [key, editorLabels[key] || key, editorIcons[key] || SlidersHorizontal])
    : [["params", "参数", SlidersHorizontal]];
  tabs.push(["trace", "公式追踪", BookOpen], ["breakdown", "结果", ChartNoAxesCombined]);
  const active = tabs.some(([id]) => id === tab) ? tab : tabs[0][0];
  const comparison = run?.active_case_id === current?.scenario_id ? run.ab_comparison : null;
  return <aside id="workflow-sidebar-pane" className="workflow-dock wb-dock" data-testid="workflow-dock" data-expanded={!!tab}>
    {!tab ? <div className="dock-rail">
      <Button variant="ghost" size="icon-sm" data-testid="toggle-right-sidebar" aria-label="展开右侧结果栏"
        onClick={() => setTab(lastTab || active)}><PanelRightOpen/></Button>
      {tabs.map(([id, title, Icon]) => <Hint key={id} text={title}><Button size="icon-sm" variant="ghost"
        aria-label={title} data-dock-tab={id} onClick={() => setTab(id)}><Icon/></Button></Hint>)}
    </div> : <Tabs className="wb-tabs" value={active} onValueChange={setTab}>
      <div className="wb-tab-row"><TabsList aria-label="工作区">
        {tabs.map(([id, title, Icon]) => <Hint text={title} key={id}>
          <TabsTrigger data-dock-tab={id} data-entity-editor={editors[id] ? id : undefined} value={id} aria-label={title}>
            <Icon/>{active === id && title}
          </TabsTrigger>
        </Hint>)}
      </TabsList>
      <Button variant="ghost" size="icon-sm" data-testid="toggle-right-sidebar" aria-label="收起右侧结果栏" onClick={() => setTab(null)}>
        <PanelRightClose/>
      </Button></div>
      <Metrics {...{view, current, stale}}/><Separator/>
      {!custom.length && <TabsContent value="params" className="wb-tab-content">
        <SchemaForm fields={catalog.model_fields} {...{project, onChange}} disabled={busy}/>
        {catalog.entity_schemas.map(schema => <EntityTable key={schema.id} schemas={catalog.entity_schemas}
          {...{schema, project, scenarioSetId, onChange}} disabled={busy}/>)}
      </TabsContent>}
      {custom.map(key => {
        const Editor = editors[key];
        return <TabsContent key={key} value={key} className="wb-tab-content" data-editor-panel={key}>
          <Editor {...{project, catalog, resolved, busy}} activeCase={current}
            onChangeModel={model => onChange({...project, model})}/>
        </TabsContent>;
      })}
      <TabsContent value="trace" className="wb-tab-content"><NodeTrace {...{trace, traceError, selectedNode}}/></TabsContent>
      <TabsContent value="breakdown" className="wb-tab-content">
        {view.case_columns.map(col => <div className="wb-field" key={col.key}>
          <span>{col.label}</span><strong>{display(current?.[col.key])} {col.unit}</strong>
        </div>)}
        {comparison && <section><h3>A/B</h3>{[comparison.strategy_a, comparison.strategy_b].map(method =>
          <div className="wb-field" key={method.id}><span>{method.title}</span>
            <strong>{display(method[view.metrics[0]?.key])} {view.metrics[0]?.unit}</strong></div>)}</section>}
      </TabsContent>
    </Tabs>}
  </aside>;
}

/** Present all projected columns and server-selected extrema without local domain equations. @param {object} props */
export function GenericEnvelope({cases, current, run, view, onPivot, onRecalculate, busy, stale}) {
  const extremes = run?.envelope_summary?.extremes;
  return <section className="wb-envelope" data-testid="generic-envelope">
    <header><h2>包线分析</h2><Button disabled={busy} onClick={onRecalculate}><Play/>重新计算包线</Button></header>
    <div className="wb-extremes">{view.extremes.map(item => {
      const row = extremes?.[item.id];
      if (!row) return null;
      const metric = view.metrics.find(m => m.key === item.key);
      return <Card key={item.id}><CardContent>
        <small>{item.label}</small><strong>{display(row[item.key])} {metric?.unit}</strong>
        <Button variant="link" disabled={stale} onClick={() => onPivot(row.scenario_id)}>{display(row.label || row.scenario_id)}</Button>
      </CardContent></Card>;
    })}</div>
    <Table><TableHeader><TableRow><TableHead>工况</TableHead>
      {view.case_columns.map(col => <TableHead key={col.key}>{col.label} {col.unit}</TableHead>)}
    </TableRow></TableHeader>
    <TableBody>{cases.map(row => <TableRow key={row.scenario_id} data-state={current === row ? "selected" : undefined}>
      <TableCell><Button size="xs" variant="outline" onClick={() => onPivot(row.scenario_id)}>查看</Button></TableCell>
      {view.case_columns.map(col => <TableCell key={col.key}>{display(row[col.key])}</TableCell>)}
    </TableRow>)}</TableBody></Table>
  </section>;
}
