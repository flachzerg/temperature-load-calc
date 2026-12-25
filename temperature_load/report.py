"""Render steady thermal-load results as Word and CSV exports in memory."""

import csv
from io import StringIO
from math import fsum
from pathlib import Path
import re
from typing import Iterable, Sequence
from urllib.parse import urlsplit
from xml.etree import ElementTree as ET

from .docx_builder import (
    INVALID_XML, R, W, TableCell, add_equations, add_table, build_docx_package,
    chapter as _chapter, field as _field, paragraph as _paragraph, run as _run,
    section_break as _section_break, section_properties as _section_properties, word as _word,
)
from .formula import append_office_math, split_equation_lines
from .thermal import SolverSettings


TEMPLATE = Path(__file__).with_name("templates")
STRUCTURE = ("wall", "glazing", "partition")
OTHER = ("leakage", "anti_ice")
LOADS = (*STRUCTURE, "solar", "radiation", "personnel", "equipment", *OTHER)
CSV_COLUMNS = (
    "scenario_id", "scenario_label", "mode", "zone_id", "zone_name", "altitude_m", "ground_altitude_m",
    "flight_altitude_m", "ambient_c", "cabin_c", "skin_c", "structure_w", *(f"{load}_w" for load in LOADS),
    "other_w", "total_w", "cooling_w", "heating_w",
)
MODE_NAMES = {"ground": "地面停机状态稳态结果", "flight": "空中状态稳态结果"}
SECTION_NAMES = {
    "environment": "外界与蒙皮", "wall": "外壁与框桁", "glazing": "透明面", "partition": "隔舱壁",
    "solar": "太阳短波", "radiation": "舱内长波", "internal": "人员与设备等舱内载荷", "total": "热量汇总",
}


def generate_csv(results: list[dict]) -> str:
    """Return one CSV row per scenario and zone with explicit SI units in field names."""
    output = StringIO(newline="")
    writer = csv.writer(output)
    writer.writerow(CSV_COLUMNS)
    for case in results:
        height = case["altitude_m"]
        ground_height = height if case["mode"] == "ground" else ""
        flight_height = height if case["mode"] == "flight" else ""
        for zone in case["zones"]:
            loads = zone["loads_w"]
            writer.writerow((
                case["scenario_id"], case["label"], case["mode"], zone["zone_id"], zone["name"], height,
                ground_height, flight_height, case["ambient_c"], zone["cabin_c"], zone["skin_c"],
                fsum(loads[key] for key in STRUCTURE), *(loads[key] for key in LOADS),
                fsum(loads[key] for key in OTHER), zone["total_w"], zone["cooling_w"], zone["heating_w"],
            ))
    return output.getvalue()


def _equations(parent: ET.Element, expression: str, number: str = "") -> None:
    """Use the original report's 9071-twip numbered equation layout."""
    add_equations(parent, expression, number, col_widths=(7183, 1888))


def _add_derivation(parent: ET.Element, block: dict, *, trace: bool = False) -> None:
    """Render a titled derivation in publication order from formulas, prose, and symbols."""
    title = _paragraph(parent, block["title"], "ReportTrace" if trace else "ReportSection", bold=trace)
    reference = block.get("reference")
    if trace:
        _word(title.find(W + "pPr"), "keepNext")
        if reference:
            _run(title, f"　{reference}")
    elif reference:
        _paragraph(parent, f"依据　{reference}", "ReportTrace")
    if block.get("description"):
        _paragraph(parent, block["description"])
    _equations(parent, block["formula"], block.get("number", ""))
    for index, symbol in enumerate(block.get("symbols", [])):
        paragraph = _paragraph(parent, "式中　" if index == 0 else "　　　", "ReportTrace")
        append_office_math(paragraph, INVALID_XML.sub("�", symbol["symbol"]))
        unit = f"（{symbol['unit']}）" if "unit" in symbol else ""
        _run(paragraph, f"　{symbol['description']}{unit}")
    for step in block.get("steps", []):
        if "text" in step:
            _paragraph(parent, step["text"], "ReportTrace")
        if "equation" in step:
            _equations(parent, step["equation"], step.get("number", ""))
    if "result" in block:
        result = block["result"]
        _paragraph(parent, f"结果　{result['value']:.10g} {result['unit']}".rstrip(), "ReportTrace")


def _kw(watts: float) -> str:
    """Display signed power in the predecessor's kW reporting convention."""
    return f"{watts / 1000:.3f}"


def _table(
    parent: ET.Element, table_style: ET.Element, widths: Sequence[int],
    headers: Sequence[Sequence[str | TableCell]], rows: Iterable[Sequence[str]],
) -> None:
    """Replace the historical placeholder width with the current v1 table's grid width."""
    table_style.find(W + "tblW").set(W + "w", str(sum(widths)))
    add_table(parent, table_style, widths, headers, rows, cell_style="ReportCell")


def _contents(body: ET.Element, name: str, entries: dict[str, str]) -> None:
    """Populate the predecessor's contents page with navigation and Word page fields."""
    _paragraph(body, f"{name}稳态热载荷计算报告", "ReportTitle", bold=True)
    _paragraph(body, "目 次", "ReportTocTitle")
    for anchor, title in entries.items():
        paragraph = _paragraph(body, style="ReportTocEntry")
        _run(_word(paragraph, "hyperlink", anchor=anchor, history="1"), title)
        _word(_word(paragraph, "r"), "tab")
        _field(paragraph, f"PAGEREF {anchor} \\h")


def _results_rows(cases: Iterable[dict]) -> Iterable[dict[str, str]]:
    """Map recorded signed zone results to the reusable table's named columns."""
    for case in cases:
        for zone in case["zones"]:
            yield {
                "label": case["label"], "zone": zone["name"], "altitude": f"{case['altitude_m']:.1f}",
                "ambient": f"{case['ambient_c']:.2f}", "cabin": f"{zone['cabin_c']:.2f}", "skin": f"{zone['skin_c']:.2f}",
                **{key: _kw(zone["loads_w"][key]) for key in LOADS},
                **{key: _kw(zone[f"{key}_w"]) for key in ("total", "cooling", "heating")},
            }


def _add_results(body: ET.Element, layout: ET.Element, cases: list[dict]) -> None:
    """Add report tables for each operating mode and for aircraft-level totals."""
    if not cases:
        _paragraph(body, "本次报告无工况结果。")
        return
    template = layout.find("resultTable")
    table_style = template.find(W + "tblPr")
    groups = template.findall("group")
    columns = template.findall("group/column")
    widths = [int(column.attrib["width"]) for column in columns]
    group_headers = [TableCell(group.attrib["title"], len(group)) for group in groups]
    named_headers = [column.text for column in columns]
    _paragraph(body, "5.1 稳态计算结果", "ReportSection")
    for index, (mode, title) in enumerate(MODE_NAMES.items(), 1):
        matching = [case for case in cases if case["mode"] == mode]
        if not matching:
            continue
        _paragraph(body, f"5.1.{index} {title}", "ReportSubsection")
        _paragraph(body, f"表 {index}　{title}", "ReportCaption")
        _table(body, table_style, widths, [group_headers, named_headers],
               ([row[column.attrib["id"]] for column in columns] for row in _results_rows(matching)))

    _paragraph(body, "5.2 整机工况汇总", "ReportSection")
    _paragraph(body, "表 3　整机有符号净热载荷及制冷、加热需求", "ReportCaption")
    headers = ("工况", "地面高度 m", "飞行高度 m", "外温 °C", "净热载荷 kW", "制冷 kW", "加热 kW")
    _table(body, table_style, [2903, 1900, 1900, 1600, 1900, 1900, 1900], [headers], (
        (case["label"], str(case["altitude_m"]) if case["mode"] == "ground" else "–",
         str(case["altitude_m"]) if case["mode"] == "flight" else "–", str(case["ambient_c"]),
         _kw(case["total_w"]), _kw(case["cooling_w"]), _kw(case["heating_w"]))
        for case in cases
    ))


def _final_node_residuals(step: dict) -> Iterable[tuple[str, float]]:
    """Recompose supported node and coefficient balances from their final trace terms."""
    history = step.get("iterations")
    if not history:
        return
    end = history[-1]
    if step["id"] == "environment.skin":
        yield "蒙皮节点热流", fsum((end["convection_w"], end["solar_w"], -end["sky_w"], -end["ground_w"], -end["skin_flux_w"]))
    elif step["id"] == "radiation.receiver":
        yield "辐射接收面热流", fsum((end["skin_flux_w"], end["radiation_w"], -end["air_w"]))
    elif "residual_h_w_m2_k" in end:
        yield "气隙热流连续性", end["residual_w"]
        yield "气隙换热系数", end["h_new_w_m2_k"] - end["h_used_w_m2_k"]


def _check_result(value: float, tolerance: float, unit: str) -> tuple[str, str, str]:
    """Format a signed residual, its absolute acceptance threshold and the verdict."""
    verdict = "通过" if abs(value) <= tolerance else "超限"
    return f"{value:+.9g} {unit}", f"{tolerance:.9g} {unit}", verdict


def _node_checks(case: dict, settings: SolverSettings) -> Iterable[Sequence[str]]:
    """Find the largest absolute final residual and its origin for every node category."""
    worst: dict[str, tuple[float, str]] = {}
    for zone in case["zones"]:
        for step in zone["steps"]:
            for metric, residual in _final_node_residuals(step):
                if metric not in worst or abs(residual) > abs(worst[metric][0]):
                    worst[metric] = residual, (
                        f"{zone['zone_id']} / {step['id']}（{len(step['iterations'])} 次）"
                    )
    for metric, (tolerance, unit) in {
        "蒙皮节点热流": (settings.heat_tolerance_w, "W"),
        "辐射接收面热流": (settings.heat_tolerance_w, "W"),
        "气隙热流连续性": (settings.heat_tolerance_w, "W"),
        "气隙换热系数": (settings.h_tolerance, "W/(m²·K)"),
    }.items():
        if metric in worst:
            residual, source = worst[metric]
            yield case["label"], metric, source, *_check_result(residual, tolerance, unit)
        else:
            yield case["label"], metric, "无对应迭代", "–", "–", "–"


def _partition_checks(case: dict, partitions: list[dict], tolerance: float) -> Iterable[Sequence[str]]:
    """Check aggregate cancellation and each shared partition's opposing contributions."""
    label = case["label"]
    zones = {zone["zone_id"]: zone for zone in case["zones"]}
    net = fsum(zone["loads_w"]["partition"] for zone in zones.values())
    yield label, "各舱隔舱壁热流之和", "全部舱段", *_check_result(net, tolerance, "W")
    for partition in partitions:
        partition_id = partition["id"]
        step_id = f"partition.{partition_id}.into_zone"
        sides = (partition["from_zone"], partition["to_zone"])
        records = [
            [step["value"] for step in zones.get(zone_id, {}).get("steps", []) if step["id"] == step_id]
            for zone_id in sides
        ]
        if any(len(values) != 1 for values in records):
            yield label, "隔舱壁两侧抵消", f"{partition_id} · {' / '.join(sides)}", "–", "–", "两侧记录不完整"
            continue
        left, right = (values[0] for values in records)
        location = f"{partition_id} · {sides[0]} {left:+.9g} W / {sides[1]} {right:+.9g} W"
        yield label, "隔舱壁两侧抵消", location, *_check_result(fsum((left, right)), tolerance, "W")


def _add_result_review(body: ET.Element, layout: ET.Element, project: dict, cases: list[dict]) -> None:
    """Write trace-based heat-balance and partition-cancellation checks with limits."""
    if not cases:
        return
    inputs = {scenario["id"]: scenario for scenario_set in project["scenario_sets"] for scenario in scenario_set["scenarios"]}
    partitions = project["aircraft"].get("partitions", [])
    rows = []
    for case in cases:
        settings = SolverSettings(**inputs.get(case["scenario_id"], {}).get("solver", {}))
        rows.extend(_node_checks(case, settings))
        rows.extend(_partition_checks(case, partitions, settings.heat_tolerance_w))
    _paragraph(body, "5.3 热平衡校核", "ReportSection")
    _paragraph(body, "节点取各迭代的末次记录，按工况和类别列出绝对值最大的有符号残差。蒙皮和接收面热流按各支路重组，气隙列出热流连续性残差及换热系数更新差。")
    _paragraph(body, "表 4　热流平衡、气隙收敛与隔舱壁抵消", "ReportCaption")
    headers = ("工况", "校核项", "舱段、步骤或隔舱壁", "有符号残差", "绝对容差", "判定")
    _table(body, layout.find(f"./resultTable/{W}tblPr"), [1900, 2600, 5003, 1500, 1600, 1400], [headers], rows)
    _paragraph(body, "本批工况未关联外部数值基准。教材例题和历史结果可通过 verify-reference 独立核对。")


def _add_step(parent: ET.Element, step: dict) -> None:
    """Adapt a representative solver step to the same vertical derivation layout."""
    section = SECTION_NAMES.get(step["section"], step["section"])
    substitution = []
    for index, line in enumerate(split_equation_lines(step["substitution"])):
        key = "equation" if index == 0 or any(operator in line for operator in ("=", "≈", "≤", "≥")) else "text"
        substitution.append({key: line})
    _add_derivation(parent, {
        "title": f"{section} · {step['title']}  [{step['id']}]", "reference": step["reference"],
        "formula": step["formula"], "steps": substitution, "result": {"value": step["value"], "unit": step["unit"]},
    }, trace=True)


def _selected_steps(zone: dict) -> Iterable[dict]:
    """Pick path results and one example of each repeated intermediate equation."""
    printed: set[tuple[str, str]] = set()
    for step in zone["steps"]:
        identifier = step["id"]
        meaningful = (
            identifier.endswith((".heat", ".into_zone", ".efficiency", ".transmittance", ".parameter"))
            or step["section"] == "internal" or step.get("iterations")
            or identifier in {"environment.recovery", "environment.skin", "wall.area", "wall.total",
                              "solar.irradiance", "radiation.increment", "total.net"}
        )
        key = step["section"], step["formula"]
        if meaningful and key not in printed:
            yield step
            printed.add(key)
    if not printed and zone["steps"]:
        yield zone["steps"][-1]


def _add_calculations(body: ET.Element, cases: list[dict]) -> None:
    """Write a bounded worked example for the first available ground and flight modes."""
    for mode in MODE_NAMES:
        case = next((item for item in cases if item["mode"] == mode and item["zones"]), None)
        if case is None:
            continue
        zone = case["zones"][0]
        _paragraph(body, f"{case['label']} [{case['scenario_id']}] · {zone['name']} [{zone['zone_id']}]",
                   "ReportSection")
        for step in _selected_steps(zone):
            _add_step(body, step)


def _add_source(body: ET.Element, source: str, external_urls: dict[str, str]) -> None:
    """Display source text and link stand-alone or named absolute HTTP(S) URLs."""
    title, separator, candidate = source.rpartition(" | ")
    paragraph = _paragraph(body)
    if not candidate.startswith(("https://", "http://")) or re.search(r"\s", candidate) or INVALID_XML.search(candidate):
        _run(paragraph, source)
        return
    try:
        host = urlsplit(candidate).netloc
    except ValueError:
        # Provenance is free text, including descriptions with incomplete addresses.
        host = ""
    if not host:
        _run(paragraph, source)
        return
    if separator:
        _run(paragraph, title + separator)
    hyperlink = _word(paragraph, "hyperlink", history="1")
    hyperlink.set(R + "id", external_urls.setdefault(candidate, f"rIdSource{len(external_urls) + 1}"))
    _run(hyperlink, candidate)


def _add_inputs(body: ET.Element, project: dict, external_urls: dict[str, str]) -> None:
    """Include concise provenance and point readers to the companion reproducible input."""
    _paragraph(body, "来源与假设", "ReportSection")
    for source in project["aircraft"].get("sources", []):
        _add_source(body, source, external_urls)
    for scenario_set in project["scenario_sets"]:
        _paragraph(body, f"工况集　{scenario_set['name']}  [{scenario_set['id']}]")
        if scenario_set.get("source"):
            _add_source(body, scenario_set["source"], external_urls)
    for assumption in project["aircraft"].get("assumptions", []):
        _paragraph(body, assumption)
    _paragraph(body, "完整输入见随 CLI 导出的 project-input.json，或从工作台保存工程 JSON。")


def _add_main_body(body: ET.Element, entries: dict[str, str], project: dict, cases: list[dict]) -> None:
    """Write the historical report's scope, overview, conditions and methods sections."""
    aircraft = project["aircraft"]
    _chapter(body, entries, "scope")
    _paragraph(body, f"本报告计算{aircraft['name']}各舱段的稳态热载荷，范围随工况集和舱段输入确定。")
    _chapter(body, entries, "overview")
    _paragraph(body, f"本次计算共 {len(cases)} 个工况、{sum(len(case['zones']) for case in cases)} 个工况舱段。")
    _paragraph(body, "2.1 设计依据", "ReportSection")
    _paragraph(body, "采用《飞行器环境控制》第 3 章的适用关系及工程输入。代表公式的式号和印刷页码见附录 A，工程假设与输入来源见附录 B。")

    _chapter(body, entries, "conditions")
    _paragraph(body, "3.1 飞机及使用环境", "ReportSection")
    _paragraph(body, "各工况的高度与外温见结果表。")

    _paragraph(body, "3.2 计算舱段及输入", "ReportSection")
    for zone in aircraft["zones"]:
        name = zone.get("name") or zone["id"]
        volume = f"，容积 {zone['volume_m3']:.9g} m³" if "volume_m3" in zone else ""
        _paragraph(body, f"{name}  [{zone['id']}]{volume}。")
    for assumption in aircraft.get("assumptions", []):
        _paragraph(body, assumption)
    _paragraph(body, "3.3 制冷与加热要求", "ReportSection")
    _paragraph(body, "热量进入舱内为正。舱段净热载荷为正时需要制冷，为负时需要加热。整机净热载荷合计各舱段有符号结果，制冷和加热需求分别合计。")

    _chapter(body, entries, "method")
    _paragraph(body, "4.1 稳态热载荷计算方法", "ReportSection")
    _paragraph(body, "逐舱求外壁、透明面、隔舱壁的结构热载荷，以及短波透射、长波、人员、设备、泄漏和防冰热源。附录 A 展示代表工况的公式与数值代入。全部工况的计算步骤和迭代记录可在工作台或结果 JSON 查看。")
    _paragraph(body, "各窗沿用所属舱段的代表蒙皮温度作为外表面边界。外部蒙皮平衡的结构项采用不透明外壁、框桁与辐射接收面路径的蒙皮侧热流。")
    _paragraph(body, "舱内长波使用给定的源面温度。源面温度缺省时取代表蒙皮温度，扣除源面占用的绝热壁面积，并将源面对流和净辐射计入蒙皮平衡。接收面平衡用于求舱内对流增量。")


def _add_summary(body: ET.Element, cases: list[dict]) -> None:
    """Report peak aggregate demands over the current case set."""
    if not cases:
        _paragraph(body, "本次报告无工况结果。")
        return
    for key, label in (("cooling_w", "制冷"), ("heating_w", "加热")):
        peak = max(case[key] for case in cases)
        if peak > 0:
            labels = "、".join(f"{case['label']} [{case['scenario_id']}]" for case in cases if case[key] == peak)
            _paragraph(body, f"本批整机最大{label}需求为 {_kw(peak)} kW，对应 {labels}。")
        else:
            _paragraph(body, f"本批工况整机{label}需求均为 0 kW。")


def _package(body: ET.Element, external_urls: dict[str, str]) -> bytes:
    """Supply the original report's headers, footers, styles and source links."""
    header = ET.Element(W + "hdr")
    _paragraph(header, "稳态热载荷计算", "ReportHeader")
    index_footer = ET.Element(W + "ftr")
    _field(_paragraph(index_footer, style="ReportFooter"), "PAGE")
    footer = ET.Element(W + "ftr")
    footer_line = _paragraph(footer, "共 ", "ReportFooter")
    _field(footer_line, "NUMPAGES")
    _run(footer_line, " 页　第 ")
    _field(footer_line, "PAGE")
    _run(footer_line, " 页")

    return build_docx_package(
        body, styles_xml=(TEMPLATE / "styles.xml").read_bytes(), header_xml=header,
        index_footer_xml=index_footer, footer_xml=footer, external_urls=external_urls, legacy_part_names=True,
    )


def generate_report(project: dict, results: list[dict]) -> bytes:
    """Return a concise Word report with batch results and representative calculations."""
    layout = ET.parse(TEMPLATE / "layout.xml").getroot()
    entries = {chapter.attrib["id"]: f"{index} {chapter.text}"
               for index, chapter in enumerate(layout.findall("./outline/chapter"), 1)}
    entries.update({appendix.attrib["id"]: appendix.text for appendix in layout.findall("./outline/appendix")})
    body = ET.Element(W + "body")
    external_urls: dict[str, str] = {}
    _contents(body, project["aircraft"]["name"], entries)
    _section_break(body, layout, "index")
    _add_main_body(body, entries, project, results)
    _section_break(body, layout, "body")
    _chapter(body, entries, "results")
    _add_results(body, layout, results)
    _add_result_review(body, layout, project, results)
    _section_break(body, layout, "results")
    _chapter(body, entries, "summary")
    _add_summary(body, results)
    _chapter(body, entries, "calculations", page_break=True)
    _add_calculations(body, results)
    _chapter(body, entries, "inputs", page_break=True)
    _add_inputs(body, project, external_urls)
    body.append(_section_properties(layout, "appendices"))
    return _package(body, external_urls)


def generate_formula_document(content: dict) -> bytes:
    """Return a standalone Word document from validated agent-authored derivations."""
    layout = ET.parse(TEMPLATE / "layout.xml").getroot()
    body = ET.Element(W + "body")
    _paragraph(body, content["title"], "ReportTitle", bold=True)
    if "introduction" in content:
        _paragraph(body, content["introduction"])
    for index, derivation in enumerate(content["derivations"], 1):
        _add_derivation(body, {"number": str(index), **derivation})
    body.append(_section_properties(layout, "body"))
    return _package(body, {})
