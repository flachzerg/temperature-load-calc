"""Verify the historical table reader and audit with synthetic Word data."""

from io import BytesIO
import unittest
from xml.etree import ElementTree as ET
from zipfile import ZipFile

from temperature_load.validation import verify_history


WORD = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
TABLES = (7, 8, 9, 10, 11, 12, 14, 15, 16, 17, 18, 19)
SYNTHETIC_COLD_FLIGHT = (
    -0.3141, -1.4161, 0, 0, 0.1128, 1.504, 1.6544, 1.028, 3.522,
    0.8267, 3.6099, 3.7603, -0.27, -0.3823,
)


def write_paragraph(parent: ET.Element, text: str) -> None:
    """Append Word text split across runs as commonly found in the report."""
    paragraph = ET.SubElement(parent, WORD + "p")
    initial, remainder = text[:1], text[1:]
    for part in (initial, remainder):
        run = ET.SubElement(paragraph, WORD + "r")
        ET.SubElement(run, WORD + "t").text = part


def synthetic_history() -> BytesIO:
    """Build an in-memory table fixture with invented temperatures, altitudes, and loads."""
    document = ET.Element(WORD + "document")
    body = ET.SubElement(document, WORD + "body")
    for identifier in TABLES:
        write_paragraph(body, f"表 {identifier} 合成数据")
        table = ET.SubElement(body, WORD + "tbl")
        count = 5 if identifier <= 12 else 8
        for index in range(count):
            if identifier == 9 and index == 2:
                write_paragraph(body, "续表")
                table = ET.SubElement(body, WORD + "tbl")
            reference = SYNTHETIC_COLD_FLIGHT if identifier in (18, 19) else (0,) * 14
            height = 125 + 250 * index
            inputs = [height, 20, 10, *reference]
            if identifier in (18, 19):
                inputs.insert(0, 0.61)
            row = ET.SubElement(table, WORD + "tr")
            for value in inputs:
                write_paragraph(ET.SubElement(row, WORD + "tc"), str(value))
    archive = BytesIO()
    with ZipFile(archive, "w") as word:
        word.writestr("word/document.xml", ET.tostring(document))
    archive.seek(0)
    return archive


class HistoryTests(unittest.TestCase):
    """Verify table parsing and separate ground and cruise tolerances."""

    def test_synthetic_word_fixture_joins_table_fragments_and_checks_cold_flight(self) -> None:
        """Read both layouts and catch intentionally incorrect synthetic reference loads."""
        report = verify_history(synthetic_history())
        self.assertFalse(report["passed"])
        self.assertEqual(78, report["total_rows"])
        summaries = {table["table"]: table for table in report["tables"]}
        self.assertEqual(5, summaries[9]["row_count"])
        self.assertEqual([125, 375, 625, 875, 1125], [row["altitude_m"] for row in summaries[9]["rows"]])
        self.assertEqual(8, summaries[18]["row_count"])
        self.assertEqual(27, summaries[8]["rows"][0]["cabin_c"])
        self.assertFalse(summaries[8]["passed"])
        self.assertTrue(summaries[18]["passed"])
        self.assertEqual(0.007, summaries[18]["tolerance_kw"])
        cold_flight = summaries[18]["rows"][0]
        self.assertEqual(125, cold_flight["altitude_m"])
        self.assertAlmostEqual(0.8267, cold_flight["computed_kw"]["cockpit_total"])
        self.assertAlmostEqual(-0.3823, cold_flight["computed_kw"]["aft_cargo_total"])
