import React, {useEffect, useRef, useState} from "react";
import {Braces, ChevronDown, Download, FileCode2, FileText, LockKeyhole, Sheet} from "lucide-react";

export const formats = [
  ["docx", "精简报告", FileText, "thermal-load-report.docx"],
  ["html", "离线计算书", FileCode2, "thermal-load-calculation.html"],
  ["csv", "工况数据", Sheet, "thermal-load-results.csv"],
  ["json", "计算结果快照", Braces, "workflow-result.json"],
];

/** Offer quick exports scoped to the active view, including keyboard dismissal. @param {object} props */
export function ExportMenu({disabled, single, download}) {
  const [expanded, setExpanded] = useState(false);
  const trigger = useRef(null);
  useEffect(() => setExpanded(false), [disabled, single]);
  const title = single ? "导出当前工况" : "导出全量包线";
  return <div className="export-menu" onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) setExpanded(false);
  }} onKeyDown={event => {
    if (event.key === "Escape") {
      setExpanded(false);
      trigger.current.focus();
    }
  }}>
    <button ref={trigger} type="button" className="button" data-workflow-action="export" disabled={disabled}
      aria-expanded={expanded} title={title} aria-label={title} onClick={() => setExpanded(!expanded)}>
      <Download size={14}/><span>导出</span><ChevronDown size={13}/>
    </button>
    {expanded && <div className="export-menu-content">
      <b>{title}</b>
      {formats.map(([format, label, Icon]) => <button type="button" key={format} disabled={disabled}
        onClick={() => { setExpanded(false); download(format, single); }}>
        <Icon size={15}/>{format.toUpperCase()}<small>{label}</small>
      </button>)}
    </div>}
  </div>;
}

/** Choose an explicit scope for all four report formats and lock outdated results. @param {object} props */
export function Delivery({run, current, stale, busy, download}) {
  const [single, setSingle] = useState(false);
  const locked = !run || stale || busy;
  return <section className="wf-delivery" data-testid="workflow-conveyor" aria-label="导出中心">
    <header>
      <div className="delivery-scope" role="group" aria-label="导出范围">
        <button type="button" data-export-scope="case" aria-pressed={single} onClick={() => setSingle(true)}>当前工况</button>
        <button type="button" data-export-scope="envelope" aria-pressed={!single} onClick={() => setSingle(false)}>全量包线</button>
      </div>
      {locked ? <span className="delivery-lock"><LockKeyhole size={14}/>{busy ? "计算中" : stale ? "配置已变更，重算后解锁导出" : "暂无计算结果"}</span>
        : <b>{single ? current.label || current.scenario_id : run.cases.length + " 个工况"}</b>}
      <small>如需继续编辑，请使用顶栏的“保存工程 JSON”。</small>
    </header>
    <div className="delivery-formats">
      {formats.map(([format, title, Icon]) => <button key={format} type="button" className="wf-report"
        data-report-format={format} disabled={locked} onClick={() => download(format, single)}>
        <Icon size={21}/><span><b>{format.toUpperCase()}</b>{title}</span><Download size={14}/>
      </button>)}
    </div>
  </section>;
}
