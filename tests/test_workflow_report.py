"""Verify dynamic workflow Word, HTML, CSV, and JSON exports."""

import csv
import json
import unittest
import xml.etree.ElementTree as ET
from datetime import date
from io import BytesIO, StringIO
from math import isfinite
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from temperature_load.docx_builder import M, W
from temperature_load.project_io import load_project
from temperature_load.handoff import DELTA_P
from temperature_load.workflow_application import calculate_workflow, handoff_workflow, select_export_scope, workflow_trace
from temperature_load.workflow_report import (
    generate_workflow_docx,
    generate_workflow_html,
    generate_workflow_csv,
    generate_workflow_json,
    write_workflow_exports,
)
from temperature_load.workflow_runtime import compact_workflow_result
from tests.test_workflow_result import HOT, insert_transform


def parts_of(result: dict) -> dict[str, ET.Element]:
    """Parse every XML and relationship part, including headers and metadata."""
    with ZipFile(BytesIO(generate_workflow_docx(result))) as archive:
        return {name: ET.fromstring(archive.read(name)) for name in archive.namelist()}


def content(element: ET.Element) -> str:
    """Read displayed text irrespective of run and math boundaries."""
    return "".join(element.itertext())


def rows_of(table: ET.Element) -> list[list[str]]:
    """Keep cell boundaries so a number in the wrong column cannot satisfy a check."""
    return [[content(cell) for cell in row.findall(W + "tc")] for row in table.findall(W + "tr")]


def paragraphs_of(doc: ET.Element, style: str) -> list[str]:
    """Select the visible body paragraphs that use one report style."""
    return [content(p) for p in doc.find(W + "body").findall(W + "p")
            if p.find(f"{W}pPr/{W}pStyle").get(W + "val") == style]


def tables_of(doc: ET.Element, width: int) -> list[ET.Element]:
    """Select fixed tables by the declared width in twips."""
    return [table for table in doc.iter(W + "tbl")
            if table.find(f"{W}tblPr/{W}tblW").get(W + "w") == str(width)]


class DeliveryReportTests(unittest.TestCase):
    """Check the full scoped export against the unrounded per-scenario ledgers."""

    @classmethod
    def setUpClass(cls) -> None:
        """Render the full envelope once with focus independent of the worked example."""
        cls.project = load_project(Path("examples/handoff_cabin_20261220.json"))
        result = calculate_workflow(cls.project, scenario_id=HOT, single_case_only=False)
        cls.result = select_export_scope(result, scope="envelope")
        cls.parts = parts_of(cls.result)
        cls.doc = cls.parts["word/document.xml"]

    def test_sections_and_editable_equations(self) -> None:
        """Require A4 profiles, title separation, fields and real structured math."""
        sections = list(self.doc.iter(W + "sectPr"))
        self.assertEqual(len(sections), 3)
        for section, orientation, width in zip(sections, ("portrait", "landscape", "portrait"),
                                               (8958, 15024, 8958), strict=True):
            size = section.find(W + "pgSz")
            margins = section.find(W + "pgMar")
            self.assertEqual(size.get(W + "orient", "portrait"), orientation)
            self.assertEqual(sorted(int(size.get(W + k)) for k in ("w", "h")), [11906, 16838])
            self.assertEqual(int(size.get(W + "w")) - sum(int(margins.get(W + k)) for k in ("left", "right")), width)
            self.assertIsNotNone(section.find(W + "titlePg"))
        self.assertEqual(self.doc.find(W + "body")[-1], sections[-1])
        self.assertEqual(content(self.parts["word/header1.xml"]), "座舱结构热载荷计算报告")
        self.assertEqual(self.parts["word/header1.xml"].find(".//" + W + "jc").get(W + "val"), "right")
        self.assertEqual([e.get(W + "instr").strip() for e in self.parts["word/footer1.xml"].iter(W + "fldSimple")],
                         ["PAGE", "NUMPAGES"])
        self.assertEqual([content(p) for p in self.doc.find(W + "body")[:4]], [
            "座舱蒙皮外壁结构热载荷计算报告", "隔热层加厚版（全机隔热层 50.8 mm，太阳最大投影 α=51°、γ=42°）",
            date.today().strftime("%Y 年 %m 月"), "1　概述",
        ])
        self.assertEqual(paragraphs_of(self.doc, "HandoffChapter"), [
            "1　概述", "2　输入数据", "3　计算方法", "4　计算过程（6000 m 巡航，ISA 标准天）",
            "5　包线工况结果", "6　结论与假设", "附录 A　小温差工况 UA 异常值",
        ])
        visible = "".join(content(part) for part in self.parts.values())
        self.assertFalse([case["scenario_id"] for case in self.result["cases"] if case["scenario_id"] in visible])
        for tag in ("oMath", "f", "sSub", "sSup"):
            self.assertIsNotNone(self.doc.find(".//" + M + tag), tag)
        equations = [t for t in tables_of(self.doc, 8958) if t.find(".//" + M + "oMath") is not None]
        self.assertEqual([rows_of(t)[0][1] for t in equations if rows_of(t)[0][1]],
                         [f"({chapter}-{i})" for chapter, n in (("3", 25), ("4", 26), ("A", 2))
                          for i in range(1, n + 1)])
        self.assertEqual(len(equations), 81)
        for table in equations:
            self.assertEqual([c.get(W + "w") for c in table.find(W + "tblGrid")], ["7484", "1474"])
            self.assertIsNone(table.find(".//" + W + "tblBorders"))

    def test_reference_captions_and_chapters(self) -> None:
        """Compare the default cover, headings and captions to the optional local delivery file."""
        reference = next(Path("docs").glob("*20261220/02_*/热载荷计算隔热层加厚版-太阳最大投影.docx"), None)
        if reference is None:
            self.skipTest("Local handoff report is absent from public checkouts")
        with ZipFile(reference) as archive:
            original = ET.fromstring(archive.read("word/document.xml"))
        lines = [content(p) for p in original.find(W + "body").findall(W + "p") if content(p)]
        self.assertEqual([content(p) for p in self.doc.find(W + "body")[:2]], lines[:2])
        self.assertEqual(paragraphs_of(self.doc, "HandoffCaption"), [s for s in lines if s.startswith("表 ")])
        self.assertEqual(paragraphs_of(self.doc, "HandoffChapter"),
                         [s for s in lines if s.startswith(tuple(f"{i}　" for i in range(1, 7)) + ("附录 A　",))])

    def assert_data_grids(self, doc: ET.Element) -> list[ET.Element]:
        """Check the complete data grid property order and padding, excluding OMML holders."""
        data = [t for t in doc.iter(W + "tbl") if t.find(".//" + M + "oMath") is None]
        self.assertEqual(len(data), 28)
        for table in data:
            props = table.find(W + "tblPr")
            self.assertEqual([e.tag.removeprefix(W) for e in props],
                             ["tblStyle", "tblW", "jc", "tblBorders", "tblLayout", "tblCellMar", "tblLook"])
            self.assertEqual(props.find(W + "tblStyle").get(W + "val"), "TableGrid")
            self.assertEqual([(e.tag.removeprefix(W), e.get(W + "w"), e.get(W + "type"))
                              for e in props.find(W + "tblCellMar")],
                             [("top", "28", "dxa"), ("left", "48", "dxa"),
                              ("bottom", "28", "dxa"), ("right", "48", "dxa")])
            self.assertEqual({k.removeprefix(W): v for k, v in props.find(W + "tblLook").items()},
                             dict(val="04A0", firstRow="1", lastRow="0", firstColumn="1",
                                  lastColumn="0", noHBand="0", noVBand="1"))
        return data

    def test_all_weather_tables_and_small_delta(self) -> None:
        """Check both merged headers, each case and the high-sensitivity UA regression."""
        data = self.assert_data_grids(self.doc)
        for table in data:
            self.assertEqual(len(table.find(".//" + W + "tblBorders")), 6)
            width = int(table.find(f"{W}tblPr/{W}tblW").get(W + "w"))
            self.assertEqual(sum(int(c.get(W + "w")) for c in table.find(W + "tblGrid")), width)
            for row in table.findall(W + "tr"):
                self.assertEqual(sum(int(c.get(W + "w")) for c in row.iter(W + "tcW")), width)
        self.assertEqual(len(rows_of(data[1])), 24)
        self.assertEqual(len(rows_of(data[8])), 14)
        self.assertEqual(len({tuple(row[:2]) for row in rows_of(data[8])[1:]}), 13)
        heat = tables_of(self.doc, 14515)
        ua = tables_of(self.doc, 13381)
        self.assertEqual((len(heat), len(ua)), (9, 9))
        for table in heat:
            self.assertEqual(len(table.find(W + "tblGrid")), 14)
            self.assertEqual([s.get(W + "val") for s in table.iter(W + "gridSpan")], ["2"] * 4 + ["3"])
            for row, flag in zip(table.findall(W + "tr")[:2], ("restart", "continue"), strict=True):
                self.assertIsNotNone(row.find(f"{W}trPr/{W}tblHeader"))
                self.assertEqual([v.get(W + "val") for v in row.iter(W + "vMerge")], [flag] * 3)
        heat_rows = [row for table in heat for row in rows_of(table)[2:]]
        ua_rows = [row for table in ua for row in rows_of(table)[1:]]
        self.assertEqual((len(heat_rows), len(ua_rows)), (82, 82))
        worked = content(self.doc).split("4　计算过程")[1].split("5　包线工况结果")[0]
        self.assertIn("6000 m 巡航，ISA 标准天", worked)
        self.assertIn(["7000", "1089.4"], [[r[0], r[-1]] for r in rows_of(ua[7])[1:]])
        self.assertEqual(worked.count("有效隔热层"), 23)
        for case, row, conductance in zip(self.result["cases"], heat_rows, ua_rows, strict=True):
            self.assertEqual(row[0], str(case["altitude_m"]))
            self.assertEqual(row[9:11], ["", ""])
            self.assertEqual(row[11:], [f"{case[k]:.2f}" for k in ("cockpit_w", "cabin_w", "total_w")])
            self.assertEqual(conductance[5], f"{case['ua_total_w_k']:.1f}")
            if case["scenario_id"] == "air-ISAplus25-7000":
                self.assertEqual(conductance[5], "1089.4")
            if case["scenario_id"] == "air-ISA-6000":
                for value in row[3:9] + row[11:]:
                    self.assertIn(value, worked)
        self.assertNotIn("1071.5", content(data[-1]))
        small = [c for c in self.result["cases"] if abs(c["delta_t_k"]) < 5]
        self.assertEqual(len(rows_of(data[-1])), 1 + len(small))
        appendix = content(self.doc).split("附录 A")[-1]
        for case in small:
            self.assertIn(f"{case['weather']}，{case['altitude_m']} m　ΔT", appendix)
            for value in case["ua_numerator_breakdown"].values():
                self.assertIn(f"{value:.6f}", appendix)

    def test_changed_inputs_and_independent_representative(self) -> None:
        """Changing both wall and sun preserves all weather groups and updates every chapter."""
        project = load_project(Path("examples/handoff_cabin_20261220.json"))
        project["aircraft"]["insulation"]["nominal_thickness_m"] = 0.06
        graph = handoff_workflow()
        graph["strategies"]["solar.effective_area"] = "side_independent"
        result = select_export_scope(calculate_workflow(project, graph), "envelope", representative_scenario_id=HOT)
        doc = parts_of(result)["word/document.xml"]
        text = content(doc)
        self.assert_data_grids(doc)
        self.assertIn("全机隔热层 60 mm，太阳侧向独立最严酷", paragraphs_of(doc, "HandoffCoverSubtitle")[0])
        self.assertIn("60 mm", text.split("2　输入数据")[1].split("3　计算方法")[0])
        worked = text.split("4　计算过程")[1].split("5　包线工况结果")[0]
        case = next(c for c in result["cases"] if c["scenario_id"] == HOT)
        self.assertIn("0 m 巡航，ISA+35", worked)
        self.assertNotIn(HOT, text)
        self.assertIn("60 mm", worked)
        self.assertIn("侧向", worked)
        self.assertIn(f"{case['structural_w']:.2f}", worked)
        row = rows_of(tables_of(doc, 14515)[-1])[2]
        self.assertEqual(row[5], f"{case['solar_by_zone_w']['cockpit']:.2f}")
        self.assertEqual(row[-1], f"{case['total_w']:.2f}")
        conclusion = text.split("6　结论与假设")[1].split("附录 A")[0]
        for expected in ("60 mm", "侧向", f"{result['envelope_summary']['extremes']['air_hot']['total_w']:.2f}"):
            self.assertIn(expected, conclusion)


class WorkflowReportTests(unittest.TestCase):
    """Pin stable dynamic report anchors and export names."""

    def setUp(self) -> None:
        """Calculate one public handoff case for export tests."""
        project = load_project(Path("examples/handoff_cabin_20261220.json"))
        case_id = project["scenario_sets"][0]["scenarios"][31]["id"]
        self.project = project
        self.result = calculate_workflow(project, scenario_set_id="handoff_envelope_82", scenario_id=case_id)

    def test_html_contains_node_and_trace_anchors(self) -> None:
        """Offline HTML keeps the dynamic node and trace anchors."""
        content = generate_workflow_html(self.result).decode("utf-8")
        self.assertIn('data-node-id="n17"', content)
        self.assertIn("data-trace-id=", content)
        self.assertIn("http://www.w3.org/1998/Math/MathML", content)
        self.assertIn("<th>太阳热流 W</th>", content)
        self.assertIn("<th>ΔR</th>", content)

    def test_custom_altitude_pressure_trace_and_word(self) -> None:
        """Check endpoint extrapolation, fractional interpolation and actual report heights."""
        rows = self.project["scenario_sets"][0]["scenarios"]
        original = next(r for r in rows if r["id"] == "air-ISA-6000")
        expected = {
            -500: 102710 * (101325 / 102710) ** (-385 / 115),
            -115: 102710, -57.5: (102710 * 101325) ** 0.5, 0: 101325,
            1500: (89870 * 79490) ** 0.5, 5500.5: 54020 * (47180 / 54020) ** 0.5005,
            12000: 19330, 15000: 19330 * (19330 / 22630) ** 3,
        }
        rows[:] = [{**original, "altitude_m": height, "id": f"flight-test-{height}"} for height in expected]
        result = calculate_workflow(self.project)
        report = select_export_scope(result, "envelope", representative_scenario_id="flight-test-5500.5")
        doc = parts_of(report)["word/document.xml"]
        self.assertIn("4　计算过程（5500.5 m 巡航，ISA 标准天）", paragraphs_of(doc, "HandoffChapter"))
        self.assertNotIn("6000 m", content(doc))
        heat_rows = rows_of(tables_of(doc, 14515)[0])[2:]
        for case, height, row in zip(report["cases"], expected, heat_rows, strict=True):
            with self.subTest(height=height):
                self.assertEqual(case["altitude_m"], height)
                self.assertTrue(isfinite(case["total_w"]))
                trace = workflow_trace(result, "n16", case["scenario_id"])["cases"][0]["trace"]
                operands = {item["name"]: item["value"] for item in trace["substitutions"]}
                self.assertEqual(operands["h"], height)
                self.assertAlmostEqual(operands["p_h"], expected[height], places=8)
                self.assertEqual(operands["p_h"] + DELTA_P, case["pressure_pa"])
                self.assertEqual(row[0], str(height))
                self.assertEqual(row[-1], f"{case['total_w']:.2f}")
                self.assertNotIn(case["scenario_id"], content(doc))

    def test_ground_worked_example_and_unconverged_labels(self) -> None:
        """Prefer the current operating point over a stale ID in warnings and legacy books."""
        row = self.project["scenario_sets"][0]["scenarios"][0]
        row.update(altitude_m=-57.5, label=row["id"], weather="试验天", cold=False)
        self.project["workflow"].setdefault("solver", {})["max_iterations"] = 1
        self.project["aircraft"]["ground_pressure_mode"] = "ambient_altitude"
        result = calculate_workflow(self.project, scenario_id=row["id"])
        self.assertAlmostEqual(result["cases"][0]["pressure_pa"], (102710 * 101325) ** 0.5)
        doc = parts_of(result)["word/document.xml"]
        self.assertIn("4　计算过程（-57.5 m 地面，试验天）", paragraphs_of(doc, "HandoffChapter"))
        self.assertIn("以下工况未收敛，表中保留末次迭代值供复核。地面 试验天，-57.5 m", content(doc))
        self.assertNotIn(row["id"], content(doc))
        legacy = {k: v for k, v in result.items() if k != "report_snapshot"}
        book = content(parts_of(legacy)["word/document.xml"])
        self.assertIn("地面 试验天，-57.5 m", book)
        self.assertNotIn(row["id"], book)
        minimal = parts_of({"cases": [{"scenario_id": "air-ISA-6000"}]})["word/document.xml"]
        self.assertNotIn("air-ISA-6000", content(minimal))

    def test_short_identifier_preserves_weather(self) -> None:
        """Retain the weather and custom label when a short ID occurs inside a word."""
        row = self.project["scenario_sets"][0]["scenarios"][0]
        row.update(id="A", label="ISA 地面试验", weather="ISA", cold=False)
        doc = parts_of(calculate_workflow(self.project, scenario_id="A"))["word/document.xml"]
        self.assertIn("4　计算过程（-115 m 地面，ISA 标准天）", paragraphs_of(doc, "HandoffChapter"))
        self.assertIn("ISA 地面试验", content(doc))

    def test_public_and_private_direct_projection(self) -> None:
        """Use the actual public angle pair and withhold both values for a private active node."""
        graph = handoff_workflow()
        graph["strategies"]["solar.effective_area"] = "direct_projection"
        glazing = next(n for n in graph["nodes"] if n["type"] == "glazing.solve")
        glazing["config"] = {"azimuth_deg": 19.87654, "elevation_deg": 28.12345}
        public = parts_of(calculate_workflow(self.project, graph, scenario_id=HOT))["word/document.xml"]
        self.assertIn("指定太阳入射方向 α=19.87654°、γ=28.12345°", paragraphs_of(public, "HandoffCoverSubtitle")[0])
        glazing["visibility"] = "internal"
        private = parts_of(calculate_workflow(self.project, graph, scenario_id=HOT))
        self.assertIn("非公开太阳投影策略", paragraphs_of(private["word/document.xml"], "HandoffCoverSubtitle")[0])
        for part in private.values():
            xml = ET.tostring(part, encoding="unicode")
            for secret in ("19.87654", "28.12345", "direct_projection", HOT):
                self.assertNotIn(secret, xml)

    def test_fallback_and_private_parts(self) -> None:
        """No private expression, label or local path crosses either Word boundary."""
        graph = handoff_workflow()
        graph["nodes"].append({"id": "internal_source", "type": "custom.formula", "visibility": "internal",
                               "config": {"label": "SecretModel", "expression": "987654.321 * 0.125",
                                          "apply_to_total": False}})
        result = calculate_workflow(self.project, graph, scenario_id=HOT)
        result["report_title"] = r"D:\SecretDrive\design"
        result["cases"][0]["label"] = "/home/SecretDrive/data"
        for export in (result, {k: v for k, v in result.items() if k != "report_snapshot"}):
            parts = parts_of(export)
            self.assertIsNotNone(parts["word/document.xml"].find(".//" + M + "oMath"))
            for part in parts.values():
                for secret in ("SecretModel", "SecretDrive", "987654.321", HOT):
                    self.assertNotIn(secret, ET.tostring(part, encoding="unicode"))
        self.assertIn("n17", content(parts["word/document.xml"]))
        minimal = parts_of({"cases": [{"total_w": -3.5}]})["word/document.xml"]
        self.assertIsNotNone(minimal.find(".//" + M + "oMath"))

    def test_compact_export_preserves_active_node_book(self) -> None:
        """Reuse the compact response's separately stored active trace set."""
        compact = compact_workflow_result(self.result, "compact")
        doc = parts_of(compact)["word/document.xml"]
        self.assertTrue(all(node in content(doc) for node in ("n17", "n15", "n21")))
        self.assertIsNotNone(doc.find(".//" + M + "f"))

    def test_zero_temperature_difference(self) -> None:
        """A vanishing denominator gets an appendix row and no fabricated quotient."""
        graph = handoff_workflow()
        graph["strategies"]["skin.boundary"] = "prescribed"
        next(n for n in graph["nodes"] if n["id"] == "n17")["config"] = {"skin_c": 24.0}
        result = calculate_workflow(self.project, graph, scenario_id=HOT)
        doc = parts_of(result)["word/document.xml"]
        self.assertEqual(rows_of(tables_of(doc, 13381)[0])[1][3:], ["/"] * 3)
        self.assertIn("空中 ISA+35，0 m", content(doc).split("附录 A")[-1])
        self.assertNotIn(HOT, content(doc))

    def test_applied_split_and_adjustments(self) -> None:
        """Use scaled, disconnected and additional terms once in both machine and Word output."""
        graph = handoff_workflow()
        insert_transform(graph, "e13_20", "scaled", factor=-0.5)
        insert_transform(graph, "e15s_20", "sun_gain", factor=0.25)
        graph["edges"] = [edge for edge in graph["edges"] if edge["id"] != "e19_20"]
        next(n for n in graph["nodes"] if n["id"] == "n22").update(
            enabled=True, config={"cockpit_w": 40, "cabin_w": -40})
        graph["nodes"].append({"id": "extra", "type": "custom.heat_source",
                               "config": {"cockpit_w": -30, "cabin_w": 110}})
        graph["edges"].append({"id": "extra_out", "from": "extra.value", "to": "n20.heat_terms"})
        result = calculate_workflow(self.project, graph, scenario_id=HOT)
        case = result["cases"][0]
        applied = case["applied_contributions"]
        csv_row = next(csv.DictReader(StringIO(generate_workflow_csv(result).decode("utf-8-sig"))))
        html = generate_workflow_html(result).decode().split("</table>")[0]
        self.assertIn(f"<td>{applied['solar']['total_w']:.12g}</td>", html)
        self.assertEqual(float(csv_row["delta_t_k"]), case["delta_t_k"])
        self.assertEqual(csv_row["small_delta_t"], str(case["small_delta_t"]))
        doc = parts_of(result)["word/document.xml"]
        row = rows_of(tables_of(doc, 14515)[0])[2]
        self.assertEqual(row[7:11], ["0.00", "0.00", "40.00", "-40.00"])
        self.assertIn("调整项与未计入项明细表", content(doc))
        audit = rows_of(tables_of(doc, 15024)[0])
        self.assertTrue(all(row[0] == "空中 ISA+35，0 m" for row in audit[1:]))
        self.assertNotIn(HOT, content(doc))
        self.assertIn("n19", str(audit))
        self.assertIn("extra", str(audit))
        for i, category in enumerate(("structural", "solar", "personnel", "equipment")):
            for j, column in enumerate(("cockpit_w", "cabin_w")):
                value = applied[category][column]
                self.assertEqual(float(csv_row[category + "_" + column]), value)
                self.assertEqual(row[3 + 2 * i + j], f"{value:.2f}")
            if category != "structural":
                self.assertEqual(float(csv_row[category + "_w"]), applied[category]["total_w"])
        for j, key in enumerate(("cockpit_w", "cabin_w", "total_w")):
            self.assertEqual(row[11 + j], f"{case[key]:.2f}")
            self.assertAlmostEqual(sum(float(r[3 + j]) for r in audit if r[1] == "计入"), case[key], places=9)
            self.assertEqual(float(audit[-1][3 + j]), case[key])

    def test_docx_is_valid_and_contains_omml(self) -> None:
        """Word output is a readable package with an OMML equation node."""
        content = generate_workflow_docx(self.result)
        with ZipFile(BytesIO(content)) as archive:
            self.assertIsNone(archive.testzip())
            document = archive.read("word/document.xml").decode("utf-8")
            self.assertIn("oMath", document)

    def test_csv_and_json_preserve_signed_result(self) -> None:
        """Machine-readable exports retain the signed total heat load."""
        csv_content = generate_workflow_csv(self.result).decode("utf-8-sig")
        json_content = generate_workflow_json(self.result).decode("utf-8")
        self.assertIn("scenario_id", csv_content)
        self.assertIn(str(self.result["cases"][0]["total_w"]), json_content)

    def test_transformed_case_exports_share_temperatures_and_zone_totals(self) -> None:
        """Check signed totals and the local thermal boundary across all four formats."""
        graph = handoff_workflow()
        insert_transform(graph, "e17_07", "bias", offset_k=5.0)
        insert_transform(graph, "e13_20", "gain", factor=-0.5)
        result = calculate_workflow(self.project, graph, scenario_id=HOT)
        case = result["cases"][0]
        exported = json.loads(generate_workflow_json(result).decode("utf-8"))["cases"][0]
        traces = exported["node_traces"]
        temp = case["t_skin_c"] + 5
        self.assertEqual(temp, traces["n07"]["section"]["skin_temperature_c"])
        self.assertTrue(traces["n21"]["local_boundary_modified"])
        self.assertEqual(-0.5 * case["structural_w"], traces["gain"]["outputs"][0]["value"])
        html = generate_workflow_html(result).decode("utf-8")
        for key in ("bias", "gain"):
            self.assertIn(f'data-node-id="{key}"', html)
            ET.fromstring(traces[key]["formula_mathml"])
        with ZipFile(BytesIO(generate_workflow_docx(result))) as archive:
            self.assertIsNone(archive.testzip())
            parts = {name: ET.fromstring(archive.read(name)) for name in archive.namelist()}
            document = "".join(parts["word/document.xml"].itertext())
        for text in (html, document):
            self.assertIn("等效热导", text)
            self.assertIn(f"t_s = {temp:.6g} °C", text)
            self.assertIn("温度偏置", text)
            self.assertIn("支路热流倍率", text)
            self.assertIn(f"结构热流分舱  驾驶舱 {-0.5 * case['structural_cockpit_w']:.12g} W", text)
        rows = list(csv.DictReader(StringIO(generate_workflow_csv(result).decode("utf-8-sig"))))
        self.assertEqual(1, len(rows))
        for name in ("total_w", "cockpit_w", "cabin_w"):
            self.assertEqual(case[name], exported[name])
            self.assertEqual(case[name], float(rows[0][name]))
            self.assertIn(f"{case[name]:.12g}", html)
            self.assertIn(f"{case[name]:.12g}", document)

    def test_export_directory_contains_dynamic_files(self) -> None:
        """The export writer creates the complete workflow calculation book."""
        with TemporaryDirectory() as directory:
            target = Path(directory) / "out"
            write_workflow_exports(self.project, self.result, target)
            self.assertEqual({
                "workflow-result.json", "thermal-load-results.csv", "thermal-load-calculation.html",
                "thermal-load-report.docx", "project-input.json",
            }, {path.name for path in target.iterdir()})

    def test_input_snapshot_omits_local_paths(self) -> None:
        """The export snapshot keeps local provenance private."""
        project = {**self.project, "provenance": {"path": "D:\\private\\customer.json"}}
        with TemporaryDirectory() as directory:
            target = Path(directory) / "out"
            write_workflow_exports(project, self.result, target)
            content = (target / "project-input.json").read_text(encoding="utf-8")
            self.assertNotIn("D:\\private", content)
            self.assertIn("[local path omitted]", content)

    def test_input_snapshot_omits_posix_and_file_uri_paths(self) -> None:
        """The same redaction applies to POSIX and file URI paths."""
        project = {**self.project, "provenance": {"paths": ["/home/private/input.json", "file:///Users/private/input.json", "\\\\server\\share\\input.json"]}}
        with TemporaryDirectory() as directory:
            target = Path(directory) / "out"
            write_workflow_exports(project, self.result, target)
            content = (target / "project-input.json").read_text(encoding="utf-8")
            self.assertNotIn("/home/private", content)
            self.assertNotIn("file:///Users/private", content)
            self.assertNotIn("\\\\server\\share", content)

    def test_disconnected_structural_branches_preserve_physical_ua(self) -> None:
        """Disconnecting any internal structural branch updates DAG total while preserving pure physical UA and Appendix A."""
        base_result = calculate_workflow(self.project, scenario_id="air-ISAplus25-7000")
        base_case = base_result["cases"][0]
        for edge_id in ("e06_13", "e07_13", "e12_13", "e18_13", "e15g_13"):
            with self.subTest(edge=edge_id):
                graph = handoff_workflow()
                graph["edges"] = [e for e in graph["edges"] if e["id"] != edge_id]
                res = calculate_workflow(self.project, graph, scenario_id="air-ISAplus25-7000")
                case = res["cases"][0]
                self.assertNotAlmostEqual(case["structural_w"], base_case["structural_w"])
                self.assertAlmostEqual(case["physical_outputs"]["structural"], base_case["physical_outputs"]["structural"], places=9)
                self.assertAlmostEqual(case["ua_total_w_k"], base_case["ua_total_w_k"], places=9)
                self.assertAlmostEqual(sum(case["ua_numerator_breakdown"].values()),
                                       base_case["physical_outputs"]["structural"], places=9)

    def test_private_glazing_omits_direction_everywhere(self) -> None:
        """A private n15 must never leak configured solar angles into public results, compact responses, or exports."""
        graph = handoff_workflow()
        graph["strategies"]["solar.effective_area"] = "direct_projection"
        for node in graph["nodes"]:
            if node["id"] == "n15":
                node["visibility"] = "local"
                node["enabled"] = False
                node["config"] = {"azimuth_deg": 19.87654, "elevation_deg": 28.12345}
        res = calculate_workflow(self.project, graph, scenario_id=HOT)
        compact = compact_workflow_result(res, "private-check")
        blobs = [
            json.dumps(res, ensure_ascii=False),
            json.dumps(compact, ensure_ascii=False),
            generate_workflow_json(res).decode("utf-8"),
            generate_workflow_csv(res).decode("utf-8-sig"),
            generate_workflow_html(res).decode("utf-8"),
            content(parts_of(res)["word/document.xml"]),
        ]
        for blob in blobs:
            self.assertNotIn("19.87654", blob)
            self.assertNotIn("28.12345", blob)

    def test_delivery_word_redacts_internal_ids_and_reflects_dynamic_config(self) -> None:
        """Word cover and strategy summary must omit internal IDs and reflect dynamic cavities, beams, and cold factor."""
        project = json.loads(json.dumps(self.project))
        project["aircraft"]["floor"] = {"cavity_count": 3, "beam_count": 8}
        project["aircraft"]["personnel"] = {"cold_factor": 0.4}
        res = select_export_scope(calculate_workflow(project, single_case_only=False), "envelope")
        doc_text = content(parts_of(res)["word/document.xml"])
        for internal in ("handoff_envelope_82", "handoff_cold_factor_0_2", "双空腔加十一桁", "交接包"):
            self.assertNotIn(internal, doc_text)
        self.assertIn("3 空腔串联与 8 根地板桁肋片", doc_text)
        self.assertIn("冷天系数 0.4", doc_text)
        rows = list(csv.DictReader(StringIO(generate_workflow_csv(res).decode("utf-8-sig"))))
        for col in ("structural_physical_w", "structural_applied_w", "custom_cockpit_w", "custom_cabin_w"):
            self.assertIn(col, rows[0])


if __name__ == "__main__":
    unittest.main()
