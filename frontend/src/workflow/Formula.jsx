import React, {useMemo, useState} from "react";
import {Check, Gauge} from "lucide-react";
import {Table, TableBody, TableCell, TableHead, TableHeader, TableRow} from "@/design-system/index.js";
import {ariaSort, nextSingleSort, SortButton, sortRows} from "./TableSort";
import {formatValue, measure, records} from "./values";
import {MathSymbol} from "./MathSymbol";

export {MathSymbol} from "./MathSymbol";

/** Clean presentation-only separators and internal step badges in older trace data. @param {unknown} value */
export function displayText(value) {
  return typeof value === "string" ? value.replace(/[\u00b7_]|\s+[|/]\s+/g, " ").replace(/\bn\d{2}\b/g, "")
    .replace(/\bB4\b/g, "4 框前隔板").replace(/\bB26\b/g, "26 框后隔板").trim() : value;
}

const mathElements = new Set("math mrow mi mn mo mtext mfrac msub msup msubsup msqrt mroot mover munder munderover mfenced mtable mtr mtd mspace mstyle mphantom".split(" "));

/** Convert a backend MathML fragment to presentation elements only. @param {Node} node @param {number} i */
function mathElement(node, i) {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent.replace(/\u00b7/g, "×").replace(/_/g, " ");
  if (!mathElements.has(node.localName)) return null;
  const props = {key: i};
  for (const attr of ["display", "mathvariant", "stretchy", "accent", "fence"]) {
    if (node.hasAttribute(attr)) props[attr] = node.getAttribute(attr);
  }
  return React.createElement(node.localName, props, [...node.childNodes].map(mathElement));
}

/** Render native MathML, with escaped expression tokens while a draft is being calculated. @param {object} props */
export function Formula({source, expression}) {
  const html = source?.formula_mathml;
  const math = useMemo(() => {
    if (!html) return null;
    const root = new DOMParser().parseFromString(html, "application/xml").documentElement;
    if (root.localName !== "math") return null;
    const row = root.firstElementChild;
    if (root.childElementCount !== 1 || row?.localName !== "mrow") return mathElement(root, 0);
    // A comma inside a function or subscript belongs to its own nested row.
    const equations = [[]];
    for (const part of row.children) {
      if (part.localName === "mo" && part.textContent === ",") equations.push([]);
      else equations.at(-1).push(part);
    }
    return equations.map((parts, i) => <math key={i} display="block"><mrow>{parts.map(mathElement)}</mrow></math>);
  }, [html]);
  const text = (expression || source?.formula_text)?.replace(/\u00b7/g, "×");
  if (!math && !text) return null;
  return <div className="math-display">{math || <MathSymbol text={text} inline={false}/>}</div>;
}

/** Present actual grouped trace inputs, keeping loading/disabled/legacy states strictly separated. @param {object} props */
export function InputGroups({trace, current, loading = false, disabled = false}) {
  if (trace?.inputs_grouped?.length) {
    return trace.inputs_grouped.map((group, i) => <div key={i} className="ndv-input-group">
      <p>{displayText(group.group === "resolved inputs" ? "工况输入" : group.group || group.title)}</p>
      {records(group.items).map((item, j) => <div className="ndv-value-chip" key={j}>
        <Gauge size={14}/><span>{item.symbol ? <MathSymbol text={item.symbol}/> : displayText(item.label || item.name)}</span>
        <b>{displayText(measure(item))}</b>
      </div>)}
    </div>);
  }
  if (disabled) return <p className="wf-muted">已停用</p>;
  if (loading) {
    return <div className="ndv-skeleton-list" role="status" aria-label="正在加载节点输入">
      <div className="ndv-skeleton-bar"/><div className="ndv-skeleton-bar"/><div className="ndv-skeleton-bar"/>
    </div>;
  }
  if (!trace) return <p className="wf-muted">暂无该节点的输入记录</p>;
  return <p className="wf-muted">暂无该节点的分组输入记录</p>;
}

/** Display symbols, substitutions, outputs and every solver iteration. @param {object} props */
export function TraceDetail({trace, expression, error, pending, formatText = displayText}) {
  const [symbolSort, setSymbolSort] = useState(null);
  const [stepSort, setStepSort] = useState(null);
  const symbols = records(trace?.symbols);
  const steps = records(trace?.iterations);
  const outputs = records(trace?.outputs);
  const sortedSymbols = sortRows(symbols, symbolSort, {
    symbol: s => formatText(s.symbol || s.key || s.name),
    meaning: s => formatText(s.description || s.meaning || s.label || s.value || s.name),
    unit: s => formatText(s.unit || ""),
  });
  const sortedSteps = sortRows(steps.map((row, i) => ({...row, _index: i + 1})), stepSort, {
    round: row => row.iteration ?? row.round ?? row._index,
    h_air: row => row.h_air,
    h_rad: row => row.h_rad,
    residual: row => row.delta_r ?? row.residual_w ?? row.residual,
    accepted: row => Boolean(row.accepted ?? row.converged),
  });
  const symbolCols = [["symbol", "符号"], ["meaning", "释义"], ["unit", "单位"]];
  const stepCols = [["round", "轮次"], ["h_air", "对流系数"], ["h_rad", "辐射系数"], ["residual", "残差"], ["accepted", "状态"]];
  return <div className="trace-detail">
    <Formula source={trace} expression={expression}/>
    {error && <p role="alert" className="wf-error">{formatText(error)}</p>}
    {pending && !trace && <p className="wf-muted">正在计算当前工况…</p>}
    {!pending && !error && !trace && <p className="wf-muted">暂无该节点的计算记录</p>}
    {outputs.length > 0 && <div className="trace-output-grid">{outputs.map((item, i) =>
      <div key={i}><span>{formatText(item.label || item.name)}</span><b>{formatText(measure(item))}</b></div>)}</div>}
    {symbols.length > 0 && <Table className="iteration-table"><TableHeader><TableRow>{symbolCols.map(([key, label]) => {
      const dir = symbolSort?.key === key ? symbolSort.direction : undefined;
      return <TableHead key={key} scope="col" aria-sort={ariaSort(dir)}>
        <SortButton direction={dir} onClick={() => setSymbolSort(prev => nextSingleSort(prev, key))}>{label}</SortButton>
      </TableHead>;
    })}</TableRow></TableHeader>
      <TableBody>{sortedSymbols.map((s, i) => <TableRow key={i}><TableCell><MathSymbol text={s.symbol || s.key || s.name}/></TableCell>
        <TableCell>{formatText(s.description || s.meaning || s.label || s.value || s.name)}</TableCell><TableCell>{formatText(s.unit || "—")}</TableCell></TableRow>)}</TableBody></Table>}
    {trace?.substitutions?.length > 0 && <div className="wf-substitutions"><b>数值代入</b>
      {records(trace.substitutions).map((item, i) => <span key={i}><MathSymbol text={item.name || item.symbol || item.label}/>
        {(item.name || item.symbol || item.label) && " = "}{formatText(measure(item))}</span>)}</div>}
    {steps.length > 0 && <Table className="iteration-table"><TableHeader><TableRow>{stepCols.map(([key, label]) => {
      const dir = stepSort?.key === key ? stepSort.direction : undefined;
      return <TableHead key={key} scope="col" aria-sort={ariaSort(dir)}>
        <SortButton direction={dir} onClick={() => setStepSort(prev => nextSingleSort(prev, key))}>{label}</SortButton>
      </TableHead>;
    })}</TableRow></TableHeader>
      <TableBody>{sortedSteps.map((row, i) => <TableRow key={i}><TableCell>{row.iteration ?? row.round ?? row._index}</TableCell>
        <TableCell>{formatValue(row.h_air, 3)}</TableCell><TableCell>{formatValue(row.h_rad, 3)}</TableCell>
        <TableCell>{formatValue(row.delta_r ?? row.residual_w ?? row.residual, 6)}</TableCell>
        <TableCell>{(row.accepted ?? row.converged) ? <Check size={14}/> : "迭代"}</TableCell></TableRow>)}</TableBody></Table>}
  </div>;
}
