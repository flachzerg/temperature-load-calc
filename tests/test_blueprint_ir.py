"""Tests for first-principles airframe-ir-1 geometry IR, SVG fallback, and boundary trace provenance."""

from __future__ import annotations

from copy import deepcopy
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
from xml.etree import ElementTree as ET

from temperature_load.blueprint import (
    LAYER_INDEX,
    RING_SAMPLES,
    SCHEMA_VERSION,
    build_airframe_geometry_ir,
    render_ir_svg,
)
from temperature_load.domains.thermal_cabin.pack import ParametricAdapter
from temperature_load.domains.thermal_cabin.presets import (
    airliner_78_preset,
    bizjet_4zone_preset,
    supersonic_demo_preset,
    widebody_280_preset,
)
from temperature_load.domains.thermal_cabin.vnext import (
    derive_from_baseline,
    insert_frames_and_renumber,
    project_to_vnext,
    resolve_vnext_model,
)
from temperature_load.workflow_io import workflow_catalog
from temperature_load.project_io import load_project


class AirframeGeometryIRTests(unittest.TestCase):
    """Verify isomorphic airframe-ir-1 invariants across all supported aircraft inputs."""

    def setUp(self) -> None:
        """Load baseline vnext-1 project from the public handoff model."""
        self.project = derive_from_baseline("handoff-cabin-20261220")
        self.ir = build_airframe_geometry_ir(self.project)

    def test_schema_structure_and_rings(self) -> None:
        """Validate coordinate convention, station rings, shells, components, and 10 layers."""
        self.assertEqual(self.ir["schema_version"], SCHEMA_VERSION)
        self.assertEqual(self.ir["ring_samples"], RING_SAMPLES)
        self.assertEqual(len(self.ir["layer_index"]), len(LAYER_INDEX))
        self.assertEqual(len(self.ir["layer_index"]), 10)
        self.assertRegex(self.ir["model_digest"], r"^[0-9a-f]{16}$")

        bounds = self.ir["bounds"]
        self.assertGreater(bounds["length_m"], 10.0)
        self.assertGreater(bounds["diameter_m"], 1.5)
        self.assertGreater(bounds["fineness"], 3.0)

        meta = self.ir["envelope_meta"]
        for key in ("layout_class", "tail_config", "engine_mount", "diameter_source"):
            self.assertIn(key, meta)

        stations = self.ir["stations"]
        self.assertEqual(len(stations), 23)
        for st in stations:
            self.assertEqual(len(st["profile_ring"]), 48)
            self.assertEqual(len(st["inner_ring"]), 48)
            self.assertIn(st["shape"], ("circle", "ellipse", "double_bubble"))

        shells = self.ir["loft_shells"]
        radome = shells[0]
        tail_cone = shells[-1]
        self.assertEqual(radome["role"], "radome")
        self.assertFalse(radome["pressurized"])
        self.assertEqual(radome["hatch_pattern"], "diagonal")
        self.assertEqual(len(radome["rings"]), 8)
        self.assertAlmostEqual(radome["r_tip_m"], 0.008, places=6)

        self.assertEqual(tail_cone["role"], "tail_cone")
        self.assertFalse(tail_cone["pressurized"])
        self.assertEqual(tail_cone["hatch_pattern"], "diagonal")
        self.assertGreater(tail_cone["upsweep_deg"], 0.0)
        self.assertGreater(tail_cone["tip_height_ratio"], 0.0)

        pressurized = [s for s in shells if s["pressurized"]]
        self.assertEqual(len(pressurized), 4)
        for sh in pressurized:
            self.assertIsNotNone(sh["segment_id"])
            self.assertIsNotNone(sh["zone_id"])
            self.assertIn("underfloor_feature", sh)

        comps = self.ir["components"]
        self.assertGreaterEqual(len(comps["bulkheads"]), 2)
        self.assertGreaterEqual(len(comps["floors"]), 1)
        self.assertTrue(comps["wing_box"]["active"])
        self.assertGreater(len(comps["wing_box"]["airfoil_xz"]), 10)
        self.assertGreaterEqual(len(comps["windows"]), 1)
        self.assertGreaterEqual(len(comps["stringers"]), 1)
        self.assertEqual(len(comps["empennage"]["vertical_tail"]["quad_3d"]), 4)
        self.assertEqual(len(comps["empennage"]["horizontal_tail"]["quad_starboard_3d"]), 4)

    def test_supports_v2_handoff_and_v3_parametric_dict(self) -> None:
        """Accept raw v2 handoff projects and v3 ParametricCabinModel dictionaries."""
        v2 = load_project(Path("examples/handoff_cabin_20261220.json"))
        ir_v2 = build_airframe_geometry_ir(v2)
        self.assertEqual(ir_v2["schema_version"], SCHEMA_VERSION)
        self.assertEqual(len(ir_v2["stations"]), 23)

        v3_model = airliner_78_preset().to_dict()
        ir_v3 = build_airframe_geometry_ir(v3_model)
        self.assertEqual(ir_v3["schema_version"], SCHEMA_VERSION)
        self.assertEqual(len(ir_v3["stations"]), 65)

    def test_thermal_edits_preserve_digest_and_geometry_edits_change_it(self) -> None:
        """Only pure geometric modifications invalidate ``model_digest``."""
        base_digest = self.ir["model_digest"]

        thermal_edit = deepcopy(self.project)
        thermal_edit["model"]["thermal_defaults"]["insulation_conductivity_w_m_k"] = 0.095
        thermal_edit["model"]["thermal_defaults"]["emissivity_hot"] = 0.42
        thermal_edit["model"]["materials"][0]["conductivity_w_m_k"] = 210.0
        thermal_edit["model"]["segments"][0]["wall"]["net_skin"]["insulation"]["conductivity_w_m_k"] = 0.095
        thermal_edit["model"]["zones"][0]["default_temp_c"] = 18.0
        self.assertEqual(build_airframe_geometry_ir(thermal_edit)["model_digest"], base_digest)

        spacing_edit = deepcopy(self.project)
        spacing_edit["model"]["frame_stations"][10]["spacing_to_next_m"] += 0.25
        self.assertNotEqual(build_airframe_geometry_ir(spacing_edit)["model_digest"], base_digest)

        dim_edit = deepcopy(self.project)
        dim_edit["model"]["frame_stations"][8]["section_width_m"] = 2.85
        dim_edit["model"]["frame_stations"][8]["section_height_m"] = 2.65
        self.assertNotEqual(build_airframe_geometry_ir(dim_edit)["model_digest"], base_digest)

        radome_edit = deepcopy(self.project)
        radome_edit["model"]["airframe_envelope"] = {"nose_section": {"profile": "parabolic", "length_m": 2.9}}
        self.assertNotEqual(build_airframe_geometry_ir(radome_edit)["model_digest"], base_digest)

        inserted_model, _ = insert_frames_and_renumber(self.project["model"], "frame-16", 1)
        self.assertNotEqual(build_airframe_geometry_ir(inserted_model)["model_digest"], base_digest)

    def test_svg_fallback_views_are_valid_and_self_contained(self) -> None:
        """All three SVG fallback projections parse cleanly with no external links."""
        frame_id = self.ir["stations"][10]["id"]
        for view in ("side", "section", "iso"):
            with self.subTest(view=view):
                svg = render_ir_svg(self.ir, view=view, frame_id=frame_id, width=1000, height=360)
                root = ET.fromstring(svg)
                self.assertEqual(root.tag, "{http://www.w3.org/2000/svg}svg")
                self.assertNotIn("http://", svg.replace("http://www.w3.org/2000/svg", ""))
                self.assertNotIn("https://", svg)
                if view == "side":
                    self.assertIn("bp-hatch", svg)
                    self.assertIn("data-pick-id=", svg)

        # Annotated Chinese CAD side blueprint for formal report figures.
        annotated = render_ir_svg(self.ir, view="side", width=1280, height=480, project=self.project)
        root_ann = ET.fromstring(annotated)
        self.assertEqual(root_ann.get("data-annotated"), "true")
        self.assertIn("机体站位侧视蓝图", annotated)
        self.assertIn("FR.4", annotated)
        self.assertIn("中央翼盒", annotated)
        self.assertNotIn(" | ", annotated)

    def test_boundary_trace_uses_unified_operating_point(self) -> None:
        """ParametricAdapter boundary trace reads T_a, Ma, and f_eff from operating_point."""
        project = derive_from_baseline("handoff-cabin-20261220")
        scenario = {
            "id": "isa-tas-poly",
            "label": "ISA 偏置与多项式恢复",
            "mode": "flight",
            "altitude_m": 5000.0,
            "ambient_mode": "isa_offset",
            "isa_delta_c": 10.0,
            "speed_mode": "tas_kt",
            "speed_value": 420.0,
            "recovery_factor_mode": "handoff_poly",
            "cabin_c": 24.0,
        }
        adapter = ParametricAdapter(project, project["workflow"])
        case = adapter.execute_case(scenario)
        op = case["physical_outputs"]["operating_point"]
        boundary_trace = case["node_traces"]["boundary"]
        by_name = {item["name"]: item["value"] for item in boundary_trace["inputs"]}
        self.assertAlmostEqual(by_name["ambient_c"], op["ambient_c"], delta=1e-12)
        self.assertAlmostEqual(by_name["mach"], op["mach"], delta=1e-12)
        self.assertAlmostEqual(by_name["recovery_factor"], op["recovery_factor_effective"], delta=1e-12)
        self.assertAlmostEqual(by_name["isa_delta_c"], 10.0, delta=1e-12)
        self.assertAlmostEqual(by_name["tas_ms"], op["tas_ms"], delta=1e-12)
        self.assertIn("f Ma^2", boundary_trace["formula_text"])

        fixed_case = adapter.execute_case({
            **scenario,
            "id": "isa-fixed",
            "recovery_factor_mode": "fixed",
            "recovery_factor": 0.165,
        })
        fixed_inputs = {item["name"]: item["value"] for item in fixed_case["node_traces"]["boundary"]["inputs"]}
        self.assertAlmostEqual(fixed_inputs["recovery_factor"], 0.165, delta=1e-12)

    def test_anti_pinch_oml_loft_for_partial_thermal_perimeters(self) -> None:
        """Partial thermal perimeters (FR.4–9: 4.77 -> 3.72 m -> 7.36 m at FR.10) produce smooth monotone OML."""
        stations = self.ir["stations"]
        widths = [float(st["width_m"]) for st in stations]
        heights = [float(st["height_m"]) for st in stations]
        # Verify forward cockpit frames (FR.4..FR.10, indices 0..6) are strictly non-decreasing (zero waist pinch!).
        for idx in range(6):
            self.assertLessEqual(
                widths[idx],
                widths[idx + 1] + 1e-9,
                f"Waist pinch detected between {stations[idx]['label']} and {stations[idx + 1]['label']}: {widths[:8]}",
            )
        # Verify maximum adjacent station diameter jump stays <= 15% (in fact <= 10%).
        for idx in range(len(stations) - 1):
            w0, w1 = widths[idx], widths[idx + 1]
            rel_jump = abs(w1 - w0) / max(min(w0, w1), 1e-6)
            self.assertLessEqual(
                rel_jump,
                0.15,
                f"Adjacent diameter jump {rel_jump * 100:.1f}% > 15% between {stations[idx]['label']} and {stations[idx + 1]['label']}",
            )
            h0, h1 = heights[idx], heights[idx + 1]
            rel_h_jump = abs(h1 - h0) / max(min(h0, h1), 1e-6)
            self.assertLessEqual(rel_h_jump, 0.15)
        # Verify thermal perimeter_m on underlying model frames remains completely untouched.
        raw_p = [float(f["perimeter_m"]) for f in self.project["model"]["frame_stations"]]
        self.assertAlmostEqual(raw_p[0], 4.775, delta=0.01)
        self.assertAlmostEqual(raw_p[5], 3.724, delta=0.01)
        self.assertAlmostEqual(raw_p[6], 7.361, delta=0.01)

    def test_python_js_ir_digest_isomorphism_across_presets(self) -> None:
        """Python ir.py and frontend ir.js produce bit-identical model_digest across uniform & explicit-CAD presets."""
        node_bin = shutil.which("node")
        if not node_bin:
            self.skipTest("node runtime unavailable")
        repo_root = Path(__file__).resolve().parents[1]
        handoff_v2 = next(
            entry["default_project"]
            for entry in workflow_catalog()["presets"]
            if entry["id"] == "handoff-cabin-20261220"
        )
        raw_presets = [
            ("airliner_78", {"schema_version": 3, "domain_id": "thermal_cabin", "model": airliner_78_preset().to_dict()}),
            ("bizjet_4zone", {"schema_version": 3, "domain_id": "thermal_cabin", "model": bizjet_4zone_preset().to_dict()}),
            ("supersonic_demo", {"schema_version": 3, "domain_id": "thermal_cabin", "model": supersonic_demo_preset().to_dict()}),
            ("widebody_280", {"schema_version": 3, "domain_id": "thermal_cabin", "model": widebody_280_preset().to_dict()}),
        ]
        payload = []
        for pid, proj in raw_presets:
            vnext_proj = project_to_vnext(proj)
            res = resolve_vnext_model(vnext_proj["model"])
            py_ir = build_airframe_geometry_ir(vnext_proj, resolved=res)
            payload.append({"id": pid, "project": vnext_proj, "resolved": res, "py_digest": py_ir["model_digest"]})

        custom = project_to_vnext(handoff_v2)
        for f in custom["model"]["frame_stations"]:
            f["section_width_m"] = 2.36
            f["section_height_m"] = 2.36
        custom["model"]["airframe_envelope"] = {
            "layout_class": "jet",
            "tail_config": "conventional",
            "engine_mount": "aft-fuselage",
            "cross_section_default": "ellipse",
            "nose_section": {"enabled": False},
            "tail_section": {"enabled": True, "length_m": 2.4, "upsweep_deg": 0},
            "vertical_tail_ref": {"enabled": True, "frame_id": custom["model"]["frame_stations"][-2]["id"], "height_m": 2.2},
        }
        res_custom = resolve_vnext_model(custom["model"])
        py_custom = build_airframe_geometry_ir(custom, resolved=res_custom)
        payload.append({"id": "custom_envelope", "project": custom, "resolved": res_custom, "py_digest": py_custom["model_digest"]})

        with tempfile.TemporaryDirectory() as tmpdir:
            data_file = Path(tmpdir) / "ir_cases.json"
            data_file.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
            js_code = (
                "import fs from 'node:fs';"
                "import { buildAirframeGeometryIR } from './frontend/src/domains/thermal_cabin/blueprint/ir.js';"
                f"const cases = JSON.parse(fs.readFileSync({json.dumps(str(data_file))}, 'utf8'));"
                "const out = cases.map(c => { const ir = buildAirframeGeometryIR(c.project, { resolved: c.resolved }); "
                "return { id: c.id, py: c.py_digest, js: ir.model_digest }; });"
                "console.log(JSON.stringify(out));"
            )
            proc = subprocess.run(
                [node_bin, "--input-type=module", "-e", js_code],
                cwd=str(repo_root),
                capture_output=True,
                text=True,
                encoding="utf-8",
                check=True,
                timeout=30,
            )
        results = json.loads(proc.stdout)
        self.assertEqual(len(results), 5)
        for row in results:
            self.assertEqual(row["py"], row["js"], f"Digest mismatch for {row['id']}: {row}")

    def test_double_bubble_ring_override_and_digest_parity_with_js(self) -> None:
        """P1-04 & P1-11: Python/JS double_bubble rings, shared-frame overrides, and fine geometry digests match."""
        from temperature_load.blueprint.ir import _sample_ring

        node_bin = shutil.which("node")
        if not node_bin:
            self.skipTest("node runtime unavailable")
        repo_root = Path(__file__).resolve().parents[1]

        py_ring = _sample_ring(
            0.0,
            0.1,
            3.9,
            4.2,
            "double_bubble",
            crease_z_m=-0.2,
            lower_radius_ratio=0.72,
        )

        base = deepcopy(self.project)
        for f in base["model"]["frame_stations"]:
            f["section_width_m"] = 2.36
            f["section_height_m"] = 2.36
        segs = base["model"]["segments"]
        # Force adjacent segments to share a frame with distinct cross_section_override (first-segment-wins).
        segs[0]["cross_section_override"] = {
            "shape": "double_bubble",
            "crease_z_m": -0.15,
            "lower_radius_ratio": 0.78,
        }
        segs[1]["cross_section_override"] = {"shape": "ellipse"}

        crease_mod = deepcopy(base)
        crease_mod["model"]["segments"][0]["cross_section_override"]["crease_z_m"] = -0.35

        ratio_mod = deepcopy(base)
        ratio_mod["model"]["segments"][0]["cross_section_override"]["lower_radius_ratio"] = 0.62

        stringer_mod = deepcopy(base)
        stringer_mod["model"]["segments"][0]["stringers"][0]["count"] += 4

        variants = [
            ("base", base),
            ("crease", crease_mod),
            ("ratio", ratio_mod),
            ("stringer", stringer_mod),
        ]
        py_results = {}
        payload = []
        for name, proj in variants:
            res = resolve_vnext_model(proj["model"])
            ir = build_airframe_geometry_ir(proj, resolved=res)
            py_results[name] = ir
            payload.append({"name": name, "project": proj, "resolved": res})

        self.assertNotEqual(py_results["base"]["model_digest"], py_results["crease"]["model_digest"])
        self.assertNotEqual(py_results["base"]["model_digest"], py_results["ratio"]["model_digest"])
        self.assertNotEqual(py_results["base"]["model_digest"], py_results["stringer"]["model_digest"])

        shared_frame_id = segs[0]["bounds"]["end_frame_id"]
        py_shared = next(s for s in py_results["base"]["stations"] if s["id"] == shared_frame_id)
        self.assertEqual(py_shared["shape"], "double_bubble")

        with tempfile.TemporaryDirectory() as tmpdir:
            data_file = Path(tmpdir) / "parity.json"
            data_file.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
            js_code = (
                "import fs from 'node:fs';"
                "import { buildAirframeGeometryIR, sampleCrossSectionRing } from './frontend/src/domains/thermal_cabin/blueprint/ir.js';"
                "const ring = sampleCrossSectionRing('double_bubble', 3.9, 4.2, 0.1, {creaseZM: -0.2, lowerRadiusRatio: 0.72});"
                f"const cases = JSON.parse(fs.readFileSync({json.dumps(str(data_file))}, 'utf8'));"
                f"const sharedId = {json.dumps(shared_frame_id)};"
                "const items = Object.fromEntries(cases.map(c => {"
                "  const ir = buildAirframeGeometryIR(c.project, { resolved: c.resolved });"
                "  const st = ir.stations.find(s => s.id === sharedId);"
                "  return [c.name, { digest: ir.model_digest, sharedShape: st?.section_shape, sharedRing: st?.ring }];"
                "}));"
                "console.log(JSON.stringify({ ring, items }));"
            )
            proc = subprocess.run(
                [node_bin, "--input-type=module", "-e", js_code],
                cwd=str(repo_root),
                capture_output=True,
                text=True,
                encoding="utf-8",
                check=True,
                timeout=30,
            )
        js_out = json.loads(proc.stdout)
        self.assertEqual(len(js_out["ring"]), len(py_ring))
        for idx, (py_pt, js_pt) in enumerate(zip(py_ring, js_out["ring"])):
            self.assertAlmostEqual(py_pt[1], js_pt[0], delta=1e-4, msg=f"ring y mismatch at {idx}")
            self.assertAlmostEqual(py_pt[2], js_pt[1], delta=1e-4, msg=f"ring z mismatch at {idx}")

        self.assertEqual(js_out["items"]["base"]["sharedShape"], "double_bubble")
        for name in ("base", "crease", "ratio", "stringer"):
            self.assertEqual(
                py_results[name]["model_digest"],
                js_out["items"][name]["digest"],
                f"Python/JS digest mismatch for {name}",
            )

    def test_pressurized_span_and_native_v3_annotated_svg_labels(self) -> None:
        """P1-12 & P1-13: IR exports exact pressurized_span and annotated SVG draws native v3 segment brackets."""
        custom = deepcopy(self.project)
        stations = custom["model"]["frame_stations"]
        fwd_id = stations[2]["id"]
        aft_id = stations[7]["id"]
        custom["model"]["airframe_envelope"] = {
            **custom["model"].get("airframe_envelope", {}),
            "pressurized_span": {"fwd_frame_id": fwd_id, "aft_frame_id": aft_id},
        }
        ir = build_airframe_geometry_ir(custom, resolved=resolve_vnext_model(custom["model"]))
        pspan = ir["envelope_meta"]["pressurized_span"]
        self.assertEqual(pspan["fwd_frame_id"], fwd_id)
        self.assertEqual(pspan["aft_frame_id"], aft_id)
        expected_len = pspan["end_x_m"] - pspan["start_x_m"]
        self.assertLess(expected_len, ir["stations"][-1]["x_m"] - ir["stations"][0]["x_m"])
        svg_custom = render_ir_svg(ir, view="side", width=1280, height=480, project=custom)
        self.assertIn(f"{expected_len:.2f} m", svg_custom)

        # Native v3 presets without seg["bounds"] must still draw segment brackets & Chinese labels.
        for preset_fn, must_contain in (
            (supersonic_demo_preset, ("单座驾驶舱", "S1", "S9")),
            (widebody_280_preset, ("头等舱", "商务舱", "下层货舱")),
        ):
            proj = {"schema_version": 3, "domain_id": "thermal_cabin", "model": preset_fn().to_dict()}
            ir_native = build_airframe_geometry_ir(proj)
            svg_native = render_ir_svg(ir_native, view="side", width=1280, height=480, project=proj)
            ET.fromstring(svg_native)
            for token in must_contain:
                self.assertIn(token, svg_native)

    def test_anti_pinch_oml_extreme_uneven_spacing_bounds_step_ratio(self) -> None:
        """P2-6: Monotone fairing ratio clamp guarantees <= 10% adjacent OML step even under 97%/3% spacing skew."""
        import math
        from temperature_load.blueprint.ir import _compute_smooth_oml_diameters

        # Forward skew (97% on first bay) + barrel + aft skew (97% on last bay)
        xs = [0.0, 9.7, 9.8, 9.9, 10.0, 12.0, 12.1, 12.2, 22.0]
        raw_d = [1.2, 1.0, 1.3, 1.1, 2.4, 2.4, 1.5, 1.4, 1.2]
        frames = [{"x_m": x, "perimeter_m": d * math.pi} for x, d in zip(xs, raw_d)]
        oml, src = _compute_smooth_oml_diameters(frames, 2.4)
        self.assertEqual(src, "oml_loft")
        self.assertEqual(len(oml), len(frames))
        for idx in range(len(oml) - 1):
            lo = max(min(oml[idx], oml[idx + 1]), 1e-9)
            hi = max(oml[idx], oml[idx + 1])
            self.assertLessEqual(
                hi / lo,
                1.10,
                f"Adjacent OML ratio {hi / lo:.4f} > 1.10 at interval {idx}: {oml}",
            )


if __name__ == "__main__":
    unittest.main()
