import React from "react";
import {BookOpen, ChartNoAxesCombined, Layers, PanelLeftClose, PanelLeftOpen, PanelRightClose,
  PanelRightOpen, Play, Ruler, SlidersHorizontal, SquareStack} from "lucide-react";
import {Button} from "@/components/ui/button";
import {Card, CardContent} from "@/components/ui/card";
import {Badge} from "@/components/ui/badge";
import {Separator} from "@/components/ui/separator";
import {Tabs, TabsContent, TabsList, TabsTrigger} from "@/components/ui/tabs";
import {Table, TableBody, TableCell, TableHead, TableHeader, TableRow} from "@/components/ui/table";
import {TraceDetail} from "../../workflow/Formula";
import {displayLabel} from "../production/fleetModel";
import {UnifiedCaseList} from "./UnifiedCaseList";
import {safeCaseLabel} from "./normalizeCaseModel";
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

/** Format only finite numeric metrics and preserve user/domain categorical values verbatim. @param {unknown} value */
function display(value) {
  return typeof value === "number" ? formatValue(value, 3) : String(value ?? "—").replace(/\u00b7/g, " ");
}

/** Preserve the standalone rail entry point while sharing the table renderer. @param {object} props */
export function GenericCases(props) {
  const {embedded = false, collapsed, onToggle, cases} = props;
  const list = <UnifiedCaseList {...props} embedded={embedded}/>;
  if (embedded) return list;
  return <aside className="workflow-case-list" aria-label="工况记录">
    <header>{!collapsed && <><b>工况</b><Badge variant="secondary">{cases.length}</Badge></>}
      <Button variant="ghost" size="icon-sm" data-testid="toggle-case-rail" aria-expanded={!collapsed}
        aria-label={collapsed ? "展开工况栏" : "收起工况栏"} onClick={onToggle}>
        {collapsed ? <PanelLeftOpen/> : <PanelLeftClose/>}
      </Button>
    </header>
    {list}
  </aside>;
}

/** Display current results in manifest order and keep stale values identifiable. @param {object} props */
function Metrics({view, current, stale}) {
  return <div className="wb-metrics" data-stale={stale}>
    {view.metrics.map(({key, label, unit}) => <div key={key} data-metric={key}>
      <small>{displayLabel(label)}</small><strong>{display(current?.[key])} <small>{unit}</small></strong>
    </div>)}
  </div>;
}

/** Show the data actually passed to the selected node and the formula supplied by the run. @param {object} props */
function NodeTrace({trace, traceError, selectedNode}) {
  if (!selectedNode) return <p>请选择流程节点</p>;
  return <section id="workflow-formula-trace">
    <h3>{display(selectedNode.title || selectedNode.type)}</h3>
    {records(trace?.inputs).map((item, i) => <div className="wb-field" key={i}>
      <span>{display(item.label || item.name)}</span><b>{displayLabel(measure(item))}</b>
    </div>)}
    <TraceDetail trace={trace} error={traceError} pending={!trace && !traceError} formatText={display}/>
  </section>;
}

/** Share the collapsible dock between plugin editors and standard schema forms. @param {object} props */
export function GenericDomainPanels({project, catalog, resolved, current, scenarioSetId, busy, stale, onChange,
  editors = {}, tab, setTab, lastTab, trace, traceError, selectedNode, run}) {
  const view = catalog.view_projection;
  const custom = Object.keys(editors).filter(key => editors[key]);
  const tabs = custom.length ? custom.map(key => [key, editorLabels[key] || displayLabel(key), editorIcons[key] || SlidersHorizontal])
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
        {view.case_columns.filter(col => col.key !== "scenario_id").map(col => <div className="wb-field" key={col.key}>
          <span>{displayLabel(col.label)}</span><strong>{display(current?.[col.key])} {col.unit}</strong>
        </div>)}
        {comparison && <section><h3>方案对比</h3>{[comparison.strategy_a, comparison.strategy_b].map(method =>
          <div className="wb-field" key={method.id}><span>{displayLabel(method.title)}</span>
            <strong>{display(method[view.metrics[0]?.key])} {view.metrics[0]?.unit}</strong></div>)}</section>}
      </TabsContent>
    </Tabs>}
  </aside>;
}

/** Present all projected columns and server-selected extrema without local domain equations. @param {object} props */
export function GenericEnvelope({navigation, actions, packPicker, hudInStage = false, cases, current, run, view, onPivot, onRecalculate, busy, stale}) {
  const extremes = run?.envelope_summary?.extremes;
  const columns = view.case_columns.filter(col => col.key !== "scenario_id");
  const isNumericCol = col => Boolean(col.unit) || cases.some(row => typeof row?.[col.key] === "number");
  return <section className="wb-envelope" data-testid="generic-envelope" data-hud={hudInStage ? "stage" : undefined}>
    {hudInStage ? (
      <div className="wb-envelope-toolbar">
        {packPicker}
        <span className="wb-envelope-count">{cases.length} 工况</span>
        <Button size="sm" type="button" className="wb-recalc-btn" disabled={busy} onClick={onRecalculate}>
          <Play size={14}/><span>重新计算包线</span>
        </Button>
      </div>
    ) : (
      <header className="workflow-envelope-controls">
        {navigation ?? <h2>包线分析</h2>}
        <div className="workflow-envelope-middle">{packPicker}
          <Button size="sm" type="button" className="wb-recalc-btn" disabled={busy} onClick={onRecalculate}>
            <Play size={14}/><span>重新计算包线</span>
          </Button>
        </div>
        {actions}
      </header>
    )}
    <div className="wb-extremes">{view.extremes.map(item => {
      const row = extremes?.[item.id];
      if (!row) return null;
      const metric = view.metrics.find(m => m.key === item.key);
      return <Card key={item.id} className="wb-extreme-card"><CardContent className="wb-extreme-content">
        <div className="wb-extreme-meta">
          <small>{displayLabel(item.label)}</small>
          <strong>{display(row[item.key])}<span>{metric?.unit}</span></strong>
        </div>
        <Button variant="ghost" size="sm" type="button" className="wb-extreme-pivot" disabled={stale}
          onClick={() => onPivot(row.scenario_id)}>{safeCaseLabel(row)}</Button>
      </CardContent></Card>;
    })}</div>
    <div className="wb-envelope-table-wrap">
      <Table className="wb-envelope-table"><TableHeader><TableRow>
        <TableHead className="wb-col-action">操作</TableHead>
        {columns.map(col => <TableHead key={col.key} data-numeric={isNumericCol(col) || undefined}>
          {displayLabel(col.label)}{col.unit ? " " + col.unit : ""}
        </TableHead>)}
      </TableRow></TableHeader>
      <TableBody>{cases.map(row => <TableRow key={row.scenario_id} data-state={current === row ? "selected" : undefined}>
        <TableCell className="wb-col-action">
          <Button size="xs" variant="outline" type="button" className="wb-pivot-btn" onClick={() => onPivot(row.scenario_id)}>查看</Button>
        </TableCell>
        {columns.map(col => <TableCell key={col.key} data-numeric={isNumericCol(col) || undefined}>
          {display(row[col.key])}
        </TableCell>)}
      </TableRow>)}</TableBody></Table>
    </div>
  </section>;
}
