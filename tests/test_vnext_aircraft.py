"""Exercise the editable aircraft contract through its physical and HTTP boundaries."""

from __future__ import annotations

import json
import unittest
from copy import deepcopy
from threading import Thread
from typing import Any
from urllib.request import Request, urlopen

from temperature_load.domains.thermal_cabin.pack import ParametricAdapter, parametric_catalog
from temperature_load.domains.thermal_cabin.vnext import (
    blank_aircraft_project, derive_from_baseline, project_to_vnext, resolve_aircraft_project, resolve_vnext_model,
)
from temperature_load.project_io import InputError, load_project
from temperature_load.server import _bind_server

Row = dict[str, Any]
HANDOFF = "handoff-cabin-20261220"
AIRLINER = "preset:airliner-78"
BEAM = dict(count=3, perimeter_m=0.12, fin_length_m=0.35, conductivity_w_m_k=120.8,
            top_area_m2=0.05, bottom_area_m2=0.04, side_area_m2=0.1, conduction_area_m2=0.002)


def execute(project: Row, **scenario: Any) -> Row:
    """Run one case through the same adapter as the workbench."""
    return ParametricAdapter(project, project["workflow"]).execute_case({"id": "test", "ambient_c": 40, **scenario})


class AircraftTests(unittest.TestCase):
    """Protect physical inputs, editable geometry and signed heat ledgers."""

    def test_blank(self) -> None:
        """Keep drafts portable and free of synthetic stations."""
        project = blank_aircraft_project("样机")
        self.assertEqual(load_project(json.dumps(project)), project)
        model = project["model"]
        for key in ("frame_stations", "stringer_stations", "segments"):
            self.assertEqual(model[key], [])
        self.assertEqual(project["scenario_sets"], [{"id": "custom", "name": "自定义工况", "scenarios": []}])
        self.assertFalse(resolve_vnext_model(model)["valid"])
        with self.assertRaises(InputError):
            ParametricAdapter(project, project["workflow"]).calculate()

    def test_derivation(self) -> None:
        """Preserve source geometry, material references, glazing and operating points."""
        for key, counts in ((HANDOFF, (23, 4, 2, 82)), (AIRLINER, (65, 5, 6, 13))):
            project = derive_from_baseline(key)
            model = project["model"]
            self.assertEqual((len(model["frame_stations"]), len(model["segments"]), len(model["partitions"]),
                              sum(len(group["scenarios"]) for group in project["scenario_sets"])), counts)
            self.assertEqual(sum(len(s["windows"]) for s in model["segments"]), 4)
            report = resolve_vnext_model(model)
            self.assertTrue(report["valid"], report["diagnostics"])
            self.assertEqual(load_project(json.dumps(project)), project)
            if key == AIRLINER:
                self.assertAlmostEqual(report["resolved"]["length_m"], 28.825)
                self.assertAlmostEqual(report["resolved"]["frames"][0]["x_m"], 0.85)
                self.assertIn("5a", [f["label"] for f in model["frame_stations"]])
            else:
                seg = report["resolved"]["segments"][1]
                self.assertAlmostEqual(seg["wall_net_skin"]["auto_gap_m"], 0.0364)
                self.assertAlmostEqual(seg["wall_rib_frames"][0]["compression_m"], 0.0236)
                self.assertAlmostEqual(seg["wall_rib_stringers"][0]["auto_gap_m"], 0.0174)
                self.assertAlmostEqual(seg["area_root_m2"], 5 * 7.42116 * .0208 + (173.93 - 270 * .0208) * .01429)
            other = project_to_vnext(project, name="副本")
            self.assertNotEqual(other["model"]["id"], model["id"])
            self.assertEqual(other["model"]["segments"], model["segments"])
        old = parametric_catalog()["presets"][-1]["default_project"]
        self.assertEqual(len(project_to_vnext(old)["model"]["zones"]), len(old["model"]["zones"]))

    def test_geometry_limits(self) -> None:
        """Reject negative areas, rigid conflicts and ambiguous gaps without losing evidence."""
        project = derive_from_baseline(HANDOFF)
        seg = project["model"]["segments"][0]
        seg["skin_area"] = {"basis": "gross_given", "value_m2": .01}
        seg["wall"]["rib"]["clearance_m"] = .01
        section = seg["wall"]["net_skin"]
        section["outer_gap"].update(enabled=True, thickness_mode="residual")
        report = resolve_vnext_model(project["model"])
        self.assertFalse(report["valid"])
        row = report["resolved"]["segments"][0]
        self.assertLess(row["area_opaque_m2"], 0)
        self.assertLess(row["area_net_m2"], 0)
        self.assertTrue(row["wall_rib_frames"][0]["conflict"])
        self.assertTrue(any("thickness_mode" in d["path"] for d in report["diagnostics"]))
        with self.assertRaises(InputError):
            execute(project)

    def test_envelopes(self) -> None:
        """Run every derived case and independently add the signed structural contributions."""
        for key, size in ((HANDOFF, 82), (AIRLINER, 13)):
            project = derive_from_baseline(key)
            runner = ParametricAdapter(project, project["workflow"])
            rows = project["scenario_sets"][0]["scenarios"]
            self.assertEqual(len(rows), size)
            for scenario in rows:
                with self.subTest(case=scenario["id"]):
                    case = runner.execute_case(scenario)
                    self.assertTrue(case["sankey"]["balance"]["passed"])
                    parts = case["final_totals"]["segment_breakdown"].values()
                    self.assertAlmostEqual(sum(p["total_w"] for p in parts), case["total_w"])
                    self.assertEqual(len(case["node_traces"]), 11)

    def test_boundary_modes_and_diagnostics(self) -> None:
        """Respect ambient skin mode and report scenario fields before attempting a solve."""
        project = derive_from_baseline(AIRLINER)
        self.assertEqual(execute(project, mode="ground", ambient_is_skin=True)["outer_temp_c"], 40.)
        row = project["scenario_sets"][0]["scenarios"][0]
        row.update(cabin_c=None, zone_temperatures={}, solar_irradiance_w_m2=-1)
        project["model"]["zones"][0]["default_temp_c"] = None
        with self.assertRaisesRegex(InputError, "solar_irradiance_w_m2"):
            ParametricAdapter(project, project["workflow"]).plan()

    def test_area_and_gate(self) -> None:
        """Check trapezoidal geometry, the sector factor, and disabled method isolation."""
        project = derive_from_baseline(HANDOFF)
        model = project["model"]
        seg = model["segments"][1]
        seg["skin_area"]["basis"] = "geometry"
        seg["bounds"].update(coverage="sector", sector_fraction=.4)
        model["floor_enabled"] = False
        model["segments"][2]["floor"].update(method="layered_beam", beam={})
        report = resolve_vnext_model(model)
        self.assertTrue(report["valid"], report["diagnostics"])
        row = report["resolved"]["segments"][1]
        self.assertAlmostEqual(row["area_gross_m2"], 7.42116 * .4 * (row["end_x_m"] - row["start_x_m"]))
        self.assertEqual(execute(project)["floor_w"], 0.)

    def test_editable_handoff(self) -> None:
        """Handle wrapped v3 handoff files and let edited section clearance affect the solution."""
        from temperature_load.project_io import DEMO_PATH

        source = load_project(DEMO_PATH.with_name("handoff_cabin_20261220.json"))
        model = source.pop("aircraft")
        source.update(schema_version=3, model=model, domain_id="thermal_cabin", physics_profile="handoff_20261220_v1")
        project = project_to_vnext(source)
        before = execute(project)["wall_w"]
        project["model"]["segments"][1]["wall"]["rib"]["clearance_m"] += .01
        self.assertNotAlmostEqual(execute(project)["wall_w"], before)

    def test_floor(self) -> None:
        """Require all beam dimensions and conserve the cavity heat balance."""
        project = derive_from_baseline(AIRLINER)
        floor = project["model"]["segments"][0]["floor"]
        floor.update(method="layered_beam", beam=BEAM.copy(), specified_u_w_m2_k=900)
        for key in BEAM:
            with self.subTest(key=key):
                del floor["beam"][key]
                report = resolve_vnext_model(project["model"])
                self.assertTrue(any(d["path"].endswith("beam." + key) and d["severity"] == "error"
                                    for d in report["diagnostics"]))
                floor["beam"][key] = BEAM[key]
        result = next(iter(execute(project)["physical_outputs"]["floors_by_id"].values()))
        self.assertGreater(result["beam_w"], 0)
        self.assertGreater(result["panel_w"], 0)
        self.assertAlmostEqual(result["total_w"], result["panel_w"] + result["beam_w"])
        self.assertLess(result["balance_residual_w"], 1e-4)
        self.assertGreater(result["cavity_temp_c"], 24)
        self.assertLess(result["effective_u_w_m2_k"], 900)
        floor["deck"].update(enabled=True, thickness_m=.05, conductivity_w_m_k=.2)
        updated = next(iter(execute(project)["physical_outputs"]["floors_by_id"].values()))
        self.assertLess(updated["panel_w"], result["panel_w"])

    def test_invalid_types_and_unclosed_gap(self) -> None:
        """Preserve exact field locations even for incomplete geometry and malformed JSON values."""
        model = derive_from_baseline(HANDOFF)["model"]
        seg = model["segments"][1]
        seg["skin_area"]["basis"] = "geometry"
        seg["wall"]["net_skin"]["inner_gap"]["enabled"] = False
        report = resolve_vnext_model(model)
        self.assertTrue(report["valid"])
        self.assertTrue(report["resolved"]["segments"][1]["wall_net_skin"]["unclosed"])
        self.assertTrue(any(d["severity"] == "warning" and "未闭合" in d["message"] for d in report["diagnostics"]))
        model["frame_stations"][9]["spacing_to_next_m"] = "invalid"
        model["frame_stations"][10]["height_m"] = True
        model["revision"] = []
        report = resolve_vnext_model(model)
        self.assertFalse(report["valid"])
        errors = {d["path"] for d in report["diagnostics"] if d["severity"] == "error"}
        self.assertTrue({"model.revision", "model.frame_stations[9].spacing_to_next_m",
                         "model.frame_stations[10].height_m"} <= errors)

    def test_zone_thermal_mass_fields_non_negative(self) -> None:
        """Accept >= 0 for both thermal_mass_j_k and equipment_thermal_mass_j_k, rejecting negatives."""
        model = derive_from_baseline(HANDOFF)["model"]
        model["zones"][0]["thermal_mass_j_k"] = 0.0
        model["zones"][0]["equipment_thermal_mass_j_k"] = 0.0
        ok_report = resolve_vnext_model(model)
        self.assertTrue(ok_report["valid"], ok_report["diagnostics"])

        model["zones"][0]["thermal_mass_j_k"] = -10.0
        model["zones"][0]["equipment_thermal_mass_j_k"] = -1.0
        bad_report = resolve_vnext_model(model)
        self.assertFalse(bad_report["valid"])
        err_paths = {d["path"] for d in bad_report["diagnostics"] if d["severity"] == "error"}
        self.assertIn("model.zones[0].thermal_mass_j_k", err_paths)
        self.assertIn("model.zones[0].equipment_thermal_mass_j_k", err_paths)

    def test_switch_gated_validation_skips_disabled_features(self) -> None:
        """Disabled physics switches and zero-transmittance windows must not trigger false validation errors."""
        project = derive_from_baseline(HANDOFF)
        win = project["model"]["segments"][0]["windows"][0]
        # 1. Zero-transmittance window does not require a unit normal even when solar_radiation is enabled.
        win["transmittance"] = 0.0
        win["normal"] = [None, None, None]
        self.assertTrue(resolve_aircraft_project(project)["valid"])

        # 2. Disabling solar_radiation allows unset window normal and solves cleanly without NaN.
        win["transmittance"] = 0.72
        self.assertFalse(resolve_aircraft_project(project)["valid"])
        project["workflow"]["options"] = {"profile": "custom", "switches": {"solar_radiation": False}}
        self.assertTrue(resolve_aircraft_project(project)["valid"])
        case = ParametricAdapter(project, project["workflow"]).calculate()["cases"][0]
        self.assertEqual(case["physical_outputs"]["windows_by_id"][win["id"]]["solar_w"], 0.0)

        # 3. Disabling floor, partitions, and personnel/equipment skips their disabled branch errors.
        project["model"]["segments"][0]["floor"]["enabled"] = True
        project["model"]["segments"][0]["floor"]["area_m2"] = None
        project["model"]["partitions"][0]["area_m2"] = None
        project["model"]["internal_loads"] = [
            {"zone_id": project["model"]["zones"][0]["id"], "people_count": None, "per_person_w": None, "equipment_w": None}
        ]
        project["workflow"]["options"] = {
            "profile": "custom",
            "switches": {
                "solar_radiation": False,
                "floor": False,
                "partitions": False,
                "personnel": False,
                "equipment": False,
            },
        }
        self.assertTrue(resolve_aircraft_project(project)["valid"])

    def test_draft_to_run(self) -> None:
        """An empty model becomes runnable with two frames and one independently defined wall."""
        project = blank_aircraft_project()
        model = project["model"]
        model["frame_stations"] = [dict(id=f"f{i}", label=str(i), order=i, spacing_to_next_m=1. if i == 0 else None,
            height_m=.02, thickness_m=.001, root_width_m=.01, perimeter_m=4., perimeter_factor=1.,
            material_id=model["materials"][0]["id"]) for i in range(2)]
        section = dict(clearance_m=.08, inner_gap=dict(enabled=True, thickness_mode="residual"))
        model["segments"].append(dict(id="s", name="机身", zone_id="z-1", stringers=[], windows=[],
            bounds=dict(coverage="full", start_frame_id="f0", end_frame_id="f1"), skin_area=dict(basis="geometry"),
            wall=dict(rib=dict(**section, fin_height_source="geometry"), net_skin=dict(**section, outer_gap=dict(enabled=False)),
                      bands=[]), floor=dict(enabled=False)))
        project["scenario_sets"][0]["scenarios"].append(dict(id="day", ambient_c=38.))
        case = ParametricAdapter(project, project["workflow"]).calculate()["cases"][0]
        self.assertAlmostEqual(case["net_area_m2"], 3.92)
        self.assertAlmostEqual(case["total_w"], case["wall_w"])
        self.assertGreater(case["total_w"], 0.)

    def test_temperatures_and_glazing(self) -> None:
        """Give each window its own U and preserve zero-valued overrides."""
        project = derive_from_baseline(AIRLINER)
        seg = project["model"]["segments"][0]
        window = seg["windows"][0]
        window.update(u_w_m2_k=5, transmittance=.4, normal=[1, 0, 0], symmetric=False)
        project["model"]["solar_policy"].update(mode="direct", azimuth_deg=0, elevation_deg=0)
        for kwargs, temp in (({}, 24), ({"cabin_c": 10}, 10),
                             ({"zone_temperatures": {seg["zone_id"]: 0}, "cabin_c": 10}, 0)):
            case = execute(project, solar_irradiance_w_m2=100, **kwargs)
            row = case["physical_outputs"]["windows_by_id"][window["id"]]
            self.assertAlmostEqual(row["conduction_w"], 5 * row["area_m2"] * (40 - temp))
            self.assertAlmostEqual(row["solar_w"], 40 * row["area_m2"])
        project["model"]["zones"][0]["default_temp_c"] = None
        with self.assertRaises(InputError):
            execute(project)

    def test_gaps_and_balance(self) -> None:
        """Solve both gaps independently and close interzone transfers and ten traces."""
        project = derive_from_baseline(AIRLINER)
        seg = project["model"]["segments"][0]
        section = seg["wall"]["net_skin"]
        section["outer_gap"].update(enabled=True, thickness_mode="fixed", thickness_m=.005)
        seg["floor"]["adjacent"].update(kind="zone", temp_mode="adjacent", zone_id=project["model"]["zones"][1]["id"])
        base = execute(project, zone_temperatures={seg["zone_id"]: 19})
        for gap in ("outer_gap", "inner_gap"):
            for field in ("emissivity_hot", "emissivity_cold"):
                other = deepcopy(project)
                other["model"]["segments"][0]["wall"]["net_skin"][gap][field] = .15
                result = execute(other, zone_temperatures={seg["zone_id"]: 19})
                self.assertNotAlmostEqual(base["wall_w"], result["wall_w"])
        self.assertTrue(base["sankey"]["balance"]["passed"])
        self.assertTrue(base["sankey"]["transfers"])
        self.assertEqual(len(base["node_traces"]), 11)
        self.assertAlmostEqual(sum(base["final_totals"]["by_segment"].values()), base["total_w"])
        self.assertTrue(all(trace["formula_mathml"] for trace in base["node_traces"].values()))

    def test_http(self) -> None:
        """Round-trip drafts, solve a derived project and read its retained trace."""
        with _bind_server(0) as server:
            worker = Thread(target=server.serve_forever, daemon=True)
            worker.start()

            def post(route: str, **payload: Any) -> Any:
                """POST JSON to the isolated loopback listener."""
                request = Request(f"http://127.0.0.1:{server.server_port}/api/{route}",
                                  json.dumps(payload).encode(), {"Content-Type": "application/json"})
                with urlopen(request, timeout=20) as response:
                    if response.headers.get_content_type() == "text/csv":
                        return response.read().decode("utf-8-sig")
                    return json.load(response)

            try:
                blank = post("aircraft/blank")
                self.assertTrue(blank["materials"])
                self.assertEqual(post("open", text=json.dumps(blank["project"]))["project"], blank["project"])
                self.assertFalse(post("aircraft/resolve", project=blank["project"])["valid"])
                draft = post("workflow/resolve", project=blank["project"])
                self.assertTrue(draft["diagnostics"][0]["path"].startswith("model."))
                project = post("aircraft/derive", baseline_id=HANDOFF)["project"]
                self.assertTrue(post("aircraft/resolve", project=project)["valid"])
                self.assertTrue(post("workflow/validate", project=project)["valid"])
                self.assertTrue(post("workflow/plan", project=project)["plan"]["valid"])
                view = post("workflow/resolve", project=project)["resolved"]
                for key in ("frames", "segments", "zones", "windows", "bulkheads", "floors", "layer_stacks"):
                    self.assertTrue(view[key])
                case_id = project["scenario_sets"][0]["scenarios"][0]["id"]
                result = post("workflow/calculate", project=project, single_case_only=True, scenario_id=case_id)
                self.assertTrue(result["active_case_detail"]["sankey"]["balance"]["passed"])
                trace = post("workflow/trace", run_id=result["run_id"], node_id="balance")
                self.assertEqual(len(trace["cases"][0]["node_traces"]), 11)
                payload = post("workflow/export", run_id=result["run_id"], format="json")
                self.assertEqual(payload["cases"][0]["scenario_id"], case_id)
                table = post("workflow/export", run_id=result["run_id"], format="csv")
                self.assertIn(case_id, table)
                inputs = post("workflow/parameters/export", project=project, format="json")
                imported = post("workflow/parameters/import", project=project, format="json", text=json.dumps(inputs))
                self.assertEqual(imported["project"]["model"], project["model"])
            finally:
                server.shutdown()
                worker.join()
