"""Batch-solve and export verified Word (.docx) reports for all 5 representative aircraft models.

Runs against an ephemeral local loopback workbench server so every exported calculation book
exercises the exact same `/api/workflow/calculate` and `/api/workflow/export` pipeline as the UI,
then audits each generated `.docx` package for embedded figures, native subscripts, zero internal
key leakage, and clean table spans.
"""

from __future__ import annotations

import argparse
from copy import deepcopy
import http.client
from io import BytesIO
import json
import os
from pathlib import Path
import re
import struct
import sys
import threading
from typing import Any, Callable
import xml.etree.ElementTree as ET
from zipfile import ZipFile

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from temperature_load.docx_builder import _INLINE_SUB_RE
from temperature_load.domains.thermal_cabin.atmosphere import generate_handoff_envelope_scenarios
from temperature_load.domains.thermal_cabin.vnext import derive_from_baseline
from temperature_load.domains.thermal_cabin.vnext.adapter import AIRLINER, HANDOFF
from temperature_load.server import _bind_server

W_NS = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
A_NS = "{http://schemas.openxmlformats.org/drawingml/2006/main}"
R_NS = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"
ALL_MODEL_KEYS: tuple[str, ...] = ("model1", "model2", "model3", "model4", "model5")
MODEL_SLUGS: dict[str, str] = {
    "model1": "model1_customer_sketch",
    "model2": "model2_regional_78_db",
    "model3": "model3_highspeed_multizone",
    "model4": "model4_supersonic_demo",
    "model5": "model5_widebody_280",
}
LEAK_PATTERNS: tuple[tuple[str, str], ...] = (
    ("entity_id", r"(?<![A-Za-z0-9_])(?:segment|window|floor|partition|zone|frame):[A-Za-z0-9_-]+"),
    ("raw_cockpit_cabin_key", r"(?<![A-Za-z])(?:cockpit|cabin)(?![A-Za-z])"),
    ("raw_latex_mathrm", r"\\mathrm\{"),
    ("parametric-cabin", r"parametric-cabin"),
    ("raw_underscore_symbol", _INLINE_SUB_RE.pattern),
)


def _paths_collide(left: Path, right: Path) -> bool:
    """Return True when two paths point to the same target (including case-folding and hardlinks)."""
    abs_l = os.path.normcase(os.path.abspath(str(left)))
    abs_r = os.path.normcase(os.path.abspath(str(right)))
    if abs_l == abs_r:
        return True
    try:
        if left.exists() and right.exists() and os.path.samefile(left, right):
            return True
    except OSError:
        pass
    return False


def _http_request(port: int, method: str, path: str, body: dict[str, Any] | None = None) -> tuple[int, str, bytes]:
    """Send one HTTP request to the local ephemeral workbench server and always close the socket."""
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=180)
    try:
        headers = {"Content-Type": "application/json"} if body is not None else {}
        payload = json.dumps(body, ensure_ascii=False).encode("utf-8") if body is not None else None
        conn.request(method, path, payload, headers)
        resp = conn.getresponse()
        raw = resp.read()
        content_type = str(resp.getheader("Content-Type") or "")
        return resp.status, content_type, raw
    finally:
        conn.close()


def _http_json(port: int, method: str, path: str, body: dict[str, Any] | None = None) -> tuple[int, dict[str, Any]]:
    """Send one JSON HTTP request and surface status/body snippets on non-JSON error responses."""
    status, content_type, raw = _http_request(port, method, path, body)
    try:
        return status, json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        preview = raw[:240].decode("utf-8", errors="replace")
        raise RuntimeError(
            f"{method} {path} returned non-JSON response (HTTP {status}, {content_type or 'unknown'}): {preview!r}"
        ) from exc


def _http_bytes(port: int, method: str, path: str, body: dict[str, Any] | None = None) -> tuple[int, bytes]:
    """Send one binary-response HTTP request to the local ephemeral workbench server."""
    status, _, raw = _http_request(port, method, path, body)
    return status, raw


def _png_size(raw: bytes) -> tuple[int, int]:
    """Read pixel width and height from a PNG IHDR chunk."""
    if len(raw) >= 24 and raw[:8] == b"\x89PNG\r\n\x1a\n" and raw[12:16] == b"IHDR":
        return struct.unpack(">II", raw[16:24])
    return (0, 0)


def build_model_1_customer_sketch() -> dict[str, Any]:
    """Build Model 1: 4–26 frame 4-segment customer business jet derived from handoff baseline."""
    proj = derive_from_baseline(HANDOFF)
    m = proj["model"]
    m["id"] = "customer-sketch-bizjet-4-26"
    m["name"] = "客户手绘构型公务机（4–26框四段式）"
    m["airframe_envelope"] = {
        "layout_class": "jet",
        "tail_config": "conventional",
        "engine_mount": "aft-fuselage",
        "cross_section_default": "circle",
        "nose_section": {"enabled": True, "profile": "ogive", "length_m": 1.85, "z_offset_m": -0.06},
        "tail_section": {"enabled": True, "profile": "parabolic", "length_m": 3.9, "upsweep_deg": 12.5, "tip_height_ratio": 0.24},
        "wing_box_ref": {"fwd_frame_id": "frame-18", "aft_frame_id": "frame-24", "height_m": 0.56},
        "vertical_tail_ref": {"enabled": True, "frame_id": "frame-26", "height_m": 2.65, "sweep_deg": 37.0, "root_chord_m": 2.35, "taper_ratio": 0.34},
    }
    seg_by_id = {s["id"]: s for s in m["segments"]}
    seg_by_id["A"].update({"name": "驾驶舱（4–11框）", "role": "cockpit", "underfloor_feature": "none"})
    seg_by_id["B"].update({"name": "前中机身（11–18框）", "role": "cabin_fwd", "underfloor_feature": "none"})
    seg_by_id["B"]["bounds"].update({"start_frame_id": "frame-11", "end_frame_id": "frame-18"})
    seg_by_id["B"]["skin_area"]["basis"] = "geometry"
    seg_by_id["C"].update({"name": "含气密地板段（18–24框）", "role": "cabin_mid", "underfloor_feature": "wingbox_carrythrough"})
    seg_by_id["C"]["bounds"].update({"start_frame_id": "frame-18", "end_frame_id": "frame-24"})
    seg_by_id["C"]["skin_area"]["basis"] = "geometry"
    seg_by_id["C"]["floor"]["enabled"] = True
    seg_by_id["C"]["floor"].setdefault("position", {"mode": "height"})["height_m"] = 0.62
    seg_by_id["D"].update({"name": "后机身（24–26框）", "role": "cabin_aft", "underfloor_feature": "none"})
    seg_by_id["D"]["bounds"].update({"start_frame_id": "frame-24", "end_frame_id": "frame-26"})
    seg_by_id["D"]["skin_area"]["basis"] = "geometry"

    for idx, f in enumerate(m["frame_stations"]):
        if idx < len(m["frame_stations"]) - 1:
            f["spacing_to_next_m"] = 0.44 if idx < 7 else (0.46 if idx < 20 else 0.48)
            f["spacing_source"] = "explicit"
        else:
            f["spacing_to_next_m"] = 0.0

    frame_idx = {f["id"]: i for i, f in enumerate(m["frame_stations"])}
    for s in m["segments"]:
        i0, i1 = frame_idx[s["bounds"]["start_frame_id"]], frame_idx[s["bounds"]["end_frame_id"]]
        seg_len = sum(float(m["frame_stations"][k]["spacing_to_next_m"] or 0.0) for k in range(i0, i1))
        n_owned = max(1, i1 - i0)
        for st in s.get("stringers") or []:
            cnt = int(st.get("count") or 12)
            st["total_length_m"] = round(seg_len * cnt, 4)
            st["crossings"] = cnt * n_owned

    if "frame-11" not in {p.get("frame_id") for p in m["partitions"]}:
        part = deepcopy(m["partitions"][0])
        part.update({
            "id": "partition-b11",
            "name": "11框驾驶舱/客舱隔框",
            "frame_id": "frame-11",
            "left_zone_id": "cockpit",
            "right_zone_id": "cabin",
            "side": "full",
            "area_m2": 3.85,
            "thickness_m": 0.0025,
            "conductivity_w_m_k": 120.8,
            "insulation_m": 0.025,
            "insulation_k": 0.038,
        })
        m["partitions"].append(part)

    proj["scenario_sets"] = [
        {
            "id": "customer-custom-cases",
            "name": "客户重点核验工况（f=0.18 / 节 / 分区控温）",
            "scenarios": [
                {
                    "id": "cust-cruise-11k-f018",
                    "label": "高空巡航 11000m Ma0.82 f=0.18",
                    "mode": "flight",
                    "weather": "ISA",
                    "altitude_m": 11000.0,
                    "ambient_mode": "isa_offset",
                    "isa_delta_c": 0.0,
                    "speed_mode": "mach",
                    "speed_value": 0.82,
                    "recovery_factor_mode": "fixed",
                    "recovery_factor": 0.18,
                    "cold": False,
                    "cabin_c": 24.0,
                    "cabin_temp_overrides_c": {"cockpit": 21.0, "cabin": 24.0},
                },
                {
                    "id": "cust-climb-tas-kt",
                    "label": "爬升 5000m TAS 260kt 式(9)拟合",
                    "mode": "flight",
                    "weather": "ISA+15",
                    "altitude_m": 5000.0,
                    "ambient_mode": "isa_offset",
                    "isa_delta_c": 15.0,
                    "speed_mode": "tas_kt",
                    "speed_value": 260.0,
                    "recovery_factor_mode": "handoff_poly",
                    "cold": False,
                    "cabin_c": 24.0,
                },
                {
                    "id": "cust-ground-hot-specified",
                    "label": "高温地面停机 指定蒙皮 62°C",
                    "mode": "ground",
                    "weather": "高温停机",
                    "altitude_m": 0.0,
                    "ambient_c": 45.0,
                    "skin_mode": "specified",
                    "skin_c": 62.0,
                    "solar_mode": "specified",
                    "solar_irradiance_w_m2": 1120.0,
                    "cold": False,
                    "cabin_c": 24.0,
                },
                {
                    "id": "cust-cold-soak",
                    "label": "极寒巡航 9000m -55°C 冷天无太阳",
                    "mode": "flight",
                    "weather": "极寒 -55",
                    "altitude_m": 9000.0,
                    "ambient_c": -55.0,
                    "speed_mode": "mach",
                    "speed_value": 0.78,
                    "recovery_factor_mode": "fixed",
                    "recovery_factor": 0.18,
                    "cold": True,
                    "cabin_c": 21.0,
                },
            ],
        },
        {"id": "handoff-82-envelope", "name": "82交接全包线工况（客户手绘机）", "scenarios": generate_handoff_envelope_scenarios()},
    ]
    return proj


def build_model_2_regional_78_airliner() -> dict[str, Any]:
    """Build Model 2: 78-seat regional airliner with 65 frames, double-bubble section, and cargo bays."""
    proj = derive_from_baseline(AIRLINER)
    m = proj["model"]
    m["id"] = "regional-78seat-65frames-db"
    m["name"] = "78座双气泡支线客机（65框、前后货舱）"
    m["airframe_envelope"] = {
        "layout_class": "airliner",
        "tail_config": "t-tail",
        "engine_mount": "aft-fuselage",
        "cross_section_default": "double_bubble",
        "pressurized_span": {"fwd_frame_id": "frame:2-2", "aft_frame_id": "frame:58-57"},
        "nose_section": {"enabled": True, "profile": "elliptic", "length_m": 3.15, "z_offset_m": -0.14},
        "tail_section": {"enabled": True, "profile": "parabolic", "length_m": 6.2, "upsweep_deg": 10.5, "tip_height_ratio": 0.25},
        "wing_box_ref": {
            "fwd_frame_id": m["frame_stations"][24]["id"],
            "aft_frame_id": m["frame_stations"][34]["id"],
            "height_m": 0.72,
        },
        "vertical_tail_ref": {"enabled": True, "height_m": 4.7, "sweep_deg": 36.0, "root_chord_m": 3.6, "taper_ratio": 0.36},
    }
    total_fr = len(m["frame_stations"])
    for idx, f in enumerate(m["frame_stations"]):
        if idx < 8:
            scale = 0.62 + 0.38 * (((idx + 1) / 8.0) ** 0.7)
        elif idx > total_fr - 10:
            scale = 0.60 + 0.40 * (max(0.0, (total_fr - 1 - idx) / 9.0) ** 0.75)
        else:
            scale = 1.0
        w_m, h_m = round(3.12 * scale, 4), round(3.34 * scale, 4)
        a_m, b_m = w_m * 0.5, h_m * 0.5
        lam = ((a_m - b_m) / (a_m + b_m)) ** 2
        perim_m = 3.141592653589793 * (a_m + b_m) * (1.0 + (3.0 * lam) / (10.0 + (4.0 - 3.0 * lam) ** 0.5))
        f.update({"section_width_m": w_m, "section_height_m": h_m, "perimeter_m": round(perim_m, 4)})
    for s in m["segments"]:
        name_l = (s.get("name") or "").lower() + " " + (s.get("id") or "").lower()
        if "前货" in name_l or "fwd-cargo" in name_l:
            s.update({"role": "cargo_fwd", "underfloor_feature": "cargo_bay"})
        elif "后货" in name_l or "rear-cargo" in name_l:
            s.update({"role": "cargo_aft", "underfloor_feature": "cargo_bay"})
        elif s.get("floor", {}).get("enabled"):
            s.update({"role": "cabin_mid", "underfloor_feature": "wingbox_carrythrough"})
        if s.get("floor", {}).get("enabled"):
            s["floor"].setdefault("position", {"mode": "height"})["height_m"] = 0.72
        rib_gap = (s.get("wall") or {}).get("rib", {}).get("inner_gap")
        if isinstance(rib_gap, dict) and not rib_gap.get("enabled"):
            rib_gap.update({"enabled": True, "thickness_mode": "residual"})
    return proj


def build_model_3_highspeed_multizone() -> dict[str, Any]:
    """Build Model 3: 3-zone special-mission jet with ellipse section, flat tailcone, and Ch3 coupled skin."""
    proj = derive_from_baseline(HANDOFF)
    m = proj["model"]
    m["id"] = "highspeed-multizone-mission"
    m["name"] = "高速三温区特种机（椭圆截面、平尾锥）"
    m["zones"] = [
        {"id": "cockpit", "name": "前驾驶舱", "default_temp_c": 21.0, "group": "flightdeck"},
        {"id": "cabin", "name": "任务主舱", "default_temp_c": 23.0, "group": "mission"},
        {"id": "avionics", "name": "后航电设备舱", "default_temp_c": 28.0, "group": "equipment"},
    ]
    m["airframe_envelope"] = {
        "layout_class": "jet",
        "tail_config": "conventional",
        "engine_mount": "underwing",
        "cross_section_default": "ellipse",
        "nose_section": {"enabled": True, "profile": "ogive", "length_m": 2.35, "z_offset_m": -0.05},
        "tail_section": {"enabled": True, "profile": "parabolic", "length_m": 3.6, "upsweep_deg": 0.0, "tip_height_ratio": 0.22},
        "vertical_tail_ref": {"enabled": True, "frame_id": "frame-26", "height_m": 2.8, "sweep_deg": 42.0, "root_chord_m": 2.4, "taper_ratio": 0.30},
    }
    seg_by_id = {s["id"]: s for s in m["segments"]}
    seg_by_id["D"].update({"zone_id": "avionics", "name": "后航电设备舱（23–26框）", "role": "equipment_bay", "underfloor_feature": "equipment_bay"})
    seg_by_id["C"]["floor"].setdefault("position", {"mode": "height"})["height_m"] = 0.62
    for part in m.get("partitions") or []:
        if part.get("frame_id") == "frame-26" and part.get("left_zone_id") == "cabin":
            part["left_zone_id"] = "avionics"
    for idx, f in enumerate(m["frame_stations"]):
        if idx < len(m["frame_stations"]) - 1 and f.get("spacing_to_next_m") is None:
            f["spacing_to_next_m"] = 0.44
            f["spacing_source"] = "explicit"
    proj["workflow"]["options"] = {
        "profile": "ch3_steady_full",
        "methods": {
            "skin_boundary": "coupled_balance_3_67",
            "air_gap": "textbook_cavity_3_15_20",
            "interior_h": "velocity_linear_3_75",
            "exterior_h": "turbulent_plate_3_76p",
        },
    }
    proj["scenario_sets"] = [
        {
            "id": "highspeed-mission-cases",
            "name": "高速高空任务工况包",
            "scenarios": [
                {
                    "id": "hs-cruise-14500-ma092",
                    "label": "高空高速 14500m Ma0.92 f=0.18",
                    "mode": "flight",
                    "weather": "ISA",
                    "altitude_m": 14500.0,
                    "ambient_mode": "isa_offset",
                    "isa_delta_c": 0.0,
                    "speed_mode": "mach",
                    "speed_value": 0.92,
                    "recovery_factor_mode": "fixed",
                    "recovery_factor": 0.18,
                    "solar_mode": "specified",
                    "solar_irradiance_w_m2": 1350.0,
                    "cold": False,
                    "cabin_c": 23.0,
                    "cabin_temp_overrides_c": {"flightdeck": 19.5, "equipment": 29.0},
                },
                {
                    "id": "hs-low-dash-kmh",
                    "label": "中空突防 4500m TAS 820km/h 式(9)",
                    "mode": "flight",
                    "weather": "ISA+20",
                    "altitude_m": 4500.0,
                    "ambient_mode": "isa_offset",
                    "isa_delta_c": 20.0,
                    "speed_mode": "tas_kmh",
                    "speed_value": 820.0,
                    "recovery_factor_mode": "handoff_poly",
                    "cold": False,
                    "cabin_c": 23.0,
                    "cabin_temp_overrides_c": {"flightdeck": 20.0, "equipment": 28.0},
                },
                {
                    "id": "hs-ambient-skin-cold",
                    "label": "高空极寒 耦合蒙皮 -56.5°C",
                    "mode": "flight",
                    "weather": "极寒耦合",
                    "altitude_m": 11500.0,
                    "ambient_c": -56.5,
                    "speed_mode": "mach",
                    "speed_value": 0.85,
                    "cold": True,
                    "cabin_c": 21.0,
                    "cabin_temp_overrides_c": {"flightdeck": 20.0, "equipment": 26.0},
                },
            ],
        }
    ]
    return proj


def audit_docx(
    docx_bytes: bytes,
    slug: str,
    *,
    forbid_cabin_terms: bool = False,
    allow_degraded_figures: bool = False,
) -> dict[str, Any]:
    """Audit exported DOCX archive for OOXML validity, figure integrity, native subscripts, and zero leaks."""
    with ZipFile(BytesIO(docx_bytes)) as zf:
        bad = zf.testzip()
        assert bad is None, f"{slug}: corrupt DOCX member {bad}"
        names_set = set(zf.namelist())
        doc = ET.fromstring(zf.read("word/document.xml"))
        rels = ET.fromstring(zf.read("word/_rels/document.xml.rels"))
        rel_ids = {el.get("Id"): el.get("Target") for el in rels if el.get("Id")}
        media_info: dict[str, dict[str, Any]] = {}
        invalid_media: list[str] = []
        for name in sorted(zf.namelist()):
            if not name.startswith("word/media/"):
                continue
            raw_media = zf.read(name)
            px = list(_png_size(raw_media))
            media_info[name] = {"bytes": len(raw_media), "px": px}
            if name.lower().endswith(".png") and (px[0] <= 0 or px[1] <= 0):
                invalid_media.append(name)

        dangling_embeds: list[str] = []
        valid_embed_rids: list[str] = []
        for blip in doc.findall(f".//{A_NS}blip"):
            rid = blip.get(R_NS + "embed")
            target = rel_ids.get(rid or "")
            part_path = f"word/{target.lstrip('/')}" if target else ""
            if not rid or not target or part_path not in names_set:
                dangling_embeds.append(rid or "<missing>")
            elif part_path in invalid_media:
                dangling_embeds.append(f"{rid}:{part_path}")
            else:
                valid_embed_rids.append(rid)

        if dangling_embeds or invalid_media:
            figure_status = "broken"
        elif "rIdBlueprint" in valid_embed_rids and "rIdBlueprintIso" in valid_embed_rids:
            figure_status = "complete"
        else:
            figure_status = "degraded"

        visible_parts = ["word/document.xml"] + sorted(
            n for n in zf.namelist()
            if re.fullmatch(r"word/(?:header|footer)[^/]*\.xml", n)
        )
        all_text_chunks: list[str] = []
        for part_name in visible_parts:
            root = doc if part_name == "word/document.xml" else ET.fromstring(zf.read(part_name))
            for p in root.findall(f".//{W_NS}p"):
                txt = "".join(p.itertext()).strip()
                if txt:
                    all_text_chunks.append(txt)

        tables: list[list[list[str]]] = []
        for tbl in doc.findall(f".//{W_NS}body//{W_NS}tbl"):
            rows: list[list[str]] = []
            for tr in tbl.findall(f"./{W_NS}tr"):
                cells = ["".join(tc.itertext()).strip() for tc in tr.findall(f"./{W_NS}tc")]
                rows.append(cells)
            tables.append(rows)

        sub_count = sum(1 for el in doc.findall(f".//{W_NS}vertAlign") if el.get(W_NS + "val") == "subscript")
        all_text = "\n".join(all_text_chunks)

        leaked_keys: list[dict[str, str]] = []
        for name, pat in LEAK_PATTERNS:
            for match in re.finditer(pat, all_text):
                start = max(0, match.start() - 16)
                end = min(len(all_text), match.end() + 16)
                leaked_keys.append({"kind": name, "match": match.group(0), "ctx": all_text[start:end].replace("\n", " ")})

        slash_cells = [
            {"table": ti, "row": ri, "col": ci}
            for ti, tbl in enumerate(tables)
            for ri, r in enumerate(tbl)
            for ci, cell in enumerate(r)
            if cell == "/"
        ]
        cabin_leaks: list[str] = []
        if forbid_cabin_terms:
            for match in re.finditer(r"客舱|旅客|头等舱|商务舱|经济舱", all_text):
                start = max(0, match.start() - 12)
                end = min(len(all_text), match.end() + 12)
                cabin_leaks.append(all_text[start:end].replace("\n", " "))

        passed = (
            not leaked_keys
            and not slash_cells
            and not cabin_leaks
            and sub_count > 0
            and figure_status != "broken"
            and (figure_status == "complete" or allow_degraded_figures)
        )
        return {
            "slug": slug,
            "bytes": len(docx_bytes),
            "passed": passed,
            "figure_status": figure_status,
            "embedded_rids": valid_embed_rids,
            "dangling_embeds": dangling_embeds,
            "invalid_media": invalid_media,
            "rids": {k: v for k, v in rel_ids.items() if "Blueprint" in (k or "")},
            "media": media_info,
            "subscript_runs": sub_count,
            "table_headers": [tbl[0] for tbl in tables if tbl and any(tbl[0])],
            "leaked_keys": leaked_keys,
            "slash_cell_count": len(slash_cells),
            "cabin_leaks": cabin_leaks,
        }


def parse_models_arg(raw_value: str) -> list[str]:
    """Validate and resolve the ``--models`` CLI selector into an ordered list of canonical model keys."""
    tokens = [tok.strip().lower() for tok in raw_value.split(",")]
    if not raw_value.strip() or any(not tok for tok in tokens):
        raise ValueError(f"Empty model selector in --models={raw_value!r}; expected 'all' or subset of {ALL_MODEL_KEYS}.")
    if "all" in tokens:
        if len(tokens) > 1:
            raise ValueError(f"Cannot combine 'all' with explicit models in --models={raw_value!r}.")
        return list(ALL_MODEL_KEYS)
    unknown = [tok for tok in tokens if tok not in ALL_MODEL_KEYS]
    if unknown:
        raise ValueError(f"Unknown model(s) {unknown!r} in --models={raw_value!r}; expected subset of {ALL_MODEL_KEYS}.")
    seen: set[str] = set()
    ordered: list[str] = []
    for tok in tokens:
        if tok not in seen:
            seen.add(tok)
            ordered.append(tok)
    return ordered


def main(argv: list[str] | None = None) -> int:
    """Export and audit DOCX calculation books for selected or all 5 representative aircraft models."""
    parser = argparse.ArgumentParser(description="Batch-export verified DOCX reports for Models 1–5.")
    parser.add_argument(
        "--out-dir",
        type=Path,
        default=REPO_ROOT / "tmp" / "customer_validation" / "reports",
        help="Target directory for exported .docx files (default: tmp/customer_validation/reports).",
    )
    parser.add_argument(
        "--models",
        default="all",
        help="Comma-separated subset of model1,model2,model3,model4,model5 or 'all' (default: all).",
    )
    parser.add_argument(
        "--audit-json",
        type=Path,
        default=None,
        help="Optional path to write full JSON audit summary.",
    )
    parser.add_argument(
        "--allow-degraded-figures",
        action="store_true",
        help="Permit runs without both side blueprint + 3D cutaway figures (e.g. headless environments without Blender/Chrome).",
    )
    args = parser.parse_args(argv)
    try:
        wanted = parse_models_arg(args.models)
    except ValueError as exc:
        parser.error(str(exc))

    if args.out_dir.exists() and not args.out_dir.is_dir():
        parser.error(f"--out-dir points to an existing file, not a directory: {args.out_dir}")
    planned_files = {key: args.out_dir / f"{MODEL_SLUGS[key]}_report.docx" for key in wanted}
    if args.audit_json is not None:
        if args.audit_json.exists() and args.audit_json.is_dir():
            parser.error(f"--audit-json points to an existing directory: {args.audit_json}")
        if _paths_collide(args.audit_json, args.out_dir):
            parser.error(f"--audit-json must not match --out-dir: {args.audit_json}")
        for out_file in planned_files.values():
            if _paths_collide(args.audit_json, out_file):
                parser.error(f"--audit-json collides with report output file: {out_file}")

    args.out_dir.mkdir(parents=True, exist_ok=True)
    audits: dict[str, Any] = {}
    failures: list[str] = []
    exported_keys: list[str] = []

    with _bind_server(0) as server:
        server.workflow_plugins = []
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        port = server.server_port
        try:
            presets_by_id: dict[str, Any] | None = None
            if any(k in ("model4", "model5") for k in wanted):
                st, cat = _http_json(port, "POST", "/api/workflow/catalog", {})
                if st != 200:
                    raise RuntimeError(f"/api/workflow/catalog returned HTTP {st}")
                presets_by_id = {p["id"]: p for p in (cat.get("presets") or [])}

            builders: dict[str, tuple[Callable[[], dict[str, Any]], bool]] = {
                "model1": (build_model_1_customer_sketch, False),
                "model2": (build_model_2_regional_78_airliner, False),
                "model3": (build_model_3_highspeed_multizone, False),
                "model4": (lambda: deepcopy(presets_by_id["preset:supersonic-demo"]["default_project"]), True),  # type: ignore[index]
                "model5": (lambda: deepcopy(presets_by_id["preset:widebody-280"]["default_project"]), False),  # type: ignore[index]
            }

            for key in wanted:
                slug = MODEL_SLUGS[key]
                build_fn, forbid_cabin = builders[key]
                proj = build_fn()
                set_id = proj["scenario_sets"][0]["id"]
                st_c, calc = _http_json(
                    port,
                    "POST",
                    "/api/workflow/calculate",
                    {"project": proj, "scenario_set_id": set_id, "single_case_only": False},
                )
                if st_c != 200:
                    raise RuntimeError(f"{slug} calculate HTTP {st_c}: {calc}")
                run_id = calc["run_id"]
                st_e, docx_bytes = _http_bytes(
                    port,
                    "POST",
                    "/api/workflow/export",
                    {"run_id": run_id, "project": proj, "scenario_set_id": set_id, "format": "docx", "scope": "envelope"},
                )
                if st_e != 200:
                    raise RuntimeError(f"{slug} export HTTP {st_e}: {docx_bytes[:200]!r}")

                audit = audit_docx(
                    docx_bytes,
                    slug,
                    forbid_cabin_terms=forbid_cabin,
                    allow_degraded_figures=args.allow_degraded_figures,
                )
                audits[slug] = audit
                out_file = planned_files[key]
                if audit["passed"]:
                    out_file.write_bytes(docx_bytes)
                    exported_keys.append(key)
                    tag = "DEGRADED" if audit["figure_status"] == "degraded" else "OK"
                else:
                    failures.append(slug)
                    tag = "FAIL"
                print(
                    f"[{tag}] {out_file.name}: {audit['bytes']:,} B | "
                    f"figs={audit['embedded_rids']} ({audit['figure_status']}) | subs={audit['subscript_runs']} | "
                    f"leaks={len(audit['leaked_keys'])} | slash={audit['slash_cell_count']} | "
                    f"cabin_leaks={len(audit['cabin_leaks'])}"
                )
        finally:
            server.shutdown()
            thread.join(timeout=5.0)

    if args.audit_json is not None:
        args.audit_json.parent.mkdir(parents=True, exist_ok=True)
        args.audit_json.write_text(json.dumps(audits, ensure_ascii=False, indent=2), encoding="utf-8")

    if failures or exported_keys != wanted:
        missing = [k for k in wanted if k not in exported_keys]
        print(f"[AUDIT FAILED] failed={failures} missing={missing}", file=sys.stderr)
        print(json.dumps({k: audits[k] for k in failures if k in audits}, ensure_ascii=False, indent=2), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
