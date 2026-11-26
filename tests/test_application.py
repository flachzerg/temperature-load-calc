"""Test version snapshots, reproducible exports and CSV-based workflows."""

import unittest
from copy import deepcopy
from pathlib import Path
from zipfile import ZipFile
from io import BytesIO

from temperature_load.application import (
    attach_scenarios, attach_solar_profile, calculate_batch, export_file, selected_project,
)
from temperature_load.project_io import DEMO_PATH, InputError, load_project, prepare_cases


class ApplicationTests(unittest.TestCase):
    """Cover workflows shared by the offline GUI and CLI."""

    def setUp(self) -> None:
        """Use the same checked-in engineering example as the app."""
        self.project = load_project(DEMO_PATH)

    def test_disabled_fin_preserves_dimensions_and_removes_its_heat_path(self) -> None:
        """A checkbox change has the same physics as omitting its geometry and overlap."""
        wall = self.project["aircraft"]["zones"][0]["wall"]
        wall["fins"][1]["enabled"] = False
        supplied = deepcopy(wall["fins"][1])
        with_checkbox = calculate_batch(self.project)
        self.assertEqual(wall["fins"][1], supplied)
        wall["fins"].pop()
        wall["fin_overlap_m2"] = 0.0
        without_fin = calculate_batch(self.project)
        self.assertEqual(with_checkbox["cases"], without_fin["cases"])
        wall["fins"][0]["enabled"] = "false"
        with self.assertRaisesRegex(InputError, r"fins.*enabled.*boolean"):
            calculate_batch(self.project)

    def test_geometry_and_profile_are_bound_to_the_selected_version(self) -> None:
        """New materials and solar profiles cannot change existing calculations."""
        old = calculate_batch(self.project, "design-envelope")
        new = deepcopy(self.project["scenario_sets"][0])
        new["id"] = "new-material"
        new["aircraft"] = deepcopy(self.project["aircraft"])
        new["aircraft"]["zones"][0]["wall"]["layers"][2]["thickness_m"] = 0.09
        new["solar_profiles"] = deepcopy(self.project["solar_profiles"])
        new["solar_profiles"][0]["points"][0]["solar_w_m2"] = 800
        self.project["scenario_sets"].append(new)
        self.assertEqual(old, calculate_batch(self.project, "design-envelope"))
        revision = calculate_batch(self.project, "new-material")
        self.assertNotEqual(revision["cases"][0]["total_w"], old["cases"][0]["total_w"])
        exported = selected_project(self.project, revision)
        self.assertEqual(1, len(exported["scenario_sets"]))
        self.assertEqual(0.09, exported["aircraft"]["zones"][0]["wall"]["layers"][2]["thickness_m"])
        self.assertEqual(revision, calculate_batch(exported))
        name, _, word = export_file(self.project, revision, "docx")
        self.assertTrue(name.endswith(".docx"))
        with ZipFile(BytesIO(word)) as package:
            self.assertIsNone(package.testzip())

    def test_csv_batch_and_radiation_profile_produce_an_auditable_interpolation(self) -> None:
        """Both CSV examples flow through the same typed model and trace records."""
        scenario_file = Path(DEMO_PATH).with_name("scenarios.csv")
        imported = attach_scenarios(
            self.project, scenario_file.read_text(encoding="utf-8"), "new-batch", "新工况", "test CSV",
            "design-envelope",
        )
        self.assertEqual(3, len(prepare_cases(imported, "new-batch")))
        profile_csv = "altitude_m,solar_w_m2\n0,800\n4000,1200\n"
        amended = attach_solar_profile(imported, profile_csv, "agl", "test source", "agl", "new-batch")
        case = amended["scenario_sets"][-1]["scenarios"][0]
        case.pop("solar_w_m2")
        case.update(solar_profile_id="agl", altitude_m=3000, ground_elevation_m=1000)
        prepared = prepare_cases(amended, "new-batch")[0]
        self.assertEqual(1000.0, prepared["solar_w_m2"])
        self.assertEqual(0.5, prepared["solar_interpolation"]["weight"])
        output = calculate_batch(amended, "new-batch")["cases"][0]["zones"][0]
        step = next(item for item in output["steps"] if item["id"] == "solar.irradiance")
        self.assertEqual(1000.0, step["value"])
        self.assertIn("test source", step["substitution"])
        with self.assertRaisesRegex(InputError, "strictly increasing"):
            attach_solar_profile(imported, profile_csv + "100,300\n", "bad", "source", "msl", "new-batch")
