"""Dynamic Word OMML, offline MathML HTML, CSV, and JSON workflow exports."""

from __future__ import annotations

import csv
from datetime import date
from html import escape
import io
from itertools import groupby
import json
from math import fsum
import re
import tempfile
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any, Iterable, Mapping, Sequence

from .docx_builder import (
    W, TableCell, add_equations, add_table, build_docx_package, paragraph, section_break, section_properties, word,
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


def _weather(case: Row) -> str:
    """Use a readable fallback if a legacy import provides no public weather name."""
    return _public_case_text(case, "weather") or "自定义天气"


def _case_label(case: Row) -> str:
    """Describe the current operating point even when its saved label is stale or absent."""
    label = _public_case_text(case, "label")
    if case.get("mode") in ("ground", "flight") and case.get("altitude_m") is not None:
        mode = "地面" if case["mode"] == "ground" else "空中"
        height = _input_number(case["altitude_m"])
        if not label or "|" in label or "·" in label:
            return f"{mode} {_weather(case)}，{height} m"
    return label or "未命名工况"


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
            paragraph(body, heading, "HandoffSubsection")
            formula = trace.get("formula_notation") or trace.get("formula_text")
            if formula and formula not in explained:
                _equation(body, formula)
                symbols = "，".join(f"{item['symbol']}  {item['name']} [{item['unit']}]" for item in trace.get("symbols", []))
                if symbols:
                    paragraph(body, "式中　" + symbols, "HandoffNote")
                explained.add(formula)
            for line in lines:
                paragraph(body, line, "HandoffNote")
            iterations = trace.get("iterations")
            if iterations and "delta_r" in iterations[-1]:
                paragraph(body, f"记录 {len(iterations)} 轮，末次 ΔR = {iterations[-1]['delta_r']:.6g} m² K/W", "HandoffNote")


class _DeliveryReport:
    """Compose a scoped handoff report from the public snapshot and one worked case."""

    def __init__(self, body: ET.Element, layout: ET.Element, result: Row, cases: list[dict], hidden: set[str]) -> None:
        """Resolve the example independently of the envelope and retain only public inputs."""
        self.body, self.layout, self.cases, self.hidden = body, layout, cases, hidden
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
        self.table("表 2-1　舱段几何", ["舱段", "长度 mm", "不透明面积 m²", "长桁数", "桁长 m", "交叉数"],
                   ([f"{s['id']} {s['name']}", f"{s['length_m']*1000:g}", f"{s['area_m2']:g}",
                     str(s["stringer_count"]), f"{s['stringer_length_m']:g}", str(s["crossings"])]
                    for s in p["segments"]), [3058, 1200, 1600, 900, 1200, 1000])
        self.line("2.2　分带与隔热层", "Section")
        self.line(f"名义隔热厚度 {self.thickness}。按净空与所选厚度策略确定各路径实际厚度。")
        self.table("表 2-2　分带隔热层与间距", ["舱段 / 分带", "份额 %", "净空 mm", "隔热层 mm", "气隙 mm", "净面积 m²"],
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
                ("δ_g=max(0,H−δ_i)", "H 为净空，δ_i 为名义厚度。压缩策略下隔热层有效厚度不超过净空。"),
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
            ("insulation.effective", "compressed_effective_thickness"): "按净空压缩有效隔热厚度",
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


def generate_workflow_docx(result: Mapping[str, Any]) -> bytes:
    """Build the public three-section report or a trace book for earlier result shapes."""
    result = redact(result)
    layout = ET.parse(TEMPLATES / "handoff_layout.xml").getroot()
    body = ET.Element(W + "body")
    cases = _cases(result)
    hidden = {n["id"] for n in result.get("workflow", {}).get("nodes", []) if n.get("visibility") == "redacted"}
    snapshot = result.get("report_snapshot") or {}
    if cases and snapshot.get("effective_parameters_snapshot") and "representative_details" in snapshot:
        _DeliveryReport(body, layout, result, cases, hidden).build()
    else:
        title = f"工作流计算书 {result.get('workflow_id', '')}"
        paragraph(body, title, "HandoffChapter")
        paragraph(body, f"工况集 {result.get('scenario_set_id', '')}，案例数 {len(cases)}", "HandoffBody")
        _equation(body, "Φ_{total}=Σ Φ_i")
        _traces(body, cases, hidden)
        body.append(section_properties(layout, "appendix"))
    return build_docx_package(body, styles_xml=(TEMPLATES / "handoff_styles.xml").read_bytes(),
                              title="座舱结构热载荷计算报告")


def generate_workflow_html(result: Mapping[str, Any]) -> bytes:
    """Build one offline HTML calculation book with stable node trace anchors."""
    result = redact(result)
    parts = [
        "<!doctype html><html lang=\"zh-CN\"><meta charset=\"utf-8\"><title>工作流计算书</title>",
        "<style>body{font-family:system-ui,sans-serif;margin:2rem}table{border-collapse:collapse}td,th{border:1px solid #ccd;padding:.3rem}details{margin:.5rem 0}.warning{color:#a65}</style>",
        f"<h1>工作流计算书 {escape(str(result.get('workflow_id', '')))}</h1>",
        f"<p>工况集 {escape(str(result.get('scenario_set_id', '')))}，案例数 {len(result.get('cases', []))}</p>",
    ]
    parts.append("<table><thead><tr><th>工况</th><th>结构 W</th><th>太阳热流 W</th><th>太阳辐照度 W/m²</th>"
                 "<th>驾驶舱 W</th><th>客舱 W</th><th>总热载荷 W</th><th>状态</th></tr></thead><tbody>")
    cases = _cases(result)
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
