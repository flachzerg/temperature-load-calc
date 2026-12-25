"""Protect historical numerical results and report formats across the registry boundary."""

import io
import unittest
from copy import deepcopy
from unittest.mock import patch
from zipfile import ZipFile

from temperature_load.domains.thermal_cabin.compatibility import HANDOFF
from temperature_load.handoff import run_handoff_envelope
from temperature_load.project_io import DEMO_PATH, load_project
from temperature_load.workbench import CompiledRun, builtin_workflow_registry
from temperature_load.workbench.application import WorkflowApplication
from temperature_load.workflow_application import HandoffRun, calculate_workflow, select_export_scope
from temperature_load.workflow_report import (
    generate_workflow_csv, generate_workflow_docx, generate_workflow_html, generate_workflow_json,
)


class HandoffCompatibilityTests(unittest.TestCase):
    """Compare registry results against the independent physical envelope and frozen renderers."""

    def setUp(self) -> None:
        """Load the unchanged historical input."""
        self.app = WorkflowApplication(builtin_workflow_registry())
        self.project = load_project(DEMO_PATH.with_name("handoff_cabin_20261220.json"))

    def test_physical_envelopes(self) -> None:
        """Verify both complete envelopes without decimal rounding or replacing reference values."""
        for strategy in ("max_projection_scan_1deg", "side_independent"):
            self.project["workflow"]["strategies"]["solar.effective_area"] = strategy
            result = self.app.calculate({"project": self.project, "comparison_enabled": False})
            baseline = calculate_workflow(self.project, comparison_enabled=False)
            reference = run_handoff_envelope(strategy)["cases"]
            self.assertEqual(len(result["cases"]), 82)
            for row, expected, physical in zip(result["cases"], baseline["cases"], reference, strict=True):
                with self.subTest(strategy=strategy, scenario=row["scenario_id"]):
                    for key in ("scenario_id", "total_w", "cockpit_w", "cabin_w", "ua_total_w_k"):
                        self.assertEqual(row[key], expected[key])
                    for key in ("structural_w", "ua_total_w_k", "solar_by_zone_w", "personnel_w"):
                        self.assertEqual(row[key], physical[key])
                    self.assertEqual(row["total_w"], row["cockpit_w"] + row["cabin_w"])

    def test_legacy_renderers_and_v3_model_container(self) -> None:
        """Match single-case output byte for byte except ZIP member timestamps."""
        focus = self.project["scenario_sets"][0]["scenarios"][0]["id"]
        request = {"project": self.project, "scenario_id": focus, "single_case_only": True}
        original = calculate_workflow(self.project, scenario_id=focus)
        result = self.app.calculate(request)
        self.assertEqual(original, result)
        pack = self.app.registry.resolve_project(self.project)
        for kind, renderer in (("csv", generate_workflow_csv), ("html", generate_workflow_html),
                               ("json", generate_workflow_json), ("docx", generate_workflow_docx)):
            expected = renderer(select_export_scope(original, "case", focus))
            actual = pack.export(pack.select(result, "case", focus, None), kind)[2]
            if kind == "docx":
                with ZipFile(io.BytesIO(expected)) as left, ZipFile(io.BytesIO(actual)) as right:
                    self.assertEqual(left.namelist(), right.namelist())
                    for member in left.namelist():
                        self.assertEqual(left.read(member), right.read(member))
            else:
                self.assertEqual(expected, actual)
        v3 = deepcopy(self.project)
        v3.update(schema_version=3, domain_id=pack.identity.domain_id, model=v3.pop("aircraft"), physics_profile=HANDOFF)
        modern = self.app.calculate({**request, "project": v3})
        self.assertEqual(modern["cases"], result["cases"])

    def test_static_plan_does_not_solve(self) -> None:
        """Verify the historical adapter can validate a real custom node without running physics."""
        graph = self.project["workflow"]
        graph["nodes"].append({"id": "probe", "type": "custom.formula", "config": {"expression": "1"}})
        pack = self.app.registry.resolve_project(self.project)
        self.assertIsInstance(pack.compile(self.project, graph), CompiledRun)
        with patch.object(HandoffRun, "run", side_effect=AssertionError("unexpected solver call")):
            self.assertTrue(self.app.plan({"project": self.project, "validation_mode": "static"})["valid"])
