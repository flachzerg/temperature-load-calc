"""Build deterministic WordprocessingML documents from report-specific templates."""

from copy import deepcopy
from dataclasses import dataclass
from io import BytesIO
import re
from typing import Iterable, Literal, Mapping, Sequence
from xml.etree import ElementTree as ET
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

from .formula import OMML, append_office_math, split_equation_lines


WORD = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
PACKAGE_REL = "http://schemas.openxmlformats.org/package/2006/relationships"
CONTENT = "http://schemas.openxmlformats.org/package/2006/content-types"
WP = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
DRAWING_MAIN = "http://schemas.openxmlformats.org/drawingml/2006/main"
PIC = "http://schemas.openxmlformats.org/drawingml/2006/picture"
XML_SPACE = "{http://www.w3.org/XML/1998/namespace}space"
W = f"{{{WORD}}}"
M = f"{{{OMML}}}"
R = f"{{{REL}}}"
_MEDIA_MIME = {
    "png": "image/png",
    "jpg": "image/jpeg",
    "jpeg": "image/jpeg",
    "svg": "image/svg+xml",
}
_SAFE_MEDIA_NAME = re.compile(r"^[0-9a-zA-Z._-]+\.(png|jpe?g|svg)$", re.IGNORECASE)
_SAFE_REL_ID = re.compile(r"^[A-Za-z_][A-Za-z0-9._-]*$")
ET.register_namespace("w", WORD)
ET.register_namespace("m", OMML)
ET.register_namespace("r", REL)
ET.register_namespace("wp", WP)
ET.register_namespace("a", DRAWING_MAIN)
ET.register_namespace("pic", PIC)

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


def run(parent: ET.Element, value: str, *, bold: bool = False, italic: bool = False, vert_align: str | None = None) -> None:
    """Add a formatted text run, encoding line breaks as Word run elements."""
    node = word(parent, "r")
    if bold or italic or vert_align:
        rpr = word(node, "rPr")
        if bold:
            word(rpr, "b")
        if italic:
            word(rpr, "i")
        if vert_align in ("subscript", "superscript"):
            word(rpr, "vertAlign", val=vert_align)
    for index, line in enumerate(value.split("\n")):
        if index:
            word(node, "br")
        text(node, W + "t", line)


_INLINE_SUB_RE = re.compile(
    r"(?<![A-Za-z0-9_])([A-Za-z]{1,2}|[ΔΦησεαγτλδΣρ])_([A-Za-z0-9]+(?:,[A-Za-z0-9]+)*)(?![A-Za-z0-9_])"
)


def run_math_text(parent: ET.Element, value: str, *, bold: bool = False) -> None:
    """Emit prose runs while rendering inline ``X_sub`` symbols with native Word subscript runs."""
    cursor = 0
    for match in _INLINE_SUB_RE.finditer(value):
        if match.start() > cursor:
            run(parent, value[cursor:match.start()], bold=bold)
        base, sub = match.group(1), match.group(2)
        run(parent, base, bold=bold, italic=True)
        run(parent, sub, bold=bold, italic=(len(sub) == 1 and sub.isalpha()), vert_align="subscript")
        cursor = match.end()
    if cursor < len(value):
        run(parent, value[cursor:], bold=bold)


def paragraph(
    parent: ET.Element, value: str = "", style: str = "ReportBody", *,
    bold: bool = False, page_break: bool = False, align: str | None = None,
    math_subscripts: bool = False,
    spacing: Mapping[str, str] | None = None,
    ind: Mapping[str, str] | None = None,
) -> ET.Element:
    """Create a styled paragraph with ECMA-376 ordered w:pPr children and optional native subscripts."""
    node = word(parent, "p")
    properties = word(node, "pPr")
    word(properties, "pStyle", val=style)
    if page_break:
        word(properties, "pageBreakBefore")
    if spacing:
        word(properties, "spacing", **dict(spacing))
    effective_ind = dict(ind) if ind is not None else ({"left": "0", "firstLine": "0"} if align == "center" else None)
    if effective_ind:
        word(properties, "ind", **effective_ind)
    if align:
        word(properties, "jc", val=align)
    if value:
        if math_subscripts:
            run_math_text(node, value, bold=bold)
        else:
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


def add_figure(
    parent: ET.Element,
    rel_id: str,
    *,
    width_emu: int = 5_715_000,
    height_emu: int = 2_143_125,
    doc_pr_id: int = 1,
    name: str = "Figure",
    description: str = "",
    style: str = "HandoffBody",
    align: str = "center",
) -> ET.Element:
    """Append an inline OOXML ``w:drawing/wp:inline`` image paragraph referencing ``rel_id``.

    Args:
        parent: Parent WordprocessingML container (typically ``w:body``).
        rel_id: Relationship ID matching an entry in ``word/_rels/document.xml.rels``.
        width_emu: Rendered image width in English Metric Units (914400 EMU = 1 inch).
        height_emu: Rendered image height in English Metric Units.
        doc_pr_id: Unique positive integer drawing object ID within the document.
        name: Logical drawing name.
        description: Accessibility/alt description text.
        style: Paragraph style ID applied to the wrapper paragraph.
        align: Horizontal justification (``"left"``, ``"center"``, ``"right"``).

    Returns:
        The created ``w:p`` element containing the inline drawing node.
    """
    if width_emu <= 0 or height_emu <= 0:
        raise ValueError(f"Figure dimensions must be positive EMUs, got {width_emu}x{height_emu}")
    p = paragraph(
        parent,
        style=style,
        align=align,
        spacing={"before": "20", "after": "20", "line": "240", "lineRule": "auto"},
        ind={"left": "0", "firstLine": "0"},
    )
    r_node = word(p, "r")
    drawing = word(r_node, "drawing")
    inline = ET.SubElement(drawing, f"{{{WP}}}inline", {
        "distT": "0", "distB": "0", "distL": "0", "distR": "0",
    })
    ET.SubElement(inline, f"{{{WP}}}extent", {"cx": str(int(width_emu)), "cy": str(int(height_emu))})
    ET.SubElement(inline, f"{{{WP}}}effectExtent", {"l": "0", "t": "0", "r": "0", "b": "0"})
    ET.SubElement(inline, f"{{{WP}}}docPr", {"id": str(int(doc_pr_id)), "name": name, "descr": description})
    frame_pr = ET.SubElement(inline, f"{{{WP}}}cNvGraphicFramePr")
    ET.SubElement(frame_pr, f"{{{DRAWING_MAIN}}}graphicFrameLocks", {"noChangeAspect": "1"})
    graphic = ET.SubElement(inline, f"{{{DRAWING_MAIN}}}graphic")
    gdata = ET.SubElement(graphic, f"{{{DRAWING_MAIN}}}graphicData", {"uri": PIC})
    pic = ET.SubElement(gdata, f"{{{PIC}}}pic")
    nv_pic = ET.SubElement(pic, f"{{{PIC}}}nvPicPr")
    ET.SubElement(nv_pic, f"{{{PIC}}}cNvPr", {"id": str(int(doc_pr_id)), "name": name, "descr": description})
    ET.SubElement(nv_pic, f"{{{PIC}}}cNvPicPr")
    blip_fill = ET.SubElement(pic, f"{{{PIC}}}blipFill")
    ET.SubElement(blip_fill, f"{{{DRAWING_MAIN}}}blip", {R + "embed": rel_id})
    stretch = ET.SubElement(blip_fill, f"{{{DRAWING_MAIN}}}stretch")
    ET.SubElement(stretch, f"{{{DRAWING_MAIN}}}fillRect")
    sp_pr = ET.SubElement(pic, f"{{{PIC}}}spPr")
    xfrm = ET.SubElement(sp_pr, f"{{{DRAWING_MAIN}}}xfrm")
    ET.SubElement(xfrm, f"{{{DRAWING_MAIN}}}off", {"x": "0", "y": "0"})
    ET.SubElement(xfrm, f"{{{DRAWING_MAIN}}}ext", {"cx": str(int(width_emu)), "cy": str(int(height_emu))})
    prst = ET.SubElement(sp_pr, f"{{{DRAWING_MAIN}}}prstGeom", {"prst": "rect"})
    ET.SubElement(prst, f"{{{DRAWING_MAIN}}}avLst")
    return p


def build_docx_package(
    body_element: ET.Element, *, styles_xml: XmlPart, header_xml: XmlPart | None = None,
    footer_xml: XmlPart | None = None, index_footer_xml: XmlPart | None = None,
    settings_xml: XmlPart | None = None, title: str = "热载荷计算报告",
    external_urls: dict[str, str] | None = None, legacy_part_names: bool = False,
    media: Mapping[str, bytes] | None = None,
) -> bytes:
    """Wrap a w:body in a DOCX with matching part names, content types, relationships and optional media."""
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

    media_parts: dict[str, bytes] = {}
    media_rels: list[tuple[str, str, str]] = []
    media_extensions: set[str] = set()
    seen_rel_ids: set[str] = {identifier for identifier, _, _, _ in related}
    seen_media_names: set[str] = set()
    for index, (raw_key, payload) in enumerate((media or {}).items(), 1):
        # Allow callers to pass either relationship IDs ("rIdImg1:blueprint.png") or filenames ("blueprint.png").
        if ":" in raw_key:
            rel_id, filename = raw_key.split(":", 1)
        else:
            rel_id, filename = f"rIdMedia{index}", raw_key
        if not _SAFE_REL_ID.match(rel_id):
            raise ValueError(f"Invalid relationship ID: {rel_id!r}")
        if rel_id in seen_rel_ids:
            raise ValueError(f"Duplicate relationship ID: {rel_id!r}")
        if not _SAFE_MEDIA_NAME.match(filename):
            raise ValueError(f"Unsupported media filename: {filename!r}")
        norm_filename = filename.casefold()
        if norm_filename in seen_media_names:
            raise ValueError(f"Duplicate media filename: {filename!r}")
        seen_rel_ids.add(rel_id)
        seen_media_names.add(norm_filename)
        ext = filename.rsplit(".", 1)[1].lower()
        media_extensions.add(ext)
        media_parts[f"word/media/{filename}"] = bytes(payload)
        media_rels.append((rel_id, "image", f"media/{filename}"))

    for _, ext_rel_id in (external_urls or {}).items():
        if not _SAFE_REL_ID.match(ext_rel_id):
            raise ValueError(f"Invalid external relationship ID: {ext_rel_id!r}")
        if ext_rel_id in seen_rel_ids:
            raise ValueError(f"Duplicate external relationship ID: {ext_rel_id!r}")
        seen_rel_ids.add(ext_rel_id)

    content_types = ET.Element("Types", {"xmlns": CONTENT})
    ET.SubElement(content_types, "Default", {"Extension": "rels", "ContentType": "application/vnd.openxmlformats-package.relationships+xml"})
    ET.SubElement(content_types, "Default", {"Extension": "xml", "ContentType": "application/xml"})
    for ext in sorted(media_extensions):
        ET.SubElement(content_types, "Default", {"Extension": ext, "ContentType": _MEDIA_MIME[ext]})
    for name, (_, kind) in word_parts.items():
        ET.SubElement(content_types, "Override", {
            "PartName": f"/word/{name}", "ContentType": f"application/vnd.openxmlformats-officedocument.wordprocessingml.{kind}+xml",
        })
    all_rels = [(identifier, kind, name) for identifier, kind, name, _ in related] + media_rels
    parts = {
        "[Content_Types].xml": _part(content_types),
        "_rels/.rels": _relationships([("rIdDocument", "officeDocument", "word/document.xml")]),
        "word/_rels/document.xml.rels": _relationships(all_rels, external_urls),
        **{f"word/{name}": data for name, (data, _) in word_parts.items()},
        **media_parts,
    }
    output = BytesIO()
    with ZipFile(output, "w") as package:
        for name, data in parts.items():
            package.writestr(ZipInfo(name), data, compress_type=ZIP_DEFLATED)
    return output.getvalue()
