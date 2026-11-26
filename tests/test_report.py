"""Exercise the Word and CSV exports at their public interfaces."""

import csv
from copy import deepcopy
from io import BytesIO, StringIO
import json
from pathlib import PurePosixPath
import posixpath
import unittest
from xml.etree import ElementTree as ET
from zipfile import ZipFile

from temperature_load.derivation import load_derivation
from temperature_load.project_io import InputError
from temperature_load.report import generate_csv, generate_formula_document, generate_report


NS = {
    "w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
    "m": "http://schemas.openxmlformats.org/officeDocument/2006/math",
    "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
}
W = f"{{{NS['w']}}}"


def fixture() -> tuple[dict, list[dict]]:
    """Create two scenarios with different signs and a distinct trace for every zone."""
    project = {
        "schema_version": 1,
        "aircraft": {
            "name": "报告试验 & A",
            "sources": ["https://example.org/spec?a=1&b=2"],
            "assumptions": ["计算输入仅供报告测试"],
            "zones": [{"id": "flight_deck", "name": "驾驶舱", "volume_m3": 4.51}],
            "partitions": [],
        },
        "scenario_sets": [{"id": "set_a", "name": "输入版本甲", "source": "工况试验边界", "scenarios": [
            {"id": "warm", "mode": "ground", "altitude_m": 125.5, "irradiance_w_m2": 721.25},
            {"id": "cold", "mode": "flight", "altitude_m": 11000, "mach": 0.78},
        ]}],
    }
    zone = {
        "zone_id": "flight_deck", "name": "驾驶舱", "cabin_c": 23, "skin_c": 48.57,
        "loads_w": {"wall": 1000, "glazing": 100, "partition": 50, "floor": -100, "solar": 250,
                    "radiation": -20, "personnel": 100, "equipment": 350, "leakage": -30, "anti_ice": 45},
        "total_w": 1745, "cooling_w": 1745, "heating_w": 0,
        "steps": [{"id": "warm_wall", "section": "外壁", "title": "外壁热载荷", "reference": "式 (3-1)，印刷页 61",
                   "formula": "Q = (T_s - T_c) / R", "substitution": "Q = (10 K)/(0.01 K/W)",
                   "value": 1000, "unit": "W", "iterations": [{"iteration": 1, "residual_w": 0.123456789}]}],
    }
    cold_zone = deepcopy(zone)
    cold_zone.update(total_w=-1255, cooling_w=0, heating_w=1255)
    cold_zone["loads_w"]["wall"] = -2000
    cold_zone["steps"][0].update(id="cold_wall", value=-2000, reference="式 (3-2)，印刷页 62")
    cabin = deepcopy(zone)
    cabin.update(zone_id="cabin", name="客舱")
    cabin["steps"][0].update(id="cabin_solar", title="客舱太阳热载荷", reference="式 (3-70)，印刷页 80")
    return project, [
        {"scenario_id": "warm", "label": "地面，热天", "mode": "ground", "altitude_m": 125.5, "ambient_c": 43.2,
         "zones": [zone, cabin], "total_w": 3490, "cooling_w": 3490, "heating_w": 0},
        {"scenario_id": "cold", "label": "巡航，冷天", "mode": "flight", "altitude_m": 11000, "ambient_c": -58,
         "zones": [cold_zone], "total_w": -1255, "cooling_w": 0, "heating_w": 1255},
    ]


class ReportTests(unittest.TestCase):
    """Check the requested report format and trace without Word automation."""

    def test_formula_document_uses_historical_numbered_equations_and_ordered_steps(self) -> None:
        """Retain editorial sequence while storing the visible equations as native Office math."""
        content = load_derivation(json.dumps({
            "schema_version": 1, "title": "隔层热流演算", "introduction": "试验边界",
            "derivations": [{
                "title": "求总热流", "description": "已知面积与温差", "number": "A-1", "reference": "教材第 65 页",
                "formula": r"Q = \frac{A(T_s-T_c)}{R}",
                "steps": [{"text": "代入面积与温差", "equation": "Q = 2 × 20 / 0.5"}, {"text": "取热流向舱内为正"}],
                "symbols": [{"symbol": "T_s", "description": "蒙皮温度", "unit": "°C"}],
                "result": {"value": 80, "unit": "W"},
            }],
        }))
        with ZipFile(BytesIO(generate_formula_document(content))) as archive:
            document = ET.fromstring(archive.read("word/document.xml"))
        cells = document.findall(".//w:tbl/w:tr/w:tc", NS)
        self.assertIsNotNone(cells[0].find(".//m:oMathPara/m:oMath/m:f", NS))
        self.assertEqual("".join(cells[1].itertext()), "(A-1)")
        self.assertIsNotNone(cells[1].find(".//w:jc[@w:val='right']", NS))
        paragraphs = ["".join(node.itertext()) for node in document.findall("./w:body/w:p", NS)]
        self.assertLess(paragraphs.index("代入面积与温差"), paragraphs.index("取热流向舱内为正"))
        self.assertIn("依据　教材第 65 页", paragraphs)
        self.assertTrue(any("蒙皮温度（°C）" in text for text in paragraphs))
        self.assertTrue(any("80 W" in text for text in paragraphs))
        self.assertEqual(len(document.findall(".//m:oMathPara", NS)), 2)

    def test_formula_document_rejects_empty_ordered_steps(self) -> None:
        """Identify an empty step at the path the calling agent should correct."""
        with self.assertRaisesRegex(InputError, r"formula\.derivations\[0\]\.steps\[0\]"):
            load_derivation('{"schema_version":1,"title":"Test","derivations":[{"title":"Step","formula":"A = B","steps":[{}]}]}')

    def test_csv_uses_one_row_per_zone_and_separates_altitude_and_load_units(self) -> None:
        """Keep negative loads and mixed ground/flight records intact."""
        _, results = fixture()
        rows = list(csv.DictReader(StringIO(generate_csv(results))))
        self.assertEqual([(row["scenario_id"], row["zone_id"]) for row in rows],
                         [("warm", "flight_deck"), ("warm", "cabin"), ("cold", "flight_deck")])
        self.assertEqual((rows[0]["ground_altitude_m"], rows[0]["flight_altitude_m"]), ("125.5", ""))
        self.assertEqual((rows[2]["ground_altitude_m"], rows[2]["flight_altitude_m"]), ("", "11000"))
        self.assertEqual(rows[0]["scenario_label"], "地面，热天")
        self.assertEqual({key: float(rows[0][key]) for key in ("structure_w", "radiation_w", "other_w", "total_w")},
                         {"structure_w": 1050, "radiation_w": -20, "other_w": 15, "total_w": 1745})
        self.assertEqual((rows[2]["total_w"], rows[2]["cooling_w"], rows[2]["heating_w"]), ("-1255", "0", "1255"))

    def test_docx_retains_page_and_grouped_table_layout(self) -> None:
        """Reuse the predecessor's physical page geometry and result-table styling."""
        project, results = fixture()
        with ZipFile(BytesIO(generate_report(project, results))) as archive:
            document = ET.fromstring(archive.read("word/document.xml"))
            styles = ET.fromstring(archive.read("word/styles.xml"))
        page_sizes = [(node.get(W + "w"), node.get(W + "h")) for node in document.findall(".//w:pgSz", NS)]
        self.assertEqual(page_sizes, [("11906", "16838"), ("11906", "16838"), ("16838", "11906"), ("11906", "16838")])
        self.assertTrue(all(node.get(W + "gutter") == "567" for node in document.findall(".//w:pgMar", NS)))
        results_tables = [table for table in document.findall(".//w:tbl", NS) if table.find(".//w:gridSpan", NS) is not None]
        self.assertEqual(len(results_tables), 2)
        for table in results_tables:
            self.assertEqual(len(table.findall("./w:tr/w:trPr/w:tblHeader", NS)), 2)
            self.assertEqual(table.find("./w:tblPr/w:tblBorders/w:insideH", NS).get(W + "sz"), "4")
            grid_width = sum(int(column.get(W + "w")) for column in table.findall("./w:tblGrid/w:gridCol", NS))
            self.assertEqual(grid_width, 14003)
            for row in table.findall("./w:tr", NS):
                self.assertEqual(sum(int(cell.get(W + "w")) for cell in row.findall("./w:tc/w:tcPr/w:tcW", NS)), grid_width)
        self.assertEqual(styles.find(".//w:style[@w:styleId='ReportChapter']/w:rPr/w:rFonts", NS).get(W + "eastAsia"), "黑体")
        headings = ["".join(node.itertext()) for node in document.findall("./w:body/w:p", NS)
                    if node.find("./w:pPr/w:pStyle[@w:val='ReportChapter']", NS) is not None]
        self.assertEqual(headings[:6], ["1 范围", "2 概述", "3 计算条件", "4 计算方法", "5 计算结果", "6 总结"])

    def test_docx_shows_batch_results_and_native_math_without_full_trace(self) -> None:
        """Preserve all results and keep the worked examples short."""
        project, results = fixture()
        initial = results[0]["zones"][0]["steps"][0]
        results[0]["zones"][0]["steps"].append({**initial, "id": "repeated.heat"})
        extra_ground = deepcopy(results[0])
        extra_ground.update(scenario_id="extra", label="追加地面工况")
        extra_ground["zones"][0]["steps"][0]["id"] = "extra.heat"
        results.append(extra_ground)
        results[1]["zones"][0]["steps"][0]["formula"] = "Q = √(T_c²) / R"
        with ZipFile(BytesIO(generate_report(project, results))) as archive:
            document = ET.fromstring(archive.read("word/document.xml"))
        prose = "\n".join(node.text or "" for node in document.findall(".//w:t", NS))
        for identifier in ("warm_wall", "cold_wall"):
            self.assertIn(identifier, prose)
        for value in ("4.51", "工况试验边界", "https://example.org/spec?a=1&b=2",
                      "1.745", "-1.255", "输入版本甲", "客舱", "追加地面工况"):
            self.assertIn(value, prose)
        for value in ("721.25", "迭代 1", "residual_w", "cabin_solar", "0.123456789", "extra.heat", "repeated.heat"):
            self.assertNotIn(value, prose)
        equations = document.findall(".//m:oMath", NS)
        self.assertEqual(len(equations), 4)
        formula = next(equation for equation in equations if equation.find(".//m:f", NS) is not None)
        first_fraction = formula.find(".//m:f", NS)
        self.assertEqual("".join(first_fraction.find("m:num", NS).itertext()), "(Ts - Tc)")
        self.assertEqual(len(first_fraction.findall(".//m:sSub", NS)), 2)
        self.assertEqual("".join(first_fraction.find("m:den", NS).itertext()), "R")
        self.assertIsNotNone(document.find(".//m:oMath//m:rad//m:sSubSup", NS))

    def test_docx_is_self_contained_with_valid_links_and_clean_template_parts(self) -> None:
        """Build a usable package from public resources with fresh metadata and valid links."""
        project, results = fixture()
        with ZipFile(BytesIO(generate_report(project, results))) as archive:
            self.assertIsNone(archive.testzip())
            names = set(archive.namelist())
            self.assertFalse(any(name.startswith(("word/embeddings/", "word/media/", "customXml/", "docProps/")) for name in names))
            for name in names:
                if name.endswith(".rels"):
                    source_directory = PurePosixPath(name).parent.parent
                    for relation in ET.fromstring(archive.read(name)):
                        if relation.get("TargetMode") != "External":
                            target = posixpath.normpath(str(source_directory / relation.attrib["Target"]))
                            self.assertIn(target, names)
                if name.endswith(".xml"):
                    ET.fromstring(archive.read(name))
            document = ET.fromstring(archive.read("word/document.xml"))
            relationships = {
                relation.attrib["Id"]: relation for relation in ET.fromstring(archive.read("word/_rels/document.xml.rels"))
            }
            for section in document.findall(".//w:sectPr", NS):
                self.assertEqual([node.tag for node in section][:2], [W + "headerReference", W + "footerReference"])
                for reference in section[:2]:
                    self.assertIn(reference.get(f"{{{NS['r']}}}id"), relationships)
            source_link = next(link for link in document.findall(".//w:hyperlink", NS) if link.get(f"{{{NS['r']}}}id"))
            self.assertEqual(relationships[source_link.get(f"{{{NS['r']}}}id")].attrib["Target"],
                             "https://example.org/spec?a=1&b=2")
            self.assertIsNone(document.find(".//w:object", NS))
            self.assertIsNone(document.find(".//w:drawing", NS))
        bookmarks = [node.get(W + "name") for node in document.findall(".//w:bookmarkStart", NS)]
        self.assertEqual(len(bookmarks), len(set(bookmarks)))
        links = {node.get(W + "anchor") for node in document.findall(".//w:hyperlink[@w:anchor]", NS)}
        self.assertIn("results", links)
        self.assertTrue(links.issubset(bookmarks))

    def test_docx_preserves_free_text_and_links_named_sources(self) -> None:
        """Export optional provenance descriptions even if they resemble incomplete URLs."""
        project, results = fixture()
        project["aircraft"]["sources"] = ["规格表 | https://example.org/spec.pdf", "https://[输入来源待补"]
        with ZipFile(BytesIO(generate_report(project, results))) as archive:
            document = ET.fromstring(archive.read("word/document.xml"))
            relationships = ET.fromstring(archive.read("word/_rels/document.xml.rels"))
        descriptions = ["".join(paragraph.itertext()) for paragraph in document.findall("./w:body/w:p", NS)]
        self.assertIn("规格表 | https://example.org/spec.pdf", descriptions)
        self.assertIn("https://[输入来源待补", descriptions)
        external_targets = [relation.get("Target") for relation in relationships if relation.get("TargetMode") == "External"]
        self.assertEqual(external_targets, ["https://example.org/spec.pdf"])

    def test_docx_checks_final_node_balances_and_individual_partitions(self) -> None:
        """Expose failed node and partition checks even when signed loads sum correctly."""
        project, results = fixture()
        project["aircraft"]["partitions"] = [
            {"id": name, "from_zone": "flight_deck", "to_zone": "cabin"} for name in ("first", "second")
        ]
        project["scenario_sets"][0]["scenarios"][0]["solver"] = {"heat_tolerance_w": 0.02, "h_tolerance": 0.01}
        deck, cabin = results[0]["zones"]
        original = deck["steps"][0]
        deck["steps"].extend([
            {**original, "id": "environment.skin", "iterations": [
                {"iteration": 1, "convection_w": 100, "solar_w": 2, "sky_w": 1,
                 "ground_w": 1, "skin_flux_w": 30, "residual_w": 70},
                {"iteration": 2, "convection_w": 9, "solar_w": 4, "sky_w": 1,
                 "ground_w": 2, "skin_flux_w": 9.75, "residual_w": 0},
            ]},
            {**original, "id": "radiation.receiver", "iterations": [{
                "iteration": 1, "skin_flux_w": -2, "radiation_w": 5, "air_w": 3.0078125, "residual_w": 50,
            }]},
            {**original, "id": "wall.ordinary.layer.2", "iterations": [{
                "iteration": 1, "residual_w": -0.015625, "residual_h_w_m2_k": 0.0,
                "h_used_w_m2_k": 2.0, "h_new_w_m2_k": 2.0625,
            }]},
        ])
        cabin["steps"].append({**original, "id": "environment.skin", "iterations": [{
            "iteration": 1, "convection_w": 8, "solar_w": 4, "sky_w": 1,
            "ground_w": 2, "skin_flux_w": 8.875, "residual_w": 0.125,
        }]})
        for zone, first, second, net in ((deck, -40, 30, -10), (cabin, 35, -25, 10)):
            original = zone["steps"][0]
            for partition, value in (("first", first), ("second", second)):
                zone["steps"].append({**original, "id": f"partition.{partition}.into_zone", "value": value, "unit": "W"})
            zone["loads_w"]["partition"] = net
        with ZipFile(BytesIO(generate_report(project, results))) as archive:
            document = ET.fromstring(archive.read("word/document.xml"))
        rows = [
            tuple("".join(cell.itertext()) for cell in row.findall("w:tc", NS))
            for row in document.findall(".//w:tbl/w:tr", NS)
        ]
        self.assertIn(("地面，热天", "蒙皮节点热流", "flight_deck / environment.skin（2 次）", "+0.25 W", "0.02 W", "超限"), rows)
        self.assertIn(("地面，热天", "辐射接收面热流", "flight_deck / radiation.receiver（1 次）", "-0.0078125 W", "0.02 W", "通过"), rows)
        self.assertIn(("地面，热天", "气隙热流连续性", "flight_deck / wall.ordinary.layer.2（1 次）", "-0.015625 W", "0.02 W", "通过"), rows)
        self.assertIn(("地面，热天", "气隙换热系数", "flight_deck / wall.ordinary.layer.2（1 次）", "+0.0625 W/(m²·K)", "0.01 W/(m²·K)", "超限"), rows)
        self.assertIn(("地面，热天", "各舱隔舱壁热流之和", "全部舱段", "+0 W", "0.02 W", "通过"), rows)
        self.assertIn(("地面，热天", "隔舱壁两侧抵消", "first · flight_deck -40 W / cabin +35 W", "-5 W", "0.02 W", "超限"), rows)
        self.assertIn("本批工况未关联外部数值基准", "".join(document.itertext()))
