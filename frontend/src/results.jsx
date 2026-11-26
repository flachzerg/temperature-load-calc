import React, {useEffect, useRef, useState} from "react";
import {ArrowRight, CircleHelp, Download, FileText, ThermometerSnowflake, ThermometerSun} from "lucide-react";
import {Badge} from "@/components/ui/badge";
import {Button} from "@/components/ui/button";
import {Card, CardContent, CardDescription, CardHeader, CardTitle} from "@/components/ui/card";
import {Label} from "@/components/ui/label";
import {Table, TableBody, TableCell, TableHead, TableHeader, TableRow} from "@/components/ui/table";
import {Tabs, TabsContent, TabsList, TabsTrigger} from "@/components/ui/tabs";
import {Choice, Disclosure} from "./controls";
import {METHODS, SECTION_NAMES, numeric, traceNumber} from "./model";

/** Render the escaped MathML produced from the report's shared formula parser. */
function Equation({text, formulas, label}) {
  const lines = formulas?.[text] || [{text}];
  return <div className="min-w-0 space-y-1">
    <p className="text-xs font-medium text-muted-foreground">{label}</p>
    <div className="grid min-w-0 gap-1 rounded-md bg-card px-2 py-1.5">
      {lines.map((line, index) => line.mathml
        ? <div key={index} className="math-display" data-equation-line
              dangerouslySetInnerHTML={{__html: line.mathml}} />
        : <p key={index} className="trace-note">{line.text}</p>)}
    </div>
  </div>;
}

/** Show the actual iteration table only after the reader asks to inspect it. */
function Iterations({records}) {
  const columns = [...new Set(records.flatMap((item) => Object.keys(item)))];
  return <Disclosure title="迭代记录" caption={records.length + " 次"} action="查看记录" closeAction="收起记录">
    <Table className="mt-1 font-mono text-xs">
      <TableHeader><TableRow>{columns.map((column) => <TableHead key={column}>{column}</TableHead>)}</TableRow></TableHeader>
      <TableBody>{records.map((record, index) => <TableRow key={index}>
        {columns.map((column) => <TableCell key={column}>{typeof record[column] === "number"
          ? traceNumber(record[column]) : record[column] ?? "—"}</TableCell>)}
      </TableRow>)}</TableBody>
    </Table>
  </Disclosure>;
}

/**
 * Show formulas, final substitutions and reference text for the active zone.
 * @param {object} props The zone's calculation records, visible sections and equation lookup.
 * @returns {React.JSX.Element} The step navigation and detailed calculation cards.
 */
function Trace({result, sections, formulas}) {
  const groups = sections.map((section) => [section, result.steps.filter((step) => step.section === section)])
    .filter(([, steps]) => steps.length > 0);
  const [openGroups, setOpenGroups] = useState(() => ({[groups[0]?.[0]]: true}));
  const [selectedStep, setSelectedStep] = useState("");
  const selectedNode = useRef(null);
  useEffect(() => {
    if (!selectedStep) return;
    const frame = requestAnimationFrame(() => {
      selectedNode.current?.focus({preventScroll: true});
      selectedNode.current?.scrollIntoView({block: "nearest"});
    });
    return () => cancelAnimationFrame(frame);
  }, [selectedStep, openGroups]);
  if (!groups.length) return <p className="text-sm text-muted-foreground">此工况的舱段未使用该路径。</p>;
  return <div className="grid min-w-0 gap-2">
    <div className="grid min-w-0 gap-1.5 pb-1">
      <Label htmlFor="trace-step">定位计算步骤</Label>
      <Choice id="trace-step" value={selectedStep} placeholder="选择公式或热流路径"
        options={groups.flatMap(([section, steps]) => steps.map((step) => [
          step.id, groups.length > 1 ? SECTION_NAMES[section] + " · " + step.title : step.title,
        ]))}
        onChange={(id) => {
          const section = groups.find(([, steps]) => steps.some((step) => step.id === id))[0];
          setSelectedStep(id);
          setOpenGroups((previous) => ({...previous, [section]: true}));
        }} />
    </div>
    {groups.map(([section, steps]) => <Disclosure key={section} title={SECTION_NAMES[section]}
        caption={steps.length + " 步"} action="查看过程" closeAction="收起过程" open={Boolean(openGroups[section])}
        onOpenChange={(open) => {
          setSelectedStep("");
          setOpenGroups((previous) => ({...previous, [section]: open}));
        }}>
      <div className="grid min-w-0 gap-2">
        {steps.map((step) => <article key={step.id} ref={selectedStep === step.id ? selectedNode : undefined}
          tabIndex={-1} className="grid min-w-0 scroll-mt-4 gap-2 rounded-lg border bg-muted/35 p-3" data-step-id={step.id}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-sm font-semibold">{step.title}</h4>
              <span className="rounded bg-secondary px-1.5 py-0.5 font-mono text-xs text-secondary-foreground">
                {traceNumber(step.value)} {step.unit}
              </span>
            </div>
            <Equation label="公式" text={step.formula} formulas={formulas} />
            <Equation label="数值代入" text={step.substitution} formulas={formulas} />
            <p className="text-xs text-muted-foreground">{step.reference}</p>
            {step.iterations?.length > 0 && <Iterations records={step.iterations} />}
          </article>)}
      </div>
    </Disclosure>)}
  </div>;
}

/** Select the signed outputs relevant to each calculation block. */
function methodValues(view, result) {
  const load = result.loads_w;
  return {
    environment: [["蒙皮温度", result.skin_c, "°C"], ["舱内温度", result.cabin_c, "°C"]],
    wall: [["外壁及框桁", load.wall, "W"]],
    glazing: [["透明面导热", load.glazing, "W"], ["太阳透射", load.solar, "W"]],
    floor: [["地板", load.floor, "W"], ["隔舱壁", load.partition, "W"]],
    radiation: [["舱内辐射增量", load.radiation, "W"]],
    internal: [["人员", load.personnel, "W"], ["设备", load.equipment, "W"], ["漏气", load.leakage, "W"], ["防冰", load.anti_ice, "W"]],
  }[view];
}

/**
 * Show the active case's selected method, temperature and trace beside its inputs.
 * @param {object} props The method, selected scenario and zone, results and navigation action.
 * @returns {React.JSX.Element} The selected calculation output.
 */
export function MethodResults({view, scenario, result, zone, formulas, stale, onView}) {
  return <Card id="method-results" tabIndex={-1} className="min-w-0 gap-4">
    <CardHeader>
      <CardTitle>{view === "overview" ? "当前舱段计算过程" : "当前工况计算值"}</CardTitle>
      <CardDescription data-testid="method-context">{scenario.label} · {zone.name}</CardDescription>
    </CardHeader>
    <CardContent className="grid gap-4">
      {result ? <>
        {stale && <Badge variant="outline" className="border-amber-500/45 bg-amber-50 text-amber-900">上次计算值</Badge>}
        {view !== "overview" && <dl className="grid gap-1 border-b pb-3" data-testid="method-metrics">
          {methodValues(view, result).map(([label, value, unit]) =>
            <div className="flex items-center justify-between gap-2" key={label}>
              <dt className="text-sm text-muted-foreground">{label}</dt>
              <dd className="font-mono text-base font-medium">{numeric(value)} {unit}</dd>
            </div>)}
        </dl>}
        {view === "overview" && <div className="flex flex-wrap gap-1.5" aria-label="查看各热流分项">
          {Object.entries(METHODS).filter(([, method]) => method.sections).map(([key, method]) => (
            <Button key={key} variant="outline" size="xs" onClick={() => onView(key)}>{method.label}</Button>
          ))}
        </div>}
        <Trace key={view + "." + scenario.id + "." + zone.id} result={result}
          sections={METHODS[view].sections || ["total"]} formulas={formulas} />
      </> : <p className="flex items-center gap-2 text-sm text-muted-foreground"><CircleHelp size={16} />计算本批工况后显示。</p>}
    </CardContent>
  </Card>;
}

/**
 * Display a per-case table, keeping all signed components and zone links.
 * @param {object} props The cases, whether the table is scoped to one case, and the row action.
 * @returns {React.JSX.Element} The signed load table.
 */
function ResultTable({cases, scoped, onChoose}) {
  const columns = ["工况", "舱段", "舱温 °C", "蒙皮 °C", "结构", "太阳", "舱内长波", "人员", "设备", "其他", "净热载荷", "计算过程"];
  return <Table id={scoped ? "case-table" : "result-table"}>
    <TableHeader>
      <TableRow className="bg-muted/50">
        {columns.slice(scoped ? 1 : 0).map((label, index) => <TableHead className={index < (scoped ? 1 : 2) ? "" : "text-right"} key={label}>{label}</TableHead>)}
      </TableRow>
    </TableHeader>
    <TableBody>
      {cases.flatMap((item) => item.zones.map((zone) => {
        const w = zone.loads_w;
        const structure = w.wall + w.glazing + w.floor + w.partition;
        const values = [
          numeric(zone.cabin_c, 1), numeric(zone.skin_c, 1),
          ...[structure, w.solar, w.radiation, w.personnel, w.equipment, w.leakage + w.anti_ice].map((value) => numeric(value / 1000)),
        ];
        return <TableRow key={item.scenario_id + "." + zone.zone_id}>
          {!scoped && <TableCell className="min-w-40">{item.label}<br /><small className="text-muted-foreground">{item.altitude_m} m · {item.ambient_c} °C</small></TableCell>}
          <TableCell className="font-medium">{zone.name}</TableCell>
          {values.map((value, index) => <TableCell className="text-right font-mono" key={index}>{value}</TableCell>)}
          <TableCell className={"text-right font-mono font-bold " + (zone.total_w < 0 ? "text-cyan-800" : "text-orange-800")}>
            {numeric(zone.total_w / 1000)}
          </TableCell>
          <TableCell className="text-right"><Button type="button" variant="outline" size="sm"
              aria-label={"查看计算过程 · " + item.label + " · " + zone.name}
              onClick={() => onChoose(item.scenario_id, zone.zone_id)}>查看 <ArrowRight /></Button></TableCell>
        </TableRow>;
      }))}
    </TableBody>
  </Table>;
}

/** Present selected or batch-scoped demand without changing either calculation. */
function Demand({title, value, icon: Icon, tone}) {
  return <Card className="gap-2 py-3">
    <CardHeader className="gap-0 px-4"><CardDescription className="flex items-center gap-2"><Icon className={tone} size={15} />{title}</CardDescription></CardHeader>
    <CardContent className="px-4 font-mono text-2xl font-semibold">{numeric(value / 1000)} <span className="text-xs text-muted-foreground">kW</span></CardContent>
  </Card>;
}

/**
 * Distinguish the current selected case from the full batch and its exports.
 * @param {object} props Batch and current results, row selection, and export state and action.
 * @returns {React.JSX.Element} The demand summary and result tables.
 */
export function Overview({batch, current, onChoose, onExport, exportEnabled}) {
  const [scope, setScope] = useState("case");
  const cases = batch?.cases || [];
  const cooling = scope === "case" ? current?.cooling_w : Math.max(0, ...cases.map((item) => item.cooling_w));
  const heating = scope === "case" ? current?.heating_w : Math.max(0, ...cases.map((item) => item.heating_w));
  return <div className="grid gap-4">
    <div className="grid gap-2 sm:grid-cols-2">
      <Demand title={scope === "case" ? "本工况制冷需求" : "批次制冷峰值"} value={cooling} icon={ThermometerSun} tone="text-orange-700" />
      <Demand title={scope === "case" ? "本工况加热需求" : "批次加热峰值"} value={heating} icon={ThermometerSnowflake} tone="text-cyan-700" />
    </div>
    <Card className="min-w-0 gap-4">
      <CardHeader className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <CardTitle>舱段热载荷</CardTitle>
          <CardDescription className="mt-1">单位 kW。正值表示净入舱，负值表示净出舱。</CardDescription>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" data-export="csv" disabled={!exportEnabled} onClick={() => onExport("csv")}><Download /> CSV</Button>
          <Button variant="outline" size="sm" data-export="json" disabled={!exportEnabled} onClick={() => onExport("json")}>结果 JSON</Button>
          <Button variant="outline" size="sm" data-export="html" disabled={!exportEnabled} onClick={() => onExport("html")}><FileText /> 完整计算书</Button>
          <Button size="sm" data-export="docx" disabled={!exportEnabled} onClick={() => onExport("docx")}><FileText /> 批次 Word 报告</Button>
        </div>
      </CardHeader>
      <CardContent className="min-w-0">
        <Tabs value={scope} onValueChange={setScope}>
          <TabsList aria-label="结果范围"><TabsTrigger value="case">当前工况</TabsTrigger><TabsTrigger value="batch">全部工况</TabsTrigger></TabsList>
          <TabsContent value="case">{current
            ? <ResultTable cases={[current]} scoped onChoose={onChoose} />
            : <p className="p-4 text-sm text-muted-foreground">当前工况尚无计算结果。</p>}</TabsContent>
          <TabsContent value="batch">{cases.length
            ? <ResultTable cases={cases} onChoose={onChoose} />
            : <p className="p-4 text-sm text-muted-foreground">批次尚无计算结果。</p>}</TabsContent>
        </Tabs>
      </CardContent>
    </Card>
  </div>;
}
