import React, {useLayoutEffect, useMemo, useRef, useState} from "react";
import {createPortal} from "react-dom";
import {Activity, Check, Gauge} from "lucide-react";
import {nameOf, slotLabel} from "./graph";
import {ariaSort, nextSingleSort, SortButton, sortRows} from "./TableSort";
import {formatValue, measure, reading, records} from "./values";

/** Clean presentation-only separators and internal step badges in older trace data. @param {unknown} value */
export function displayText(value) {
  return typeof value === "string" ? value.replace(/\u00b7/g, " ").replace(/\bn\d{2}\b/g, "")
    .replace(/\bB4\b/g, "4 框前隔板").replace(/\bB26\b/g, "26 框后隔板").trim() : value;
}

const mathElements = new Set("math mrow mi mn mo mtext mfrac msub msup msubsup msqrt mroot mover munder munderover mfenced mtable mtr mtd mspace mstyle mphantom".split(" "));

/** Convert a backend MathML fragment to presentation elements only. @param {Node} node @param {number} i */
function mathElement(node, i) {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent.replace(/\u00b7/g, "×");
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
  return <div className="math-display">{math || <math><mrow>
    {String(text).match(/[a-zA-Z_][a-zA-Z_0-9]*|\d+(?:\.\d+)?|\S/g)?.map((token, i) =>
      /^\d/.test(token) ? <mn key={i}>{token}</mn> : /^\w/.test(token) ? <mi key={i}>{token}</mi>
        : <mo key={i}>{token === "*" ? "×" : token}</mo>)}
  </mrow></math>}</div>;
}

/** Present actual grouped trace inputs, keeping loading/disabled/legacy states strictly separated. @param {object} props */
export function InputGroups({trace, current, loading = false, disabled = false}) {
  if (trace?.inputs_grouped?.length) {
    return trace.inputs_grouped.map((group, i) => <div key={i} className="ndv-input-group">
      <p>{group.group === "resolved inputs" ? "工况输入" : group.group || group.title}</p>
      {records(group.items).map((item, j) => <div className="ndv-value-chip" key={j}>
        <Gauge size={14}/><span>{displayText(item.label || item.name)}</span>
        <b>{displayText(measure(item))}</b>
      </div>)}
    </div>);
  }
  if (disabled) return <p className="wf-muted">节点已停用，运行时将跳过。</p>;
  if (loading) {
    return <div className="ndv-skeleton-list" role="status" aria-label="正在加载节点输入">
      <div className="ndv-skeleton-bar"/><div className="ndv-skeleton-bar"/><div className="ndv-skeleton-bar"/>
    </div>;
  }
  if (!trace) return <p className="wf-muted">暂无该节点的输入记录</p>;
  const groups = [{group: "工况边界", items:
    [["t_skin_c", "°C"], ["t_cabin_c", "°C"], ["q_solar_w_m2", "W/m²"]].map(([name, unit]) =>
      ({name, unit, value: current?.[name], semantic_type: unit === "°C" ? "TemperatureC" : "Irradiance"}))}];
  return groups.map((group, i) => <div key={i} className="ndv-input-group">
    <p>{group.group}</p>
    {records(group.items).map((item, j) => <div className="ndv-value-chip" key={j}>
      <Gauge size={14}/><span>{displayText(item.label || item.name)}</span>
      <b>{displayText(measure(item))}</b>
    </div>)}
  </div>);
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
    {symbols.length > 0 && <table className="iteration-table"><thead><tr>{symbolCols.map(([key, label]) => {
      const dir = symbolSort?.key === key ? symbolSort.direction : undefined;
      return <th key={key} scope="col" aria-sort={ariaSort(dir)}>
        <SortButton direction={dir} onClick={() => setSymbolSort(prev => nextSingleSort(prev, key))}>{label}</SortButton>
      </th>;
    })}</tr></thead>
      <tbody>{sortedSymbols.map((s, i) => <tr key={i}><td>{formatText(s.symbol || s.key || s.name)}</td>
        <td>{formatText(s.description || s.meaning || s.label || s.value || s.name)}</td><td>{formatText(s.unit || "—")}</td></tr>)}</tbody></table>}
    {trace?.substitutions?.length > 0 && <div className="wf-substitutions"><b>数值代入</b>
      {records(trace.substitutions).map((item, i) => <span key={i}>{formatText(item.name || item.symbol || item.label)}
        {(item.name || item.symbol || item.label) && " = "}{formatText(measure(item))}</span>)}</div>}
    {steps.length > 0 && <table className="iteration-table"><thead><tr>{stepCols.map(([key, label]) => {
      const dir = stepSort?.key === key ? stepSort.direction : undefined;
      return <th key={key} scope="col" aria-sort={ariaSort(dir)}>
        <SortButton direction={dir} onClick={() => setStepSort(prev => nextSingleSort(prev, key))}>{label}</SortButton>
      </th>;
    })}</tr></thead>
      <tbody>{sortedSteps.map((row, i) => <tr key={i}><td>{row.iteration ?? row.round ?? row._index}</td>
        <td>{formatValue(row.h_air, 3)}</td><td>{formatValue(row.h_rad, 3)}</td>
        <td>{formatValue(row.delta_r ?? row.residual_w ?? row.residual, 6)}</td>
        <td>{(row.accepted ?? row.converged) ? <Check size={14}/> : "迭代"}</td></tr>)}</tbody></table>}
  </div>;
}

/** Keep a preview adjacent to its node at screen scale, independent of canvas zoom. @param {object} props */
export function FormulaPopover({anchor, node, overlay, trace, strategies, stale, closing, onEnter, onLeave}) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const element = ref.current;
    const canvas = anchor.closest(".wf-flow-stage") || anchor.closest(".workflow-canvas");
    /** Reposition on content and viewport changes. */
    function place() {
      const rect = anchor.getBoundingClientRect();
      const leftRoom = rect.left - 20;
      const rightRoom = window.innerWidth - rect.right - 20;
      const maxWidth = Math.max(leftRoom, rightRoom);
      // On narrow displays keep the card itself completely clickable.
      const horizontal = maxWidth >= Math.min(300, window.innerWidth * .46);
      element.style.maxWidth = horizontal ? maxWidth + "px" : "calc(100vw - 16px)";
      const above = rect.top > window.innerHeight - rect.bottom;
      const bounds = canvas.getBoundingClientRect();
      const minTop = Math.max(8, bounds.top + 60);
      const maxBottom = Math.min(window.innerHeight - 8, bounds.bottom - 60);
      const contained = horizontal && maxBottom - minTop > 180;
      const available = contained ? maxBottom - minTop : horizontal ? window.innerHeight - 16
        : (above ? rect.top : window.innerHeight - rect.bottom) - 20;
      element.style.maxHeight = Math.max(80, available) + "px";
      const {offsetWidth: width, offsetHeight: height} = element;
      const left = horizontal ? (rightRoom >= width ? rect.right + 12 : rect.left - width - 12) : rect.left;
      const top = horizontal ? rect.top - height / 3 : above ? rect.top - height - 12 : rect.bottom + 12;
      element.style.left = Math.max(8, Math.min(window.innerWidth - width - 8, left)) + "px";
      const bottom = contained ? maxBottom : window.innerHeight - 8;
      element.style.top = Math.max(contained ? minTop : 8, Math.min(bottom - height, top)) + "px";
    }
    place();
    const observer = new ResizeObserver(place);
    observer.observe(element);
    observer.observe(canvas);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place);
    };
  }, [anchor]);
  const card = overlay?.hover_card;
  const labels = node.strategy_slots?.map(slot => slotLabel(slot, strategies)).join(" / ");
  const metrics = records(card?.key_metrics).slice(0, 4);
  return createPortal(<aside ref={ref} className={closing ? "wf-popover is-closing" : "wf-popover"} role="tooltip"
    onMouseEnter={onEnter} onMouseLeave={onLeave} data-testid="formula-hover">
    <header><Activity size={15}/><b>{displayText(nameOf(node))}</b><span>{stale ? "上次结果" : card?.status_text || trace?.status_summary || overlay?.subtitle}</span></header>
    <p>{card?.strategy_label || labels || trace?.strategy_title || node.type}</p>
    <Formula source={card?.formula_mathml ? card : trace || card} expression={!trace && !card && node.config?.expression}/>
    <strong>{displayText(reading(overlay, trace))}</strong>
    {metrics.map((item, i) => <div key={i}>{displayText(item.label || item.name)}<b>{displayText(measure(item))}</b></div>)}
  </aside>, document.body);
}
