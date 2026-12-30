"""Verify shared Word rendering against the delivery report's physical layout."""

from io import BytesIO
from pathlib import Path
import unittest
from xml.etree import ElementTree as ET
from zipfile import ZipFile

from temperature_load.docx_builder import (
    TableCell, add_equations, add_figure, add_table, build_docx_package, chapter, paragraph, section_break, section_properties,
)
from temperature_load.report import generate_formula_document


TEMPLATE = Path(__file__).resolve().parents[1] / "temperature_load" / "templates"
NS = {
    "w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
    "m": "http://schemas.openxmlformats.org/officeDocument/2006/math",
    "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
}
W = f"{{{NS['w']}}}"


class BuilderTests(unittest.TestCase):
    """Exercise real table grids, OMML expressions, page profiles and ZIP parts."""

    def test_v1_formula_preserves_legacy_parts_and_grid(self) -> None:
        """Keep the original ZIP targets and equation layout for standalone v1 exports."""
        content = {"title": "演算", "derivations": [{"title": "热流", "formula": "Q = T_s / R"}]}
        with ZipFile(BytesIO(generate_formula_document(content))) as archive:
            self.assertTrue({"word/header.xml", "word/index-footer.xml", "word/footer.xml"} <= set(archive.namelist()))
            doc = ET.fromstring(archive.read("word/document.xml"))
        self.assertEqual([c.get(W + "w") for c in doc.findall(".//w:tcW", NS)], ["7183", "1888"])

    def test_handoff_styles_have_distinct_heading_and_body_metrics(self) -> None:
        """Check the typography and outline hierarchy consumed by Word."""
        styles = ET.parse(TEMPLATE / "handoff_styles.xml")
        by_id = {style.get(W + "styleId"): style for style in styles.findall("w:style", NS)}
        for name, size, font in (
            ("CoverTitle", 48, "黑体"), ("CoverSubtitle", 24, "黑体"), ("Chapter", 32, "黑体"),
            ("Section", 28, "黑体"), ("Subsection", 24, "黑体"), ("Body", 21, "宋体"),
            ("Caption", 21, "宋体"), ("Note", 19, "宋体"), ("Cell", 21, "宋体"), ("CoverDate", 24, "宋体"),
        ):
            style = by_id["Handoff" + name]
            self.assertEqual(style.find("w:rPr/w:sz", NS).get(W + "val"), str(size))
            self.assertEqual(style.find("w:rPr/w:rFonts", NS).get(W + "eastAsia"), font)
        for level, name in enumerate(("Chapter", "Section", "Subsection")):
            props = by_id["Handoff" + name].find("w:pPr", NS)
            self.assertEqual(props.find("w:outlineLvl", NS).get(W + "val"), str(level))
        for name, before, after in (("Chapter", "360", "240"), ("Section", "240", "120")):
            spacing = by_id["Handoff" + name].find("w:pPr/w:spacing", NS)
            self.assertEqual((spacing.get(W + "before"), spacing.get(W + "after")), (before, after))
        for name in ("CoverTitle", "CoverSubtitle", "CoverDate", "Chapter", "Caption", "Cell", "Math"):
            self.assertEqual(by_id["Handoff" + name].find("w:pPr/w:jc", NS).get(W + "val"), "center")
        body = by_id["HandoffBody"]
        self.assertEqual(body.find("w:rPr/w:rFonts", NS).get(W + "ascii"), "Times New Roman")
        self.assertEqual(body.find("w:pPr/w:jc", NS).get(W + "val"), "both")
        self.assertEqual(body.find("w:pPr/w:ind", NS).get(W + "firstLine"), "420")
        spacing = body.find("w:pPr/w:spacing", NS)
        self.assertEqual((spacing.get(W + "line"), spacing.get(W + "lineRule")), ("360", "auto"))
        self.assertIsNotNone(by_id["HandoffCaption"].find("w:pPr/w:keepNext", NS))
        self.assertIsNone(by_id["HandoffCaption"].find("w:rPr/w:b", NS))
        self.assertEqual(by_id["TableGrid"].get(W + "type"), "table")
        self.assertEqual(by_id["HandoffNote"].find("w:pPr/w:ind", NS).get(W + "hanging"), "420")
        self.assertEqual(by_id["HandoffMath"].find("w:pPr/w:ind", NS).get(W + "firstLine"), "0")

    def test_heat_flow_groups_and_repeated_rows(self) -> None:
        """Keep all 14 columns aligned across horizontal and vertical header merges."""
        layout = ET.parse(TEMPLATE / "handoff_layout.xml")
        widths = [int(c.get("width")) for c in layout.findall("heatFlowTable/column")]
        body = ET.Element(W + "body")
        top = [TableCell(label, v_merge="restart") for label in ("高度", "舱温", "蒙皮")]
        top.extend(TableCell(label, 2) for label in ("结构", "太阳", "人员", "设备"))
        top.append(TableCell("总热载荷", 3))
        bottom = [TableCell("", v_merge="continue")] * 3 + ["驾驶舱", "客舱"] * 5 + ["总"]
        add_table(body, layout.find("tableStyle/w:tblPr", NS), widths, [top, bottom], [["1"] * 14])
        table = body.find("w:tbl", NS)
        self.assertEqual(table.find("w:tblPr/w:tblW", NS).get(W + "w"), "14515")
        grid = table.findall("w:tblGrid/w:gridCol", NS)
        self.assertEqual(len(grid), 14)
        self.assertEqual(sum(int(col.get(W + "w")) for col in grid), 14515)
        borders = table.findall("w:tblPr/w:tblBorders/*", NS)
        self.assertEqual(len(borders), 6)
        self.assertTrue(all(edge.get(W + "sz") == "4" and edge.get(W + "val") == "single" for edge in borders))
        rows = table.findall("w:tr", NS)
        self.assertEqual(len(rows), 3)
        for i, row in enumerate(rows):
            self.assertIsNotNone(row.find("w:trPr/w:cantSplit", NS))
            self.assertEqual(row.find("w:trPr/w:tblHeader", NS) is not None, i < 2)
            self.assertEqual(sum(int(c.get(W + "w")) for c in row.findall("w:tc/w:tcPr/w:tcW", NS)), 14515)
        for row, state in zip(rows, ("restart", "continue")):
            cells = row.findall("w:tc", NS)
            self.assertEqual([c.find("w:tcPr/w:vMerge", NS).get(W + "val") for c in cells[:3]], [state] * 3)
            self.assertEqual(len(row.findall(".//w:vMerge", NS)), 3)
        self.assertEqual([c.get(W + "val") for c in rows[0].findall(".//w:gridSpan", NS)], ["2"] * 4 + ["3"])
        self.assertIsNotNone(rows[0].find(".//w:b", NS))
        self.assertIsNone(rows[2].find(".//w:b", NS))
        self.assertEqual(rows[2].find(".//w:pStyle", NS).get(W + "val"), "HandoffCell")

    def test_ua_table_overrides_and_continued_merges(self) -> None:
        """Respect explicit cell formatting and preserve a merge across the header boundary."""
        layout = ET.parse(TEMPLATE / "handoff_layout.xml")
        widths = [int(c.get("width")) for c in layout.findall("uaTable/column")]
        self.assertEqual((len(widths), sum(widths)), (6, 13381))
        body = ET.Element(W + "body")
        header = [TableCell("UA", 2, "restart", bold=False, align="left"), "A", "B", "C", "D"]
        row = [TableCell("", 2, "continue"), TableCell("值", bold=True), "2", "3", "4"]
        add_table(body, layout.find("tableStyle/w:tblPr", NS), widths, [header], [row, row], repeat_header=False)
        self.assertIsNone(body.find(".//w:tblHeader", NS))
        self.assertEqual(len(body.findall(".//w:vMerge[@w:val='continue']", NS)), 2)
        self.assertEqual(body.find(".//w:tc/w:p/w:pPr/w:jc", NS).get(W + "val"), "left")
        self.assertIsNone(body.find(".//w:tr[1]/w:tc[1]//w:b", NS))
        self.assertIsNotNone(body.find(".//w:tr[2]/w:tc[2]//w:b", NS))

    def test_invalid_widths_spans_and_merges_are_rejected(self) -> None:
        """Reject incomplete, overflowing, interrupted or differently spanned merges atomically."""
        body = ET.Element(W + "body")
        style = ET.parse(TEMPLATE / "handoff_layout.xml").find("tableStyle/w:tblPr", NS)
        start = TableCell("A", v_merge="restart")
        more = TableCell("", v_merge="continue")
        for rows in (
            [["A"]], [["A", "B", "C"]], [[TableCell("A", 0), "B", "C"]],
            [[TableCell("A", 3)]], [[more, "B"]], [[start, "B"], ["A", more]],
            [[start, "B"], ["A", "B"], [more, "B"]], [[TableCell("A", 2, "restart")], [more, "B"]],
            [[TableCell("A", v_merge="invalid"), "B"]],
        ):
            with self.subTest(rows=rows), self.assertRaises(ValueError):
                add_table(body, style, [100, 200], [], rows)
        for widths in ([], [0, 300], [-1, 301]):
            with self.subTest(widths=widths), self.assertRaises(ValueError):
                add_table(body, style, widths, [], [["A"] * len(widths)])
        style.insert(0, ET.Element(W + "tblW", {W + "w": "301", W + "type": "dxa"}))
        with self.assertRaises(ValueError):
            add_table(body, style, [100, 200], [], [["A", "B"]])
        self.assertEqual(len(body), 0)

    def test_equations_keep_number_column_and_editable_math(self) -> None:
        """Keep a blank right cell for unnumbered displays and render true math structures."""
        body = ET.Element(W + "body")
        for number in ("3-1", ""):
            add_equations(body, r"Q_s = \frac{T^2}{R}; A = B", number, style="HandoffMath",
                          number_style="HandoffMath", force_table=not number)
        tables = body.findall("w:tbl", NS)
        self.assertEqual(len(tables), 2)
        for table, label in zip(tables, ("(3-1)", "")):
            self.assertEqual(table.find("w:tblPr/w:tblW", NS).get(W + "w"), "8958")
            self.assertEqual([c.get(W + "w") for c in table.findall(".//w:gridCol", NS)], ["7484", "1474"])
            self.assertEqual([c.get(W + "w") for c in table.findall(".//w:tcW", NS)], ["7484", "1474"])
            self.assertIsNone(table.find(".//w:tblBorders/*[@w:val='single']", NS))
            left, right = table.findall("w:tr/w:tc", NS)
            self.assertEqual(len(left.findall("w:p/m:oMathPara/m:oMath", NS)), 2)
            for tag in ("f", "sSub", "sSup"):
                self.assertIsNotNone(left.find(f".//m:{tag}", NS))
            self.assertEqual(left.find(".//m:jc", NS).get(f"{{{NS['m']}}}val"), "center")
            self.assertEqual(right.find("w:p/w:pPr/w:jc", NS).get(W + "val"), "right")
            self.assertEqual("".join(right.itertext()), label)
        add_equations(body, "x = 1", "(A-1)", col_widths=(7183, 1888))
        legacy = body[-1]
        self.assertEqual([c.get(W + "w") for c in legacy.findall(".//w:tcW", NS)], ["7183", "1888"])
        self.assertEqual("".join(legacy.find("w:tr/w:tc[2]", NS).itertext()), "(A-1)")
        add_equations(body, "y = 2")
        self.assertIsNotNone(body.find("w:p/m:oMathPara", NS))

    def test_handoff_sections_and_package(self) -> None:
        """Resolve all section references and use a distinct first page in each section."""
        layout = ET.parse(TEMPLATE / "handoff_layout.xml").getroot()
        body = ET.Element(W + "body")
        paragraph(body, "封面\x00 & \n标题", "HandoffCoverTitle")
        chapter(body, {"overview": "1　概述"}, "overview", style="HandoffChapter", page_break=True)
        section_break(body, layout, "body")
        paragraph(body, "5　包线", "HandoffChapter")
        section_break(body, layout, "results")
        paragraph(body, "6　结论", "HandoffChapter")
        body.append(section_properties(layout, "appendix"))
        styles = (TEMPLATE / "handoff_styles.xml").read_bytes()
        with ZipFile(BytesIO(build_docx_package(body, styles_xml=styles, title="计算 & 校核"))) as archive:
            self.assertIsNone(archive.testzip())
            parts = {name: ET.fromstring(archive.read(name)) for name in archive.namelist()}
        self.assertEqual(parts["_rels/.rels"][0].get("Target"), "word/document.xml")
        rels = {r.get("Id"): r.get("Target") for r in parts["word/_rels/document.xml.rels"]}
        self.assertEqual(set(rels.values()), {"settings.xml", "styles.xml", "header1.xml", "footer1.xml"})
        self.assertEqual({p.get("PartName") for p in parts["[Content_Types].xml"] if p.get("PartName")},
                         {"/word/document.xml", *("/word/" + name for name in rels.values())})
        doc = parts["word/document.xml"]
        self.assertIn(r"封面\u0000 & ", "".join(doc.itertext()))
        self.assertIsNotNone(doc.find(".//w:br", NS))
        sections = doc.findall(".//w:sectPr", NS)
        self.assertEqual(len(sections), 3)
        self.assertIs(doc.find("w:body/w:sectPr", NS), sections[-1])
        for index, section in enumerate(sections):
            size = section.find("w:pgSz", NS)
            margins = section.find("w:pgMar", NS)
            self.assertEqual((size.get(W + "w"), size.get(W + "h"), size.get(W + "orient", "portrait")),
                             ("16838", "11906", "landscape") if index == 1 else ("11906", "16838", "portrait"))
            self.assertEqual([int(margins.get(W + k)) for k in ("top", "right", "bottom", "left", "gutter")],
                             [850, 907, 794, 907, 0] if index == 1 else [1361, 1474, 1247, 1474, 0])
            self.assertIsNotNone(section.find("w:titlePg", NS))
            for part in ("header", "footer"):
                ref = section.find(f"w:{part}Reference", NS)
                self.assertEqual(ref.get(W + "type"), "default")
                self.assertEqual(rels[ref.get(f"{{{NS['r']}}}id")], part + "1.xml")
        head = parts["word/header1.xml"]
        self.assertEqual(head.find(".//w:jc", NS).get(W + "val"), "right")
        self.assertEqual("".join(head.itertext()), "计算 & 校核")
        footer = parts["word/footer1.xml"]
        self.assertEqual([f.get(W + "instr").strip() for f in footer.findall(".//w:fldSimple", NS)], ["PAGE", "NUMPAGES"])
        self.assertEqual(parts["word/settings.xml"].find("w:updateFields", NS).get(W + "val"), "true")
        ids = {s.get(W + "styleId") for s in parts["word/styles.xml"].findall("w:style", NS)}
        for part in (doc, head, footer):
            self.assertTrue({s.get(W + "val") for s in part.findall(".//w:pStyle", NS)} <= ids)

    def test_media_and_inline_figure_ooxml(self) -> None:
        """Embed PNG bytes into word/media with matching content types, rels, and wp:inline."""
        tiny_png = (
            b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01"
            b"\x08\x02\x00\x00\x00\x90wS\xde\x00\x00\x00\x0cIDATx\x9cc\xf8\x0f\x00"
            b"\x00\x01\x01\x00\x05\x18\xd8N\x00\x00\x00\x00IEND\xaeB`\x82"
        )
        body = ET.Element(W + "body")
        add_figure(body, "rIdBlueprint", width_emu=5_486_400, height_emu=2_057_400, doc_pr_id=7, name="BP")
        styles = (TEMPLATE / "handoff_styles.xml").read_bytes()
        raw = build_docx_package(body, styles_xml=styles, media={"rIdBlueprint:blueprint.png": tiny_png})
        with ZipFile(BytesIO(raw)) as archive:
            self.assertIsNone(archive.testzip())
            self.assertEqual(archive.read("word/media/blueprint.png"), tiny_png)
            ct = ET.fromstring(archive.read("[Content_Types].xml"))
            self.assertTrue(any(
                el.get("Extension") == "png" and el.get("ContentType") == "image/png"
                for el in ct
            ))
            rels = ET.fromstring(archive.read("word/_rels/document.xml.rels"))
            self.assertTrue(any(
                el.get("Id") == "rIdBlueprint" and el.get("Target") == "media/blueprint.png"
                for el in rels
            ))
            doc = ET.fromstring(archive.read("word/document.xml"))
            wp_ns = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
            self.assertIsNotNone(doc.find(f".//{{{wp_ns}}}inline"))
