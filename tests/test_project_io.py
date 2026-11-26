"""Exercise batch inputs, validation paths, and saved engineering versions."""

import json
import unittest
from pathlib import Path

from temperature_load.project_io import (
    InputError,
    import_scenarios,
    load_project,
    prepare_cases,
    validate_project,
)

DEMO = Path(__file__).resolve().parents[1] / "examples" / "challenger_3500.json"


class ProjectIOTests(unittest.TestCase):
    """Verify the project input contract at its public entry points."""

    def test_demo_prepares_all_ground_and_flight_cases(self) -> None:
        """The bundled engineering case can be used without preparing more data."""
        project = load_project(DEMO)
        cases = prepare_cases(project, "design-envelope")
        self.assertEqual({"ground", "flight"}, {case["mode"] for case in cases})
        self.assertEqual(len(cases), 6)
        self.assertTrue(all("solar_w_m2" in case for case in cases))

    def test_duplicate_keys_and_unknown_zone_have_precise_errors(self) -> None:
        """Reject lossy JSON and report the index of an unknown zone."""
        with self.assertRaisesRegex(InputError, "Duplicate JSON key"):
            load_project('{"schema_version":1,"schema_version":2}')
        project = json.loads(DEMO.read_text(encoding="utf-8"))
        project["scenario_sets"][0]["scenarios"][0]["zone_overrides"] = {"missing": {}}
        with self.assertRaisesRegex(InputError, r"zone_overrides\.missing"):
            validate_project(project)

    def test_csv_bom_and_zone_overrides(self) -> None:
        """Import typed CSV fields and report malformed cells by row and column."""
        text = (
            "\ufeffid,label,mode,altitude_m,ambient_c,cabin_c,skin_c,zone.cabin.passengers\n"
            "test,Hot,ground,0,40,24,50,8\n"
        )
        cases = import_scenarios(text)
        self.assertEqual(8, cases[0]["zone_overrides"]["cabin"]["passengers"])
        with self.assertRaisesRegex(InputError, "row 2.*altitude_m"):
            import_scenarios(text.replace(",0,40,", ",high,40,"))

    def test_nonfinite_scenario_input_is_rejected(self) -> None:
        """A non-finite number cannot reach the solver or be serialized."""
        project = json.loads(DEMO.read_text(encoding="utf-8"))
        project["scenario_sets"][0]["scenarios"][0]["ambient_c"] = float("inf")
        with self.assertRaisesRegex(InputError, r"ambient_c.*finite"):
            validate_project(project)
