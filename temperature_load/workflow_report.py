"""Dynamic Word OMML, offline MathML HTML, CSV, and JSON workflow exports."""

from __future__ import annotations

import csv
from html import escape
import io
import json
import tempfile
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any, Mapping
from zipfile import ZIP_DEFLATED, ZipFile

from .formula import append_office_math
from .workflow_traces import display, rendered
from .workflow_privacy import redact


WORD_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships"


def _word_tag(local_name: str) -> str:
    """Return a WordprocessingML qualified tag."""
    return f"{{{WORD_NS}}}{local_name}"


def _paragraph(parent: ET.Element, text: str) -> None:
    """Append one escaped plain-text Word paragraph."""
    paragraph = ET.SubElement(parent, _word_tag("p"))
    run = ET.SubElement(paragraph, _word_tag("r"))
    node = ET.SubElement(run, _word_tag("t"))
    node.text = text


def _formula_paragraph(parent: ET.Element, formula: str) -> None:
    """Append an editable OMML math paragraph containing formula text."""
    paragraph = ET.SubElement(parent, _word_tag("p"))
    append_office_math(paragraph, formula)


def _trace_lines(trace: Mapping[str, Any]) -> list[str]:
    """Keep all user-authored text separate from trusted formula markup."""
    return [
        f"{trace['title']} [{trace['node_id']}] | {trace['strategy_title']} ({trace['strategy_id']})",
        f"{trace['status']} | {trace['status_summary']}",
        "代入  " + "，".join(f"{entry['name']} = {display(entry)}" for entry in trace["substitutions"]),
        *(f"{e['label']}分舱  驾驶舱 {e['cockpit_w']:.12g} W，客舱 {e['cabin_w']:.12g} W"
          for e in trace["substitutions"] if "cockpit_w" in e and "cabin_w" in e),
        *(f"太阳等效面积 {e['value']:.6f} m²" for e in trace["substitutions"]
          if trace["node_type"] == "glazing.solve" and e["name"] == "solar_effective_area_m2"),
        "输出  " + "，".join(f"{entry['label']} = {display(entry)}" for entry in trace["outputs"]),
        *trace.get("warnings", []),
    ]


def generate_workflow_docx(result: Mapping[str, Any]) -> bytes:
    """Build a self-contained dynamic calculation book with OMML equations."""
    result = redact(result)
    document = ET.Element(_word_tag("document"))
    body = ET.SubElement(document, _word_tag("body"))
    _paragraph(body, f"工作流计算书 {result.get('workflow_id', '')}")
    _paragraph(body, f"工况集 {result.get('scenario_set_id', '')}，案例数 {len(result.get('cases', []))}")
    explained = set()
    for case in result.get("cases", []):
        _paragraph(body, f"{case.get('label', case.get('scenario_id', ''))}  |  状态 {case.get('status', '')}")
        _paragraph(body, f"结构 {case.get('structural_w', 0):.12g} W，驾驶舱 {case.get('cockpit_w', 0):.12g} W，"
                         f"客舱 {case.get('cabin_w', 0):.12g} W，合计 {case['total_w']:.12g} W")
        for trace in case.get("node_traces", {}).values():
            heading, *lines = _trace_lines(trace)
            _paragraph(body, heading)
            if trace["formula_notation"] not in explained:
                _formula_paragraph(body, trace["formula_notation"])
                _paragraph(body, "符号  " + "，".join(f"{item['symbol']}  {item['name']} [{item['unit']}]"
                                                    for item in trace["symbols"]))
                explained.add(trace["formula_notation"])
            for line in lines:
                _paragraph(body, line)
            iterations = trace["iterations"]
            if iterations:
                last = iterations[-1]
                _paragraph(body, f"记录 {len(iterations)} 轮，末次 ΔR = {last['delta_r']:.6g} m² K/W")
    ET.SubElement(body, _word_tag("sectPr"))
    document_xml = ET.tostring(document, encoding="utf-8", xml_declaration=True)
    content_types = b'''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>'''
    relationships = f'''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="{REL_NS}">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>'''.encode("utf-8")
    package = io.BytesIO()
    with ZipFile(package, "w", ZIP_DEFLATED) as archive:
        archive.writestr("[Content_Types].xml", content_types)
        archive.writestr("_rels/.rels", relationships)
        archive.writestr("word/document.xml", document_xml)
    return package.getvalue()


def generate_workflow_html(result: Mapping[str, Any]) -> bytes:
    """Build one offline HTML calculation book with stable node trace anchors."""
    result = redact(result)
    parts = [
        "<!doctype html><html lang=\"zh-CN\"><meta charset=\"utf-8\"><title>工作流计算书</title>",
        "<style>body{font-family:system-ui,sans-serif;margin:2rem}table{border-collapse:collapse}td,th{border:1px solid #ccd;padding:.3rem}details{margin:.5rem 0}.warning{color:#a65}</style>",
        f"<h1>工作流计算书 {escape(str(result.get('workflow_id', '')))}</h1>",
        f"<p>工况集 {escape(str(result.get('scenario_set_id', '')))}，案例数 {len(result.get('cases', []))}</p>",
    ]
    parts.append("<table><thead><tr><th>工况</th><th>结构 W</th><th>太阳 W/m²</th>"
                 "<th>驾驶舱 W</th><th>客舱 W</th><th>总热载荷 W</th><th>状态</th></tr></thead><tbody>")
    for case in result.get("cases", []):
        scenario_id = str(case.get("scenario_id", ""))
        safe_id = escape(scenario_id, quote=True)
        safe_label = escape(str(case.get("label", scenario_id)))
        parts.append(
            f'<tr data-scenario-id="{safe_id}"><td>{safe_label}</td>'
            f'<td>{case.get("structural_w", 0):.12g}</td><td>{case.get("q_solar_w_m2", 0):.12g}</td>'
            f'<td>{case.get("cockpit_w", 0):.12g}</td><td>{case.get("cabin_w", 0):.12g}</td>'
            f'<td>{case.get("total_w", 0):.12g}</td><td>{escape(str(case.get("status", "")))}</td></tr>'
        )
    parts.append("</tbody></table>")
    for case in result.get("cases", []):
        scenario_id = str(case.get("scenario_id", ""))
        safe_id = escape(scenario_id, quote=True)
        safe_label = escape(str(case.get("label", scenario_id)))
        parts.append(f'<section data-scenario-id="{safe_id}"><h2>{safe_label}</h2>')
        for node_id, trace in case.get("node_traces", {}).items():
            anchor = escape(str(trace["report_anchor"]))
            heading, *lines = _trace_lines(trace)
            parts.append(f'<details id="{anchor}" data-node-id="{escape(node_id)}" '
                         f'data-instance-id="{escape(trace["node_id"])}" data-trace-id="{escape(trace["trace_id"])}">'
                         f'<summary>{escape(heading)}</summary>')
            parts.append(rendered(trace["formula_notation"]))
            parts.extend(f'<p>{escape(line)}</p>' for line in lines)
            parts.append('<dl>' + ''.join(f'<dt>{escape(s["symbol"])}</dt><dd>{escape(s["name"])} '
                                         f'[{escape(s["unit"])}]</dd>' for s in trace["symbols"]) + '</dl>')
            if trace.get("iterations"):
                parts.append("<table><thead><tr><th>路径</th><th>迭代</th><th>h_air</th><th>h_rad</th>"
                             "<th>ΔR</th><th>接受</th></tr></thead><tbody>")
                paths = trace.get("iteration_paths") or {node_id: trace["iterations"]}
                for path, history in paths.items():
                    for row in history:
                        parts.append(f'<tr><td>{escape(path)}</td><td>{int(row["iteration"])}</td>'
                                     f'<td>{row["h_air"]:.4f}</td><td>{row["h_rad"]:.4f}</td>'
                                     f'<td>{row["delta_r"]:.2e}</td><td>{"是" if row["accepted"] else "否"}</td></tr>')
                parts.append("</tbody></table>")
            parts.append("</details>")
        parts.append("</section>")
    return ("".join(parts) + "</html>").encode("utf-8")


def generate_workflow_csv(result: Mapping[str, Any]) -> bytes:
    """Build one UTF-8 CSV row per workflow case."""
    result = redact(result)
    output = io.StringIO(newline="")
    writer = csv.writer(output, lineterminator="\n")
    fields = ("scenario_id", "label", "mode", "altitude_m", "weather", "t_skin_c", "structural_w",
              "q_solar_w_m2", "total_w", "ua_cockpit_w_k", "ua_cabin_w_k", "ua_total_w_k", "status",
              "cockpit_w", "cabin_w", "custom_w")
    extras = [node["id"] for node in result.get("workflow", {}).get("nodes", [])
              if isinstance(node, Mapping) and str(node.get("type", "")).startswith("custom.") and node.get("id")]
    writer.writerow([*fields, "strategies", "excluded", *("custom_" + key + "_w" for key in extras)])
    for case in result.get("cases", []):
        flows = {source["node_id"]: source["total_w"] for source in case.get("sankey", {}).get("sources", [])}
        excluded = [row["node_id"] for row in case.get("sankey", {}).get("excluded", [])]
        writer.writerow([*(case.get(key, "") for key in fields), json.dumps(result.get("strategy_versions", {})),
                         "|".join(excluded), *(flows.get(key, 0) for key in extras)])
    return output.getvalue().encode("utf-8-sig")


def generate_workflow_json(result: Mapping[str, Any]) -> bytes:
    """Serialize a complete workflow result with stable UTF-8 formatting."""
    return (json.dumps(redact(result), ensure_ascii=False, allow_nan=False, indent=2) + "\n").encode("utf-8")


def write_workflow_exports(project: Mapping[str, Any], result: Mapping[str, Any], target: Path) -> None:
    """Atomically create dynamic JSON, CSV, Word, HTML, and input snapshot files."""
    if target.exists():
        raise ValueError(f"Export directory already exists: {target}")
    target.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=target.parent, prefix=".workflow-") as staging:
        batch = Path(staging) / "batch"
        batch.mkdir()
        (batch / "workflow-result.json").write_bytes(generate_workflow_json(result))
        (batch / "thermal-load-results.csv").write_bytes(generate_workflow_csv(result))
        (batch / "thermal-load-calculation.html").write_bytes(generate_workflow_html(result))
        (batch / "thermal-load-report.docx").write_bytes(generate_workflow_docx(result))
        safe_project = redact({**project, "workflow": result["workflow"]} if project.get("schema_version") == 2 else project)
        (batch / "project-input.json").write_text(json.dumps(safe_project, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        batch.rename(target)
