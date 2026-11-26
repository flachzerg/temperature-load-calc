"""Write a portable HTML calculation book containing every recorded calculation step."""

from collections.abc import Iterable, Sequence
from html import escape
from io import StringIO
import json
from math import fsum

from .formula import mathml, split_equation_lines


MODE_LABELS = {"ground": "地面", "flight": "飞行"}
LOAD_LABELS = {
    "wall": "外壁与框桁", "glazing": "透明面", "partition": "隔舱壁", "floor": "地板", "solar": "太阳短波",
    "radiation": "舱内长波", "personnel": "人员", "equipment": "设备", "leakage": "泄漏", "anti_ice": "防冰",
}
TRACE_UNITS = (("_w_m2_k", "W/(m²·K)"), ("_w_m2", "W/m²"), ("_w", "W"), ("_c", "°C"), ("_k", "K"))
STYLE = """
:root{color-scheme:light;--ink:#182733;--muted:#475864;--paper:#fffefa;--canvas:#eaf0f1;--rule:#c6d1d4;--blue:#134760;--wash:#f1f6f7}
*{box-sizing:border-box}
body{margin:0;background:var(--canvas);color:var(--ink);font:16px/1.65 'Microsoft YaHei','PingFang SC','Noto Sans CJK SC',sans-serif}
main{max-width:72rem;margin:2rem auto;background:var(--paper);padding:clamp(1rem,4vw,3.5rem);border:1px solid var(--rule)}
h1,h2,h3,h4{line-height:1.35;margin:0;color:var(--blue)}
h1,h2{font-family:Cambria,'Noto Serif CJK SC','Songti SC',SimSun,serif}
h1{font-size:clamp(2rem,5vw,3.5rem);letter-spacing:.03em}
h2{font-size:1.65rem}h3{font-size:1.23rem}h4{font-size:1rem}
p{margin:.45rem 0;overflow-wrap:anywhere}
a{color:var(--blue);text-underline-offset:.15em}a:hover{color:#875223}
a:focus-visible,summary:focus-visible{outline:2px solid #925d2c;outline-offset:3px}
nav{display:flex;gap:1.4rem;flex-wrap:wrap;margin-top:1.35rem}
header.book-title{border-bottom:3px double var(--blue);padding-bottom:1.4rem}
.aircraft{font-size:1.2rem;margin-top:.7rem}.muted{color:var(--muted)}
.summary,.case,.inputs{margin-top:2.6rem;scroll-margin-top:1rem}
.case{border-top:2px solid var(--blue);padding-top:1.2rem}
.case a.back{font-size:.86rem;white-space:nowrap}
.case-heading,.step-heading{display:flex;flex-wrap:wrap;align-items:baseline;justify-content:space-between;gap:.35rem 1rem}
.zone{margin-top:1.65rem;border-left:2px solid var(--rule);padding-left:clamp(.65rem,2.2vw,1.4rem)}
.facts{display:flex;flex-wrap:wrap;gap:.35rem 1.75rem;margin:.55rem 0}
.facts div{display:flex;gap:.45rem;align-items:baseline}.facts dt{color:var(--muted)}.facts dd{margin:0;font-weight:600}
.table-scroll{overflow-x:auto;margin:.7rem 0}
table{border-collapse:collapse;width:100%;text-align:right;font-variant-numeric:tabular-nums}
th,td{padding:.48rem .7rem;border-bottom:1px solid var(--rule);white-space:nowrap}
thead{background:var(--wash);color:var(--blue)}
th:first-child,td:first-child{text-align:left}
.load-table{max-width:26rem}
.step{border-top:1px solid var(--rule);padding:.85rem 0;margin-top:.5rem}
.reference{color:var(--muted);font-size:.89rem;white-space:pre-wrap}
.step-key,code,pre{font-family:Consolas,'Courier New',monospace;overflow-wrap:anywhere}
.step-key{font-size:.80rem;color:var(--muted)}
.math-block{margin:.55rem 0;min-width:0;border-left:1px solid var(--rule);padding-left:.8rem}
.math-caption{font-size:.83rem;font-weight:600;color:var(--muted);margin:0 0 .3rem}
.equation{overflow-x:auto;padding:.12rem .25rem;text-align:left;min-width:0}
math[display="block"]{display:block;width:max-content;margin:0;text-align:left;font-family:'Cambria Math',math,serif}
.result{font-variant-numeric:tabular-nums;font-weight:600}
details{padding:.5rem .75rem;background:var(--wash);border:1px solid var(--rule);margin:.65rem 0}
summary{cursor:pointer;color:var(--blue);font-size:.9rem;overflow-wrap:anywhere}
.notes{white-space:pre-wrap}
pre{max-width:100%;overflow:auto;white-space:pre-wrap;font-size:.84rem;padding:.5rem;background:white}
.inputs ul{padding-left:1.6rem;overflow-wrap:anywhere}
@media(max-width:48rem){main{margin:0;border:0}.summary,.case,.inputs{margin-top:1.8rem}.facts{gap:.25rem .85rem}}
@media print{body{background:white}main{margin:0;max-width:none;padding:0;border:0}nav,.back{display:none}.step-heading{break-after:avoid}th,td{white-space:normal}}
"""


def _text(value: object) -> str:
    """Escape data before placing it in HTML text or an attribute."""
    return escape(str(value))


def _facts(entries: Iterable[tuple[str, object, str]]) -> str:
    """Render a compact definition list of engineering quantities and their units."""
    items = "".join(f"<div><dt>{_text(name)}</dt><dd>{_text(value)} {_text(unit)}</dd></div>"
                    for name, value, unit in entries)
    return f'<dl class="facts">{items}</dl>'


def _headers(labels: Iterable[str]) -> str:
    """Create accessible column headings for a report data table."""
    return '<thead><tr>' + ''.join(f'<th scope="col">{_text(label)}</th>' for label in labels) + '</tr></thead>'


def _totals(result: dict) -> tuple[tuple[str, object, str], ...]:
    """Expose the signed balance and distinct cooling and heating requirements."""
    return (("净热载荷", result["total_w"], "W"), ("制冷需求", result["cooling_w"], "W"),
            ("加热需求", result["heating_w"], "W"))


def _overview(results: Sequence[dict]) -> str:
    """Summarize all scenarios with links to their complete records."""
    rows = []
    for index, case in enumerate(results, 1):
        label = _text(case["label"])
        values = (MODE_LABELS[case["mode"]], case["altitude_m"], case["ambient_c"],
                  *(value for _, value, _ in _totals(case)))
        cells = "".join(f"<td>{_text(value)}</td>" for value in values)
        rows.append(f'<tr><th scope="row"><a href="#case-{index}">{label}</a></th>{cells}</tr>')
    header = _headers(("工况", "类型", "高度 m", "外温 °C", "净热载荷 W", "制冷 W", "加热 W"))
    return ('<section id="summary" class="summary"><h2>结果总览</h2>'
            '<p class="muted">进入舱内的热量为正。整机制冷和加热需求分别合计各舱段需求。</p>'
            '<div class="table-scroll"><table aria-label="整机工况热载荷汇总">'
            f'{header}<tbody>{"".join(rows)}</tbody></table></div></section>')


def _equations(label: str, expression: str, *, substitution: bool = False) -> str:
    """Set recorded equations in MathML and place substitution notes on separate lines."""
    rows = []
    for index, line in enumerate(split_equation_lines(expression)):
        if substitution and index and not any(operator in line for operator in ("=", "≈", "≤", "≥")):
            rows.append(f'<p class="notes">{_text(line)}</p>')
        else:
            rows.append(f'<div class="equation">{mathml(line)}</div>')
    if not rows:
        return ""
    return f'<div class="math-block"><p class="math-caption">{label}</p>{"".join(rows)}</div>'


def _trace_unit(field: str) -> str:
    """Decode the unit suffix of an iteration field while preserving its original name."""
    return next((unit for suffix, unit in TRACE_UNITS if field.endswith(suffix)), "")


def _iterations(records: Sequence[dict]) -> str:
    """Retain all iteration fields and show the final recorded residual in the foldout label."""
    if not records:
        return ""
    columns = list(dict.fromkeys(key for record in records for key in record))
    labels = [f"{key} ({_trace_unit(key)})" if _trace_unit(key) else key for key in columns]
    data = []
    for index, record in enumerate(records, 1):
        cells = "".join(f"<td>{_text(record[key])}</td>" if key in record else "<td>–</td>" for key in columns)
        data.append(f'<tr data-iteration="{index}">{cells}</tr>')
    residuals = [f"{key} = {_text(value)} {_trace_unit(key)}" for key, value in records[-1].items()
                 if key in {"residual_w", "residual_h_w_m2_k"}]
    ending = f' · 末次残差 {"、".join(residuals)}' if residuals else ""
    return (f'<details><summary>迭代记录 · {len(records)} 轮{ending}</summary>'
            f'<div class="table-scroll"><table aria-label="逐轮迭代记录">{_headers(labels)}'
            f'<tbody>{"".join(data)}</tbody></table></div></details>')


def _step_document(step: dict, anchor: str) -> str:
    """Render one complete step without combining it with any other step."""
    step_id = _text(step["id"])
    return (f'<article class="step" id="{anchor}" data-step-id="{step_id}">'
            f'<div class="step-heading"><h4>{_text(step["title"])}</h4>'
            f'<a class="step-key" href="#{anchor}">{step_id}</a></div>'
            f'<p class="reference">{_text(step["section"])} · {_text(step["reference"])}</p>'
            f'{_equations("公式", step["formula"])}{_equations("数值代入", step["substitution"], substitution=True)}'
            f'<p class="result">结果　{_text(step["value"])} {_text(step["unit"])}</p>'
            f'{_iterations(step.get("iterations", []))}</article>')


def _zone_document(zone: dict, anchor: str) -> str:
    """Write one zone balance, complete component loads, and its ordered steps."""
    residual = zone["total_w"] - fsum(zone["loads_w"].values())
    facts = (("舱温", zone["cabin_c"], "°C"), ("蒙皮温度", zone["skin_c"], "°C"),
             *_totals(zone), ("舱段加总残差", residual, "W"))
    rows = "".join(f'<tr><th scope="row">{_text(LOAD_LABELS.get(key, key))}</th><td>{_text(value)}</td></tr>'
                   for key, value in zone["loads_w"].items())
    steps = "".join(_step_document(step, f"{anchor}-step-{index}") for index, step in enumerate(zone["steps"], 1))
    return (f'<section id="{anchor}" class="zone" data-zone-id="{_text(zone["zone_id"])}">'
            f'<h3>{_text(zone["name"])}</h3>{_facts(facts)}<div class="table-scroll load-table">'
            f'<table aria-label="舱段分项热载荷">{_headers(("分项", "载荷 W"))}<tbody>{rows}</tbody></table></div>{steps}</section>')


def _case_document(case: dict, index: int) -> str:
    """Write the case accounting and keep each successive zone independently addressable."""
    anchor = f"case-{index}"
    total_residual = case["total_w"] - fsum(zone["total_w"] for zone in case["zones"])
    partition_residual = fsum(zone["loads_w"].get("partition", 0) for zone in case["zones"])
    facts = (("高度", case["altitude_m"], "m"), ("外温", case["ambient_c"], "°C"), *_totals(case),
             ("整机加总残差", total_residual, "W"), ("跨舱隔舱壁净热流", partition_residual, "W"))
    zones = "".join(_zone_document(zone, f"{anchor}-zone-{position}") for position, zone in enumerate(case["zones"], 1))
    return (f'<section class="case" id="{anchor}" data-scenario-id="{_text(case["scenario_id"])}">'
            f'<div class="case-heading"><h2>{_text(case["label"])}</h2><a class="back" href="#summary">返回总览</a></div>'
            f'<p class="muted">{MODE_LABELS[case["mode"]]} · <code>{_text(case["scenario_id"])}</code></p>'
            f'{_facts(facts)}{zones}</section>')


def _inputs(project: dict) -> str:
    """Keep engineering provenance in prose and the entire selected input snapshot as text."""
    aircraft = project["aircraft"]
    entries = [*aircraft.get("sources", []), *aircraft.get("assumptions", [])]
    versions = [f'{version["name"]} [{version["id"]}] · {version["source"]}'
                for version in project["scenario_sets"] if version.get("source")]
    irradiance = [f'{profile["id"]} · {profile["source"]}' for profile in project.get("solar_profiles", [])]
    provenance = "".join(f"<li>{_text(entry)}</li>" for entry in (*entries, *versions, *irradiance))
    snapshot = _text(json.dumps(project, ensure_ascii=False, allow_nan=False, indent=2))
    sources = f"<ul>{provenance}</ul>" if provenance else ""
    return ('<section class="inputs" id="inputs"><h2>输入与来源</h2>'
            f'{sources}<details><summary>工程输入快照 · JSON</summary><pre>{snapshot}</pre></details></section>')


def generate_calculation_book(project: dict, results: list[dict]) -> bytes:
    """Return a self-contained UTF-8 engineering calculation book for the selected batch."""
    output = StringIO()
    name = _text(project["aircraft"]["name"])
    version = "、".join(_text(item["name"]) for item in project["scenario_sets"])
    output.write('<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">'
                 '<meta name="viewport" content="width=device-width, initial-scale=1">'
                 f'<title>{name} · 稳态热载荷计算书</title><style>{STYLE}</style></head><body><main>')
    output.write('<header class="book-title"><h1>稳态热载荷计算书</h1>'
                 f'<p class="aircraft">{name}</p><p class="muted">{version}</p>'
                 '<nav aria-label="计算书目录"><a href="#summary">结果总览</a><a href="#inputs">输入与来源</a></nav></header>')
    output.write(_overview(results))
    for index, case in enumerate(results, 1):
        output.write(_case_document(case, index))
    output.write(_inputs(project))
    output.write("</main></body></html>")
    return output.getvalue().encode("utf-8")
