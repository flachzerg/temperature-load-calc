import {Button} from "@/components/ui/button";
import {Popover, PopoverTrigger, PopoverContent} from "@/components/ui/popover";
import {ToggleGroup, ToggleGroupItem} from "@/components/ui/toggle-group";
import React, {useState} from "react";
import {Braces, ChevronDown, Download, FileCode2, FileText, LockKeyhole, Sheet, X} from "lucide-react";
import {displayText} from "./Formula";
import {WorkflowSelect} from "./Select";

import "./delivery.css";

export const formats = [
  ["docx", "Word 工程报告", FileText, "thermal-load-report.docx", "代表工况演算、包线结果与附录 A"],
  ["html", "交互式计算书", FileCode2, "thermal-load-calculation.html", "节点公式、代入与迭代明细"],
  ["csv", "分舱包线数据表", Sheet, "thermal-load-results.csv", "结构、太阳辐射、人员、设备、分舱载荷与 UA"],
  ["json", "完整计算快照", Braces, "workflow-result.json", "全精度计算结果与生效参数"],
];

/** Select report coverage and the worked example independently. @param {object} props */
export function ExportPopover({run, current, stale, busy, download, exportFormats, generic}) {
  const [open, setOpen] = useState(false);
  const [scope, setScope] = useState("envelope");
  const [choice, setChoice] = useState("");

  const cases = run?.cases || [];
  const single = scope === "case";
  const preferred = !generic && cases.find(item => item.scenario_id === "air-ISA-6000");
  const chosen = cases.find(item => item.scenario_id === choice);
  const representativeScenarioId = single ? current?.scenario_id :
    (chosen || preferred || current || cases[0])?.scenario_id;
  const lock = busy ? "计算中，完成后可导出" : stale ? "结果已过期，请重新计算后导出" :
    !cases.length || !representativeScenarioId ? "暂无计算结果，请先开始计算" : "";
  const available = formats.filter(([id]) => !exportFormats || exportFormats.includes(id));
  const caseLabel = generic ? "代表工况" : "第 4 章典型演算工况";
  return <div className="report-export"><Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild><Button variant="ghost" size="sm" type="button" className="button" data-workflow-action="export" aria-label="报告导出">
      <Download size={15}/>报告导出<ChevronDown size={13}/>
    </Button></PopoverTrigger>
    <PopoverContent className="report-popover" align="end" aria-label="报告导出" data-testid="export-popover">
      <header><strong>报告导出</strong><Button variant="ghost" size="sm" type="button" aria-label="关闭报告导出" onClick={() => setOpen(false)}><X size={17}/></Button></header>
      {lock && <p role="status"><LockKeyhole size={14}/>{lock}</p>}
      <ToggleGroup type="single" value={scope} onValueChange={next => { if (next) setScope(next); }} className="report-scope" aria-label="导出范围">
        <ToggleGroupItem value="envelope" data-export-scope="envelope">全量包线 ({cases.length} 工况)</ToggleGroupItem>
        <ToggleGroupItem value="case" data-export-scope="case">仅当前工况</ToggleGroupItem>
      </ToggleGroup>
      <div className="report-case-field">
        <span className="report-field-label">{caseLabel}</span>
        <WorkflowSelect aria-label={caseLabel} className="report-case-select"
          disabled={single || !cases.length} value={representativeScenarioId || ""}
          options={cases.map(item => ({
            value: item.scenario_id,
            label: (displayText(item.label) || item.weather) + (item === preferred && !single ? "（模板默认）" : ""),
          }))}
          onChange={setChoice}/>
      </div>
      <div className="report-options">
        {available.map(([format, title, Icon, , detail]) => <Button variant="ghost" size="sm" key={format} type="button" className="report-option"
          data-report-format={format} disabled={Boolean(lock)} onClick={() => {
            download(format, {scope, representativeScenarioId});
            setOpen(false);
          }}>
          <Icon size={21}/><span><b>{generic ? format.toUpperCase() : title + " (." + format + ")"}</b>{!generic && <small>{detail}</small>}</span><Download size={15}/>
        </Button>)}
      </div>
    </PopoverContent>
  </Popover></div>;
}

/** Retain the original delivery entry point for embedders. @param {object} props */
export function Delivery(props) {
  return <ExportPopover {...props}/>;
}

export {ExportPopover as ExportMenu};
