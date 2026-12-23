import React, {useEffect, useRef, useState} from "react";
import {Braces, ChevronDown, Download, FileCode2, FileText, LockKeyhole, Sheet, X} from "lucide-react";
import {displayText} from "./Formula";
import {WorkflowSelect} from "./Select";
import {SlidingTabContainer} from "./TabsBar";
import "./envelope.css";

export const formats = [
  ["docx", "Word 工程报告", FileText, "thermal-load-report.docx", "代表工况演算、包线结果与附录 A"],
  ["html", "交互式计算书", FileCode2, "thermal-load-calculation.html", "节点公式、代入与迭代明细"],
  ["csv", "分舱包线数据表", Sheet, "thermal-load-results.csv", "结构 / 太阳 / 人员 / 设备 / 分舱载荷 / UA"],
  ["json", "完整计算快照", Braces, "workflow-result.json", "全精度计算结果与生效参数"],
];

/** Select report coverage and the worked example independently. @param {object} props */
export function ExportPopover({run, current, stale, busy, download}) {
  const [open, setOpen] = useState(false);
  const [scope, setScope] = useState("envelope");
  const [choice, setChoice] = useState("");
  const root = useRef(null);
  const trigger = useRef(null);
  const cases = run?.cases || [];
  const single = scope === "case";
  const preferred = cases.find(item => item.scenario_id === "air-ISA-6000");
  const chosen = cases.find(item => item.scenario_id === choice);
  const representativeScenarioId = single ? current?.scenario_id :
    (chosen || preferred || current || cases[0])?.scenario_id;
  const lock = busy ? "计算中，完成后可导出" : stale ? "结果已过期，请重新计算后导出" :
    !cases.length || !representativeScenarioId ? "暂无计算结果，请先开始计算" : "";
  useEffect(() => {
    if (!open) return;
    /** Close on outside clicks including non-focusable canvas targets, ignoring portaled select menus. @param {PointerEvent} event */
    function outside(event) {
      if (root.current?.contains(event.target) || event.target?.closest?.(".wf-select-menu")) return;
      setOpen(false);
    }
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  /** Restore keyboard focus after explicitly dismissing the panel. */
  function dismiss() {
    setOpen(false);
    trigger.current.focus();
  }

  return <div className="report-export" ref={root} onKeyDown={event => {
    if (open && event.key === "Escape") { event.stopPropagation(); dismiss(); }
  }} onBlur={event => {
    if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget) && !event.relatedTarget.closest?.(".wf-select-menu")) setOpen(false);
  }}>
    <button ref={trigger} type="button" className="button" data-workflow-action="export" aria-expanded={open}
      aria-haspopup="dialog" aria-label="报告导出" onClick={() => setOpen(!open)}>
      <Download size={15}/>报告导出<ChevronDown size={13}/>
    </button>
    {open && <section className="report-popover" role="dialog" aria-label="报告导出" data-testid="export-popover">
      <header><strong>报告导出</strong><button type="button" aria-label="关闭报告导出" onClick={dismiss}><X size={17}/></button></header>
      {lock ? <p role="status"><LockKeyhole size={14}/>{lock}</p> : <small>与当前 {cases.length} 工况最新结果同步</small>}
      <SlidingTabContainer activeKey={scope} variant="pill" className="report-scope" role="group" aria-label="导出范围">
        <button type="button" data-export-scope="envelope" aria-pressed={!single} onClick={() => setScope("envelope")}>
          全量包线 ({cases.length} 工况)
        </button>
        <button type="button" data-export-scope="case" aria-pressed={single} onClick={() => setScope("case")}>仅当前工况</button>
      </SlidingTabContainer>
      <div className="report-case-field">
        <span className="report-field-label">第 4 章典型演算工况</span>
        <WorkflowSelect aria-label="第 4 章典型演算工况" className="report-case-select"
          disabled={single || !cases.length} value={representativeScenarioId || ""}
          options={cases.map(item => ({
            value: item.scenario_id,
            label: (displayText(item.label) || item.weather) + (item === preferred && !single ? "（模板默认）" : ""),
          }))}
          onChange={setChoice}/>
      </div>
      {formats.map(([format, title, Icon, , detail]) => <button key={format} type="button" className="report-option"
        data-report-format={format} disabled={Boolean(lock)} onClick={() => {
          download(format, {scope, representativeScenarioId});
          dismiss();
        }}>
        <Icon size={21}/><span><b>{title} (.{format})</b><small>{detail}</small></span><Download size={15}/>
      </button>)}
    </section>}
  </div>;
}

/** Retain the original delivery entry point for embedders. @param {object} props */
export function Delivery(props) {
  return <ExportPopover {...props}/>;
}

export {ExportPopover as ExportMenu};
