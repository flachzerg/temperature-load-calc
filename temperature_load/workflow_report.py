"""Dynamic Word OMML, offline MathML HTML, CSV, and JSON workflow exports."""

from __future__ import annotations

import csv
from dataclasses import replace
from datetime import date
from html import escape
import io
from itertools import groupby
import json
from math import fsum
import os
import re
import struct
import tempfile
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any, Iterable, Mapping, Sequence

from .docx_builder import (
    W, TableCell, add_equations, add_figure, add_table, build_docx_package, paragraph, run, run_math_text, section_break, section_properties, word,
)
from .handoff import effective_solar_areas, solar_strategy_areas, window_geometry
from .workflow_parameters import AIR_LAMBDA, WindowOpticalParams
from .workflow_privacy import redact
from .workflow_traces import display, rendered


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


TEMPLATES = Path(__file__).with_name("templates")
ZONES = ("cockpit_w", "cabin_w")
TOTALS = (*ZONES, "total_w")
CATEGORIES = ("structural", "solar", "personnel", "equipment")
WINDOWS = {"windshield": "主风挡", "vent": "通风窗", "observation": "观察窗", "cabin": "客舱舷窗"}
ROLES = {"pilot": "驾驶员", "observer": "观察员", "student": "学员", "instructor": "教员", "resting": "休息人员"}
SOLAR_NAMES = {"side_independent": "侧向独立最严酷", "max_projection_scan_1deg": "最大投影一度扫描",
               "direct_projection": "指定太阳入射方向"}
Row = Mapping[str, Any]


def _cases(result: Row) -> list[dict]:
    """Join by ID, letting frozen ledgers override any presentation fields in the case."""
    snapshot = result.get("report_snapshot") or {}
    active = result.get("active_case_detail") or {}
    cases = []
    for case in result.get("cases", []):
        row = dict(case)
        if active and active.get("scenario_id") == case.get("scenario_id"):
            row.setdefault("node_traces", active.get("node_traces", {}))
        for key in ("physical_outputs", "applied_contributions", "excluded", "final_totals"):
            ledger = snapshot.get(key, {})
            if case.get("scenario_id") in ledger:
                row[key] = ledger[case["scenario_id"]]
        row.update(row.get("final_totals", {}))
        cases.append(row)
    return cases


def _applied(case: Row, category: str, column: str = "total_w") -> float:
    """Prefer directed graph contributions, retaining older split and scalar exports."""
    ledger = case.get("applied_contributions", {}).get(category, {})
    if column in ledger:
        return ledger[column]
    value = case.get(category + "_w", 0)
    split = case.get(category + "_by_zone_w", value)
    if isinstance(split, Mapping):
        if column == "total_w":
            return sum(split.get(zone, 0) for zone in ("cockpit", "cabin"))
        return split.get(column.removesuffix("_w"), 0)
    return value if column == "total_w" else case.get(category + "_" + column, 0)


def _number(value: float | None, digits: int = 1) -> str:
    """Represent undefined conductance separately from a genuine zero."""
    return "/" if value is None else f"{value:.{digits}f}"


def _input_number(value: float) -> str:
    """Keep fractional input precision while displaying integral heights without a decimal."""
    return str(value).removesuffix(".0")


def _public_case_text(case: Row, field: str) -> str:
    """Reject standalone identifiers in imported labels without matching A inside ISA."""
    value = (case.get(field) or "").strip()
    identifier = case.get("scenario_id")
    if identifier and re.search(rf"(?<![a-zA-Z0-9_]){re.escape(identifier)}(?![a-zA-Z0-9_])", value):
        return ""
    return value


_TEX_SYMBOL_MAP: tuple[tuple[str, str], ...] = (
    (r"\Delta", "Δ"),
    (r"\eta", "η"),
    (r"\sigma", "σ"),
    (r"\varepsilon", "ε"),
    (r"\epsilon", "ε"),
    (r"\alpha", "α"),
    (r"\gamma", "γ"),
    (r"\tau", "τ"),
    (r"\lambda", "λ"),
    (r"\delta", "δ"),
    (r"\sum", "Σ"),
    (r"\Phi", "Φ"),
)


def _clean_symbol_text(symbol: Any) -> str:
    """Convert LaTeX symbol notation to crisp prose text without raw TeX macros."""
    raw = str(symbol or "").strip()
    if not raw:
        return ""
    text = re.sub(r"\\(?:mathrm|text|operatorname)\{([^{}]*)\}", r"\1", raw)
    for macro, replacement in _TEX_SYMBOL_MAP:
        text = text.replace(macro + " ", replacement).replace(macro, replacement)
    text = re.sub(r"_\{([^{}]+)\}", r"_\1", text)
    text = re.sub(r"\^\{([^{}]+)\}", r"^\1", text)
    return text.replace("{", "").replace("}", "").strip()


def _collect_symbol_entries(symbols: Any) -> list[tuple[str, str, str]]:
    """Return deduplicated (symbol, description, unit) tuples preserving clean structured boundaries."""
    if not isinstance(symbols, Sequence):
        return []
    seen: set[tuple[str, str]] = set()
    entries: list[tuple[str, str, str]] = []
    for item in symbols:
        if not isinstance(item, Mapping):
            continue
        sym = _clean_symbol_text(item.get("symbol", ""))
        desc = str(item.get("name") or item.get("description", "")).strip()
        unit = str(item.get("unit", "")).strip()
        if not sym and not desc:
            continue
        key = (sym, desc)
        if key in seen:
            continue
        seen.add(key)
        entries.append((sym, desc, unit))
    return entries


def _format_symbols_legend(symbols: Iterable[Mapping[str, Any]]) -> str:
    """Deduplicate symbol definitions and omit empty brackets for dimensionless quantities."""
    entries: list[str] = []
    for sym, desc, unit in _collect_symbol_entries(list(symbols) if not isinstance(symbols, Sequence) else symbols):
        entry = f"{sym} {desc}".strip() if sym and desc else (sym or desc)
        if unit:
            entry += f" [{unit}]"
        entries.append(entry)
    return "，".join(entries)


_UNIT_NBSP_RE = re.compile(r"(\d)[ \t]+(m³|m3|m²|m2|mm|km/h|m/s|kg/s|kPa|kW|kt|°C|℃|m|W|K|Pa)(?![A-Za-z0-9_-])")
_MACH_NBSP_RE = re.compile(r"(?<![A-Za-z0-9_])(Ma)[ \t]+(\d)")
_INLINE_NEG_RE = re.compile(r"(?<=[ \t])-(?=\d)")


def _bind_unit_nbsp(text: str) -> str:
    """Bind numeric values to adjacent physical units (and inline signs / Ma numbers) without collapsing newlines."""
    out = _UNIT_NBSP_RE.sub("\\1\u00a0\\2", text)
    out = _MACH_NBSP_RE.sub("\\1\u00a0\\2", out)
    return _INLINE_NEG_RE.sub("\u2011", out)


def _bind_cell_nbsp(cell: str | TableCell) -> str | TableCell:
    """Apply unit non-breaking-space binding while preserving TableCell span/merge/style metadata."""
    if isinstance(cell, TableCell):
        return replace(cell, text=_bind_unit_nbsp(cell.text))
    if isinstance(cell, str):
        return _bind_unit_nbsp(cell)
    raise TypeError(f"Expected str or TableCell, got {type(cell).__name__}")


def _format_trace_value(value: Any, unit: str = "") -> str:
    """Format numeric trace inputs/outputs cleanly without raw float noise."""
    if isinstance(value, bool) or value is None:
        return "/"
    if isinstance(value, (int, float)):
        if isinstance(value, int):
            num = str(value)
        elif abs(value) >= 1000 or (0 < abs(value) < 0.01):
            num = f"{value:.2f}" if abs(value) >= 1 else f"{value:.4g}"
        else:
            num = f"{value:.2f}".rstrip("0").rstrip(".") if abs(value) >= 1 else f"{value:.4g}"
        return f"{num} {unit}".strip() if unit else num
    return f"{value} {unit}".strip() if unit else str(value)


def _weather(case: Row) -> str:
    """Use a readable fallback if a legacy import provides no public weather name."""
    scenario = case.get("scenario") if isinstance(case.get("scenario"), Mapping) else {}
    raw = _public_case_text(case, "weather")
    if raw:
        return raw
    if scenario:
        return _public_case_text({"weather": scenario.get("weather"), "scenario_id": case.get("scenario_id")}, "weather") or "自定义天气"
    return "自定义天气"


def _case_label(case: Row) -> str:
    """Describe the current operating point even when its saved label is stale or absent."""
    scenario = case.get("scenario") if isinstance(case.get("scenario"), Mapping) else {}
    label = _public_case_text(case, "label")
    if not label and scenario:
        label = _public_case_text({"label": scenario.get("label"), "scenario_id": case.get("scenario_id")}, "label")
    mode_raw = case.get("mode") if case.get("mode") in ("ground", "flight") else scenario.get("mode")
    alt_raw = case.get("altitude_m") if case.get("altitude_m") is not None else scenario.get("altitude_m")
    if mode_raw in ("ground", "flight") and alt_raw is not None:
        mode = "地面" if mode_raw == "ground" else "空中"
        height = _input_number(alt_raw)
        if not label or "|" in label or "·" in label:
            return f"{mode} {_weather(case)}，{height} m"
    if label:
        return re.sub(r"\s*[|·]\s*", " ", label).strip()
    return "未命名工况"


def _worked_heading(case: Row) -> str:
    """Use the reference wording with the actual representative height, mode and weather."""
    mode = "地面" if case["mode"] == "ground" else "巡航"
    weather = _weather(case)
    if weather == "ISA":
        weather = "ISA 标准天"
    return f"4　计算过程（{_input_number(case['altitude_m'])} m {mode}，{weather}）"


def _ua(case: Row) -> list[str]:
    """Use the three original quotients, including their independent rounding."""
    physical = case["physical_outputs"]
    return [_number(physical[f"ua_{zone}_w_k"]) for zone in ("cockpit", "cabin", "total")]


def _equation(body: ET.Element, expression: str, number: str = "") -> None:
    """Keep each editable expression beside its reserved, right-aligned label."""
    add_equations(body, expression, number, style="HandoffMath", number_style="Normal", force_table=True)


def _traces(body: ET.Element, cases: Iterable[Row], hidden: set[str], *, extended: bool = False) -> None:
    """Print the node book or only the public nodes explaining a nonstandard balance."""
    explained = set()
    for case in cases:
        if not extended:
            paragraph(body, f"{_case_label(case)}  {case.get('status', '')}", "HandoffSection")
            paragraph(body, f"结构 {case.get('structural_w', 0):.12g} W，驾驶舱 {case.get('cockpit_w', 0):.12g} W，"
                      f"客舱 {case.get('cabin_w', 0):.12g} W，合计 {case.get('total_w', 0):.12g} W", "HandoffBody")
        for key, trace in case.get("node_traces", {}).items():
            if key in hidden or trace.get("visibility") == "redacted":
                continue
            kind = trace.get("node_type", "")
            if extended and not (kind.startswith(("custom.", "transform.")) or
                                 kind in {"loads.total_balance", "loads.ua"} or trace.get("local_boundary_modified")):
                continue
            if {"strategy_title", "strategy_id", "node_id", "node_type", "title", "status",
                    "status_summary", "substitutions", "outputs"} <= trace.keys():
                heading, *lines = _trace_lines(trace)
            else:
                heading, lines = trace.get("title", key), trace.get("warnings", [])
            formula = trace.get("formula_notation") or trace.get("formula_text")
            show_formula = bool(formula and formula not in explained)
            iterations = trace.get("iterations")
            has_iter = bool(iterations and "delta_r" in iterations[-1])
            if not show_formula and not lines and not has_iter:
                continue
            paragraph(body, heading, "HandoffSubsection")
            if show_formula:
                _equation(body, formula)
                symbols = _format_symbols_legend(trace.get("symbols", []))
                if symbols:
                    paragraph(body, "式中　" + symbols, "HandoffNote")
                explained.add(formula)
            for line in lines:
                paragraph(body, line, "HandoffNote")
            if has_iter:
                paragraph(body, f"记录 {len(iterations)} 轮，末次 ΔR = {iterations[-1]['delta_r']:.6g} m²·K/W", "HandoffNote")


class _DeliveryReport:
    """Compose a scoped handoff report from the public snapshot and one worked case."""

    def __init__(self, body: ET.Element, layout: ET.Element, result: Row, cases: list[dict], hidden: set[str],
                 *, blueprint_png: bytes | None = None, blueprint_iso_png: bytes | None = None) -> None:
        """Resolve the example independently of the envelope and retain only public inputs."""
        self.body, self.layout, self.cases, self.hidden = body, layout, cases, hidden
        self.blueprint_png = blueprint_png
        self.blueprint_iso_png = blueprint_iso_png
        snapshot = result["report_snapshot"]
        self.params = snapshot["effective_parameters_snapshot"]
        by_id = {case["scenario_id"]: case for case in cases}
        requested = result.get("representative_scenario_id") or snapshot.get("representative_scenario_id")
        self.example = (by_id.get(requested) or by_id.get("air-ISA-6000") or
                        by_id.get(result.get("active_case_id")) or cases[0])
        self.details = (snapshot["representative_details"] if self.example["scenario_id"] == snapshot.get("representative_scenario_id")
                        else self.example["detail_breakdown"])
        self.strategies = self.params["strategies"]
        solar = self.strategies["solar.effective_area"]
        self.sun = SOLAR_NAMES.get(solar, "自定义太阳投影")
        self.thickness = f"{self.params['wall']['nominal_thickness_m'] * 1000:g} mm"
        nodes = result.get("workflow", {}).get("nodes", [])
        glazing = next((n for n in nodes if n["type"] == "glazing.solve"), {})
        self.private_sun = glazing.get("id") in hidden
        self.glazing_enabled = glazing.get("enabled", True)
        if self.private_sun:
            self.sun = "非公开太阳投影策略"
        elif not self.glazing_enabled:
            self.sun = "未启用太阳投影"
        self.equipment = (any(n["type"] == "loads.equipment" and n.get("enabled", True) for n in nodes)
                          or any(s["category"] == "equipment" for c in cases for s in c["sankey"]["sources"]))
        self.extended = (any(n["type"].startswith(("custom.", "transform.")) for n in nodes)
                         or any(e["node_id"] != "n22" or self.equipment for c in cases for e in c["excluded"]))
        self.table_style = layout.find(f"tableStyle/{W}tblPr")

    def line(self, text: str, style: str = "Body", *, page: bool = False) -> None:
        """Add one paragraph in the dedicated handoff style family."""
        paragraph(self.body, text, "Handoff" + style, page_break=page)

    def table(self, caption: str, headers: Sequence[str], rows: Iterable[Sequence[str]],
              widths: Sequence[int]) -> None:
        """Add a caption and fixed grid with a repeating header."""
        self.line(caption, "Caption")
        add_table(self.body, self.table_style, widths, [headers], rows)

    def cover_sun(self) -> str:
        """Describe the solved public direction, never a private node's configuration."""
        solar = self.strategies["solar.effective_area"]
        direction = self.example["solar_effective_area_m2"].get("direction")
        if self.private_sun or not direction or not self.glazing_enabled:
            return self.sun
        if solar == "side_independent":
            return "太阳侧向独立最严酷，驾驶舱顶照、客舱侧照"
        if solar not in ("max_projection_scan_1deg", "direct_projection"):
            return self.sun
        name = "太阳最大投影" if solar == "max_projection_scan_1deg" else "指定太阳入射方向"
        azimuth, elevation = direction
        return f"{name} α={_input_number(azimuth)}°、γ={_input_number(elevation)}°"

    def build(self) -> None:
        """Lay out the three sections with the delivery report's three-line cover."""
        cover = paragraph(self.body, "座舱蒙皮外壁结构热载荷计算报告", "HandoffCoverTitle")
        word(cover.find(W + "pPr"), "spacing", before="4200", after="480")
        self.line(f"隔热层加厚版（全机隔热层 {self.thickness}，{self.cover_sun()}）", "CoverSubtitle")
        self.line(date.today().strftime("%Y 年 %m 月"), "CoverDate")
        self.line("1　概述", "Chapter", page=True)
        ground = sum(c["mode"] == "ground" for c in self.cases)
        self.line(f"本次计算共 {len(self.cases)} 个工况，地面 {ground} 个，飞行 {len(self.cases) - ground} 个。"
                  "驾驶舱与客舱分别汇总，正值表示舱内得热，负值表示向外散热。")
        self.line("结构热流包括净蒙皮、隔框、长桁、气密地板、端隔板与透明面导热。"
                  "太阳透射、人员显热和设备功率按工作流连接关系计入热平衡。等效热导 UA 只采用结构支路。")
        self.inputs()
        self.methods()
        self.worked()
        section_break(self.body, self.layout, "body")
        self.results()
        section_break(self.body, self.layout, "results")
        self.conclusion()
        self.appendix()
        self.body.append(section_properties(self.layout, "appendix"))

    def inputs(self) -> None:
        """Document geometry, thermal inputs and sources with their effective SI values."""
        p = self.params
        wall, conv, floor, stringer = (p[k] for k in ("wall", "convection", "floor", "stringer"))
        self.line("2　输入数据", "Chapter")
        self.line("2.1　舱段与面积", "Section")
        self.table("表 2-1　舱段几何", ["舱段", "长度 mm", "蒙皮面积 m²", "长桁数", "桁长 m", "交叉数"],
                   ([f"{s['id']} {s['name']}", f"{s['length_m']*1000:g}", f"{s['area_m2']:g}",
                     str(s["stringer_count"]), f"{s['stringer_length_m']:g}", str(s["crossings"])]
                    for s in p["segments"]), [3058, 1200, 1600, 900, 1200, 1000])
        self.line("2.2　分带与隔热层", "Section")
        self.line(f"名义隔热厚度 {self.thickness}。按壁板腔深与所选厚度策略确定各路径实际厚度。")
        self.table("表 2-2　分带隔热层与间距", ["舱段 / 分带", "份额 %", "壁板腔深 mm", "隔热层 mm", "气隙 mm", "净面积 m²"],
                   ([f"{b['segment_id']} {b['band_label']}", f"{100*b['share']:.3f}", f"{b['clearance_m']*1000:g}",
                     f"{b['insulation_eff_m']*1000:g}", f"{b['gap_m']*1000:g}", f"{b['area_m2']:.5f}"]
                    for b in self.details.get("skin_bands", [])), [2358, 1100, 1250, 1500, 1250, 1500])
        self.line("2.3　气密地板构造", "Section")
        self.line(f"板宽 {floor['width_m']:g} m，长 {floor['length_m']:g} m，厚 {floor['plate_thickness_m']*1000:g} mm。"
                  f"翼盒侧串联 {floor['cavity_count']} 个空腔。纵向布置 {floor['beam_count']} 根桁，"
                  f"桁高 {floor['beam_height_m']*1000:g} mm，厚 {floor['beam_thickness_m']*1000:g} mm，"
                  f"间距 {floor['beam_spacing_m']*1000:g} mm。")
        self.line("2.4　发射率", "Section")
        self.table("表 2-3　各处发射率", ["位置", "发射率", "取值说明"],
                   [["墙内气隙外侧", str(conv["wall_hot_emissivity"]), "单面灰体"],
                    ["墙内气隙内侧", str(conv["wall_cold_emissivity"]), "与外侧组合计算辐射交换"],
                    ["翼盒空腔", str(conv["wingbox_effective_emissivity"]), "直接采用有效值"]], [2500, 1458, 5000])
        self.line("2.5　材料与飞行参数", "Section")
        self.table("表 2-4　材料与飞行参数", ["参数", "取值", "单位"],
                   [["蒙皮厚度", f"{1000*wall['skin_thickness_m']:g}", "mm"],
                    ["内饰板厚度", f"{1000*wall['liner_thickness_m']:g}", "mm"],
                    ["外侧空气层厚度", f"{1000*wall['skin_gap_thickness_m']:g}", "mm"],
                    ["外侧空气层辐射系数", str(wall["skin_gap_radiation_h"]), "W/(m²·K)"],
                    ["舱内对流系数", str(conv["inside_convection_w_m2_k"]), "W/(m²·K)"],
                    ["舱内流速", str(conv["inside_air_speed_m_s"]), "m/s"],
                    ["飞行增压压差", str(p["delta_p_pa"]), "Pa"],
                    ["飞行马赫数", "、".join(f"{m:g}" for m in sorted({c["mach"] for c in self.cases if c["mach"] is not None})) or "/", "1"]],
                   [2900, 4158, 1900])
        self.line("2.6　物性与取值依据", "Section")
        self.table("表 2-5　材料物性取值与来源", ["部件", "λ  W/(m·K)", "取值依据"],
                   [[label, str(value), source] for label, value, source in (
                       ("隔热层", wall["conductivity_w_m_k"], "工程隔热层材料参数，按有效厚度求热阻"),
                       ("蒙皮与隔框", wall["skin_lambda"], "共用蒙皮金属导热系数"),
                       ("内饰板", wall["liner_lambda"], "内饰板串联热阻"),
                       ("长桁", stringer["conductivity"], "长桁截面材料参数"),
                       ("气密地板", floor["plate_lambda"], "地板金属板参数"),
                       ("B4 端隔板", p["b4"]["plate_lambda"], "前隔板板材参数"),
                       ("B26 端隔板", p["b26"]["plate_lambda"], "后隔板板材参数"),
                       ("空气", AIR_LAMBDA, "气隙自然对流关联式的常物性近似"))], [2000, 1800, 5158])
        self.line("2.7　透明面", "Section")
        self.table("表 2-6　透明面面积与传热系数", ["窗组", "片数", "单片 m²", "总面积 m²", "U  W/(m²·K)"],
                   ([WINDOWS[w["id"]], str(w["count"]), str(w["area_m2"]), f"{w['area_m2']*w['count']:g}",
                     str(w["u_w_m2_k"])] for w in p["glazing_conduction"]), [1958, 1050, 1850, 1900, 2200])
        self.line("2.8　逐框几何与长桁", "Section")
        self.line(f"框根宽 {p['frame_root_width_m']*1000:g} mm，桁根宽 {p['stringer_root_width_m']*1000:g} mm。"
                  f"长桁高 {stringer['height_m']*1000:g} mm，厚 {stringer['thickness_m']*1000:g} mm。"
                  "根部占位按全周扣除，肋片长度另按窗区和半周框折减。")
        self.table("表 2-7　隔框几何", ["框号", "框高 mm", "框厚 mm", "周长 m", "半周修正"],
                   ([str(f["number"]), f"{f['height_m']*1000:g}", f"{f['thickness_m']*1000:g}",
                     str(f["perimeter_m"]), "是" if f["number"] in p["frame_half_perimeter_ids"] else "否"]
                    for f in p["frames"]), [1400, 1900, 1900, 2100, 1658])

    def methods(self) -> None:
        """Explain the handoff equations with explicit symbols and current strategy choices."""
        self.line("3　计算方法", "Chapter", page=True)
        solver = self.params["solver"]
        groups = [
            ("大气与蒙皮温度", [
                ("T_a=t_a+273.15，p_c=p_h+Δp", "t_a 为工况静温（℃），p_h 为高度静压，Δp 为飞行增压压差（Pa）。"),
                ("T_s=T_a(1+f M^2)", "M 为马赫数，f 为高度插值恢复系数。恢复法冷天取 0.18。"
                 "地面冷天取环境温度，其余按高度 H（ft）修正 9.52−0.0005H ℃。指定温度时直接采用给定边界。")]),
            ("舱内对流换热系数", [
                ("h_c=10.86+4.98v", "v 为舱内流速（m/s）。流速模式使用上式，直接输入模式采用表 2-4 的 h_c。")]),
            ("气隙与净蒙皮", [
                ("δ_g=max(0,H−δ_i)", "H 为壁板腔深，δ_i 为名义厚度。压缩策略下隔热层有效厚度不超过壁板腔深。"),
                ("K_I=[δ_s/λ_s+R_o+δ_{eff}/λ_i+R_g+δ_d/λ_d+1/h_c]^{−1}",
                 "s、i、d 分别指蒙皮、隔热层和内饰板。R_o 为外侧空气层热阻，R_g 为内侧气隙热阻（m²·K/W）。"),
                ("h_r=ε_n σ(T_2+T_3)(T_2^2+T_3^2)；ε_n=(1/ε_2+1/ε_3−1)^{−1}",
                 "T₂、T₃ 为壁面绝对温度，σ 为斯蒂芬－玻尔兹曼常数。自然对流取 h′=Nu·λ/δ_g，"
                 "与辐射并联，R_g=1/(h′+h_r)。无气隙时 R_g=0。")]),
            ("隔框与长桁", [
                ("K_f=(δ_{eff}/λ_i+R_g+δ_d/λ_d+1/h_c)^{−1}", "K_f 为肋片表面至舱内的传热系数（W/(m²·K)）。"),
                ("m_f=√((2K_f)/(δ λ))，η_f=tanh(m_f L)/(m_f L)", "δ、λ、L 为肋厚、导热系数和肋高，η_f 为肋效率。"),
                ("Φ_f=2K_f b L η_f Δt", "b 为折减后的单带长度，Δt 为蒙皮与舱内温差，计及肋片双面散热。")]),
            ("气密地板与端隔板", [
                ("K_b=(N/h_{box}+δ_p/λ_p+δ_s/λ_s+δ_i/λ_i+1/h_c)^{−1}",
                 "N 为空腔数，h_box 为空腔对流与辐射系数之和，p、s 分别指地板与下蒙皮。"),
                ("K_j=(δ_i/λ_i+1/h_c)^{−1}，A_f=2n L h", "K_j 为桁顶传热系数，n、L、h 分别为桁数、长度与高度。"),
                ("Φ_{floor}=K_b(A−A_{root})(t_a−t_c)+K_j A_f η_f(t_p−t_c)",
                 "A 为地板总面积，A_root 为桁根占位，t_p 为迭代板温。仅串联策略关闭桁热流。"),
                ("G_b=A_b/(1/K_a+δ_p/λ_p+1/K_c)", "A_b 为端隔板面积，K_a 为外侧膜系数，G_b 为平壁热导（W/K）。"),
                ("K_c=(δ_i/λ_i+1/h_c+R_{add})^{−1}", "有夹层时附加内饰板与夹层热阻，B4 另计板材热阻。"),
                ("L_e=1.1 A_b/u_b，m_b=√((K_c+K_a)/(λ_p δ_p))", "u_b 为周长，L_e 为等效肋长，肋效率同式 (3-8)。"),
                ("G_e=K_c A_b η_b，t_e=(K_c t_c+K_a t_a)/(K_c+K_a)", "G_e 为肋片等效热导，t_e 为两侧加权温度。"),
                ("Φ_p=G_b(t_a−t_c)+G_e(t_s−t_e)", "平壁以环境温度为边界，边缘肋片以蒙皮温度为根温。")]),
            ("结构等效热导 UA", [
                ("UA=Φ_{struct}/(t_s−t_c)", "Φ_struct 为接入结构汇总的热流（W），含窗导热 ΣU_i N_i A_i Δt。"
                 "分母为零或未计算时记作“/”。总热平衡的倍率不改变结构 UA。")]),
            ("太阳辐射", [
                ("q_s=1130+0.05h−(19h^2)/7569000", "h 为高度（m），q_s 为太阳辐照度（W/m²）。冷天取零。"),
                ("s=(cosγ cosα,cosγ sinα,sinγ)", "α 为方位角，γ 为高度角。"),
                ("n′=(n_x,−n_y,n_z)，μ=max(0,n·s)", "n 与 n′ 为左右窗法向，背光面的入射投影取零。"),
                ("A_{eq,i}=N_i A_i τ_i(μ_i+μ′_i)", "N_i 为单侧数量，A_i 为光学单片面积，τ_i 为工程给定短波透射率。"),
                ("Φ_{sol,j}=q_s Σ A_{eq,i}", "j 为舱别，求和限于本舱。导热和光学参数分别取自两套窗清单。")]),
            ("人员热载荷", [
                ("q_i=q_{i,24}+a_i(24−t_c)", "q_i 为单人显热（W）。活动与休息人员的温度斜率分别为 9.4、4.7 W/K。"),
                ("Φ_{crew,j}=k Σ N_i q_i", "N_i 为各角色人数，k 为相应天气及策略下的显热系数。")]),
        ]
        number = 0
        for i, (heading, equations) in enumerate(groups, 1):
            self.line(f"3.{i}　{heading}", "Section")
            for expression, note in equations:
                number += 1
                _equation(self.body, expression, f"3-{number}")
                self.line("式中　" + note, "Note")
            if i == 3:
                self.line(f"由热流密度反推气隙壁温，再更新热阻，直至 |ΔR| < {solver['gap_delta_r_tolerance']:g} m²·K/W，"
                          f"最多 {solver['max_iterations']} 次。固定换热策略采用给定系数。")
                self.line("净面积扣除框根宽乘整圈周长之和及桁根宽乘长桁总长，再加回交叉点重复扣除的面积。"
                          "各带按归一化份额分摊净面积。")
            elif i == 7:
                self.solar_tables()

    def solar_tables(self) -> None:
        """Sample the reference maximum using the same immutable optics as the solver."""
        windows = self.params["glazing_optical"]
        self.line(f"本次采用{self.sun}。最大投影在上半球按 1° 扫描统一入射方向。"
                  "侧向策略分别取驾驶舱顶部和客舱侧面入射。表 3-2 用于核对统一方向的峰值。")
        self.table("表 3-1　透明面法向与透射率", ["窗组", "单侧片数", "面积 m²", "nₓ", "nᵧ", "n_z", "τ"],
                   ([WINDOWS[w["id"]], f"{w['count'] if w['id']=='cabin' else w['count']/2:g}",
                     *(str(w[k]) for k in ("area_m2", "nx", "ny", "nz", "transmittance"))]
                    for w in windows), [1700, 1300, 1458, 1100, 1100, 1100, 1200])
        optics = window_geometry(tuple(WindowOpticalParams(**w) for w in windows))
        _, _, (az, el) = solar_strategy_areas("max_projection_scan_1deg", optics)
        # At a pole or the horizon, shift the elevation stencil inward to retain distinct samples.
        center = min(87, max(5, el))
        elevations = {center + d for d in (-5, -2, -1, 0, 1, 3)}
        if el not in elevations:
            elevations.remove(center)
        offsets = [(d, 0) for d in (-6, -2, -1, 0, 1, 2, 5)]
        offsets.extend((0, e - el) for e in sorted(elevations - {el}))
        offsets.append((9, 3 if el <= 87 else -3))
        samples = []
        for dx, dy in offsets:
            a, e = (az + dx) % 360, el + dy
            left, right = effective_solar_areas(a, e, optics)
            samples.append([f"{a}°", f"{e}°", f"{left:.6f}", f"{right:.6f}", f"{left + right:.6f}"])
        self.table("表 3-2　最大投影方向邻域的等效面积（m²）", ["方位角", "高度角", "驾驶舱", "客舱", "总计"],
                   samples, [1458, 1500, 2000, 2000, 2000])

    def worked(self) -> None:
        """Display the selected physical solution and reconcile it to the applied balance."""
        c, d = self.example, self.details
        physical = c["physical_outputs"]
        boundary = physical["effective_boundaries"]
        conv = self.params["convection"]
        self.line(_worked_heading(c), "Chapter", page=True)
        self.line(f"{_case_label(c)}，隔热层 {self.thickness}，"
                  f"太阳策略为{self.sun}。以下各分项按物理输出演算，末尾列出实际计入值。")
        self.line("4.1　大气与蒙皮温度", "Section")
        environment = next((trace for key, trace in c.get("node_traces", {}).items()
                            if key not in self.hidden and trace["node_type"] == "environment.skin_solar"), {})
        strategy = environment.get("strategy_title", self.strategies["skin.boundary"])
        self.line(f"环境温度 {boundary['ambient_c']:g} ℃，马赫数 {_number(c['mach'], 3)}，夹层压力 {c['pressure_pa']:g} Pa。"
                  f"采用{strategy}，舱温 {boundary['cabin_c']:g} ℃。")
        operands = {v["name"]: v["value"] for v in environment.get("substitutions", [])}
        recovery = ""
        if self.strategies["skin.boundary"] == "flight_recovery_table_v1" and "f" in operands:
            recovery = (f"t_{{s,0}}=({boundary['ambient_c']:g}+273.15)(1+{operands['f']:.7g}×{operands['Ma']:g}^2)−273.15；")
        _equation(self.body, recovery + f"Δt=t_s−t_c={boundary['skin_c']:.7f}−({boundary['cabin_c']:g})≈{c['delta_t_k']:.7f}", "4-1")
        self.line("4.2　舱内对流换热系数", "Section")
        self.line(f"舱内流速为 {conv['inside_air_speed_m_s']:g} m/s，"
                  + ("由流速关联式求得" if conv["inside_convection_mode"] == "velocity" else "直接给定")
                  + f" h_c = {conv['inside_convection_w_m2_k']:g} W/(m²·K)。")
        _equation(self.body, f"R_c=1/h_c=1/{conv['inside_convection_w_m2_k']:g}", "4-2")
        bands = d.get("skin_bands", [])
        self.line(f"4.3　净蒙皮逐带演算（{len(bands)} 带）", "Section")
        local_dt = boundary["skin_band_skin_c"] - boundary["cabin_c"]
        self.line(f"净蒙皮局部温度 {boundary['skin_band_skin_c']:.6f} ℃，局部温差 {local_dt:.6f} K。"
                  "下列长度用 mm，面积用 m²，热阻用 m²·K/W，换热系数用 W/(m²·K)，热流用 W。")
        _equation(self.body, "Φ_{skin}=Σ A_i K_i Δt_i，K_i=1/R_i", "4-3")
        for b in bands:
            history = b["iterations"]
            iteration = "无气隙"
            if history:
                last = history[-1]
                iteration = (f"{len(history)} 轮，Gr={last['gr']:.5g}，Nu={last['nu']:.5g}，"
                             f"ΔR={last['delta_r']:.3g}，{'收敛' if last['accepted'] else '未收敛'}")
            self.line(f"{b['segment_id']} 段 {b['band_label']}（{b['band_id']}）　有效隔热层 {b['insulation_eff_m']*1000:g}，"
                      f"气隙 {b['gap_m']*1000:g}。h′={b['h_air']:.5f}，hᵣ={b['h_rad']:.5f}，{iteration}。", "Note")
            _equation(self.body, f"R_i={b['r']:.7f}，R_{{ins}}={b['r_ins']:.7f}，R_g={b['r_gap']:.7f}；"
                      f"Φ_i≈{b['area_m2']:.6f}×{b['k']:.6f}×({local_dt:.6f})≈{b['heat_w']:.5f}")
        self.line(f"净蒙皮物理热流合计 {physical['skin_band']:.6f} W。")
        self.fins()
        self.floor_and_ends()
        self.line("4.8　透明面导热", "Section")
        for w in d.get("glazing_conduction", []):
            self.line(WINDOWS[w["id"]], "Subsection")
            _equation(self.body, f"Φ_g={w['count']}×{w['area_m2']:g}×{w['u_w_m2_k']:g}×({c['delta_t_k']:.6f})≈{w['heat_w']:.6f}")
        self.line(f"透明面导热合计 {physical['glazing']:.6f} W。")
        self.line("4.9　UA 汇总", "Section")
        self.numerator(c)
        _equation(self.body, f"UA=Φ_{{struct}}/Δt，UA_{{total}}={_number(physical['ua_total_w_k'], 5)}", "4-25")
        left, right = physical["structural_by_zone"]
        self.line(f"结构热流为驾驶舱 {left:.2f} W、客舱 {right:.2f} W，合计 {physical['structural']:.2f} W。"
                  f"驾驶舱、客舱和总 UA 依次为 {'、'.join(_ua(c))} W/K。")
        self.line("4.10　太阳辐射", "Section")
        self.line(f"{self.sun}，辐照度 {c['q_solar_w_m2']:.6f} W/m²。")
        for window in (() if self.private_sun else d.get("glazing_optical", [])):
            az, el = window["direction"]
            self.line(f"{WINDOWS[window['id']]}　方位 {az:g}°，高度 {el:g}°，左右法向点积为 "
                      f"{window['left_dot']:.5f}、{window['right_dot']:.5f}，受照投影 {window['projected_area_m2']:.6f} m²，"
                      f"透射等效面积 {window['effective_area_m2']:.6f} m²，热流 {window['heat_w']:.5f} W。", "Note")
        area = c["solar_effective_area_m2"]
        _equation(self.body, f"A_{{eq}}≈{area['cockpit']:.6f}+{area['cabin']:.6f}≈{area['total']:.6f}；"
                  f"Φ_{{sol}}={physical['solar']:.6f}", "4-26")
        self.line("4.11　人员热载荷", "Section")
        for r in d.get("personnel", []):
            self.line(f"{ROLES[r['role']]}　{r['count']} 人 × {r['unit_w']:g} W/人 × {r['factor']:g} = {r['heat_w']:.4f} W。", "Note")
        self.line(f"人员物理显热合计 {physical['personnel']:.6f} W。")
        self.line("分舱热平衡复核", "Subsection")
        _equation(self.body, "Φ_{total}=Φ_{struct}+Φ_{sol}+Φ_{crew}+Φ_E+ΔΦ")
        for name, label in zip((*CATEGORIES, "custom"), ("结构", "太阳", "人员", "设备", "调整项"), strict=True):
            if name == "custom" and not self.extended:
                continue
            item = c["applied_contributions"][name]
            self.line(f"{label}实际计入　驾驶舱 {item['cockpit_w']:.2f} W，客舱 {item['cabin_w']:.2f} W，"
                      f"合计 {item['total_w']:.2f} W。", "Note")
        self.line(f"总热载荷　驾驶舱 {c['cockpit_w']:.2f} W，客舱 {c['cabin_w']:.2f} W，合计 {c['total_w']:.2f} W。")
        if self.extended:
            self.line(f"按未舍入数值核对，驾驶舱 {c['cockpit_w']:.12g} W，客舱 {c['cabin_w']:.12g} W，"
                      f"总计 {c['total_w']:.12g} W。")
            _traces(self.body, [c], self.hidden, extended=True)

    def fins(self) -> None:
        """Show the first path substitution and retain the resolved data for every fin."""
        for kind, heading, start in (("frames", "4.4　隔框", 4), ("stringers", "4.5　长桁", 8)):
            self.line(heading, "Section")
            rows = self.details.get(kind, [])
            if not rows:
                self.line("本工况无可公开的逐带明细。")
                continue
            first = rows[0]
            height = first["height_m"] if kind == "frames" else self.params["stringer"]["height_m"]
            self.line(f"首条路径隔热层 {1000*first['insulation_eff_m']:g} mm，剩余气隙 {1000*first['gap_m']:g} mm。"
                      "按式 (3-7) 至 (3-9) 代入，各路径长度用 m，热流用 W。")
            equations = [f"K_f={first['k_surface']:.7f}", f"m_f={first['m']:.6f}",
                         f"η_f=tanh(m_f L)/(m_f L)≈{first['eta']:.7f}",
                         f"Φ_f=2K_f×{first['length_m']:.6f}×{height:g}×η_f Δt≈{first['heat_w']:.6f}"]
            for i, expression in enumerate(equations, start):
                _equation(self.body, expression, f"4-{i}")
            for segment in self.params["segments"]:
                paths = [r for r in rows if r["segment_id"] == segment["id"]]
                self.line(f"{segment['id']} 段　小计 {fsum(r['heat_w'] for r in paths):.6f} W", "Subsection")
                for r in paths:
                    name = f"{r['number']} 框" if kind == "frames" else f"{r['count']} 根"
                    self.line(f"{name} · {r['band_id']}　b={r['length_m']:.5f}，K={r['k_surface']:.5f}，"
                              f"m={r['m']:.5f}，η={r['eta']:.6f}，Φ={r['heat_w']:.5f}。", "Note")
            self.line(f"全机{heading.split()[-1]}热流 {fsum(r['heat_w'] for r in rows):.6f} W。")

    def floor_and_ends(self) -> None:
        """Explain independently solved cavities, beam paths and B1 endwall components."""
        self.line("4.6　气密地板", "Section")
        f = self.details.get("floor", {})
        if "cavities" in f:
            self.line(f"地板面积 {f['area_m2']:.6f} m²，扣除桁根 {f['root_area_m2']:.6f} m²。"
                      f"空腔对流与辐射系数分别为 {f['h_air']:.5f}、{f['h_rad']:.5f} W/(m²·K)。")
            for gap in f["cavities"]:
                self.line(f"空腔 {gap['number']}　h = {gap['h_box']:.6f} W/(m²·K)，R = {gap['r']:.6f} m²·K/W。", "Note")
            _equation(self.body, f"R_{{ext}}={f['r_ext']:.7f}，K_b={f['k_bay']:.7f}，Φ_b={f['bay_heat_w']:.6f}", "4-12")
            self.line(f"经 {len(f['iterations'])} 轮迭代，末次 Δh = {f['iterations'][-1]['delta_h']:.4g} W/(m²·K)，"
                      f"板温 {f['panel_c']:.6f} ℃，"
                      f"桁展开面积 {f['fin_area_m2']:.6f} m²，单桁热流 {f['beam_heat_w']:.6f} W。")
            _equation(self.body, f"K_j={f['k_surface']:.6f}，η_f={f['eta']:.6f}，Φ_f={f['fin_heat_w']:.6f}；"
                      f"Φ_{{floor}}=Φ_b+Φ_f≈{f['total_w']:.6f}", "4-13")
        self.line(f"地板热流 {self.example['physical_outputs']['floor']:.6f} W。")
        self.line("4.7　端隔板", "Section")
        for key, label, start in (("B4", "前", 14), ("B26", "后", 19)):
            self.line(f"{key} {label}端隔板", "Subsection")
            part = self.details.get("partitions", {}).get(key)
            if not part:
                self.line("本工况无可公开的隔板明细。")
                continue
            if "ka_b_w_k" not in part:
                self.line(f"隔板热流 {part['total_w']:.6f} W。")
                continue
            material = self.params[key.lower()]
            self.line(f"板厚 {material['plate_thickness_m']*1000:g} mm，周长 {material['perimeter_m']:g} m，"
                      f"面积 {part['area_m2']:g} m²，夹层 {part['gap_m']*1000:g} mm，压力 {part['pressure_pa']:g} Pa，"
                      f"迭代 {len(part['iterations'])} 轮。板温 {part['panel_c']:.5f} ℃，内饰板温度 {part['liner_c']:.5f} ℃。")
            equations = [f"K_c={part['k_c']:.6f}，K_a={part['k_a']:.6f}",
                         f"G_b={part['ka_b_w_k']:.6f}，Φ_b={part['flat_wall_w']:.6f}",
                         f"L_e={part['l_eff_m']:.6f}，m_b={part['m']:.6f}，η_b={part['eta']:.6f}",
                         f"G_e={part['ka_eff_w_k']:.6f}，t_e={part['t_eff_c']:.6f}，Φ_e={part['fin_w']:.6f}",
                         f"Φ_p=Φ_b+Φ_e≈{part['total_w']:.6f}"]
            if key == "B26":
                equations.insert(0, f"h_g=h′+h_r≈{part['h_air']:.6f}+{part['h_rad']:.6f}≈{part['h_gap']:.6f}")
            for i, expression in enumerate(equations, start):
                _equation(self.body, expression, f"4-{i}")

    def results(self) -> None:
        """Build each weather pair from the exact column grid in the handoff template."""
        self.line("5　包线工况结果", "Chapter")
        self.line("热流列按总平衡实际贡献填列。各分项与合计独立取舍，UA 采用结构汇总与未舍入参考温差。"
                  "设备未启用时留空，已启用而未计入时列零。")
        heat = self.layout.findall("heatFlowTable/column")
        ua = self.layout.findall("uaTable/column")
        heat_widths = [int(col.attrib["width"]) for col in heat]
        ua_widths = [int(col.attrib["width"]) for col in ua]
        top = [TableCell(col.text, v_merge="restart") for col in heat[:3]]
        for label, group in groupby(heat[3:], key=lambda col: col.attrib["group"]):
            top.append(TableCell(label, col_span=len(list(group))))
        bottom = [TableCell("", v_merge="continue") for _ in heat[:3]] + [col.text for col in heat[3:]]
        number = 1
        for mode, name, section in (("ground", "地面", "5.1"), ("flight", "飞行", "5.2")):
            groups = {}
            for case in self.cases:
                if case["mode"] == mode:
                    groups.setdefault(_weather(case), []).append(case)
            if not groups:
                continue
            self.line(f"{section}　{name}工况", "Section")
            for weather, cases in groups.items():
                caption = ("地面 " if mode == "ground" else "空中 ") + weather
                if weather.startswith(("ISA", "冷天")) and not weather.endswith("℃"):
                    caption += " ℃"
                temperatures = {c["t_cabin_c"] for c in cases}
                conditions = f"舱温 {_input_number(cases[0]['t_cabin_c'])} ℃" if len(temperatures) == 1 else "舱温见表"
                if mode == "flight":
                    heights = [c["altitude_m"] for c in cases]
                    span = _input_number(min(heights))
                    if min(heights) != max(heights):
                        span += "–" + _input_number(max(heights))
                    conditions += f"，{span} m"
                rows, ua_rows = [], []
                for c in cases:
                    head = [_input_number(c["altitude_m"]), _input_number(c["t_cabin_c"]), f"{c['t_skin_c']:.2f}"]
                    cells = [f"{_applied(c, kind, zone):.2f}" if kind != "equipment" or self.equipment else ""
                             for kind in CATEGORIES for zone in ZONES]
                    rows.append([*head, *cells, *(f"{c[k]:.2f}" for k in TOTALS)])
                    ua_rows.append([*head, *_ua(c)])
                self.line(f"表 5-{number}　{caption}（{conditions}，热载荷 W）", "Caption")
                add_table(self.body, self.table_style, heat_widths, [top, bottom], rows)
                self.table(f"表 5-{number+1}　{caption} 的 UA（W/K，结构热载荷/温差）",
                           [col.text for col in ua], ua_rows, ua_widths)
                number += 2
        if self.extended:
            self.line("5.3　调整项与未计入项", "Section")
            self.line("下表按未舍入数值列出各来源。倍率已反映在计入值中，自定义热源与修正量另列。"
                      "每个工况仅合计“计入”行，未计入项的公开物理输出仅供核查。")
            self.table(f"表 5-{number}　调整项与未计入项明细表", ["工况", "状态", "来源及说明", "驾驶舱 W", "客舱 W", "总计 W"],
                       self.adjustments(), [2450, 1150, 3474, 2650, 2650, 2650])

    def adjustments(self) -> Iterable[list[str]]:
        """Reproduce the reconciled source ledger at round-trip precision, never as a second delta."""
        for c in self.cases:
            key = _case_label(c)
            for source in c["sankey"]["sources"]:
                label = f"{source['node_id']} · {source['label']}"
                yield [key, "计入", label, *(str(source[k]) for k in TOTALS)]
            for item in c["excluded"]:
                label = f"{item['node_id']} · {item['label']}（{item['reason']}）"
                yield [key, "未计入", label, *(str(item.get(k, "")) for k in TOTALS)]
            yield [key, "合计", "总热载荷", *(str(c[k]) for k in TOTALS)]

    def conclusion(self) -> None:
        """Select signed extrema and the sea-level hot-day reference within this scope."""
        self.line("6　结论与假设", "Chapter")
        self.line(f"名义隔热层 {self.thickness}，太阳辐射采用{self.sun}。以下极值限于本次导出范围。")
        for label, group, choose in (
            ("地面最热", [c for c in self.cases if c["mode"] == "ground"], max),
            ("空中最热", [c for c in self.cases if c["mode"] == "flight"], max),
            ("冷天最冷", [c for c in self.cases if c["cold"]], min),
        ):
            if group:
                c = choose(group, key=lambda row: row["total_w"])
                self.line(f"{label}　{_case_label(c)}，驾驶舱 {c['cockpit_w']:.2f} W，客舱 {c['cabin_w']:.2f} W，"
                          f"合计 {c['total_w']:.2f} W。")
        base = next((c for c in self.cases if c["mode"] == "ground" and c["altitude_m"] == 0 and c["ambient_c"] == 40),
                    self.example)
        self.line(f"基准 UA 取 {_case_label(base)}，环境 {base['ambient_c']:g} ℃，ΔT = {base['delta_t_k']:.5f} K。"
                  f"驾驶舱、客舱与合计分别为 {'、'.join(_ua(base))} W/K。")
        self.line("启用策略与计算边界", "Section")
        slots = {s["interface_id"]: s["label"] for key, trace in self.example.get("node_traces", {}).items()
                 if key not in self.hidden for s in trace.get("active_subnodes", [])}
        p = self.params
        floor, pers, solver = p["floor"], p["personnel"], p["solver"]
        strategy_labels = {
            ("floor.transfer", "double_cavity_fin_v1"): f"{floor['cavity_count']} 空腔串联与 {floor['beam_count']} 根地板桁肋片",
            ("floor.transfer", "legacy_series_floor"): f"{floor['cavity_count']} 空腔平壁串联地板（不含地板桁肋片）",
            ("personnel.sensible", "handoff_cold_factor_0_2"): f"按角色分舱显热，冷天系数 {pers['cold_factor']:g}",
            ("personnel.sensible", "per_role"): "按角色分舱全额显热（冷天系数 1）",
            ("solar.effective_area", "max_projection_scan_1deg"): "最大投影 1° 半球扫描",
            ("solar.effective_area", "side_independent"): "侧向独立最严酷方向",
            ("solar.effective_area", "direct_projection"): "指定太阳入射方向",
            ("solar.transmittance", "layer_reflection_absorption"): "层间反射吸收透射率",
            ("insulation.effective", "compressed_effective_thickness"): "按壁板腔深压缩有效隔热厚度",
            ("insulation.effective", "nominal"): "名义隔热厚度",
            ("gap.transfer", "natural_radiation_v1"): "气隙自然对流与辐射并联",
            ("gap.transfer", "pure_conduction"): "气隙纯导热",
            ("gap.transfer", "fixed_h"): f"给定气隙换热系数（{solver['fixed_gap_h_w_m2_k']:g} W/(m²·K)）",
            ("partition.transfer", "endwall_b1_26frame_pressurized"): "4 框前隔板与 26 框舱压夹层",
            ("partition.transfer", "endwall_b1_4frame"): "仅计 4 框前隔板",
            ("skin.boundary", "flight_recovery_table_v1"): "飞行恢复系数表与地面停机包线",
            ("skin.boundary", "ground_envelope_v1"): "地面停机包线",
            ("skin.boundary", "prescribed"): "指定蒙皮温度",
            ("ua.definition", "per_case_structural_delta_t"): "逐工况结构温差等效 UA",
        }
        interface_names = {
            "floor.transfer": "气密地板传热", "gap.transfer": "墙内气隙传热", "insulation.effective": "隔热层厚度模型",
            "partition.transfer": "端隔板传热", "personnel.sensible": "人员显热", "skin.boundary": "外蒙皮边界",
            "solar.effective_area": "太阳有效投影面积", "solar.transmittance": "透明面太阳透射", "ua.definition": "等效热导定义",
        }
        for interface, strategy in self.strategies.items():
            if self.private_sun and interface.startswith("solar."):
                continue
            label = strategy_labels.get((interface, strategy), slots.get(interface, interface))
            self.line(f"{interface_names.get(interface, interface)}：{label}", "Note")
        pressure = {"sea_level_101325": "海平面静压", "ambient_altitude": "当地静压", "pressurized": "当地静压加增压压差"}
        self.line(f"按稳态一维热阻与肋片近似计算。飞行按工况马赫数，增压压差 {self.params['delta_p_pa']:g} Pa，"
                  f"地面夹层压力采用{pressure[self.params['ground_pressure_mode']]}。未单列地面滑行、舱内长波与泄漏热流。")
        exclusions = dict.fromkeys(item["label"] for c in self.cases for item in c["excluded"])
        if exclusions:
            self.line("未计入项包括" + "、".join(exclusions) + "。")
        warnings = [_case_label(c) for c in self.cases if c.get("converged") is False]
        if warnings:
            self.line("以下工况未收敛，表中保留末次迭代值供复核。" + "、".join(warnings))

    def numerator(self, case: Row) -> None:
        """Show the exact three terms used for structural UA, independent of terminal scaling."""
        physical = case["physical_outputs"]
        n = physical["ua_numerator_breakdown"]
        self.line(f"{_case_label(case)}　ΔT = {case['delta_t_k']:.8f} K。Φ_wall + Φ_floor + Φ_partition = "
                  f"{n['wall_w']:.6f} + ({n['floor_w']:.6f}) + ({n['partition_w']:.6f}) ≈ "
                  f"{physical['structural']:.6f} W，UA = {_ua(case)[2]} W/K。", "Note")

    def appendix(self) -> None:
        """Include zero differences without dividing by them or reconstructing a rounded UA."""
        self.line("附录 A　小温差工况 UA 异常值", "Chapter", page=True)
        _equation(self.body, "Φ_{struct}=Φ_{wall}+Φ_{floor}+Φ_{partition}", "A-1")
        _equation(self.body, "UA=Φ_{struct}/(t_s−t_c)", "A-2")
        self.line("式中　围护项含净蒙皮、隔框、长桁及透明面导热。气密地板和端隔板受外界温度影响，"
                  "蒙皮接近舱温时仍可能传热，小分母会放大 UA，甚至改变符号。温差为零时 UA 无定义。", "Note")
        small = [c for c in self.cases if abs(c["delta_t_k"]) < 5]
        self.table("表 A-1　|ts − tc| < 5 K 的工况及其 UA", ["工况", "高度 m", "ΔT K", "驾驶舱", "客舱", "总 UA"],
                   ([("地面 " if c["mode"] == "ground" else "空中 ") + _weather(c), _input_number(c["altitude_m"]),
                     f"{c['delta_t_k']:.5f}", *_ua(c)] for c in small), [2200, 1158, 1550, 1350, 1350, 1350])
        if not small:
            self.line("本次导出范围内无小温差工况。")
        for c in small:
            self.numerator(c)


def _png_display_emu(png_bytes: bytes, target_width_emu: int = 5_486_400) -> tuple[int, int]:
    """Read PNG pixel dimensions from IHDR and preserve aspect ratio in Word EMUs."""
    if len(png_bytes) >= 24 and png_bytes[:8] == b"\x89PNG\r\n\x1a\n" and png_bytes[12:16] == b"IHDR":
        px_w, px_h = struct.unpack(">II", png_bytes[16:24])
        if px_w > 0 and px_h > 0:
            height_emu = int(round(target_width_emu * (px_h / px_w)))
            return target_width_emu, max(457_200, min(5_486_400, height_emu))
    return target_width_emu, int(target_width_emu * 480 / 1280)


def _resolve_blueprint_media(
    result: Mapping[str, Any],
    *,
    blueprint_png: bytes | None,
    blueprint_iso_png: bytes | None = None,
    embed_blueprint: bool,
    project: Mapping[str, Any] | None = None,
) -> tuple[bytes | None, bytes | None]:
    """Return ``(annotated_side_png, blender_iso_cutaway_png)`` with independent error recovery."""
    import logging

    logger = logging.getLogger(__name__)
    side_png = blueprint_png
    iso_png = blueprint_iso_png
    if not embed_blueprint or os.environ.get("TLC_DISABLE_REPORT_BLUEPRINT") == "1" or project is None:
        return side_png, iso_png

    try:
        from .blueprint import (
            build_airframe_geometry_ir,
            render_airframe_blueprint,
            render_annotated_blueprint_png,
        )
        from .blueprint.blender_generator import cache_slot_name, read_cached_slot_file
    except Exception as exc:
        logger.warning("Blueprint module import failed during DOCX export: %s", exc)
        return side_png, iso_png

    proj_dict = dict(project)
    if side_png is None:
        try:
            ir = build_airframe_geometry_ir(proj_dict)
            side_png = render_annotated_blueprint_png(ir, project=proj_dict, width=1280, height=480, scale=2)
        except Exception as exc:
            logger.warning("Annotated side blueprint rasterization failed: %s", exc)
        if side_png is None:
            try:
                bp = render_airframe_blueprint(proj_dict, style="blueprint", view="side", formats=("png",), width=1280, height=480)
                if bp.get("available") and bp.get("model_digest"):
                    slot = cache_slot_name("blueprint", "side", 1280, 480)
                    side_png = read_cached_slot_file(str(bp["model_digest"]), slot, "png")
            except Exception as exc:
                logger.warning("Blender side blueprint fallback failed: %s", exc)

    if iso_png is None:
        try:
            bp_iso = render_airframe_blueprint(proj_dict, style="cutaway", view="iso", formats=("png",), width=1280, height=640)
            if bp_iso.get("available") and bp_iso.get("model_digest"):
                slot_iso = cache_slot_name("cutaway", "iso", 1280, 640)
                iso_png = read_cached_slot_file(str(bp_iso["model_digest"]), slot_iso, "png")
        except Exception as exc:
            logger.warning("Blender ISO cutaway render failed during DOCX export: %s", exc)

    return side_png, iso_png


def _is_parametric_result(result: Row, cases: Sequence[Row], project: Row | None) -> bool:
    """Return True when the result belongs to the parametric/vNext cabin solver."""
    if result.get("workflow_id") == "parametric-cabin":
        return True
    if project and isinstance(project.get("model"), Mapping):
        if project["model"].get("model_version") == "vnext-1" or project.get("physics_profile") == "parametric_cabin_v1":
            return True
    return bool(cases) and any(
        isinstance(c.get("final_totals"), Mapping) and isinstance(c["final_totals"].get("by_zone"), Mapping)
        for c in cases
    )


_MATERIAL_KIND_LABELS: dict[str, str] = {
    "metal": "金属",
    "insulation": "绝热材料",
    "liner": "内饰板",
    "glazing": "透明件",
    "composite": "复合材料",
    "carpet": "地毯/毡层",
    "air": "空气",
}

_FLOOR_METHOD_LABELS: dict[str, str] = {
    "handoff_wingbox": "双空腔翼盒与地板桁",
    "double_cavity_fin_v1": "双空腔与地板梁肋片",
    "layered_beam": "多层绝热与地板梁",
    "layered_floor_v1": "多层绝热地板",
    "specified_u": "给定总传热系数 U",
    "legacy_series_floor": "空腔平壁串联地板",
}

_PHYSICS_METHOD_LABELS: dict[tuple[str, str], str] = {
    ("skin_boundary", "handoff_table"): "工程包线恢复系数表与地面停机公式",
    ("skin_boundary", "adiabatic_recovery"): "绝热恢复边界",
    ("skin_boundary", "adiabatic_radiation_3_68"): "外表面绝热辐射热平衡",
    ("skin_boundary", "coupled_balance_3_67"): "外蒙皮对流-辐射-导热耦合平衡",
    ("air_gap", "handoff_legacy"): "封闭气隙自然对流与辐射并联迭代",
    ("air_gap", "textbook_3_36"): "教材封闭空气夹层自然对流与辐射关联式",
    ("interior_h", "direct"): "给定舱内对流换热系数",
    ("interior_h", "velocity_linear_3_75"): "舱内风速线性对流关联式",
    ("interior_h", "cabin_flow_3_73"): "供气流量对流关联式",
    ("glazing_optics", "simple_tau"): "单层有效透射率模型",
    ("glazing_optics", "multilayer_reflection_3_41"): "多层透明面反射-吸收与二次放热模型",
    ("partition", "handoff_b1"): "端隔板平壁导热与边缘肋片并联模型",
    ("partition", "textbook_edge_fin_3_43"): "隔板边缘肋片耦合传热模型",
    ("exterior_h", "none"): "无外表面显式对流膜",
    ("exterior_h", "turbulent_plate_3_76p"): "湍流平板外表面对流关联式",
    ("exterior_h", "laminar_plate_3_76"): "层流平板外表面对流关联式",
}

_STRUCTURAL_SANKEY_IDS = ("net_skin", "rib", "floor", "bulkhead_ext", "bulkhead_edge", "glazing")


def _extract_physics_options(result: Row, project: Row | None) -> dict[str, Any]:
    """Return normalized physics switches and methods from result or project workflow."""
    raw = (
        (result.get("workflow") or {}).get("options")
        if isinstance(result.get("workflow"), Mapping)
        else None
    )
    if not isinstance(raw, Mapping) and isinstance(project, Mapping):
        wf = project.get("workflow")
        if isinstance(wf, Mapping) and isinstance(wf.get("options"), Mapping):
            raw = wf["options"]
    raw_map = dict(raw) if isinstance(raw, Mapping) else {}
    switches = dict(raw_map.get("switches") or {}) if isinstance(raw_map.get("switches"), Mapping) else {}
    methods = dict(raw_map.get("methods") or {}) if isinstance(raw_map.get("methods"), Mapping) else {}
    return {
        "profile": str(raw_map.get("profile") or "handoff_compat"),
        "switches": {
            "wall": switches.get("wall", True),
            "floor": switches.get("floor", True),
            "partitions": switches.get("partitions", True),
            "glazing_conduction": switches.get("glazing_conduction", True),
            "solar_radiation": switches.get("solar_radiation", True),
            "personnel": switches.get("personnel", True),
            "equipment": switches.get("equipment", True),
            "ventilated_gap": switches.get("ventilated_gap", False),
            "internal_radiation": switches.get("internal_radiation", False),
            "anti_icing": switches.get("anti_icing", False),
            "leakage": switches.get("leakage", False),
            "transient": switches.get("transient", False),
        },
        "methods": {
            "skin_boundary": str(methods.get("skin_boundary") or "handoff_table"),
            "air_gap": str(methods.get("air_gap") or "handoff_legacy"),
            "interior_h": str(methods.get("interior_h") or "direct"),
            "glazing_optics": str(methods.get("glazing_optics") or "simple_tau"),
            "partition": str(methods.get("partition") or "handoff_b1"),
            "exterior_h": str(methods.get("exterior_h") or "none"),
        },
    }


def _model_frames_ordered(model: Mapping[str, Any]) -> list[dict[str, Any]]:
    """Return ordered frame dicts with resolved axial coordinates x_m."""
    raw_frames = model.get("frame_stations") or model.get("frames") or []
    ordered = [dict(f) for f in raw_frames if isinstance(f, Mapping) and f.get("id")]
    ordered.sort(key=lambda item: int(item.get("order", 0)))
    x = float(model.get("reference_datum_m") or 0.0)
    for item in ordered:
        if item.get("x_m") is not None:
            x = float(item["x_m"])
        else:
            item["x_m"] = x
        step = item.get("spacing_to_next_m")
        if step is None:
            step = item.get("interpolated_spacing_m")
        if step is not None:
            x += float(step)
    return ordered


def _parametric_case_cabin_temp(case: Row, model: Mapping[str, Any] | None = None) -> float:
    """Compute the mean zone temperature (°C) for a parametric or vNext case."""
    z_temps = (case.get("physical_outputs") or {}).get("zone_temperatures")
    if isinstance(z_temps, Mapping) and z_temps:
        vals = [float(v) for v in z_temps.values() if v is not None]
        if vals:
            return fsum(vals) / len(vals)
    if case.get("cabin_c") is not None:
        return float(case["cabin_c"])
    scenario = case.get("scenario") if isinstance(case.get("scenario"), Mapping) else {}
    for key in ("cabin_temperature_c", "cabin_c"):
        if scenario.get(key) is not None:
            return float(scenario[key])
    if isinstance(model, Mapping):
        zones = [z for z in (model.get("zones") or []) if isinstance(z, Mapping)]
        temps = [
            float(z["default_temp_c"] if z.get("default_temp_c") is not None else z["cabin_temperature_c"])
            for z in zones
            if z.get("default_temp_c") is not None or z.get("cabin_temperature_c") is not None
        ]
        if temps:
            return fsum(temps) / len(temps)
    return 24.0


def _parametric_case_structural_w(case: Row) -> float:
    """Return structural heat load (W) excluding solar transmission and internal loads."""
    if case.get("structural_w") is not None:
        return float(case["structural_w"])
    sources = (case.get("sankey") or {}).get("sources")
    if isinstance(sources, list) and sources:
        return fsum(
            float(src.get("total_w") or 0.0)
            for src in sources
            if isinstance(src, Mapping) and src.get("id") in _STRUCTURAL_SANKEY_IDS
        )
    seg_bd = (case.get("final_totals") or {}).get("segment_breakdown")
    if isinstance(seg_bd, Mapping) and seg_bd:
        return fsum(float(v.get("structural_w") or 0.0) for v in seg_bd.values() if isinstance(v, Mapping))
    return float(case.get("wall_w") or 0.0) + float(case.get("floor_bulkhead_w") or 0.0) + float(case.get("glazing_w") or 0.0)


def _parametric_case_zone_structural_w(case: Row, zone_id: str) -> float | None:
    """Return per-zone structural heat load (W) from sankey sources when available."""
    sources = (case.get("sankey") or {}).get("sources")
    if not isinstance(sources, list) or not sources:
        return None
    total = 0.0
    found = False
    for src in sources:
        if isinstance(src, Mapping) and src.get("id") in _STRUCTURAL_SANKEY_IDS:
            by_zone = src.get("by_zone")
            if isinstance(by_zone, Mapping) and zone_id in by_zone:
                total += float(by_zone[zone_id] or 0.0)
                found = True
    return total if found else None


class _ParametricReport:
    """Compose a customer-archive-aligned structured DOCX report for parametric and vNext runs."""

    def __init__(
        self,
        body: ET.Element,
        layout: ET.Element,
        result: Row,
        cases: list[dict],
        hidden: set[str],
        *,
        blueprint_png: bytes | None = None,
        blueprint_iso_png: bytes | None = None,
        project: Row | None = None,
    ) -> None:
        """Bind aircraft metadata, zone labels, scenario names, and representative cases."""
        self.body, self.layout, self.result, self.cases, self.hidden = body, layout, result, cases, hidden
        self.blueprint_png = blueprint_png
        self.blueprint_iso_png = blueprint_iso_png
        self.project = redact(project) if project is not None else None
        self.table_style = layout.find(f"tableStyle/{W}tblPr")
        self.model = self.project.get("model", {}) if isinstance(self.project, Mapping) else {}
        self.options = _extract_physics_options(self.result, self.project)
        self.aircraft_name = self._resolve_aircraft_name()
        self.scenario_set_name = self._resolve_scenario_set_name()
        self.zone_specs = self._resolve_zones()
        self.representative = self._pick_representative()
        self.frames = _model_frames_ordered(self.model)
        self.windows_info = self._collect_windows()
        self.floors_info = self._collect_floors()
        self.wall_rows, self.insulation_summary = self._collect_wall_rows()

    def _resolve_aircraft_name(self) -> str:
        """Pick a human Chinese aircraft title without ever exposing raw workflow IDs."""
        raw = str(self.model.get("name") or self.result.get("report_title") or "").strip()
        if raw and raw != "parametric-cabin":
            return re.sub(r"\s*[|·]\s*", "、", raw)
        return "参数化座舱机型"

    def _resolve_scenario_set_name(self) -> str:
        """Resolve the human scenario-set title instead of leaking raw English slug IDs."""
        target_id = self.result.get("scenario_set_id")
        if isinstance(self.project, Mapping):
            for pack in self.project.get("scenario_sets") or ():
                if isinstance(pack, Mapping) and pack.get("id") == target_id:
                    name = str(pack.get("name") or "").strip()
                    if name:
                        return re.sub(r"\s*[|·]\s*", " ", name)
        return "当前工况集"

    def _resolve_zones(self) -> list[tuple[str, str]]:
        """Return ordered (zone_id, display_name) tuples from project model or sankey."""
        if isinstance(self.model.get("zones"), list) and self.model["zones"]:
            model_zones = [
                (str(z["id"]), str(z.get("name") or z["id"]))
                for z in self.model["zones"]
                if isinstance(z, Mapping) and z.get("id")
            ]
            if model_zones:
                return model_zones
        for case in self.cases:
            sankey_zones = (case.get("sankey") or {}).get("zones")
            if isinstance(sankey_zones, list) and sankey_zones:
                resolved = [
                    (str(z["id"]), str(z.get("label") or z["id"]))
                    for z in sankey_zones
                    if isinstance(z, Mapping) and z.get("id")
                ]
                if resolved:
                    return resolved
            by_zone = (case.get("final_totals") or {}).get("by_zone")
            if isinstance(by_zone, Mapping) and by_zone:
                return [(str(k), str(k)) for k in by_zone if k]
        return []

    def _pick_representative(self) -> dict | None:
        """Select the representative case matching active/snapshot selection or default."""
        if not self.cases:
            return None
        by_id = {c.get("scenario_id"): c for c in self.cases}
        snapshot = self.result.get("report_snapshot") or {}
        requested = (
            self.result.get("representative_scenario_id")
            or snapshot.get("representative_scenario_id")
            or self.result.get("active_case_id")
        )
        if requested in by_id and by_id[requested].get("node_traces"):
            return by_id[requested]
        for candidate in ("air-ISA-6000", requested):
            if candidate in by_id:
                return by_id[candidate]
        with_traces = [c for c in self.cases if c.get("node_traces")]
        return with_traces[0] if with_traces else self.cases[0]

    @staticmethod
    def _case_total(case: Row) -> float:
        val = case.get("total_w")
        if val is None:
            val = (case.get("final_totals") or {}).get("total_w", 0.0)
        return float(val or 0.0)

    @staticmethod
    def _case_outer_temp(case: Row) -> float | None:
        for key in ("outer_temp_c", "t_skin_c"):
            if case.get(key) is not None:
                return float(case[key])
        phys = case.get("physical_outputs") or {}
        if phys.get("outer_temperature_c") is not None:
            return float(phys["outer_temperature_c"])
        return None

    @staticmethod
    def _case_altitude(case: Row) -> str:
        scenario = case.get("scenario") if isinstance(case.get("scenario"), Mapping) else {}
        alt = case.get("altitude_m") if case.get("altitude_m") is not None else scenario.get("altitude_m")
        if alt in (None, ""):
            return "—"
        return _input_number(float(alt))

    @staticmethod
    def _case_mode(case: Row) -> str:
        scenario = case.get("scenario") if isinstance(case.get("scenario"), Mapping) else {}
        return str(case.get("mode") or scenario.get("mode") or "")

    @staticmethod
    def _case_zone_value(case: Row, zone_id: str) -> float:
        by_zone = (case.get("final_totals") or {}).get("by_zone")
        if isinstance(by_zone, Mapping) and zone_id in by_zone:
            return float(by_zone[zone_id])
        return 0.0

    def _case_cabin_temp(self, case: Row) -> float:
        return _parametric_case_cabin_temp(case, self.model)

    def _case_delta_t(self, case: Row) -> float | None:
        outer = self._case_outer_temp(case)
        if outer is None:
            return None
        return outer - self._case_cabin_temp(case)

    def _case_ua_total(self, case: Row) -> float | None:
        dt = self._case_delta_t(case)
        if dt is None or abs(dt) <= 1e-12:
            return None
        return _parametric_case_structural_w(case) / dt

    def _case_zone_ua(self, case: Row, zone_id: str) -> float | None:
        outer = self._case_outer_temp(case)
        if outer is None:
            return None
        z_temps = (case.get("physical_outputs") or {}).get("zone_temperatures") or {}
        t_z = float(z_temps[zone_id]) if isinstance(z_temps, Mapping) and zone_id in z_temps else self._case_cabin_temp(case)
        dt = outer - t_z
        if abs(dt) <= 1e-12:
            return None
        q_struct = _parametric_case_zone_structural_w(case, zone_id)
        if q_struct is None:
            return None
        return q_struct / dt

    def _solar_policy_label(self) -> str:
        if not self.windows_info or not self.options["switches"].get("solar_radiation", True):
            return "无太阳辐射"
        policy = self.model.get("solar_policy") if isinstance(self.model.get("solar_policy"), Mapping) else {}
        mode = str(policy.get("mode") or "max_projection")
        if mode in ("max_projection", "max_projection_scan_1deg"):
            return "太阳最大投影"
        if mode == "side_independent":
            return "太阳侧向独立最严酷"
        az = float(policy.get("azimuth_deg") or 0.0)
        el = float(policy.get("elevation_deg") or 0.0)
        return f"指定太阳方向 α={_input_number(az)}°、γ={_input_number(el)}°"

    def _cover_subtitle(self) -> str:
        bits: list[str] = []
        if self.insulation_summary:
            bits.append(self.insulation_summary)
        bits.append(self._solar_policy_label())
        bits.append(f"{self.scenario_set_name}（共 {len(self.cases)} 个工况）")
        return "，".join(bits)

    def _collect_segments_info(self) -> list[dict[str, str]]:
        """Extract human-readable segment geometry rows across vnext-1 and native v3 models."""
        segments = self.model.get("segments") or []
        if not segments:
            return []
        zone_names = dict(self.zone_specs)
        frame_by_id = {str(f["id"]): f for f in self.frames}
        phys_segs = (
            (self.representative.get("physical_outputs") or {}).get("segments", {})
            if self.representative
            else {}
        )
        rows: list[dict[str, str]] = []
        for seg in segments:
            if not isinstance(seg, Mapping):
                continue
            sid = str(seg.get("id") or "")
            seg_name = str(seg.get("name") or sid)
            z_id = str(seg.get("zone_id") or "")
            z_name = zone_names.get(z_id, z_id or "—")
            bounds = seg.get("bounds") if isinstance(seg.get("bounds"), Mapping) else {}
            s_fid = str(bounds.get("start_frame_id") or seg.get("start_frame_id") or "")
            e_fid = str(bounds.get("end_frame_id") or seg.get("end_frame_id") or "")
            f0, f1 = frame_by_id.get(s_fid), frame_by_id.get(e_fid)
            s_lbl = str(f0.get("label") or "") if f0 else ""
            e_lbl = str(f1.get("label") or "") if f1 else ""
            span = f"{s_lbl}–{e_lbl} 框" if s_lbl and e_lbl else "—"
            length_str = f"{abs(float(f1['x_m']) - float(f0['x_m'])):.3f}" if (f0 and f1) else "—"
            p_seg = phys_segs.get(sid) if isinstance(phys_segs, Mapping) else None
            opaque = (
                f"{float(p_seg['area_m2']):.3f}"
                if isinstance(p_seg, Mapping) and p_seg.get("area_m2") is not None
                else (f"{float(seg['area_m2']):.3f}" if seg.get("area_m2") is not None else "—")
            )
            net = (
                f"{float(p_seg['net_skin_area_m2']):.3f}"
                if isinstance(p_seg, Mapping) and p_seg.get("net_skin_area_m2") is not None
                else "—"
            )
            rows.append({
                "id": sid,
                "name": seg_name,
                "zone_name": z_name,
                "span": span,
                "length_m": length_str,
                "opaque_m2": opaque,
                "net_m2": net,
            })
        return rows

    def _collect_wall_rows(self) -> tuple[list[list[str]], str]:
        """Collect solver-aligned wall cavity depth (壁板腔深), effective insulation, liner & air gap rows."""
        rows: list[list[str]] = []
        ins_values_mm: list[float] = []
        model = self.model
        if isinstance(model, Mapping) and model.get("model_version") == "vnext-1":
            try:
                from .domains.thermal_cabin.vnext.schema import normalize_vnext_model
                model = normalize_vnext_model(dict(model))
            except Exception:
                model = self.model
        td = model.get("thermal_defaults") if isinstance(model.get("thermal_defaults"), Mapping) else {}
        default_ins_m = float(td["insulation_thickness_m"]) if td.get("insulation_thickness_m") is not None else 0.0
        default_liner_m = float(td["liner_thickness_m"]) if td.get("liner_thickness_m") is not None else 0.0

        def _close_section_display(ns: Mapping, cavity_m: float | None) -> tuple[float, float, str, str]:
            """Mirror vnext resolver section closure (defaults + separate outer/inner fixed/residual/equivalent_r gaps)."""
            ins_raw = (ns.get("insulation") or {}).get("thickness_m")
            nom_ins_m = float(ins_raw) if ins_raw is not None else default_ins_m
            liner_raw = (ns.get("liner") or {}).get("thickness_m")
            liner_m = float(liner_raw) if liner_raw is not None else default_liner_m

            fixed_m = 0.0
            auto_count = 0
            for gap_key in ("outer_gap", "inner_gap"):
                gap = ns.get(gap_key)
                if not isinstance(gap, Mapping) or not gap.get("enabled"):
                    continue
                gmode = gap.get("thickness_mode") or "fixed"
                if gmode == "fixed" and gap.get("thickness_m") is not None:
                    fixed_m += max(0.0, float(gap["thickness_m"]))
                elif gmode == "residual":
                    auto_count += 1

            if cavity_m is not None:
                available_m = max(0.0, cavity_m - fixed_m)
                eff_ins_m = min(nom_ins_m, available_m)
                residual_m = max(0.0, available_m - eff_ins_m) if auto_count == 1 else 0.0
            else:
                eff_ins_m = nom_ins_m
                residual_m = 0.0

            def _fmt_gap(gap: Any) -> str:
                if not isinstance(gap, Mapping) or not gap.get("enabled"):
                    return "—"
                gmode = gap.get("thickness_mode") or "fixed"
                if gmode == "equivalent_r":
                    if gap.get("equivalent_r_m2_k_w") is not None:
                        return f"等效 R={float(gap['equivalent_r_m2_k_w']):.4g}"
                    return "—"
                if gmode == "fixed":
                    if gap.get("thickness_m") is not None:
                        return f"{max(0.0, float(gap['thickness_m'])) * 1000.0:.1f}"
                    return "—"
                if gmode == "residual":
                    return f"{residual_m * 1000.0:.1f}" if auto_count == 1 else "—"
                return "—"

            return eff_ins_m * 1000.0, liner_m * 1000.0, _fmt_gap(ns.get("outer_gap")), _fmt_gap(ns.get("inner_gap"))

        segments = model.get("segments") or []
        for seg in segments:
            if not isinstance(seg, Mapping):
                continue
            seg_name = str(seg.get("name") or seg.get("id") or "")
            wall = seg.get("wall")
            if isinstance(wall, Mapping) and isinstance(wall.get("net_skin"), Mapping):
                ns = wall["net_skin"]
                clearance_m = float(ns["clearance_m"]) if ns.get("clearance_m") is not None else None
                bands = wall.get("bands") if isinstance(wall.get("bands"), list) else []
                if bands:
                    for b in bands:
                        if not isinstance(b, Mapping):
                            continue
                        b_lbl = str(b.get("label") or b.get("name") or "分带")
                        if b.get("clearance_m") is not None:
                            b_clr_m: float | None = float(b["clearance_m"])
                        elif clearance_m is not None:
                            b_clr_m = max(0.0, clearance_m + float(b.get("clearance_offset_m") or 0.0))
                        else:
                            b_clr_m = None
                        eff_ins_mm, liner_mm, outer_str, inner_str = _close_section_display(ns, b_clr_m)
                        ins_values_mm.append(eff_ins_mm)
                        rows.append([
                            f"{seg_name} · {b_lbl}",
                            f"{b_clr_m * 1000.0:.1f}" if b_clr_m is not None else "—",
                            f"{eff_ins_mm:.1f}",
                            f"{liner_mm:.1f}",
                            outer_str,
                            inner_str,
                        ])
                else:
                    eff_ins_mm, liner_mm, outer_str, inner_str = _close_section_display(ns, clearance_m)
                    ins_values_mm.append(eff_ins_mm)
                    rows.append([
                        seg_name,
                        f"{clearance_m * 1000.0:.1f}" if clearance_m is not None else "—",
                        f"{eff_ins_mm:.1f}",
                        f"{liner_mm:.1f}",
                        outer_str,
                        inner_str,
                    ])

        if not rows and isinstance(self.model.get("layer_stacks"), list):
            from .domains.thermal_cabin.layers import LayerStack, resolve_stack

            frame_heights: dict[str, float] = {}
            for fr in (self.model.get("frames") or self.frames or []):
                if isinstance(fr, Mapping) and fr.get("id") is not None:
                    frame_heights[str(fr["id"])] = max(0.0, float(fr.get("height_m") or 0.0))
            meta_obj = self.model.get("metadata") if isinstance(self.model.get("metadata"), Mapping) else {}
            rib_stack_map = meta_obj.get("rib_stacks") if isinstance(meta_obj.get("rib_stacks"), Mapping) else {}
            model_segments = [s for s in (self.model.get("segments") or []) if isinstance(s, Mapping)]

            def _resolve_fin_h(stack_dict: Mapping[str, Any], seg: Mapping[str, Any] | None) -> float:
                st_meta = stack_dict.get("metadata")
                ref_id = st_meta.get("reference_frame_id") if isinstance(st_meta, Mapping) else None
                if ref_id and str(ref_id) in frame_heights:
                    return frame_heights[str(ref_id)]
                if seg is not None:
                    start_fid = seg.get("start_frame_id")
                    if start_fid and str(start_fid) in frame_heights:
                        return frame_heights[str(start_fid)]
                return 0.0

            def _is_ins_layer(ly: Mapping[str, Any]) -> bool:
                lid = str(ly.get("id", "")).lower()
                lname = str(ly.get("name", ""))
                return (
                    ly.get("thickness_mode") == "compressible"
                    or "insul" in lid
                    or "绝热" in lname
                    or "隔热" in lname
                )

            def _fmt_resolved_gap_group(group: list[Mapping[str, Any]]) -> str:
                if not group:
                    return "—"
                pieces: list[str] = []
                for ly in group:
                    if ly.get("kind") == "equivalent_resistance" or ly.get("resistance_m2_k_w") is not None:
                        if ly.get("resistance_m2_k_w") is not None:
                            pieces.append(f"等效 R={float(ly['resistance_m2_k_w']):.4g}")
                    else:
                        pieces.append(f"{float(ly.get('thickness_m') or 0.0) * 1000.0:.1f}")
                return " + ".join(pieces) if pieces else "—"

            def _close_stack_metrics(stack_obj: LayerStack, fin_h: float) -> tuple[float, tuple[str, str, str, str, str]]:
                resolved_stack = resolve_stack(stack_obj, fin_height_m=fin_h)
                clr_mm = resolved_stack.clearance_m * 1000.0
                ins_mm = resolved_stack.effective_insulation_m * 1000.0
                layers = list(resolved_stack.resolved_layers)
                liner_ly = next(
                    (ly for ly in layers if "liner" in str(ly.get("id", "")).lower() or "内饰" in str(ly.get("name", ""))),
                    None,
                )
                liner_mm = float(liner_ly.get("thickness_m") or 0.0) * 1000.0 if liner_ly else 0.0

                ins_indices = [idx for idx, ly in enumerate(layers) if _is_ins_layer(ly)]
                first_ins_idx = ins_indices[0] if ins_indices else None
                outer_gaps: list[Mapping[str, Any]] = []
                inner_gaps: list[Mapping[str, Any]] = []
                for idx, ly in enumerate(layers):
                    if ly.get("kind") not in ("air_gap", "equivalent_resistance"):
                        continue
                    lid = str(ly.get("id", "")).lower()
                    lname = str(ly.get("name", ""))
                    if first_ins_idx is not None:
                        if idx < first_ins_idx:
                            outer_gaps.append(ly)
                        else:
                            inner_gaps.append(ly)
                    elif "outer" in lid or "skin" in lid or "外" in lname or "蒙皮" in lname:
                        outer_gaps.append(ly)
                    else:
                        inner_gaps.append(ly)

                outer_str = _fmt_resolved_gap_group(outer_gaps)
                inner_str = _fmt_resolved_gap_group(inner_gaps)
                return ins_mm, (f"{clr_mm:.1f}", f"{ins_mm:.1f}", f"{liner_mm:.1f}", outer_str, inner_str)

            for stack in self.model["layer_stacks"]:
                if not isinstance(stack, Mapping) or stack.get("enabled") is False:
                    continue
                st_name = str(stack.get("name") or stack.get("id") or "绝热外壁")
                stack_dict = dict(stack)
                stack_id = str(stack_dict.setdefault("id", st_name))
                stack_obj = LayerStack.from_mapping(stack_dict)
                matching_segs = [
                    seg for seg in model_segments
                    if str(seg.get("layer_stack_id") or "") == stack_id
                    or str(rib_stack_map.get(str(seg.get("id") or "")) or "") == stack_id
                ]
                if not matching_segs:
                    ins_mm, metrics = _close_stack_metrics(stack_obj, _resolve_fin_h(stack_dict, None))
                    ins_values_mm.append(ins_mm)
                    rows.append([st_name, *metrics])
                    continue

                grouped: dict[tuple[str, str, str, str, str], list[tuple[str, float]]] = {}
                for seg in matching_segs:
                    fin_h = _resolve_fin_h(stack_dict, seg)
                    ins_mm, metrics = _close_stack_metrics(stack_obj, fin_h)
                    seg_label = str(seg.get("name") or seg.get("id") or "")
                    grouped.setdefault(metrics, []).append((seg_label, ins_mm))

                if len(grouped) == 1:
                    metrics, seg_entries = next(iter(grouped.items()))
                    ins_values_mm.extend(val for _, val in seg_entries)
                    rows.append([st_name, *metrics])
                else:
                    for metrics, seg_entries in grouped.items():
                        seg_labels = "、".join(dict.fromkeys(lbl for lbl, _ in seg_entries if lbl))
                        row_label = f"{st_name}（{seg_labels}）" if seg_labels else st_name
                        ins_values_mm.extend(val for _, val in seg_entries)
                        rows.append([row_label, *metrics])

        if not ins_values_mm:
            td = self.model.get("thermal_defaults") if isinstance(self.model.get("thermal_defaults"), Mapping) else {}
            if td.get("insulation_thickness_m") is not None:
                ins_values_mm.append(float(td["insulation_thickness_m"]) * 1000.0)

        summary = ""
        if ins_values_mm:
            lo, hi = min(ins_values_mm), max(ins_values_mm)
            if abs(hi - lo) < 0.05:
                summary = f"隔热层 {lo:g} mm"
            else:
                summary = f"隔热层 {lo:g}–{hi:g} mm"
        return rows, summary

    def _collect_floors(self) -> list[list[str]]:
        """Collect active floor specifications in Chinese across vnext-1 and native v3 models."""
        rows: list[list[str]] = []
        zone_names = dict(self.zone_specs)
        seg_names = {
            str(s.get("id")): str(s.get("name") or s.get("id"))
            for s in (self.model.get("segments") or [])
            if isinstance(s, Mapping) and s.get("id")
        }
        floor_enabled = self.model.get("floor_enabled") is not False and self.model.get("project_floor_enabled") is not False
        if not floor_enabled or not self.options["switches"].get("floor", True):
            return []

        for seg in self.model.get("segments") or []:
            if not isinstance(seg, Mapping):
                continue
            fl = seg.get("floor")
            if not isinstance(fl, Mapping) or not fl.get("enabled"):
                continue
            seg_name = str(seg.get("name") or seg.get("id") or "")
            area_s = f"{float(fl['area_m2']):.2f}" if fl.get("area_m2") is not None else "—"
            method = str(fl.get("method") or "specified_u")
            method_cn = _FLOOR_METHOD_LABELS.get(method, "气密地板传热")
            ins_obj = fl.get("insulation") if isinstance(fl.get("insulation"), Mapping) else {}
            ins_mm = f"{float(ins_obj['thickness_m']) * 1000.0:.1f}" if ins_obj.get("thickness_m") is not None else "—"
            adj = fl.get("adjacent") if isinstance(fl.get("adjacent"), Mapping) else {}
            if adj.get("kind") == "zone":
                adj_desc = f"邻接温区：{zone_names.get(str(adj.get('zone_id') or ''), '相邻温区')}"
            else:
                t_mode = str(adj.get("temp_mode") or "ambient")
                adj_desc = {
                    "wingbox": "翼盒空腔（外界温度）",
                    "ambient": "外界环境",
                    "fixed": f"固定温度 {float(adj.get('fixed_temp_c') or 0.0):g} ℃",
                }.get(t_mode, "外界环境")
            wb = fl.get("wingbox") if isinstance(fl.get("wingbox"), Mapping) else {}
            if method == "handoff_wingbox" and wb.get("beam_count"):
                adj_desc += f"，{int(wb['cavity_count'] or 2)} 空腔、{int(wb['beam_count'])} 根桁"
            elif method == "specified_u" and fl.get("specified_u_w_m2_k") is not None:
                adj_desc += f"，U = {float(fl['specified_u_w_m2_k']):g} W/(m²·K)"
            rows.append([seg_name, area_s, method_cn, ins_mm, adj_desc])

        if not rows and isinstance(self.model.get("floors"), list):
            for fl in self.model["floors"]:
                if not isinstance(fl, Mapping):
                    continue
                if fl.get("segment_floor_enabled") is False or fl.get("branch_enabled") is False:
                    continue
                name = str(fl.get("name") or seg_names.get(str(fl.get("segment_id") or ""), "气密地板"))
                area_s = f"{float(fl['area_m2']):.2f}" if fl.get("area_m2") is not None else "—"
                method_cn = _FLOOR_METHOD_LABELS.get(str(fl.get("model") or ""), "气密地板传热")
                ins_mm = f"{float(fl['insulation_m']) * 1000.0:.1f}" if fl.get("insulation_m") is not None else "—"
                desc_bits: list[str] = []
                if fl.get("carpet_enabled"):
                    desc_bits.append("含地毯层")
                if fl.get("beam_u") is not None:
                    desc_bits.append(f"梁参数 u={float(fl['beam_u']):g}")
                rows.append([name, area_s, method_cn, ins_mm, "，".join(desc_bits) or "标准构造"])
        return rows

    def _collect_windows(self) -> list[dict[str, Any]]:
        """Collect all window definitions across vnext-1 (nested in segments) and native v3 models."""
        seg_names = {
            str(s.get("id")): str(s.get("name") or s.get("id"))
            for s in (self.model.get("segments") or [])
            if isinstance(s, Mapping) and s.get("id")
        }
        phys_wins = (
            (self.representative.get("physical_outputs") or {}).get("windows_by_id", {})
            if self.representative
            else {}
        )
        default_u = float((self.model.get("metadata") or {}).get("window_u_w_m2_k") or 3.0) if isinstance(self.model.get("metadata"), Mapping) else 3.0
        collected: list[dict[str, Any]] = []
        raw_pairs: list[tuple[str, Mapping[str, Any]]] = []
        for seg in self.model.get("segments") or []:
            if isinstance(seg, Mapping):
                for w in seg.get("windows") or []:
                    if isinstance(w, Mapping):
                        raw_pairs.append((str(seg.get("name") or seg.get("id") or ""), w))
        if not raw_pairs and isinstance(self.model.get("windows"), list):
            for w in self.model["windows"]:
                if isinstance(w, Mapping):
                    raw_pairs.append((seg_names.get(str(w.get("segment_id") or ""), "座舱段"), w))
        for seg_name, w in raw_pairs:
            wid = str(w.get("id") or "")
            p_win = phys_wins.get(wid) if isinstance(phys_wins, Mapping) else {}
            cnt = int(w.get("count") or 1)
            area = float(w.get("area_m2") or 0.0)
            u_val = w.get("u_w_m2_k")
            if u_val is None and isinstance(p_win, Mapping):
                u_val = p_win.get("u_w_m2_k")
            if u_val is None:
                u_val = default_u
            normal = w.get("normal") if isinstance(w.get("normal"), (list, tuple)) and len(w["normal"]) == 3 else [0.0, 1.0, 0.0]
            opt_cnt = int(w.get("optical_count") or cnt) if w.get("optical_override", True) else cnt
            opt_area = float(w.get("optical_area_m2") or area) if w.get("optical_override", True) else area
            collected.append({
                "id": wid,
                "name": str(w.get("name") or "透明面"),
                "seg_name": seg_name,
                "count": cnt,
                "area_m2": area,
                "total_area_m2": cnt * area,
                "u_w_m2_k": float(u_val),
                "optical_count": opt_cnt,
                "optical_area_m2": opt_area,
                "nx": float(normal[0]),
                "ny": float(normal[1]),
                "nz": float(normal[2]),
                "symmetric": bool(w.get("symmetric", True)),
                "transmittance": float(w.get("transmittance") or 0.0),
            })
        return collected

    def _collect_emissivity_convection_rows(self) -> list[list[str]]:
        """Collect surface emissivity, convection coefficients, and zone setpoints."""
        rows: list[list[str]] = []
        td = self.model.get("thermal_defaults") if isinstance(self.model.get("thermal_defaults"), Mapping) else {}
        if td:
            eh = td.get("emissivity_hot")
            ec = td.get("emissivity_cold")
            if eh is not None and ec is not None:
                eff = 1.0 / (1.0 / float(eh) + 1.0 / float(ec) - 1.0)
                rows.append(["壁板内气隙两侧发射率", f"{float(eh):.2f} / {float(ec):.2f}", f"合成有效发射率 {eff:.3f}"])
            h_mode = str(td.get("cabin_convection_mode") or "direct")
            h_val = td.get("cabin_h_w_m2_k")
            vel = td.get("cabin_velocity_m_s")
            if h_mode == "velocity" and vel is not None:
                h_eff = 10.86 + 4.98 * float(vel)
                rows.append(["舱内表面对流系数", f"{h_eff:.3f} W/(m²·K)", f"按舱内流速 {float(vel):g} m/s 关联计算"])
            elif h_val is not None:
                rows.append(["舱内表面对流系数", f"{float(h_val):.3f} W/(m²·K)", "直接给定工程值"])
            if td.get("adjacent_bay_h_w_m2_k") is not None:
                rows.append(["邻接腔对流系数", f"{float(td['adjacent_bay_h_w_m2_k']):.3f} W/(m²·K)", "隔板/地板邻接侧膜系数"])
        else:
            meta = self.model.get("metadata") if isinstance(self.model.get("metadata"), Mapping) else {}
            h_val = meta.get("inside_h_w_m2_k")
            if self.representative:
                h_val = (self.representative.get("physical_outputs") or {}).get("inside_h_w_m2_k", h_val)
            if h_val is not None:
                rows.append(["舱内表面对流系数", f"{float(h_val):.3f} W/(m²·K)", "舱内侧换热膜系数"])
            for stack in self.model.get("layer_stacks") or []:
                if not isinstance(stack, Mapping):
                    continue
                for ly in stack.get("layers") or []:
                    if isinstance(ly, Mapping) and ly.get("kind") == "air_gap" and ly.get("emissivity") is not None:
                        rows.append(["壁板气隙有效发射率", f"{float(ly['emissivity']):.3f}", str(stack.get("name") or "绝热外壁")])
                        break
                if any("发射率" in r[0] for r in rows):
                    break

        if self.zone_specs:
            z_by_id = {
                str(z.get("id")): z
                for z in (self.model.get("zones") or [])
                if isinstance(z, Mapping) and z.get("id")
            }
            temp_parts: list[str] = []
            for zid, zname in self.zone_specs:
                z = z_by_id.get(zid, {})
                t_val = z.get("default_temp_c") if z.get("default_temp_c") is not None else z.get("cabin_temperature_c")
                if t_val is not None:
                    temp_parts.append(f"{zname} {_input_number(float(t_val))} ℃")
            if temp_parts:
                rows.append(["温区设定舱温", "；".join(temp_parts), "各温区基准控制温度"])
        return rows

    def _collect_material_rows(self) -> list[list[str]]:
        """Collect material thermal property rows across vnext-1 and native v3 models."""
        rows: list[list[str]] = []
        seen: set[str] = set()
        for mat in self.model.get("materials") or []:
            if not isinstance(mat, Mapping):
                continue
            name = str(mat.get("name") or mat.get("id") or "").strip()
            if not name or name in seen:
                continue
            seen.add(name)
            kind = _MATERIAL_KIND_LABELS.get(str(mat.get("kind") or ""), "结构/绝热材料")
            lam = f"{float(mat['conductivity_w_m_k']):g}" if mat.get("conductivity_w_m_k") is not None else "—"
            rho = f"{float(mat['density_kg_m3']):g}" if mat.get("density_kg_m3") is not None else "—"
            cp = f"{float(mat['specific_heat_j_kg_k']):g}" if mat.get("specific_heat_j_kg_k") is not None else "—"
            rows.append([name, kind, lam, rho, cp])
        if not rows:
            td = self.model.get("thermal_defaults") if isinstance(self.model.get("thermal_defaults"), Mapping) else {}
            for label, key, kind in (
                ("外蒙皮金属", "skin_conductivity_w_m_k", "金属"),
                ("壁板绝热层", "insulation_conductivity_w_m_k", "绝热材料"),
                ("内装饰板", "liner_conductivity_w_m_k", "内饰板"),
            ):
                if td.get(key) is not None:
                    rows.append([label, kind, f"{float(td[key]):g}", "—", "—"])
        return rows

    def _collect_frame_rows(self) -> list[list[str]]:
        """Format frame station geometry, grouping long identical constant-section runs."""
        if not self.frames:
            return []

        def _row_sig(f: Mapping[str, Any]) -> tuple[str, str, str]:
            h_s = f"{float(f['height_m']) * 1000.0:.2f}" if f.get("height_m") is not None else "—"
            t_s = f"{float(f['thickness_m']) * 1000.0:.2f}" if f.get("thickness_m") is not None else "—"
            p_s = f"{float(f['perimeter_m']):.3f}" if f.get("perimeter_m") is not None else "—"
            return h_s, t_s, p_s

        if len(self.frames) <= 30:
            return [
                [str(f.get("label") or f["id"]), f"{float(f['x_m']):.3f}", *_row_sig(f)]
                for f in self.frames
            ]

        grouped: list[list[str]] = []
        i = 0
        while i < len(self.frames):
            sig = _row_sig(self.frames[i])
            j = i + 1
            while j < len(self.frames) and _row_sig(self.frames[j]) == sig:
                j += 1
            count = j - i
            if count >= 4:
                f_start, f_end = self.frames[i], self.frames[j - 1]
                lbl = f"{f_start.get('label')}–{f_end.get('label')}（{count} 框等直段）"
                x_span = f"{float(f_start['x_m']):.2f}–{float(f_end['x_m']):.2f}"
                grouped.append([lbl, x_span, *sig])
            else:
                for k in range(i, j):
                    fk = self.frames[k]
                    grouped.append([str(fk.get("label") or fk["id"]), f"{float(fk['x_m']):.3f}", *sig])
            i = j
        return grouped

    def line(
        self,
        text: str,
        style: str = "Body",
        *,
        page: bool = False,
        align: str | None = None,
        math_subscripts: bool = False,
    ) -> None:
        """Append one paragraph in the shared Handoff typography family."""
        paragraph(
            self.body,
            text,
            "Handoff" + style,
            page_break=page,
            align=align,
            math_subscripts=math_subscripts,
        )

    def table(
        self,
        caption: str,
        headers: Sequence[str | TableCell],
        rows: Iterable[Sequence[str | TableCell]],
        widths: Sequence[int],
        *,
        math_subscripts: bool = False,
    ) -> None:
        """Add a caption and fixed-grid repeating-header Word table with non-breaking numeric units."""
        self.line(caption, "Caption", math_subscripts=math_subscripts)
        clean_headers = [_bind_cell_nbsp(cell) for cell in headers]
        clean_rows = [[_bind_cell_nbsp(cell) for cell in row] for row in rows]
        add_table(self.body, self.table_style, widths, [clean_headers], clean_rows)

    def structured_note(self, pieces: Sequence[tuple[str, bool]]) -> None:
        """Emit a note paragraph rendering only explicit mathematical symbol tokens with native subscripts."""
        node = paragraph(self.body, "", "HandoffNote")
        for chunk, is_symbol in pieces:
            if not chunk:
                continue
            if is_symbol:
                run_math_text(node, chunk)
            else:
                run(node, chunk)

    def build(self) -> None:
        """Compose Cover + Chapters 1–6 (landscape Ch. 5) + Appendix A aligned with archive template."""
        # Dedicated 3-line Cover Page.
        cover = paragraph(self.body, f"{self.aircraft_name} 座舱热载荷计算报告", "HandoffCoverTitle")
        word(cover.find(W + "pPr"), "spacing", before="4200", after="480")
        self.line(self._cover_subtitle(), "CoverSubtitle")
        self.line(date.today().strftime("%Y 年 %m 月"), "CoverDate")

        self._chapter_overview()
        self._chapter_inputs()
        self._chapter_methods()
        self._chapter_worked()
        section_break(self.body, self.layout, "body")
        self._chapter_results()
        section_break(self.body, self.layout, "results")
        self._chapter_conclusion()
        self._appendix_small_dt()
        self.body.append(section_properties(self.layout, "appendix"))

    def _chapter_overview(self) -> None:
        """Chapter 1: Scope, operating envelope, hot/cold extrema, and dual blueprint figures."""
        self.line("1　概述", "Chapter", page=True)
        ground = sum(self._case_mode(c) == "ground" for c in self.cases)
        flight = sum(self._case_mode(c) == "flight" for c in self.cases)
        segments = self.model.get("segments") or []

        active_paths = ["净蒙皮", "隔框与长桁"]
        if self.floors_info:
            active_paths.append("气密地板")
        if self.model.get("partitions") or self.model.get("bulkheads"):
            active_paths.append("隔板")
        if self.windows_info:
            active_paths.extend(["透明面导热", "太阳辐射透射"])
        if any(abs(float(c.get("internal_w") or 0.0)) > 1e-9 for c in self.cases):
            active_paths.append("舱内人员与设备热源")

        scope_bits = [
            f"本报告针对「{self.aircraft_name}」开展座舱热载荷与等效热导 UA 计算",
            f"计算涵盖{'、'.join(active_paths)}",
        ]
        if self.frames or segments or self.zone_specs:
            scope_bits.append(f"机体模型包含 {len(self.frames)} 道隔框、{len(segments)} 个舱段与 {len(self.zone_specs)} 个温区")
        self.line("；".join(scope_bits) + "。正值表示舱内得热，负值表示向外散热。")

        env_bits = [f"工况覆盖：{self.scenario_set_name}，共 {len(self.cases)} 个计算工况"]
        if ground or flight:
            env_bits.append(f"其中地面工况 {ground} 个、空中工况 {flight} 个")
        self.line("，".join(env_bits) + "。")

        if self.cases:
            coldest = min(self.cases, key=self._case_total)
            hottest = max(self.cases, key=self._case_total)
            cold_val = self._case_total(coldest)
            hot_val = self._case_total(hottest)
            cold_tag = "最大散热（冷端）" if cold_val < 0.0 else "最小总热载荷（冷端）"
            hot_tag = "最大得热（热端）" if hot_val > 0.0 else "最大总热载荷（热端）"
            self.line(
                f"包线极值：{cold_tag}为 {_case_label(coldest)}，总热载荷 {cold_val:.2f} W；"
                f"{hot_tag}为 {_case_label(hottest)}，总热载荷 {hot_val:.2f} W。"
            )

    def _chapter_inputs(self) -> None:
        """Chapter 2: Complete vNext/v3 input tables, gracefully omitting empty subsystems."""
        self.line("2　输入数据", "Chapter", page=True)
        sec_idx = 0
        tbl_idx = 0

        seg_info = self._collect_segments_info()
        if seg_info:
            sec_idx += 1
            tbl_idx += 1
            self.line(f"2.{sec_idx}　舱段与面积", "Section")
            self.table(
                f"表 2-{tbl_idx}　舱段与面积几何",
                ["舱段", "所属温区", "站位范围", "长度 m", "蒙皮面积 m²", "净蒙皮面积 m²"],
                [[r["name"], r["zone_name"], r["span"], r["length_m"], r["opaque_m2"], r["net_m2"]] for r in seg_info],
                [2258, 1200, 1200, 1000, 1650, 1650],
            )

        if self.wall_rows:
            sec_idx += 1
            tbl_idx += 1
            self.line(f"2.{sec_idx}　隔热层与壁板腔深", "Section")
            self.line("各舱段（或分带）壁板腔深、隔热层、内饰板及外/内空气夹层参数汇总如下。")
            self.table(
                f"表 2-{tbl_idx}　壁板腔深与隔热层参数",
                ["舱段 / 分带", "壁板腔深 mm", "隔热层 mm", "内饰板 mm", "外气隙 mm", "内气隙 mm"],
                self.wall_rows,
                [2358, 1300, 1400, 1100, 1400, 1400],
            )

        if self.floors_info:
            sec_idx += 1
            tbl_idx += 1
            self.line(f"2.{sec_idx}　气密地板", "Section")
            self.table(
                f"表 2-{tbl_idx}　气密地板构造参数",
                ["所属舱段 / 地板", "面积 m²", "传热模型", "隔热层 mm", "邻接边界与构造说明"],
                self.floors_info,
                [2158, 1100, 2100, 1200, 2400],
            )

        em_rows = self._collect_emissivity_convection_rows()
        if em_rows:
            sec_idx += 1
            tbl_idx += 1
            self.line(f"2.{sec_idx}　表面发射率与对流条件", "Section")
            self.table(
                f"表 2-{tbl_idx}　表面发射率、对流条件与舱温设定",
                ["位置 / 参数", "取值", "说明"],
                em_rows,
                [2658, 1800, 4500],
            )

        mat_rows = self._collect_material_rows()
        if mat_rows:
            sec_idx += 1
            tbl_idx += 1
            self.line(f"2.{sec_idx}　材料物性", "Section")
            self.table(
                f"表 2-{tbl_idx}　材料热物性参数",
                ["材料名称", "类别", "导热系数 W/(m·K)", "密度 kg/m³", "比热容 J/(kg·K)"],
                mat_rows,
                [2558, 1300, 1900, 1600, 1600],
            )

        if self.windows_info:
            sec_idx += 1
            tbl_idx += 1
            self.line(f"2.{sec_idx}　舷窗与风挡", "Section")
            self.table(
                f"表 2-{tbl_idx}　透明面面积、传热系数与透射率",
                ["窗组名称", "所属舱段", "片数", "单片 m²", "合计 m²", "U W/(m²·K)", "透射率 τ"],
                [
                    [
                        w["name"],
                        w["seg_name"],
                        str(w["count"]),
                        f"{w['area_m2']:g}",
                        f"{w['total_area_m2']:.3f}",
                        f"{w['u_w_m2_k']:.3f}",
                        f"{w['transmittance']:.3f}",
                    ]
                    for w in self.windows_info
                ],
                [1758, 1500, 800, 1200, 1200, 1300, 1200],
            )

        frame_rows = self._collect_frame_rows()
        if frame_rows:
            sec_idx += 1
            tbl_idx += 1
            self.line(f"2.{sec_idx}　隔框与长桁几何", "Section")
            str_counts = [
                int(sr.get("count") or 0)
                for seg in (self.model.get("segments") or [])
                if isinstance(seg, Mapping)
                for sr in (seg.get("stringers") or [])
                if isinstance(sr, Mapping) and sr.get("count")
            ]
            if not str_counts and isinstance(self.model.get("stringer_runs"), list):
                str_counts = [int(sr.get("count") or 0) for sr in self.model["stringer_runs"] if isinstance(sr, Mapping) and sr.get("count")]
            if str_counts:
                self.line(f"全机共定义 {len(self.frames)} 道隔框站位，各舱段沿程布置 {min(str_counts)}–{max(str_counts)} 根长桁（热周长用于肋片传热与根部面积扣除）。")
            else:
                self.line(f"全机共定义 {len(self.frames)} 道隔框站位（热周长用于肋片传热与根部面积扣除）。")
            self.table(
                f"表 2-{tbl_idx}　隔框站位与几何参数",
                ["框号", "站位 x m", "框高 mm", "框厚 mm", "热周长 m"],
                frame_rows,
                [2358, 1650, 1650, 1650, 1650],
            )

        if sec_idx == 0:
            self.line("当前导出仅包含求解结果汇总，未附带完整机体几何定义。")

    def _chapter_methods(self) -> None:
        """Chapter 3: Active-model equations numbered (3-1), (3-2), ... with glazing optics table."""
        self.line("3　计算方法", "Chapter", page=True)
        methods = self.options["methods"]
        switches = self.options["switches"]
        sec_idx = 0
        eq_num = 0

        def _emit_eq(expr: str, legend: str) -> None:
            nonlocal eq_num
            eq_num += 1
            _equation(self.body, expr, f"3-{eq_num}")
            self.line("式中　" + legend, "Note", math_subscripts=True)

        # 3.1 Exterior / skin boundary
        sec_idx += 1
        self.line(f"3.{sec_idx}　大气边界与外蒙皮温度", "Section")
        skin_m = methods["skin_boundary"]
        if skin_m in ("coupled_balance_3_67", "adiabatic_radiation_3_68"):
            rhs = "K(T_s − T_c)" if skin_m == "coupled_balance_3_67" else "0"
            _emit_eq(
                f"h_o(T_r − T_s) + ε σ (T_{{sky}}^4 − T_s^4) + α q_s = {rhs}",
                "h_o 为外表面对流换热系数 [W/(m²·K)]，T_r 为恢复温度 [K]，T_s 为外蒙皮温度 [K]，"
                "ε、α 为蒙皮外表面红外发射率与太阳吸收率，T_sky 为等效天空辐射温度 [K]，q_s 为太阳辐照度 [W/m²]。",
            )
        else:
            _emit_eq(
                "T_s = (T_a + 273.15)(1 + f Ma^2) − 273.15",
                "T_s 为蒙皮恢复温度 [℃]，T_a 为大气静温 [℃]，f 为集总恢复因子，Ma 为飞行马赫数；地面停机按包线修正或直接指定外温。",
            )

        # 3.2 Net skin & air gap
        if switches.get("wall", True):
            sec_idx += 1
            self.line(f"3.{sec_idx}　壁板净蒙皮与封闭气隙", "Section")
            _emit_eq(
                "δ_g = max(0, H − δ_i)，K_I = [δ_s/λ_s + δ_i/λ_i + R_g + δ_d/λ_d + 1/h_c]^{−1}",
                "H 为壁板腔深 [m]，δ_i、λ_i 为隔热层有效厚度与导热系数，δ_s、δ_d 为蒙皮与内饰板厚度，"
                "R_g 为空气夹层热阻 [m²·K/W]，h_c 为舱内对流换热系数 [W/(m²·K)]。",
            )
            _emit_eq(
                "R_g = 1/(h′ + h_r)，h_r = ε_n σ (T_2 + T_3)(T_2^2 + T_3^2)",
                "h′ 为气隙自然对流系数 [W/(m²·K)]，h_r 为辐射换热系数 [W/(m²·K)]，"
                "ε_n 为气隙两侧有效发射率，T_2、T_3 为迭代反推的气隙两侧壁温 [K]，σ = 5.67×10⁻⁸ W/(m²·K⁴)。",
            )

            # 3.3 Ribs & stringers
            sec_idx += 1
            self.line(f"3.{sec_idx}　隔框与长桁肋片传热", "Section")
            _emit_eq(
                "m_f = √((2 K_f)/(δ λ))，η_f = tanh(m_f L)/(m_f L)",
                "K_f 为肋片表面传热系数 [W/(m²·K)]，δ、λ、L 为隔框或长桁厚度、导热系数与肋高，η_f 为肋片效率。",
            )
            _emit_eq(
                "Φ_f = 2 K_f b L η_f (T_s − T_c)",
                "Φ_f 为单条肋片热流 [W]，b 为沿程或环向有效长度 [m]，T_s − T_c 为外蒙皮与所属温区温差 [K]。",
            )

        # 3.4 Floors & partitions
        if self.floors_info or self.model.get("partitions") or self.model.get("bulkheads"):
            sec_idx += 1
            self.line(f"3.{sec_idx}　气密地板与隔板传热", "Section")
            if self.floors_info:
                _emit_eq(
                    "Φ_{floor} = K_{bay} A_{net} (T_{adj} − T_c) + K_j A_f η_f (T_p − T_c)",
                    "K_bay 为地板夹层传热系数 [W/(m²·K)]，A_net 为净面板面积 [m²]，T_adj 为下邻腔温度 [℃]，"
                    "K_j、A_f、η_f 为地板梁肋片传热系数、展开面积与效率（给定 U 值模型采用 Φ_floor = U A ΔT）。",
                )
            if self.model.get("partitions") or self.model.get("bulkheads"):
                _emit_eq(
                    "Φ_p = G_b (T_{ext} − T_c) + G_e (T_s − T_e)",
                    "G_b 为隔板平壁热导 [W/K]，G_e 为边缘肋片等效热导 [W/K]，T_ext 为外侧或相邻温区温度，T_e 为两侧等效温度。",
                )

        # 3.5 Glazing & solar
        if self.windows_info:
            sec_idx += 1
            self.line(f"3.{sec_idx}　透明面导热与太阳辐射", "Section")
            _emit_eq(
                "Φ_g = Σ U_i N_i A_i (T_s − T_{c,i})",
                "U_i 为第 i 组透明面传热系数 [W/(m²·K)]，N_i、A_i 为片数与单片面积 [m²]，T_c,i 为所属温区舱温 [℃]。",
            )
            if methods["glazing_optics"] == "multilayer_reflection_3_41":
                _emit_eq(
                    "Φ_{sol} = Σ (Q_{t,i} + Q_{a,i})",
                    "Q_t,i 为多层透明面直接透射热流 [W]，Q_a,i 为玻璃层吸收太阳辐射后的二次向舱放热 [W]。",
                )
            else:
                _emit_eq(
                    "A_{eq,i} = N_i A_{opt,i} τ_i μ_i，Φ_{sol} = q_s Σ A_{eq,i}",
                    "A_opt,i 为光学单片面积 [m²]，τ_i 为短波透射率，μ_i 为法向与太阳方向投影余弦，q_s 为太阳辐照度 [W/m²]。",
                )
            self.line(f"太阳入射策略：{self._solar_policy_label()}。各透明面光学参数见表 3-1。")
            self.table(
                "表 3-1　透明面法向与光学透射参数",
                ["窗组名称", "片数", "光学面积 m²", "nx", "ny", "nz", "透射率 τ"],
                [
                    [
                        w["name"],
                        str(w["optical_count"]),
                        f"{w['optical_area_m2']:g}",
                        f"{w['nx']:.3f}",
                        f"±{abs(w['ny']):.3f}" if w["symmetric"] and abs(w["ny"]) > 1e-6 else f"{w['ny']:.3f}",
                        f"{w['nz']:.3f}",
                        f"{w['transmittance']:.3f}",
                    ]
                    for w in self.windows_info
                ],
                [1958, 900, 1500, 1150, 1150, 1150, 1150],
            )

        # 3.6 Balance & UA
        sec_idx += 1
        self.line(f"3.{sec_idx}　热平衡汇总与等效热导 UA", "Section")
        _emit_eq(
            "Φ_{total} = Φ_{wall} + Φ_{fb} + Φ_{glz} + Φ_{int}",
            "Φ_wall 为外壁净蒙皮与框桁热流 [W]，Φ_fb 为地板与隔板热流 [W]，Φ_glz 为透明面导热与太阳透射热流 [W]，Φ_int 为内部热源 [W]。",
        )
        _emit_eq(
            "UA = Φ_{struct} / (T_s − T_c)",
            "UA 为结构等效热导 [W/K]，Φ_struct 仅包含外壁、框桁、地板、隔板与透明面导热支路；当 |T_s − T_c| = 0 时记作「/」。",
        )

    def _chapter_worked(self) -> None:
        """Chapter 4: Worked numerical breakdown for the representative scenario with numbered equations."""
        if not self.representative:
            return
        rep = self.representative
        rep_label = _case_label(rep)
        self.line(f"4　代表工况计算过程（{rep_label}）", "Chapter", page=True)
        outer = self._case_outer_temp(rep)
        cabin_c = self._case_cabin_temp(rep)
        dt = self._case_delta_t(rep)
        phys = rep.get("physical_outputs") if isinstance(rep.get("physical_outputs"), Mapping) else {}
        op = phys.get("operating_point") if isinstance(phys.get("operating_point"), Mapping) else {}
        scenario = rep.get("scenario") if isinstance(rep.get("scenario"), Mapping) else {}
        eq_num = 0
        sec_idx = 0

        def _next_eq(expr: str) -> None:
            nonlocal eq_num
            eq_num += 1
            _equation(self.body, expr, f"4-{eq_num}")

        # 4.1 Boundary condition
        sec_idx += 1
        self.line(f"4.{sec_idx}　工况边界与温差", "Section")
        amb = op.get("ambient_c") if op.get("ambient_c") is not None else scenario.get("ambient_temperature_c", scenario.get("ambient_c"))
        mach = op.get("mach") if op.get("mach") is not None else scenario.get("mach")
        f_eff = op.get("recovery_factor_effective")
        alt_str = self._case_altitude(rep)
        cond_bits = [f"高度 {alt_str} m" if alt_str != "—" else "高度未指定"]
        if amb is not None:
            cond_bits.append(f"环境静温 {float(amb):.2f} ℃")
        if mach is not None:
            cond_bits.append(f"马赫数 {float(mach):.3f}")
        if f_eff is not None:
            cond_bits.append(f"恢复因子 f = {float(f_eff):.4f}")
        if outer is not None:
            cond_bits.append(f"外蒙皮温度 {outer:.2f} ℃")
        cond_bits.append(f"平均舱温 {cabin_c:.2f} ℃")
        self.line("代表工况条件：" + "，".join(cond_bits) + "。")
        if outer is not None and dt is not None:
            _next_eq(f"ΔT = T_s − T_c = {outer:.2f} − ({cabin_c:.2f}) = {dt:.2f} K")

        # 4.2 Wall & rib per-segment breakdown
        sec_idx += 1
        self.line(f"4.{sec_idx}　围护壁面与框桁演算", "Section")
        wall_w = float(rep.get("wall_w") or 0.0)
        phys_segs = phys.get("segments") if isinstance(phys.get("segments"), Mapping) else {}
        skin_bals = phys.get("skin_balances_by_id") if isinstance(phys.get("skin_balances_by_id"), Mapping) else {}
        seg_name_map = {
            str(s.get("id")): str(s.get("name") or s.get("id"))
            for s in (self.model.get("segments") or [])
            if isinstance(s, Mapping) and s.get("id")
        }
        skin_sum = 0.0
        rib_sum = 0.0
        seg_rows: list[list[str]] = []
        for sid, sdata in phys_segs.items():
            if not isinstance(sdata, Mapping):
                continue
            sk_w = float(sdata.get("skin_heat_w") or 0.0)
            rb_w = float(sdata.get("rib_heat_w") or 0.0)
            tot_seg = float(sdata.get("heat_w") or (sk_w + rb_w))
            skin_sum += sk_w
            rib_sum += rb_w
            local_t = skin_bals.get(sid, {}).get("skin_temperature_c", outer) if isinstance(skin_bals.get(sid), Mapping) else outer
            seg_rows.append([
                seg_name_map.get(str(sid), str(sid)),
                f"{float(sdata.get('net_skin_area_m2') or 0.0):.3f}",
                f"{sk_w:.2f}",
                f"{rb_w:.2f}",
                f"{tot_seg:.2f}",
                f"{float(local_t):.2f}" if local_t is not None else "—",
            ])
        if seg_rows:
            _next_eq(f"Φ_{{wall}} = Φ_{{skin}} + Φ_{{rib}} = {skin_sum:.2f} + ({rib_sum:.2f}) = {wall_w:.2f} W")
            self.table(
                "表 4-1　代表工况各舱段壁面与框桁传热明细",
                ["舱段", "净蒙皮 m²", "净蒙皮 W", "框桁肋片 W", "壁面合计 W", "局部外温 ℃"],
                seg_rows,
                [2358, 1300, 1350, 1350, 1350, 1250],
            )
        else:
            _next_eq(f"Φ_{{wall}} = {wall_w:.2f} W")

        # 4.3 Floor & partitions
        fb_w = float(rep.get("floor_bulkhead_w") or 0.0)
        floor_w = float(rep.get("floor_w") or 0.0)
        bh_w = float(rep.get("bulkhead_w") or 0.0)
        if self.floors_info or self.model.get("partitions") or self.model.get("bulkheads") or abs(fb_w) > 1e-9:
            sec_idx += 1
            self.line(f"4.{sec_idx}　气密地板与隔板演算", "Section")
            if abs((floor_w + bh_w) - fb_w) <= 0.05:
                _next_eq(f"Φ_{{fb}} = Φ_{{floor}} + Φ_{{bh}} = {floor_w:.2f} + ({bh_w:.2f}) = {fb_w:.2f} W")
            else:
                _next_eq(f"Φ_{{fb}} = {fb_w:.2f} W")

        # 4.4 Glazing & solar
        glz_tot = float(rep.get("glazing_solar_w") or 0.0)
        glz_cond = float(rep.get("glazing_w") or 0.0)
        glz_sol = float(rep.get("solar_w") or 0.0)
        if abs(glz_cond) <= 1e-12 and abs(glz_sol) <= 1e-12 and abs(glz_tot) > 1e-12:
            for src in (rep.get("sankey") or {}).get("sources") or ():
                if isinstance(src, Mapping):
                    if src.get("id") == "glazing":
                        glz_cond = float(src.get("total_w") or 0.0)
                    elif src.get("id") == "solar":
                        glz_sol = float(src.get("total_w") or 0.0)
        if self.windows_info or abs(glz_tot) > 1e-9:
            sec_idx += 1
            self.line(f"4.{sec_idx}　透明面导热与太阳辐射演算", "Section")
            irrad = phys.get("solar_irradiance_w_m2")
            if irrad is not None:
                self.line(f"当前工况太阳辐照度 q_s = {float(irrad):.2f} W/m²，采用{self._solar_policy_label()}。", math_subscripts=True)
            if abs((glz_cond + glz_sol) - glz_tot) <= 0.05:
                _next_eq(f"Φ_{{glz}} = Φ_{{cond}} + Φ_{{sol}} = {glz_cond:.2f} + ({glz_sol:.2f}) = {glz_tot:.2f} W")
            else:
                _next_eq(f"Φ_{{glz}} = {glz_tot:.2f} W")

        # 4.5 Internal loads & node trace audit
        int_w = float(rep.get("internal_w") or 0.0)
        sec_idx += 1
        self.line(f"4.{sec_idx}　内部热源与分项演算追溯", "Section")
        _next_eq(f"Φ_{{int}} = {int_w:.2f} W")

        traces = rep.get("node_traces") or {}
        if traces:
            has_titled_stage_traces = any(
                isinstance(t, Mapping) and str(t.get("title") or "").strip() and k not in self.hidden
                for k, t in traces.items()
            )
            explained: set[str] = set()
            for key, trace in traces.items():
                if not isinstance(trace, Mapping) or key in self.hidden or trace.get("visibility") == "redacted":
                    continue
                raw_title = str(trace.get("title") or "").strip()
                if not raw_title and has_titled_stage_traces and ":" in str(key):
                    continue
                heading = raw_title or {
                    "segment": "舱段传热演算",
                    "window": "透明面换热演算",
                    "floor": "气密地板传热演算",
                    "partition": "隔板传热演算",
                    "boundary": "工况边界推导",
                    "geometry": "几何统计",
                    "wall": "围护壁面传热",
                    "balance": "总热平衡汇总",
                }.get(str(key).partition(":")[0], "分项热载荷演算")
                formula = trace.get("formula_notation") or trace.get("formula_text")
                outputs = trace.get("outputs") if isinstance(trace.get("outputs"), list) else []
                warnings = trace.get("warnings") if isinstance(trace.get("warnings"), list) else []
                iterations = trace.get("iterations") if isinstance(trace.get("iterations"), list) else []
                has_iter = bool(iterations and isinstance(iterations[-1], Mapping) and "delta_r" in iterations[-1])
                show_formula = bool(formula and formula not in explained)
                if not show_formula and not outputs and not warnings and not has_iter:
                    continue
                self.line(heading, "Subsection")
                if show_formula:
                    _equation(self.body, str(formula))
                    sym_entries = _collect_symbol_entries(trace.get("symbols", []))
                    if sym_entries:
                        pieces: list[tuple[str, bool]] = [("式中　", False)]
                        for idx, (sym, desc, unit) in enumerate(sym_entries):
                            if idx:
                                pieces.append(("，", False))
                            if sym:
                                pieces.append((sym, True))
                                if desc:
                                    pieces.append((f" {desc}", False))
                            elif desc:
                                pieces.append((desc, False))
                            if unit:
                                pieces.append((f" [{unit}]", False))
                        self.structured_note(pieces)
                    explained.add(str(formula))
                if outputs:
                    out_pieces: list[tuple[str, bool]] = []
                    for entry in outputs:
                        if not isinstance(entry, Mapping):
                            continue
                        label = str(entry.get("label") or _clean_symbol_text(entry.get("symbol")) or entry.get("name") or "").strip()
                        sym = _clean_symbol_text(entry.get("symbol", ""))
                        val_str = _format_trace_value(entry.get("value"), str(entry.get("unit", "")))
                        if not label and not sym:
                            continue
                        if out_pieces:
                            out_pieces.append(("，", False))
                        if label and sym and sym != label:
                            out_pieces.append((f"{label}（", False))
                            out_pieces.append((sym, True))
                            out_pieces.append((f"）= {val_str}", False))
                        elif sym:
                            out_pieces.append((sym, True))
                            out_pieces.append((f" = {val_str}", False))
                        else:
                            out_pieces.append((f"{label} = {val_str}", False))
                    if out_pieces:
                        self.structured_note([("计算结果：", False), *out_pieces, ("。", False)])
                for warn in warnings:
                    self.line(str(warn), "Note")
                if has_iter:
                    self.line(f"收敛记录：共 {len(iterations)} 轮，末次 ΔR = {iterations[-1]['delta_r']:.6g} m²·K/W。", "Note")

        # 4.6 Total balance & UA
        sec_idx += 1
        self.line(f"4.{sec_idx}　总热平衡与等效热导 UA 汇总", "Section")
        tot_w = self._case_total(rep)
        struct_w = _parametric_case_structural_w(rep)
        ua_val = self._case_ua_total(rep)
        _next_eq(f"Φ_{{total}} = {wall_w:.2f} + ({fb_w:.2f}) + ({glz_tot:.2f}) + ({int_w:.2f}) = {tot_w:.2f} W")
        ua_disp = f"{ua_val:.2f} W/K" if ua_val is not None else "/"
        if dt is not None and abs(dt) > 1e-12:
            _next_eq(f"UA = Φ_{{struct}}/ΔT = {struct_w:.2f}/({dt:.2f}) = {ua_disp}")
        else:
            _next_eq("UA = Φ_{struct}/ΔT = /")
        if self.zone_specs:
            z_summary = "，".join(f"{zname} {self._case_zone_value(rep, zid):.2f} W" for zid, zname in self.zone_specs)
            self.line(f"分温区热载荷汇总：{z_summary}；整机总热载荷 {tot_w:.2f} W。")

    def _chapter_results(self) -> None:
        """Chapter 5 (landscape): Mode/weather-grouped Heat Load (W) + UA (W/K) paired tables."""
        self.line("5　包线工况结果", "Chapter")
        if not self.cases:
            self.line("本次导出未包含计算工况。")
            return
        self.line(
            "以下按工况模式（地面/空中）与天气条件分组列出各工况热载荷分项表（W）与结构等效热导 UA 表（W/K）。"
            "UA 按结构热载荷除以蒙皮与舱内温差计算，当温差为零时记作「/」。"
        )

        n_zones = len(self.zone_specs)
        show_inline_zones = 1 <= n_zones <= 4
        if show_inline_zones:
            heat_widths_map = {
                1: [2915, 1000, 1000, 1050, 1350, 1350, 1350, 1350, 1550, 1600],
                2: [2515, 950, 950, 1000, 1250, 1250, 1250, 1250, 1350, 1350, 1400],
                3: [2215, 850, 850, 950, 1150, 1150, 1150, 1150, 1200, 1200, 1200, 1450],
                4: [2015, 800, 800, 900, 1080, 1080, 1080, 1080, 1120, 1120, 1120, 1120, 1210],
            }
            ua_widths_map = {
                1: [2781, 1200, 1200, 1300, 1400, 1800, 1850, 1850],
                2: [2581, 1100, 1100, 1200, 1300, 1600, 1500, 1500, 1500],
                3: [2381, 1000, 1000, 1100, 1200, 1400, 1325, 1325, 1325, 1325],
                4: [2181, 950, 950, 1050, 1100, 1350, 1160, 1160, 1160, 1160, 1160],
            }
            heat_widths = heat_widths_map[n_zones]
            ua_widths = ua_widths_map[n_zones]
            heat_headers = [
                "工况", "高度 m", "舱温 ℃", "外温 ℃",
                "外壁框桁", "地板隔板", "窗与太阳", "内部热源",
                *(f"{zname} W" for _, zname in self.zone_specs),
                "总载荷 W",
            ]
            ua_headers = [
                "工况", "高度 m", "舱温 ℃", "外温 ℃", "温差 ΔT K", "结构载荷 W",
                *(f"{zname} UA" for _, zname in self.zone_specs),
                "总 UA W/K",
            ]
        else:
            heat_widths = [3515, 1000, 1000, 1100, 1550, 1550, 1550, 1550, 1700]
            ua_widths = [3381, 1400, 1400, 1450, 1650, 2050, 2050]
            heat_headers = ["工况", "高度 m", "舱温 ℃", "外温 ℃", "外壁框桁", "地板隔板", "窗与太阳", "内部热源", "总载荷 W"]
            ua_headers = ["工况", "高度 m", "舱温 ℃", "外温 ℃", "温差 ΔT K", "结构载荷 W", "总 UA W/K"]

        mode_buckets: list[tuple[str, str, list[dict]]] = []
        ground_cases = [c for c in self.cases if self._case_mode(c) == "ground"]
        flight_cases = [c for c in self.cases if self._case_mode(c) == "flight"]
        other_cases = [c for c in self.cases if self._case_mode(c) not in ("ground", "flight")]
        if ground_cases:
            mode_buckets.append(("ground", "地面", ground_cases))
        if flight_cases:
            mode_buckets.append(("flight", "空中", flight_cases))
        if other_cases:
            mode_buckets.append(("other", "计算", other_cases))

        sec_idx = 0
        tbl_idx = 1
        for mode_key, mode_cn, bucket in mode_buckets:
            sec_idx += 1
            self.line(f"5.{sec_idx}　{mode_cn}工况", "Section")
            by_weather: dict[str, list[dict]] = {}
            for c in bucket:
                by_weather.setdefault(_weather(c), []).append(c)

            for weather_name, group_cases in by_weather.items():
                title_prefix = f"{mode_cn} {weather_name}" if mode_key != "other" else weather_name
                heat_rows: list[list[str]] = []
                ua_rows: list[list[str]] = []
                for c in group_cases:
                    outer = self._case_outer_temp(c)
                    cabin = self._case_cabin_temp(c)
                    dt = self._case_delta_t(c)
                    wall_w = float(c.get("wall_w") or 0.0)
                    fb_w = float(c.get("floor_bulkhead_w") or 0.0)
                    glz_w = float(c.get("glazing_solar_w") or 0.0)
                    int_w = float(c.get("internal_w") or 0.0)
                    tot_w = self._case_total(c)
                    struct_w = _parametric_case_structural_w(c)
                    ua_tot = self._case_ua_total(c)

                    head = [
                        _case_label(c),
                        self._case_altitude(c),
                        f"{cabin:.1f}",
                        f"{outer:.2f}" if outer is not None else "—",
                    ]
                    if show_inline_zones:
                        heat_rows.append([
                            *head,
                            f"{wall_w:.2f}",
                            f"{fb_w:.2f}",
                            f"{glz_w:.2f}",
                            f"{int_w:.2f}",
                            *(f"{self._case_zone_value(c, zid):.2f}" for zid, _ in self.zone_specs),
                            f"{tot_w:.2f}",
                        ])
                        ua_rows.append([
                            *head,
                            f"{dt:.2f}" if dt is not None else "—",
                            f"{struct_w:.2f}",
                            *(_number(self._case_zone_ua(c, zid), 1) for zid, _ in self.zone_specs),
                            _number(ua_tot, 1),
                        ])
                    else:
                        heat_rows.append([
                            *head,
                            f"{wall_w:.2f}",
                            f"{fb_w:.2f}",
                            f"{glz_w:.2f}",
                            f"{int_w:.2f}",
                            f"{tot_w:.2f}",
                        ])
                        ua_rows.append([
                            *head,
                            f"{dt:.2f}" if dt is not None else "—",
                            f"{struct_w:.2f}",
                            _number(ua_tot, 1),
                        ])

                self.table(f"表 5-{tbl_idx}　{title_prefix}（热载荷分项表，单位：W）", heat_headers, heat_rows, heat_widths)
                self.table(f"表 5-{tbl_idx + 1}　{title_prefix} 的 UA（W/K，结构热载荷/温差）", ua_headers, ua_rows, ua_widths)
                tbl_idx += 2

        if n_zones >= 5:
            picked: list[tuple[str, dict]] = []
            seen_ids: set[str] = set()
            for role_tag, candidate in (
                ("代表工况", self.representative),
                ("冷端极值", min(self.cases, key=self._case_total)),
                ("热端极值", max(self.cases, key=self._case_total)),
            ):
                if candidate is not None:
                    cid = str(candidate.get("scenario_id") or id(candidate))
                    if cid not in seen_ids:
                        seen_ids.add(cid)
                        picked.append((role_tag, candidate))
            if picked:
                sec_idx += 1
                self.line(f"5.{sec_idx}　多温区代表与极值工况分温区汇总", "Section")
                n_cols = len(picked)
                val_w = (14515 - 3015) // n_cols
                rem = 14515 - 3015 - val_w * n_cols
                z_widths = [3015 + rem] + [val_w] * n_cols
                z_headers = ["温区", *(f"{tag}：{_case_label(c)}" for tag, c in picked)]
                z_rows = [
                    [zname, *(f"{self._case_zone_value(c, zid):.2f}" for _, c in picked)]
                    for zid, zname in self.zone_specs
                ]
                z_rows.append(["合计", *(f"{self._case_total(c):.2f}" for _, c in picked)])
                self.table(f"表 5-{tbl_idx}　代表与极值工况分温区热载荷（W）", z_headers, z_rows, z_widths)

    def _chapter_conclusion(self) -> None:
        """Chapter 6 (portrait): Extrema summary, active physics assumptions, and exclusions."""
        self.line("6　结论与假设", "Chapter")
        if self.cases:
            coldest = min(self.cases, key=self._case_total)
            hottest = max(self.cases, key=self._case_total)
            cold_val, hot_val = self._case_total(coldest), self._case_total(hottest)
            cold_tag = "最冷工况（最大散热）" if cold_val < 0.0 else "最小负荷工况（冷端）"
            hot_tag = "最热工况（最大得热）" if hot_val > 0.0 else "最大负荷工况（热端）"
            self.line(f"▪ {hot_tag}：{_case_label(hottest)}，总热载荷 {hot_val:.2f} W。")
            self.line(f"▪ {cold_tag}：{_case_label(coldest)}，总热载荷 {cold_val:.2f} W。")
            ground_cases = [c for c in self.cases if self._case_mode(c) == "ground"]
            flight_cases = [c for c in self.cases if self._case_mode(c) == "flight"]
            if ground_cases and flight_cases:
                g_hot = max(ground_cases, key=self._case_total)
                f_hot = max(flight_cases, key=self._case_total)
                self.line(
                    f"▪ 分模式热端：地面最热为 {_case_label(g_hot)}（{self._case_total(g_hot):.2f} W），"
                    f"空中最热为 {_case_label(f_hot)}（{self._case_total(f_hot):.2f} W）。"
                )
            if self.representative:
                ua_rep = self._case_ua_total(self.representative)
                dt_rep = self._case_delta_t(self.representative)
                if ua_rep is not None and dt_rep is not None:
                    self.line(
                        f"▪ 代表工况（{_case_label(self.representative)}）温差 ΔT = {dt_rep:.2f} K，"
                        f"结构等效热导 UA = {ua_rep:.2f} W/K。"
                    )

        self.line("6.1　计算模型与工程假设", "Section")
        methods = self.options["methods"]
        switches = self.options["switches"]
        method_titles = (
            ("skin_boundary", "外蒙皮边界模型"),
            ("air_gap", "壁板气隙传热模型"),
            ("interior_h", "舱内对流换热模型"),
            ("glazing_optics", "透明面光学模型"),
            ("partition", "端隔板传热模型"),
        )
        for key, label in method_titles:
            val = methods.get(key, "")
            desc = _PHYSICS_METHOD_LABELS.get((key, val), "工程稳态传热模型")
            self.line(f"{label}：{desc}。", "Note")
        self.line(f"太阳辐射策略：{self._solar_policy_label()}。", "Note")

        disabled_names = [
            label
            for key, label in (
                ("wall", "围护壁面"),
                ("floor", "气密地板"),
                ("partitions", "隔板"),
                ("glazing_conduction", "透明面导热"),
                ("solar_radiation", "太阳辐射"),
                ("personnel", "人员显热"),
                ("equipment", "设备发热"),
                ("ventilated_gap", "通风夹层"),
                ("internal_radiation", "舱内长波辐射"),
                ("anti_icing", "防冰向舱放热"),
                ("leakage", "空气泄漏"),
            )
            if not switches.get(key, False)
        ]
        exclusions = dict.fromkeys(
            str(item.get("label") or item.get("reason") or "")
            for c in self.cases
            for item in ((c.get("sankey") or {}).get("excluded") or ())
            if isinstance(item, Mapping) and (item.get("label") or item.get("reason"))
        )
        if disabled_names:
            self.line("未启用支路或未计入项：" + "、".join(disabled_names) + "。", "Note")
        if exclusions:
            self.line("求解期跳过的构件：" + "、".join(exclusions) + "。", "Note")

    def _appendix_small_dt(self) -> None:
        """Appendix A: List cases with |T_s - T_c| < 5 K and explain denominator amplification."""
        self.line("附录 A　小温差工况 UA 异常值", "Chapter", page=True)
        _equation(self.body, "Φ_{struct} = Φ_{wall} + Φ_{floor} + Φ_{part} + Φ_{glz}", "A-1")
        _equation(self.body, "UA = Φ_{struct} / (T_s − T_c)", "A-2")
        self.line(
            "式中　Φ_struct 为结构热载荷 [W]，T_s、T_c 分别为外蒙皮温度与座舱平均温度 [℃]。"
            "当 |T_s − T_c| 较小时，受外界环境温度驱动的地板与端隔板热流不会同步归零，"
            "被小分母放大后可引起 UA 数值偏大甚至反号；温差为零时 UA 无定义，记作「/」。",
            "Note",
            math_subscripts=True,
        )
        small: list[tuple[dict, float]] = []
        for c in self.cases:
            dt = self._case_delta_t(c)
            if dt is not None and abs(dt) < 5.0:
                small.append((c, dt))

        if not small:
            self.line("本次计算包线内无 |T_s − T_c| < 5 K 的小温差工况。", math_subscripts=True)
            return

        rows = [
            [
                _case_label(c),
                self._case_altitude(c),
                f"{dt:.3f}",
                f"{float(c.get('wall_w') or 0.0):.2f}",
                f"{float(c.get('floor_bulkhead_w') or 0.0):.2f}",
                _number(self._case_ua_total(c), 1),
            ]
            for c, dt in small
        ]
        self.table(
            "表 A-1　|T_s − T_c| < 5 K 的工况及其 UA",
            ["工况", "高度 m", "ΔT K", "外壁框桁 W", "地板隔板 W", "总 UA W/K"],
            rows,
            [2658, 1100, 1300, 1300, 1300, 1300],
            math_subscripts=True,
        )
        for c, dt in small:
            struct_w = _parametric_case_structural_w(c)
            ua_s = _number(self._case_ua_total(c), 1)
            self.line(
                f"{_case_label(c)}：ΔT = {dt:.3f} K，结构热载荷 {struct_w:.2f} W，折合 UA = {ua_s} W/K。",
                "Note",
            )


def generate_workflow_docx(
    result: Mapping[str, Any],
    *,
    blueprint_png: bytes | None = None,
    blueprint_iso_png: bytes | None = None,
    embed_blueprint: bool = False,
    project: Mapping[str, Any] | None = None,
) -> bytes:
    """Build the pure engineering Word calculation report (no schematic blueprints or 3D models)."""
    del blueprint_png, blueprint_iso_png, embed_blueprint
    result = redact(result)
    layout = ET.parse(TEMPLATES / "handoff_layout.xml").getroot()
    body = ET.Element(W + "body")
    cases = _cases(result)
    hidden = {n["id"] for n in result.get("workflow", {}).get("nodes", []) if n.get("visibility") == "redacted"}
    snapshot = result.get("report_snapshot") or {}
    is_delivery = bool(cases and snapshot.get("effective_parameters_snapshot") and "representative_details" in snapshot)
    is_parametric = (not is_delivery) and _is_parametric_result(result, cases, project)
    header_title = "座舱结构热载荷计算报告"
    if is_delivery:
        _DeliveryReport(body, layout, result, cases, hidden).build()
    elif is_parametric:
        report = _ParametricReport(body, layout, result, cases, hidden, project=project)
        header_title = f"{report.aircraft_name} 座舱热载荷计算报告"
        report.build()
    else:
        title = f"工作流计算书 {result.get('workflow_id', '')}"
        paragraph(body, title, "HandoffChapter")
        paragraph(body, f"工况集 {result.get('scenario_set_id', '')}，案例数 {len(cases)}", "HandoffBody")
        _equation(body, "Φ_{total}=Σ Φ_i")
        _traces(body, cases, hidden)
        body.append(section_properties(layout, "appendix"))
    return build_docx_package(body, styles_xml=(TEMPLATES / "handoff_styles.xml").read_bytes(),
                              title=header_title, media=None)


def _html_table(headers: Sequence[str], rows: Sequence[Sequence[str]], caption: str = "") -> str:
    """Render one accessible HTML table with optional caption."""
    cap = f"<caption>{escape(caption)}</caption>" if caption else ""
    head = "".join(f"<th>{escape(str(h))}</th>" for h in headers)
    body = "".join(
        "<tr>" + "".join(f"<td>{escape(str(cell))}</td>" for cell in row) + "</tr>"
        for row in rows
    )
    return f"<table>{cap}<thead><tr>{head}</tr></thead><tbody>{body}</tbody></table>"


def _render_parametric_html(result: Row, cases: list[dict], hidden: set[str], project: Row | None) -> bytes:
    """Render a clean, styled offline HTML calculation book matching the customer report structure."""
    dummy_body = ET.Element(W + "body")
    dummy_layout = ET.parse(TEMPLATES / "handoff_layout.xml").getroot()
    rep = _ParametricReport(dummy_body, dummy_layout, result, cases, hidden, project=project)
    title = f"{rep.aircraft_name} 座舱热载荷计算报告"

    css = (
        ":root{--ink:#0f172a;--muted:#475569;--line:#cbd5e1;--bg:#f8fafc;--card:#ffffff;--accent:#0f4c81;}"
        "body{font-family:'Microsoft YaHei','PingFang SC','Segoe UI',sans-serif;color:var(--ink);background:var(--bg);"
        "margin:0;padding:24px;line-height:1.65;font-size:14px;}"
        ".sheet{max-width:1160px;margin:0 auto;background:var(--card);padding:36px 44px;border:1px solid var(--line);"
        "border-radius:8px;box-shadow:0 4px 18px rgba(15,23,42,.05);}"
        ".cover{border-bottom:2px solid var(--accent);padding-bottom:18px;margin-bottom:28px;}"
        ".cover h1{margin:0 0 8px;font-size:26px;color:var(--ink);letter-spacing:.5px;}"
        ".cover .sub{color:var(--muted);font-size:14px;margin:4px 0;}"
        "h2{margin:28px 0 12px;padding-bottom:6px;border-bottom:1px solid var(--line);font-size:18px;color:var(--accent);}"
        "h3{margin:18px 0 8px;font-size:15px;color:var(--ink);}"
        ".kpi-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;margin:14px 0 18px;}"
        ".kpi{background:#f1f5f9;border:1px solid var(--line);border-radius:6px;padding:10px 14px;}"
        ".kpi .k{font-size:12px;color:var(--muted);}.kpi .v{font-size:18px;font-weight:700;color:var(--ink);margin-top:2px;}"
        ".blueprint{margin:16px 0;text-align:center;}.blueprint svg{max-width:100%;height:auto;border:1px solid var(--line);border-radius:4px;}"
        ".cap{font-size:12px;color:var(--muted);margin-top:6px;text-align:center;}"
        "table{width:100%;border-collapse:collapse;margin:12px 0 18px;font-size:13px;}"
        "caption{caption-side:top;text-align:left;font-weight:600;color:var(--ink);margin-bottom:6px;}"
        "th,td{border:1px solid var(--line);padding:6px 8px;text-align:right;white-space:nowrap;}"
        "th{background:#f1f5f9;font-weight:600;text-align:center;}"
        "td:first-child{text-align:left;white-space:normal;}"
        "details{border:1px solid var(--line);border-radius:6px;padding:8px 12px;margin:8px 0;background:#fcfdff;}"
        "summary{cursor:pointer;font-weight:600;color:var(--accent);}"
        ".eq{margin:8px 0;padding:8px 12px;background:#f8fafc;border-left:3px solid var(--accent);overflow-x:auto;}"
        "dl{display:grid;grid-template-columns:auto 1fr;gap:4px 12px;margin:6px 0;font-size:13px;}"
        "dt{font-weight:600;color:var(--ink);}dd{margin:0;color:var(--muted);}"
        ".note{font-size:13px;color:var(--muted);}"
        "@media print{body{background:#fff;padding:0;}.sheet{border:none;box-shadow:none;padding:0;}}"
    )

    parts: list[str] = [
        '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">',
        f"<title>{escape(title)}</title>",
        f"<style>{css}</style></head><body><main class=\"sheet\">",
        '<header class="cover">',
        f"<h1>{escape(title)}</h1>",
        f'<div class="sub">{escape(rep._cover_subtitle())}</div>',
        f'<div class="sub">{escape(date.today().strftime("%Y 年 %m 月"))}</div>',
        "</header>",
    ]

    # Chapter 1: Overview
    parts.append('<section id="ch1"><h2>1　概述</h2>')
    if cases:
        coldest = min(cases, key=rep._case_total)
        hottest = max(cases, key=rep._case_total)
        parts.append('<div class="kpi-grid">')
        parts.append(f'<div class="kpi"><div class="k">计算工况数</div><div class="v">{len(cases)}</div></div>')
        parts.append(f'<div class="kpi"><div class="k">最热端总热载荷</div><div class="v">{rep._case_total(hottest):.2f} W</div><div class="k">{escape(_case_label(hottest))}</div></div>')
        parts.append(f'<div class="kpi"><div class="k">最冷端总热载荷</div><div class="v">{rep._case_total(coldest):.2f} W</div><div class="k">{escape(_case_label(coldest))}</div></div>')
        if rep.representative:
            ua_rep = rep._case_ua_total(rep.representative)
            parts.append(f'<div class="kpi"><div class="k">代表工况等效热导 UA</div><div class="v">{_number(ua_rep, 2)} W/K</div><div class="k">{escape(_case_label(rep.representative))}</div></div>')
        parts.append("</div>")
    parts.append("</section>")

    # Chapter 2: Inputs
    parts.append('<section id="ch2"><h2>2　输入数据</h2>')
    seg_info = rep._collect_segments_info()
    if seg_info:
        parts.append(_html_table(
            ["舱段", "所属温区", "站位范围", "长度 m", "蒙皮面积 m²", "净蒙皮面积 m²"],
            [[r["name"], r["zone_name"], r["span"], r["length_m"], r["opaque_m2"], r["net_m2"]] for r in seg_info],
            "表 2-1　舱段与面积几何",
        ))
    if rep.wall_rows:
        parts.append(_html_table(
            ["舱段 / 分带", "壁板腔深 mm", "隔热层 mm", "内饰板 mm", "外气隙 mm", "内气隙 mm"],
            rep.wall_rows,
            "表 2-2　壁板腔深与隔热层参数",
        ))
    if rep.floors_info:
        parts.append(_html_table(
            ["所属舱段 / 地板", "面积 m²", "传热模型", "隔热层 mm", "邻接边界与构造说明"],
            rep.floors_info,
            "表 2-3　气密地板构造参数",
        ))
    em_rows = rep._collect_emissivity_convection_rows()
    if em_rows:
        parts.append(_html_table(["位置 / 参数", "取值", "说明"], em_rows, "表 2-4　表面发射率、对流条件与舱温设定"))
    mat_rows = rep._collect_material_rows()
    if mat_rows:
        parts.append(_html_table(
            ["材料名称", "类别", "导热系数 W/(m·K)", "密度 kg/m³", "比热容 J/(kg·K)"],
            mat_rows,
            "表 2-5　材料热物性参数",
        ))
    if rep.windows_info:
        parts.append(_html_table(
            ["窗组名称", "所属舱段", "片数", "单片 m²", "合计 m²", "U W/(m²·K)", "透射率 τ"],
            [[w["name"], w["seg_name"], str(w["count"]), f"{w['area_m2']:g}", f"{w['total_area_m2']:.3f}", f"{w['u_w_m2_k']:.3f}", f"{w['transmittance']:.3f}"] for w in rep.windows_info],
            "表 2-6　透明面面积与传热系数",
        ))
    frame_rows = rep._collect_frame_rows()
    if frame_rows:
        parts.append(_html_table(["框号", "站位 x m", "框高 mm", "框厚 mm", "热周长 m"], frame_rows, "表 2-7　隔框站位与几何参数"))
    parts.append("</section>")

    # Chapter 3: Methods (mirror DOCX active skin_boundary & model switches)
    parts.append('<section id="ch3"><h2>3　计算方法</h2>')
    skin_m = rep.options["methods"].get("skin_boundary", "handoff_table")
    if skin_m in ("coupled_balance_3_67", "adiabatic_radiation_3_68"):
        rhs = "K(T_s − T_c)" if skin_m == "coupled_balance_3_67" else "0"
        skin_expr = f"h_o(T_r − T_s) + ε σ (T_{{sky}}^4 − T_s^4) + α q_s = {rhs}"
    else:
        skin_expr = "T_s = (T_a + 273.15)(1 + f Ma^2) - 273.15"
    for expr in (
        skin_expr,
        "K_I = [δ_s/λ_s + δ_i/λ_i + R_g + δ_d/λ_d + 1/h_c]^{-1}",
        "Φ_{total} = Φ_{wall} + Φ_{fb} + Φ_{glz} + Φ_{int}",
        "UA = Φ_{struct} / (T_s - T_c)",
    ):
        parts.append(f'<div class="eq">{rendered(expr)}</div>')
    parts.append("</section>")

    # Chapter 4: Representative worked traces
    if rep.representative:
        rc = rep.representative
        parts.append(f'<section id="ch4"><h2>4　代表工况计算过程（{escape(_case_label(rc))}）</h2>')
        for key, trace in (rc.get("node_traces") or {}).items():
            if not isinstance(trace, Mapping) or key in hidden or trace.get("visibility") == "redacted":
                continue
            heading = str(trace.get("title") or key)
            formula = trace.get("formula_notation") or trace.get("formula_text") or ""
            anchor = escape(str(trace.get("report_anchor") or f"trace-{key}"))
            parts.append(f'<details id="{anchor}" data-node-id="{escape(str(key))}" open><summary>{escape(heading)}</summary>')
            if formula:
                parts.append(f'<div class="eq">{rendered(str(formula))}</div>')
            sym_entries = _collect_symbol_entries(trace.get("symbols", []))
            if sym_entries:
                parts.append("<dl>" + "".join(
                    f"<dt>{escape(sym)}</dt><dd>{escape(desc)}{f' [{escape(unit)}]' if unit else ''}</dd>"
                    for sym, desc, unit in sym_entries
                ) + "</dl>")
            outputs = trace.get("outputs") if isinstance(trace.get("outputs"), list) else []
            if outputs:
                out_str = "，".join(
                    f"{entry.get('label') or entry.get('name')} = {_format_trace_value(entry.get('value'), str(entry.get('unit', '')))}"
                    for entry in outputs if isinstance(entry, Mapping)
                )
                if out_str:
                    parts.append(f"<p class=\"note\">计算结果：{escape(out_str)}。</p>")
            parts.append("</details>")
        parts.append("</section>")

    # Chapter 5: Envelope results (paired Heat Load + UA)
    parts.append('<section id="ch5"><h2>5　包线工况结果</h2>')
    heat_headers = ["工况", "高度 m", "舱温 ℃", "外温 ℃", "外壁框桁 W", "地板隔板 W", "窗与太阳 W", "内部热源 W", "总载荷 W"]
    ua_headers = ["工况", "高度 m", "舱温 ℃", "外温 ℃", "温差 ΔT K", "结构载荷 W", "总 UA W/K"]
    heat_rows = [
        [
            _case_label(c),
            rep._case_altitude(c),
            f"{rep._case_cabin_temp(c):.1f}",
            f"{rep._case_outer_temp(c):.2f}" if rep._case_outer_temp(c) is not None else "—",
            f"{float(c.get('wall_w') or 0.0):.2f}",
            f"{float(c.get('floor_bulkhead_w') or 0.0):.2f}",
            f"{float(c.get('glazing_solar_w') or 0.0):.2f}",
            f"{float(c.get('internal_w') or 0.0):.2f}",
            f"{rep._case_total(c):.2f}",
        ]
        for c in cases
    ]
    ua_rows = [
        [
            _case_label(c),
            rep._case_altitude(c),
            f"{rep._case_cabin_temp(c):.1f}",
            f"{rep._case_outer_temp(c):.2f}" if rep._case_outer_temp(c) is not None else "—",
            f"{rep._case_delta_t(c):.2f}" if rep._case_delta_t(c) is not None else "—",
            f"{_parametric_case_structural_w(c):.2f}",
            _number(rep._case_ua_total(c), 1),
        ]
        for c in cases
    ]
    parts.append(_html_table(heat_headers, heat_rows, "表 5-1　全工况热载荷分项汇总表（W）"))
    parts.append(_html_table(ua_headers, ua_rows, "表 5-2　全工况结构等效热导 UA 汇总表（W/K）"))
    parts.append("</section>")

    # Chapter 6 & Appendix A
    parts.append('<section id="ch6"><h2>6　结论与假设</h2>')
    parts.append(f'<p class="note">太阳辐射策略：{escape(rep._solar_policy_label())}；稳态一维壁板与肋片传热近似。</p>')
    parts.append("</section>")

    parts.append('<section id="appA"><h2>附录 A　小温差工况 UA 异常值</h2>')
    small = [(c, rep._case_delta_t(c)) for c in cases if rep._case_delta_t(c) is not None and abs(rep._case_delta_t(c)) < 5.0]
    if small:
        parts.append(_html_table(
            ["工况", "高度 m", "ΔT K", "结构载荷 W", "总 UA W/K"],
            [[_case_label(c), rep._case_altitude(c), f"{dt:.3f}", f"{_parametric_case_structural_w(c):.2f}", _number(rep._case_ua_total(c), 1)] for c, dt in small],
            "表 A-1　|Ts − Tc| < 5 K 的工况及其 UA",
        ))
    else:
        parts.append('<p class="note">本次计算包线内无 |Ts − Tc| &lt; 5 K 的小温差工况。</p>')
    parts.append("</section></main></body></html>")
    return "".join(parts).encode("utf-8")


def generate_workflow_html(result: Mapping[str, Any], *, project: Mapping[str, Any] | None = None) -> bytes:
    """Build one offline HTML calculation book with stable node trace anchors."""
    result = redact(result)
    cases = _cases(result)
    hidden = {n["id"] for n in result.get("workflow", {}).get("nodes", []) if n.get("visibility") == "redacted"}
    snapshot = result.get("report_snapshot") or {}
    is_delivery = bool(cases and snapshot.get("effective_parameters_snapshot") and "representative_details" in snapshot)
    if (not is_delivery) and _is_parametric_result(result, cases, project):
        return _render_parametric_html(result, cases, hidden, project)

    parts = [
        "<!doctype html><html lang=\"zh-CN\"><meta charset=\"utf-8\"><title>座舱热载荷计算书</title>",
        "<style>body{font-family:'Microsoft YaHei',system-ui,sans-serif;margin:2rem;color:#0f172a;line-height:1.6}"
        "table{border-collapse:collapse;margin:1rem 0;font-size:13px}td,th{border:1px solid #cbd5e1;padding:.35rem .55rem}"
        "th{background:#f1f5f9}details{margin:.5rem 0;padding:.4rem .7rem;border:1px solid #e2e8f0;border-radius:4px}"
        ".warning{color:#a65}</style>",
        "<h1>座舱热载荷计算书</h1>",
        f"<p>计算工况数：{len(cases)}</p>",
    ]
    parts.append("<table><thead><tr><th>工况</th><th>结构 W</th><th>太阳热流 W</th><th>太阳辐照度 W/m²</th>"
                 "<th>驾驶舱 W</th><th>客舱 W</th><th>总热载荷 W</th><th>状态</th></tr></thead><tbody>")
    for case in cases:
        scenario_id = str(case.get("scenario_id", ""))
        safe_id = escape(scenario_id, quote=True)
        safe_label = escape(str(case.get("label", scenario_id)))
        parts.append(
            f'<tr data-scenario-id="{safe_id}"><td>{safe_label}</td>'
            f'<td>{_applied(case, "structural"):.12g}</td><td>{_applied(case, "solar"):.12g}</td>'
            f'<td>{case.get("q_solar_w_m2", 0):.12g}</td>'
            f'<td>{case.get("cockpit_w", 0):.12g}</td><td>{case.get("cabin_w", 0):.12g}</td>'
            f'<td>{case.get("total_w", 0):.12g}</td><td>{escape(str(case.get("status", "")))}</td></tr>'
        )
    parts.append("</tbody></table>")
    for case in cases:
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
    contributions = [(category, column) for category in CATEGORIES
                     for column in (ZONES if category == "structural" else TOTALS)]
    columns = [category + "_" + ("w" if column == "total_w" else column) for category, column in contributions]
    writer.writerow([*fields, "strategies", "excluded", *("custom_" + key + "_w" for key in extras),
                     *columns, "delta_t_k", "small_delta_t",
                     "structural_physical_w", "structural_applied_w", "custom_cockpit_w", "custom_cabin_w"])
    for case in _cases(result):
        flows = {source["node_id"]: source["total_w"] for source in case.get("sankey", {}).get("sources", [])}
        excluded = [row["node_id"] for row in case.get("sankey", {}).get("excluded", [])]
        phys_struct = (case.get("physical_outputs") or {}).get("structural", case.get("structural_w", 0.0))
        writer.writerow([*(case.get(key, "") for key in fields), json.dumps(result.get("strategy_versions", {})),
                         "|".join(excluded), *(flows.get(key, 0) for key in extras),
                         *(_applied(case, category, column) for category, column in contributions),
                         case.get("delta_t_k", ""), case.get("small_delta_t", ""),
                         phys_struct, _applied(case, "structural"),
                         _applied(case, "custom", "cockpit_w"), _applied(case, "custom", "cabin_w")])
    return output.getvalue().encode("utf-8-sig")


def generate_workflow_json(result: Mapping[str, Any]) -> bytes:
    """Serialize a complete workflow result with stable UTF-8 formatting."""
    return (json.dumps(redact(result), ensure_ascii=False, allow_nan=False, indent=2) + "\n").encode("utf-8")


def write_workflow_exports(
    project: Mapping[str, Any] | None,
    result: Mapping[str, Any],
    target: Path,
    *,
    embed_blueprint: bool = False,
) -> None:
    """Atomically create dynamic JSON, CSV, Word, HTML, and input snapshot files."""
    del embed_blueprint
    if target.exists():
        raise ValueError(f"Export directory already exists: {target}")
    target.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=target.parent, prefix=".workflow-") as staging:
        batch = Path(staging) / "batch"
        batch.mkdir()
        (batch / "workflow-result.json").write_bytes(generate_workflow_json(result))
        (batch / "thermal-load-results.csv").write_bytes(generate_workflow_csv(result))
        (batch / "thermal-load-calculation.html").write_bytes(generate_workflow_html(result, project=project))
        (batch / "thermal-load-report.docx").write_bytes(
            generate_workflow_docx(result, project=project, embed_blueprint=False)
        )
        raw_project = project or {}
        safe_project = redact(
            {**raw_project, "workflow": result["workflow"]}
            if raw_project.get("schema_version") == 2 and "workflow" in result
            else raw_project
        )
        (batch / "project-input.json").write_text(json.dumps(safe_project, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        batch.rename(target)
