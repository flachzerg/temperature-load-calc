"""Recalculate the predecessor's steady aggregates from the original Word tables."""

import math
import re
from pathlib import Path
from typing import Any, BinaryIO
from xml.etree import ElementTree
from zipfile import ZipFile

WORD = {"w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main"}
TABLE_IDS = (7, 8, 9, 10, 11, 12, 14, 15, 16, 17, 18, 19)
HISTORICAL_COLUMNS = (
    "cockpit_structure", "cabin_structure", "cockpit_solar", "cabin_solar",
    "cockpit_people", "standard_people", "dense_people", "cockpit_equipment", "cabin_equipment",
    "cockpit_total", "standard_total", "dense_total", "forward_cargo_total", "aft_cargo_total",
)


def word_text(node: ElementTree.Element) -> str:
    """Concatenate textual Word runs in document order."""
    return "".join(item.text or "" for item in node.findall(".//w:t", WORD)).strip()


def historical_rows(path: Path | BinaryIO) -> dict[int, list[list[float]]]:
    """Read the twelve result tables, joining table fragments across page breaks."""
    with ZipFile(path) as archive:
        document = ElementTree.fromstring(archive.read("word/document.xml"))
    body = document.find("w:body", WORD)
    if body is None:
        raise ValueError(f"Word document has no body: {path}")
    table_id = 0
    tables: dict[int, list[list[float]]] = {identifier: [] for identifier in TABLE_IDS}
    for block in body:
        if block.tag.endswith("}p"):
            title = re.match(r"表\s*(\d+)\s+", word_text(block))
            if title:
                table_id = int(title.group(1))
            continue
        if table_id not in tables or not block.tag.endswith("}tbl"):
            continue
        for row in block.findall("w:tr", WORD):
            row_values = [word_text(cell) for cell in row.findall("w:tc", WORD)]
            offset = len(row_values) - 17
            if offset not in (0, 1) or not row_values[offset].isdigit():
                continue
            tables[table_id].append([float(number) for number in row_values[offset:]])
    for identifier, rows in tables.items():
        expected = 5 if identifier <= 12 else 8
        if len(rows) != expected:
            raise ValueError(f"Historical table {identifier}: expected {expected} rows, received {len(rows)} in {path}")
    return tables


def historical_aggregate(table_id: int, row: list[float]) -> tuple[list[float], float, float]:
    """Compute the documented historical approximation for one steady scenario."""
    height, cabin, skin = row[:3]
    if table_id in (8, 10):
        cabin = 27
    ground = table_id <= 12
    cold = table_id in (11, 12, 18, 19)
    if not cold:
        sea_level = 55 if table_id in (7, 8) else 50 if table_id in (14, 15) else 40
        outdoor = sea_level - 0.0065 * height
        recovery = 1 + 0.71**0.33 * 0.2 * 0.54**2
        skin = 1.238 * outdoor if ground else (outdoor + 273.15) * recovery - 273.15
    solar = 0 if cold else 1130 + 0.05 * height - 19 * height**2 / 7569000
    occupancy = 0.2 if cold else 1
    removed = 21 if not cold and ground and height == 4000 else 0
    person_kw = occupancy * (188 - 4.7 * cabin) / 1000
    cockpit_equipment = 1.028 if ground or cold else 1.040
    cabin_equipment = 3.318 if ground else 3.522 if cold else 3.732
    difference = skin - cabin
    c_structure, p_structure = difference * 31.41 / 1000, difference * 141.61 / 1000
    c_solar, p_solar = solar * 0.81395 / 1000, solar * 2.099 / 1000
    c_person, std_person, dense_person = 6 * person_kw, (80-removed) * person_kw, (88-removed) * person_kw
    c_total = math.fsum((c_structure, c_solar, c_person, cockpit_equipment))
    p_fixed = math.fsum((p_structure, p_solar, cabin_equipment))
    forward = difference * 27.15 / 1000 + (0.0255 if ground else 0.0015)
    aft = difference * 38.53 / 1000 + (0.075 if ground else 0.003)
    return ([
        c_structure, p_structure, c_solar, p_solar, c_person, std_person, dense_person,
        cockpit_equipment, cabin_equipment, c_total, p_fixed + std_person, p_fixed + dense_person,
        forward, aft,
    ], cabin, skin)


def verify_history(path: Path | BinaryIO) -> dict[str, Any]:
    """Compare explicitly supplied Word tables with the documented historical tolerances."""
    summaries: list[dict[str, Any]] = []
    printed_max = 0.0
    for identifier, rows in historical_rows(path).items():
        comparisons = []
        for row in rows:
            actual, cabin, skin = historical_aggregate(identifier, row)
            reference = row[3:]
            errors = [value-expected for value, expected in zip(actual, reference, strict=True)]
            printed = (
                math.fsum(reference[i] for i in (0, 2, 4, 7)),
                math.fsum(reference[i] for i in (1, 3, 5, 8)),
                math.fsum(reference[i] for i in (1, 3, 6, 8)),
            )
            printed_max = max(printed_max, *(abs(x-y) for x, y in zip(printed, reference[9:12], strict=True)))
            comparisons.append({
                "altitude_m": row[0], "cabin_c": cabin, "skin_c": skin,
                "reference_kw": dict(zip(HISTORICAL_COLUMNS, reference, strict=True)),
                "computed_kw": dict(zip(HISTORICAL_COLUMNS, actual, strict=True)),
                "difference_kw": dict(zip(HISTORICAL_COLUMNS, errors, strict=True)),
                "max_abs_error_kw": max(map(abs, errors)),
            })
        limit = 0.007 if identifier in (18, 19) else 0.001
        maximum = max(item["max_abs_error_kw"] for item in comparisons)
        summaries.append({
            "table": identifier, "row_count": len(rows), "max_abs_error_kw": maximum,
            "tolerance_kw": limit, "passed": maximum <= limit, "rows": comparisons,
        })
    return {
        "total_rows": sum(table["row_count"] for table in summaries),
        "max_printed_sum_error_kw": printed_max,
        "passed": printed_max <= 0.001001 and all(table["passed"] for table in summaries),
        "tables": summaries,
    }
