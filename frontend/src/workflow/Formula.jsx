import React, {useLayoutEffect, useMemo, useRef} from "react";
import {Activity, Check, Gauge} from "lucide-react";
import {nameOf, slotLabel} from "./graph";
import {formatValue, measure, reading, records} from "./values";

const mathElements = new Set("math mrow mi mn mo mtext mfrac msub msup msubsup msqrt mroot mover munder munderover mfenced mtable mtr mtd mspace mstyle mphantom".split(" "));

/** Convert a backend MathML fragment to presentation elements only. @param {Node} node @param {number} i */
function mathElement(node, i) {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent;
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
  const text = expression || source?.formula_text;
  if (!math && !text) return null;
  return <div className="math-display">{math || <math><mrow>
    {String(text).match(/[a-zA-Z_][a-zA-Z_0-9]*|\d+(?:\.\d+)?|\S/g)?.map((token, i) =>
      /^\d/.test(token) ? <mn key={i}>{token}</mn> : /^\w/.test(token) ? <mi key={i}>{token}</mi>
        : <mo key={i}>{token === "*" ? "×" : token}</mo>)}
  </mrow></math>}</div>;
}

/** Present actual grouped trace inputs, or current measured boundaries for older traces. @param {object} props */
export function InputGroups({trace, current}) {
  const groups = trace?.inputs_grouped?.length ? trace.inputs_grouped : [{group: "工况边界", items:
    [["t_skin_c", "°C"], ["t_cabin_c", "°C"], ["q_solar_w_m2", "W/m²"]].map(([name, unit]) =>
      ({name, unit, value: current?.[name], semantic_type: unit === "°C" ? "TemperatureC" : "Irradiance"}))}];
  return groups.map((group, i) => <div key={i} className="ndv-input-group">
    <p>{group.group === "resolved inputs" ? "工况输入" : group.group || group.title}</p>
    {records(group.items).map((item, j) => <div className="ndv-value-chip" key={j}>
      <Gauge size={14}/><span>{item.label || item.name}<small>{item.semantic_type || item.value_type}</small></span>
      <b>{measure(item)}</b>
    </div>)}
  </div>);
}

/** Display symbols, substitutions, outputs and every solver iteration. @param {object} props */
export function TraceDetail({trace, expression, error, pending}) {
  const symbols = records(trace?.symbols);
  const steps = records(trace?.iterations);
  const outputs = records(trace?.outputs);
  return <div className="trace-detail">
    <Formula source={trace} expression={expression}/>
    {error && <p role="alert" className="wf-error">{error}</p>}
    {pending && <p className="wf-muted">正在计算当前工况…</p>}
    {!pending && !error && !trace && <p className="wf-muted">暂无该节点的计算记录</p>}
    {outputs.length > 0 && <div className="trace-output-grid">{outputs.map((item, i) =>
      <div key={i}><span>{item.label || item.name}</span><b>{measure(item)}</b></div>)}</div>}
    {symbols.length > 0 && <table className="iteration-table"><thead><tr><th>符号</th><th>释义</th><th>单位</th></tr></thead>
      <tbody>{symbols.map((s, i) => <tr key={i}><td>{s.symbol || s.key || s.name}</td>
        <td>{s.description || s.meaning || s.label || s.value || s.name}</td><td>{s.unit || "—"}</td></tr>)}</tbody></table>}
    {trace?.substitutions?.length > 0 && <div className="wf-substitutions"><b>数值代入</b>
      {records(trace.substitutions).map((item, i) => <span key={i}>{item.name || item.symbol || item.label}
        {(item.name || item.symbol || item.label) && " = "}{measure(item)}</span>)}</div>}
    {steps.length > 0 && <table className="iteration-table"><thead><tr><th>轮次</th><th>对流系数</th><th>辐射系数</th><th>残差</th><th>状态</th></tr></thead>
      <tbody>{steps.map((row, i) => <tr key={i}><td>{row.iteration ?? row.round ?? i + 1}</td>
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
    const canvas = anchor.closest(".workflow-canvas");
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
  return <aside ref={ref} className={closing ? "wf-popover is-closing" : "wf-popover"} role="tooltip"
    onMouseEnter={onEnter} onMouseLeave={onLeave} data-testid="formula-hover">
    <header><Activity size={15}/><b>{nameOf(node)}</b><span>{stale ? "上次结果" : card?.status_text || trace?.status_summary || overlay?.subtitle}</span></header>
    <p>{card?.strategy_label || labels || trace?.strategy_title || node.type}</p>
    <Formula source={card?.formula_mathml ? card : trace || card} expression={!trace && !card && node.config?.expression}/>
    <strong>{reading(overlay, trace)}</strong>
    {metrics.map((item, i) => <div key={i}>{item.label || item.name}<b>{measure(item)}</b></div>)}
  </aside>;
}
