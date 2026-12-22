"""Verify dynamic workflow Word, HTML, CSV, and JSON exports."""

import csv
import json
import unittest
import xml.etree.ElementTree as ET
from io import BytesIO, StringIO
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from temperature_load.project_io import load_project
from temperature_load.workflow_application import calculate_workflow, handoff_workflow
from temperature_load.workflow_report import (
    generate_workflow_docx,
    generate_workflow_html,
    generate_workflow_csv,
    generate_workflow_json,
    write_workflow_exports,
)
from tests.test_workflow_result import HOT, insert_transform


class WorkflowReportTests(unittest.TestCase):
    """Pin stable dynamic report anchors and export names."""

    def setUp(self) -> None:
        """Calculate one public handoff case for export tests."""
        project = load_project(Path("examples/handoff_cabin_20261220.json"))
        case_id = project["scenario_sets"][0]["scenarios"][31]["id"]
        self.project = project
        self.result = calculate_workflow(project, scenario_set_id="handoff_envelope_82", scenario_id=case_id)

    def test_html_contains_node_and_trace_anchors(self) -> None:
        """Offline HTML keeps the dynamic node and trace anchors."""
        content = generate_workflow_html(self.result).decode("utf-8")
        self.assertIn('data-node-id="n17"', content)
        self.assertIn("data-trace-id=", content)
        self.assertIn("http://www.w3.org/1998/Math/MathML", content)

    def test_docx_is_valid_and_contains_omml(self) -> None:
        """Word output is a readable package with an OMML equation node."""
        content = generate_workflow_docx(self.result)
        with ZipFile(BytesIO(content)) as archive:
            self.assertIsNone(archive.testzip())
            document = archive.read("word/document.xml").decode("utf-8")
            self.assertIn("oMath", document)

    def test_csv_and_json_preserve_signed_result(self) -> None:
        """Machine-readable exports retain the signed total heat load."""
        csv_content = generate_workflow_csv(self.result).decode("utf-8-sig")
        json_content = generate_workflow_json(self.result).decode("utf-8")
        self.assertIn("scenario_id", csv_content)
        self.assertIn(str(self.result["cases"][0]["total_w"]), json_content)

    def test_transformed_case_exports_share_temperatures_and_zone_totals(self) -> None:
        """Check signed totals and the local thermal boundary across all four formats."""
        graph = handoff_workflow()
        insert_transform(graph, "e17_07", "bias", offset_k=5.0)
        insert_transform(graph, "e13_20", "gain", factor=-0.5)
        result = calculate_workflow(self.project, graph, scenario_id=HOT)
        case = result["cases"][0]
        exported = json.loads(generate_workflow_json(result).decode("utf-8"))["cases"][0]
        traces = exported["node_traces"]
        temp = case["t_skin_c"] + 5
        self.assertEqual(temp, traces["n07"]["section"]["skin_temperature_c"])
        self.assertTrue(traces["n21"]["local_boundary_modified"])
        self.assertEqual(-0.5 * case["structural_w"], traces["gain"]["outputs"][0]["value"])
        html = generate_workflow_html(result).decode("utf-8")
        for key in ("bias", "gain"):
            self.assertIn(f'data-node-id="{key}"', html)
            ET.fromstring(traces[key]["formula_mathml"])
        with ZipFile(BytesIO(generate_workflow_docx(result))) as archive:
            self.assertIsNone(archive.testzip())
            parts = {name: ET.fromstring(archive.read(name)) for name in archive.namelist()}
            document = "".join(parts["word/document.xml"].itertext())
        for text in (html, document):
            self.assertIn("等效热导", text)
            self.assertIn(f"t_s = {temp:.6g} °C", text)
            self.assertIn("温度偏置", text)
            self.assertIn("支路热流倍率", text)
            self.assertIn(f"结构热流分舱  驾驶舱 {-0.5 * case['structural_cockpit_w']:.12g} W", text)
        rows = list(csv.DictReader(StringIO(generate_workflow_csv(result).decode("utf-8-sig"))))
        self.assertEqual(1, len(rows))
        for name in ("total_w", "cockpit_w", "cabin_w"):
            self.assertEqual(case[name], exported[name])
            self.assertEqual(case[name], float(rows[0][name]))
            self.assertIn(f"{case[name]:.12g}", html)
            self.assertIn(f"{case[name]:.12g}", document)

    def test_export_directory_contains_dynamic_files(self) -> None:
        """The export writer creates the complete workflow calculation book."""
        with TemporaryDirectory() as directory:
            target = Path(directory) / "out"
            write_workflow_exports(self.project, self.result, target)
            self.assertEqual({
                "workflow-result.json", "thermal-load-results.csv", "thermal-load-calculation.html",
                "thermal-load-report.docx", "project-input.json",
            }, {path.name for path in target.iterdir()})

    def test_input_snapshot_omits_local_paths(self) -> None:
        """The export snapshot keeps local provenance private."""
        project = {**self.project, "provenance": {"path": "D:\\private\\customer.json"}}
        with TemporaryDirectory() as directory:
            target = Path(directory) / "out"
            write_workflow_exports(project, self.result, target)
            content = (target / "project-input.json").read_text(encoding="utf-8")
            self.assertNotIn("D:\\private", content)
            self.assertIn("[local path omitted]", content)

    def test_input_snapshot_omits_posix_and_file_uri_paths(self) -> None:
        """The same redaction applies to POSIX and file URI paths."""
        project = {**self.project, "provenance": {"paths": ["/home/private/input.json", "file:///Users/private/input.json", "\\\\server\\share\\input.json"]}}
        with TemporaryDirectory() as directory:
            target = Path(directory) / "out"
            write_workflow_exports(project, self.result, target)
            content = (target / "project-input.json").read_text(encoding="utf-8")
            self.assertNotIn("/home/private", content)
            self.assertNotIn("file:///Users/private", content)
            self.assertNotIn("\\\\server\\share", content)


if __name__ == "__main__":
    unittest.main()
