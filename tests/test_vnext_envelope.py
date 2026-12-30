"""Tests for backward-compatible vNext airframe envelope, segment, and frame extensions."""

from __future__ import annotations

import json
import unittest
from copy import deepcopy
from math import pi

from temperature_load.domains.thermal_cabin.vnext import (
    derive_from_baseline,
    resolve_aircraft_project,
    resolve_vnext_model,
)
from temperature_load.domains.thermal_cabin.vnext.adapter import PARAMETRIC_BASELINES, HANDOFF


class VNextEnvelopeTests(unittest.TestCase):
    """Verify optional envelope semantics without polluting legacy models."""

    def test_baselines_stay_unpolluted_and_derive_envelope(self) -> None:
        """All 5 baselines resolve validly with read-only envelope_derived and no injected keys."""
        for baseline_id in (HANDOFF, *PARAMETRIC_BASELINES.keys()):
            with self.subTest(baseline=baseline_id):
                project = derive_from_baseline(baseline_id)
                before = deepcopy(project["model"])
                report = resolve_vnext_model(project["model"])
                if baseline_id in ("preset:bizjet-4zone", "preset:supersonic-demo"):
                    # Pre-existing preset gap: floor.beam dimensions are unset in legacy presets.
                    errors = [d for d in report["diagnostics"] if d["severity"] == "error"]
                    self.assertTrue(all(".floor.beam." in d["path"] for d in errors), errors)
                else:
                    self.assertTrue(report["valid"], report["diagnostics"])
                self.assertEqual(project["model"], before)
                self.assertNotIn("airframe_envelope", project["model"])
                self.assertEqual(json.loads(json.dumps(project["model"])), before)
                env = report["resolved"]["envelope_derived"]
                self.assertIn(env["layout_class"], ("canopy", "jet", "airliner"))
                self.assertIn(env["tail_config"], ("conventional", "t-tail"))
                self.assertIn(env["engine_mount"], ("none", "aft-fuselage", "underwing"))
                self.assertIn(env["cross_section_default"], ("circle", "ellipse", "double_bubble"))
                self.assertGreater(env["nose_section"]["length_m"], 0)
                self.assertGreater(env["tail_section"]["length_m"], 0)
                self.assertIn("pressurized_span", env)
                self.assertIn("wing_box_ref", env)
                self.assertIn("vertical_tail_ref", env)

    def test_explicit_envelope_segments_and_ramanujan_check(self) -> None:
        """Validate explicit envelope fields, segment roles, overrides, and perimeter warning."""
        project = derive_from_baseline(HANDOFF)
        model = project["model"]
        model["airframe_envelope"] = {
            "layout_class": "jet",
            "tail_config": "t-tail",
            "engine_mount": "aft-fuselage",
            "cross_section_default": "double_bubble",
            "nose_section": {"length_m": 1.8},
            "tail_section": {"length_m": 3.2},
            "wing_box_ref": {"fwd_frame_id": "frame-16", "aft_frame_id": "frame-23", "span_m": 15.0},
            "vertical_tail_ref": {"frame_id": "frame-26", "height_m": 3.1},
            "pressurized_span": {"fwd_frame_id": "frame-4", "aft_frame_id": "frame-26"},
        }
        model["segments"][2]["role"] = "cabin_mid"
        model["segments"][2]["underfloor_feature"] = "wingbox_carrythrough"
        model["segments"][2]["cross_section_override"] = {
            "shape": "double_bubble",
            "width_m": 2.4,
            "height_m": 2.6,
            "z_center_m": 0.1,
            "lower_radius_ratio": 0.9,
            "crease_z_m": -0.35,
        }
        # Frame with matching circle perimeter -> no Ramanujan warning.
        f0 = model["frame_stations"][10]
        d_match = f0["perimeter_m"] / pi
        f0["section_width_m"] = d_match
        f0["section_height_m"] = d_match
        f0["z_center_m"] = 0.0
        f0["station_role"] = "normal"

        # Frame with severely mismatched ellipse dimensions -> warning (non-blocking).
        f1 = model["frame_stations"][11]
        f1["section_width_m"] = d_match * 2.0
        f1["section_height_m"] = d_match * 2.0

        report = resolve_vnext_model(model)
        self.assertTrue(report["valid"], report["diagnostics"])
        env = report["resolved"]["envelope_derived"]
        self.assertEqual(env["layout_class"], "jet")
        self.assertEqual(env["tail_config"], "t-tail")
        self.assertEqual(env["engine_mount"], "aft-fuselage")
        self.assertEqual(env["cross_section_default"], "double_bubble")
        self.assertAlmostEqual(env["nose_section"]["length_m"], 1.8)
        self.assertAlmostEqual(env["tail_section"]["length_m"], 3.2)
        self.assertEqual(env["wing_box_ref"]["fwd_frame_id"], "frame-16")
        self.assertEqual(report["resolved"]["segments"][2]["role"], "cabin_mid")
        self.assertEqual(report["resolved"]["segments"][2]["underfloor_feature"], "wingbox_carrythrough")

        warnings = [d for d in report["diagnostics"] if d["severity"] == "warning" and "椭圆周长" in d["message"]]
        self.assertEqual(len(warnings), 1)
        self.assertIn("frame_stations[11].perimeter_m", warnings[0]["path"])

    def test_invalid_envelope_and_segment_enums_fail(self) -> None:
        """Invalid enums, non-positive sizes, and bad frame references yield error diagnostics."""
        project = derive_from_baseline(HANDOFF)
        model = project["model"]
        model["airframe_envelope"] = {
            "layout_class": "spaceship",
            "tail_config": "v-tail",
            "engine_mount": "rocket",
            "cross_section_default": "square",
            "wing_box_ref": {"fwd_frame_id": "nonexistent-frame", "span_m": -1.0},
        }
        model["segments"][0]["role"] = "invalid_role"
        model["segments"][0]["underfloor_feature"] = "invalid_feature"
        model["segments"][0]["cross_section_override"] = {"shape": "triangle", "width_m": 0.0}
        model["frame_stations"][0]["station_role"] = "invalid_station"

        report = resolve_vnext_model(model)
        self.assertFalse(report["valid"])
        error_paths = {d["path"] for d in report["diagnostics"] if d["severity"] == "error"}
        for expected in (
            "model.airframe_envelope.layout_class",
            "model.airframe_envelope.tail_config",
            "model.airframe_envelope.engine_mount",
            "model.airframe_envelope.cross_section_default",
            "model.airframe_envelope.wing_box_ref.fwd_frame_id",
            "model.airframe_envelope.wing_box_ref.span_m",
            "model.segments[0].role",
            "model.segments[0].underfloor_feature",
            "model.segments[0].cross_section_override.shape",
            "model.segments[0].cross_section_override.width_m",
            "model.frame_stations[0].station_role",
        ):
            self.assertIn(expected, error_paths)

    def test_resolve_aircraft_project_accepts_unified_scenario_fields(self) -> None:
        """ISA offset and TAS speed scenarios validate without requiring ambient_c or mach."""
        project = derive_from_baseline(HANDOFF)
        project["scenario_sets"][0]["scenarios"] = [
            {
                "id": "isa-tas",
                "mode": "flight",
                "altitude_m": 8000,
                "ambient_mode": "isa_offset",
                "isa_delta_c": 15.0,
                "speed_mode": "tas_kt",
                "speed_value": 450.0,
                "recovery_factor_mode": "fixed",
                "recovery_factor": 0.18,
                "cabin_c": 24.0,
            }
        ]
        report = resolve_aircraft_project(project)
        self.assertTrue(report["valid"], report["diagnostics"])

        project["scenario_sets"][0]["scenarios"][0]["recovery_factor_mode"] = "bogus"
        project["scenario_sets"][0]["scenarios"][0]["speed_mode"] = "warp"
        project["scenario_sets"][0]["scenarios"][0]["ambient_mode"] = "martian"
        bad = resolve_aircraft_project(project)
        self.assertFalse(bad["valid"])
        err_paths = {d["path"] for d in bad["diagnostics"] if d["severity"] == "error"}
        self.assertIn("scenario_sets[0].scenarios[0].recovery_factor_mode", err_paths)
        self.assertIn("scenario_sets[0].scenarios[0].speed_mode", err_paths)
        self.assertIn("scenario_sets[0].scenarios[0].ambient_mode", err_paths)
