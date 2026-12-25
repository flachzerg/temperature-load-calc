"""Build deterministic WordprocessingML documents from report-specific templates."""

from copy import deepcopy
from dataclasses import dataclass
from io import BytesIO
import re
from typing import Iterable, Literal, Sequence
from xml.etree import ElementTree as ET
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

from .formula import OMML, append_office_math, split_equation_lines


WORD = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
PACKAGE_REL = "http://schemas.openxmlformats.org/package/2006/relationships"
CONTENT = "http://schemas.openxmlformats.org/package/2006/content-types"
XML_SPACE = "{http://www.w3.org/XML/1998/namespace}space"
W = f"{{{WORD}}}"
M = f"{{{OMML}}}"
R = f"{{{REL}}}"
ET.register_namespace("w", WORD)
ET.register_namespace("m", OMML)
ET.register_namespace("r", REL)

INVALID_XML = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]")


@dataclass(frozen=True)
class TableCell:
    """Describe one grid interval, optionally merged with the same interval above."""

    text: str
    col_span: int = 1
    v_merge: Literal["restart", "continue"] | None = None
    bold: bool | None = None
    align: str | None = None


def word(parent: ET.Element, local_name: str, **attributes: str) -> ET.Element:
    """Append an element and its attributes in the WordprocessingML namespace."""
    return ET.SubElement(parent, W + local_name, {W + name: value for name, value in attributes.items()})


def text(parent: ET.Element, name: str, value: str) -> None:
    """Insert XML text with significant spaces and escape XML 1.0 controls visibly."""
    ET.SubElement(parent, name, {XML_SPACE: "preserve"}).text = INVALID_XML.sub(
        lambda match: f"\\u{ord(match[0]):04x}", value,
    )


def run(parent: ET.Element, value: str, *, bold: bool = False) -> None:
    """Add a formatted text run, encoding line breaks as Word run elements."""
    node = word(parent, "r")
    if bold:
        word(word(node, "rPr"), "b")
    for index, line in enumerate(value.split("\n")):
        if index:
            word(node, "br")
        text(node, W + "t", line)


def paragraph(
    parent: ET.Element, value: str = "", style: str = "ReportBody", *,
    bold: bool = False, page_break: bool = False, align: str | None = None,
) -> ET.Element:
    """Create a styled paragraph with optional text and a page break before it."""
    node = word(parent, "p")
    properties = word(node, "pPr")
    word(properties, "pStyle", val=style)
    if page_break:
        word(properties, "pageBreakBefore")
    if align:
        word(properties, "jc", val=align)
    if value:
        run(node, value, bold=bold)
    return node


def section_properties(layout: ET.Element, profile: str) -> ET.Element:
    """Copy a page profile and bind it to the document header and footer."""
    template = layout.find(f"./pages/page[@id='{profile}']/{W}sectPr")
    if template is None:
        raise ValueError(f"Unknown page profile: {profile!r}")
    section = deepcopy(template)
    footer_id = "rIdIndexFooter" if profile == "index" else "rIdFooter"
    section.insert(0, ET.Element(W + "headerReference", {W + "type": "default", R + "id": "rIdHeader"}))
    section.insert(1, ET.Element(W + "footerReference", {W + "type": "default", R + "id": footer_id}))
    return section


def section_break(body: ET.Element, layout: ET.Element, profile: str) -> None:
    """Close the current Word section so the following content starts on the next page."""
    node = paragraph(body, style=layout.get("breakStyle", "ReportTrace"))
    node.find(W + "pPr").append(section_properties(layout, profile))


def field(parent: ET.Element, instruction: str) -> None:
    """Add a refreshable Word field without embedding a historical value."""
    node = word(parent, "fldSimple", instr=f" {instruction} ", dirty="true")
    run(node, "–")


def chapter(
    body: ET.Element, entries: dict[str, str], anchor: str, *,
    page_break: bool = False, style: str = "ReportChapter",
) -> None:
    """Write a top-level heading with a bookmark for the generated contents."""
    node = paragraph(body, style=style, page_break=page_break)
    identifier = str(list(entries).index(anchor) + 1)
    word(node, "bookmarkStart", id=identifier, name=anchor)
    run(node, entries[anchor])
    word(node, "bookmarkEnd", id=identifier)


def _fixed_table(properties: ET.Element, widths: Sequence[int]) -> ET.Element:
    """Create a detached grid, requiring positive twips and an exact declared width."""
    if not widths or any(type(width) is not int or width <= 0 for width in widths):
        raise ValueError(f"Expected positive integer column widths, got {widths!r}")
    total = sum(widths)
    style = properties.find(W + "tblStyle")
    declared = properties.find(W + "tblW")
    if declared is None:
        declared = ET.Element(W + "tblW")
        properties.insert(1 if style is not None else 0, declared)
    elif declared.get(W + "type") != "dxa" or declared.get(W + "w") != str(total):
        raise ValueError(f"Table width {declared.attrib!r} does not match grid {widths!r} ({total} twips)")
    if style is not None and properties[0] is not style:
        properties.remove(style)
        properties.insert(0, style)
    declared.set(W + "w", str(total))
    declared.set(W + "type", "dxa")
    if properties.find(W + "tblLayout") is None:
        word(properties, "tblLayout", type="fixed")
    table = ET.Element(W + "tbl")
    table.append(properties)
    grid = word(table, "tblGrid")
    for width in widths:
        word(grid, "gridCol", w=str(width))
    return table


def _table_row(
    table: ET.Element, widths: Sequence[int], cells: Sequence[str | TableCell],
    previous: set[tuple[int, int]], *, is_header: bool, repeat_header: bool, cell_style: str,
) -> set[tuple[int, int]]:
    """Render one complete row and return only intervals eligible for continuation."""
    row = word(table, "tr")
    properties = word(row, "trPr")
    word(properties, "cantSplit")
    if is_header and repeat_header:
        word(properties, "tblHeader")
    active: set[tuple[int, int]] = set()
    table_margins = table.find(f"{W}tblPr/{W}tblCellMar")
    column = 0
    for value in cells:
        spec = TableCell(value) if isinstance(value, str) else value
        if type(spec.col_span) is not int or spec.col_span < 1 or column + spec.col_span > len(widths):
            raise ValueError(f"Invalid span at column {column + 1}: {spec!r} for grid {widths!r}")
        end = column + spec.col_span
        interval = column, end
        if spec.v_merge not in (None, "restart", "continue"):
            raise ValueError(f"Invalid v_merge at column {column + 1}: {spec.v_merge!r}")
        if spec.v_merge == "continue" and interval not in previous:
            raise ValueError(f"No matching vertical merge above columns {column + 1}–{end}")
        cell = word(row, "tc")
        props = word(cell, "tcPr")
        word(props, "tcW", w=str(sum(widths[column:end])), type="dxa")
        if spec.col_span > 1:
            word(props, "gridSpan", val=str(spec.col_span))
        if spec.v_merge:
            active.add(interval)
            word(props, "vMerge", val=spec.v_merge)
        if table_margins is None:
            margins = word(props, "tcMar")
            for side, amount in (("top", "28"), ("left", "48"), ("bottom", "28"), ("right", "48")):
                word(margins, side, w=amount, type="dxa")
        word(props, "vAlign", val="center")
        paragraph(cell, spec.text, cell_style, bold=is_header if spec.bold is None else spec.bold, align=spec.align)
        column = end
    # Each cell consumes a disjoint slice of the grid, so full coverage guarantees the row width.
    if column != len(widths):
        raise ValueError(f"Row covers {column} of {len(widths)} columns: {cells!r}")
    return active


def add_table(
    parent: ET.Element, table_style: ET.Element, widths: Sequence[int],
    header_rows: Iterable[Sequence[str | TableCell]], body_rows: Iterable[Sequence[str | TableCell]], *,
    repeat_header: bool = True, cell_style: str = "HandoffCell",
) -> ET.Element:
    """Append a validated data table using a reusable w:tblPr and optional merged headers."""
    table = _fixed_table(deepcopy(table_style), widths)
    previous: set[tuple[int, int]] = set()
    for is_header, rows in ((True, header_rows), (False, body_rows)):
        for cells in rows:
            previous = _table_row(table, widths, cells, previous, is_header=is_header,
                                  repeat_header=repeat_header, cell_style=cell_style)
    parent.append(table)
    return table


def _math_cell(parent: ET.Element, number: str, widths: tuple[int, int], number_style: str) -> ET.Element:
    """Build a borderless display row and reserve its right cell even for a blank label."""
    if len(widths) != 2:
        raise ValueError(f"Expected two equation column widths, got {widths!r}")
    table = _fixed_table(ET.Element(W + "tblPr"), widths)
    row = word(table, "tr")
    word(word(row, "trPr"), "cantSplit")
    cells = []
    for width in widths:
        cell = word(row, "tc")
        properties = word(cell, "tcPr")
        word(properties, "tcW", w=str(width), type="dxa")
        word(properties, "vAlign", val="center")
        cells.append(cell)
    if number and not (number.startswith("(") and number.endswith(")")):
        number = f"({number})"
    paragraph(cells[1], number, number_style, align="right")
    parent.append(table)
    return cells[0]


def add_equations(
    parent: ET.Element, expression: str, number: str = "", *, col_widths: tuple[int, int] = (7484, 1474),
    style: str = "ReportMath", number_style: str = "ReportTrace", force_table: bool = False,
) -> None:
    """Render native OMML lines, sharing one number column when numbered or forced."""
    lines = split_equation_lines(expression)
    if not lines:
        return
    tabular = bool(number) or force_table
    holder = _math_cell(parent, number, col_widths, number_style) if tabular else parent
    for line in lines:
        node = paragraph(holder, style=style)
        if not tabular:
            word(node.find(W + "pPr"), "ind", left="420")
        display = ET.SubElement(node, M + "oMathPara")
        properties = ET.SubElement(display, M + "oMathParaPr")
        ET.SubElement(properties, M + "jc", {M + "val": "center" if tabular else "left"})
        append_office_math(display, INVALID_XML.sub("�", line))


def _part(root: ET.Element) -> bytes:
    """Serialize an OOXML package part in UTF-8."""
    return ET.tostring(root, encoding="utf-8", xml_declaration=True)


def _relationships(parts: Sequence[tuple[str, str, str]], external_urls: dict[str, str] | None = None) -> bytes:
    """Build Open Packaging Convention relationships for the given source part."""
    root = ET.Element("Relationships", {"xmlns": PACKAGE_REL})
    for relation_id, type_name, target in parts:
        ET.SubElement(root, "Relationship", {"Id": relation_id, "Type": f"{REL}/{type_name}", "Target": target})
    for url, relation_id in (external_urls or {}).items():
        ET.SubElement(root, "Relationship", {
            "Id": relation_id, "Type": f"{REL}/hyperlink", "Target": url, "TargetMode": "External",
        })
    return _part(root)


XmlPart = bytes | str | ET.Element


def _xml_bytes(xml: XmlPart) -> bytes:
    """Keep pre-serialized templates intact and serialize generated element trees once."""
    if isinstance(xml, bytes):
        return xml
    if isinstance(xml, str):
        return xml.encode("utf-8")
    return _part(xml)


def build_docx_package(
    body_element: ET.Element, *, styles_xml: XmlPart, header_xml: XmlPart | None = None,
    footer_xml: XmlPart | None = None, index_footer_xml: XmlPart | None = None,
    settings_xml: XmlPart | None = None, title: str = "热载荷计算报告",
    external_urls: dict[str, str] | None = None, legacy_part_names: bool = False,
) -> bytes:
    """Wrap a w:body in a DOCX with matching part names, content types and relationships."""
    if body_element.tag != W + "body":
        raise ValueError(f"Expected w:body, got {body_element.tag!r}")
    document = ET.Element(W + "document")
    document.append(body_element)
    if settings_xml is None:
        settings_xml = ET.Element(W + "settings")
        word(settings_xml, "updateFields", val="true")
    if header_xml is None:
        header_xml = ET.Element(W + "hdr")
        paragraph(header_xml, title, "HandoffHeader", align="right")
    if footer_xml is None:
        footer_xml = ET.Element(W + "ftr")
        line = paragraph(footer_xml, "第 ", "HandoffFooter", align="center")
        field(line, "PAGE")
        run(line, " 页　共 ")
        field(line, "NUMPAGES")
        run(line, " 页")

    header_name = "header.xml" if legacy_part_names else "header1.xml"
    footer_name = "footer.xml" if legacy_part_names else "footer1.xml"
    related = [
        ("rIdStyles", "styles", "styles.xml", styles_xml),
        ("rIdSettings", "settings", "settings.xml", settings_xml),
        ("rIdHeader", "header", header_name, header_xml),
    ]
    if index_footer_xml is not None:
        related.append(("rIdIndexFooter", "footer", "index-footer.xml", index_footer_xml))
    related.append(("rIdFooter", "footer", footer_name, footer_xml))
    word_parts = {"document.xml": (_part(document), "document.main")}
    for _, kind, name, data in related:
        word_parts[name] = (_xml_bytes(data), kind)
    content_types = ET.Element("Types", {"xmlns": CONTENT})
    ET.SubElement(content_types, "Default", {"Extension": "rels", "ContentType": "application/vnd.openxmlformats-package.relationships+xml"})
    ET.SubElement(content_types, "Default", {"Extension": "xml", "ContentType": "application/xml"})
    for name, (_, kind) in word_parts.items():
        ET.SubElement(content_types, "Override", {
            "PartName": f"/word/{name}", "ContentType": f"application/vnd.openxmlformats-officedocument.wordprocessingml.{kind}+xml",
        })
    parts = {
        "[Content_Types].xml": _part(content_types),
        "_rels/.rels": _relationships([("rIdDocument", "officeDocument", "word/document.xml")]),
        "word/_rels/document.xml.rels": _relationships(
            [(identifier, kind, name) for identifier, kind, name, _ in related], external_urls,
        ),
        **{f"word/{name}": data for name, (data, _) in word_parts.items()},
    }
    output = BytesIO()
    with ZipFile(output, "w") as package:
        for name, data in parts.items():
            package.writestr(ZipInfo(name), data, compress_type=ZIP_DEFLATED)
    return output.getvalue()
