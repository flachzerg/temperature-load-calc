"""Check the parameter contract from engineering units through the final signed ledger."""

from copy import deepcopy
from dataclasses import FrozenInstanceError
import json
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
from threading import Thread
from time import perf_counter
from pathlib import Path
import unittest

from temperature_load.custom_nodes import NodeInputError
from temperature_load.handoff import _cached_path, frame_data, prepared_geometry, solar_strategy_areas
from temperature_load.server import WorkbenchHandler
from temperature_load.project_io import InputError, load_project
from temperature_load.workflow_application import calculate_workflow, select_export_scope
from temperature_load.workflow_parameters import (
    export_parameters_csv, export_parameters_json, import_parameters_csv, import_parameters_json,
    parameter_catalog, pressure_at_altitude, resolve_effective_parameters,
)
from temperature_load.workflow_runtime import compact_workflow_result


class ParameterTests(unittest.TestCase):
    """Exercise editable geometry, material and operational inputs."""

    def setUp(self) -> None:
        """Use an independent public fixture for each test."""
        self.project = load_project(Path("examples/handoff_cabin_20261220.json"))
        self.graph = self.project["workflow"]
        self.aircraft = self.project["aircraft"]

    def case(self) -> dict:
        """Return one representative nonzero signed balance."""
        return calculate_workflow(self.project, scenario_id="air-ISA-6000")["cases"][0]

    def test_scenario_limits(self) -> None:
        """Reject invalid rows at the scenario node before solving or exporting."""
        row = self.project["scenario_sets"][0]["scenarios"][0]
        self.project["scenario_sets"][0]["scenarios"] = [row]
        for key, low, high in (("altitude_m", -500, 15000), ("ambient_c", -100, 100),
                               ("cabin_c", -40, 60), ("mach", 0, 2)):
            original = row[key]
            for value in (low, high):
                row[key] = value
                resolve_effective_parameters(self.project, self.graph)
            for value in (low - 0.01, high + 0.01, float("nan"), float("inf"), -float("inf"), True, "0"):
                with self.subTest(key=key, value=value):
                    row[key] = value
                    if key == "altitude_m":
                        with self.assertRaises(NodeInputError) as caught:
                            pressure_at_altitude(value)
                        self.assertEqual(caught.exception.node_id, "n16")
                    with self.assertRaisesRegex(NodeInputError, key) as caught:
                        calculate_workflow(self.project)
                    self.assertEqual((caught.exception.node_id, caught.exception.scenario_id), ("n16", row["id"]))
            row[key] = original
        self.assertIsNone(row["mach"])
        resolve_effective_parameters(self.project, self.graph)
        row["mode"] = "flight"
        with self.assertRaisesRegex(NodeInputError, "mach"):
            calculate_workflow(self.project)

    def test_round_trip_and_atomic_validation(self) -> None:
        """The two transports share SI conversion, identities and physical constraints."""
        before = deepcopy(self.project)
        expected = resolve_effective_parameters(self.project, self.graph)
        with self.assertRaises(FrozenInstanceError):
            expected.floor.width_m = 1.0
        for export, read in ((export_parameters_json, import_parameters_json),
                             (export_parameters_csv, import_parameters_csv)):
            data = export(self.project, self.graph)
            project, graph = read(self.project, self.graph, data)
            self.assertEqual(expected, resolve_effective_parameters(project, graph))
            self.assertEqual(project["workflow"], graph)
            self.assertEqual(self.project, before)
        catalog = parameter_catalog(self.project, self.graph)
        self.assertEqual(set(catalog["table_schemas"]), {"segments", "frames", "glazing_conduction", "glazing_optical"})
        data = json.loads(export_parameters_json(self.project, self.graph))
        rows = {row["id"]: row for row in data["items"]}
        rows["insulation.nominal_thickness_m"]["value"] = 63
        rows["frames.12.height_m"]["value"] = 55
        rows["segments.A.length_m"]["value"] = 3
        rows["glazing_optical.cabin.count"]["value"] = 4
        rows["equipment.cabin_w"]["value"] = 330
        updated, graph = import_parameters_json(self.project, self.graph, json.dumps(data))
        params = resolve_effective_parameters(updated, graph)
        self.assertEqual((params.wall.nominal_thickness_m, params.frames[8].height_m), (0.063, 0.055))
        self.assertEqual(params.glazing_optical[-1].count, 4)
        # Full table explicitly retains segments.A.stringer_length_m = 91.02 even when length_m changed.
        self.assertEqual(params.segments[0].stringer_length_m, expected.segments[0].stringer_length_m)
        # Omitting derived stringer_length_m in a partial patch lets it re-derive from the new length_m.
        partial = json.dumps({"version": 1, "items": [rows["segments.A.length_m"]]})
        scaled_proj, scaled_graph = import_parameters_json(self.project, self.graph, partial)
        self.assertGreater(resolve_effective_parameters(scaled_proj, scaled_graph).segments[0].stringer_length_m,
                           expected.segments[0].stringer_length_m)
        self.assertEqual(next(n for n in graph["nodes"] if n["id"] == "n22")["config"]["cabin_w"], 330)
        for invalid in (-1, True, "3", None, 1.3):
            rows["glazing_optical.cabin.count"]["value"] = invalid
            with self.assertRaisesRegex(InputError, "glazing_optical"):
                import_parameters_json(self.project, self.graph, json.dumps(data))
        self.assertEqual(self.project, before)

    def test_cross_project_derived_override_and_unit_normal_validation(self) -> None:
        """Cross-project full export/import must keep explicit derived values; non-unit normals and conflicting mode edits fail."""
        source = deepcopy(self.project)
        source["aircraft"]["segments"][0]["length_m"] = 3.0
        source["aircraft"]["segments"][0]["stringer_length_m"] = 91.02
        expected_params = resolve_effective_parameters(source, source["workflow"])
        expected_case = calculate_workflow(source, scenario_id="air-ISA-6000")["cases"][0]
        for export, read in ((export_parameters_json, import_parameters_json),
                             (export_parameters_csv, import_parameters_csv)):
            payload = export(source, source["workflow"])
            imported, graph = read(self.project, self.graph, payload)
            self.assertEqual(resolve_effective_parameters(imported, graph).segments[0].stringer_length_m, 91.02)
            self.assertEqual(resolve_effective_parameters(imported, graph), expected_params)
            actual_case = calculate_workflow(imported, graph, scenario_id="air-ISA-6000")["cases"][0]
            self.assertAlmostEqual(actual_case["total_w"], expected_case["total_w"], places=9)
        bad_normal = json.dumps({"version": 1, "items": [
            {"id": "glazing_optical.cabin.nx", "value": 1.0, "unit": "-"},
            {"id": "glazing_optical.cabin.ny", "value": 1.0, "unit": "-"},
            {"id": "glazing_optical.cabin.nz", "value": 1.0, "unit": "-"},
        ]})
        with self.assertRaisesRegex(InputError, "单位向量"):
            import_parameters_json(self.project, self.graph, bad_normal)
        vel_proj = deepcopy(self.project)
        vel_proj["aircraft"].update(inside_convection_mode="velocity", inside_air_speed_m_s=1.0)
        conflict_csv = "id,value,unit\ninside_convection_mode,direct,-\ninside_air_speed_m_s,2.5,m/s\n"
        with self.assertRaisesRegex(InputError, "inside_air_speed_m_s"):
            import_parameters_csv(vel_proj, vel_proj["workflow"], conflict_csv)

    def test_velocity_table_import_into_direct_project(self) -> None:
        """An exported derived coefficient must agree with its speed when imported elsewhere."""
        other = deepcopy(self.project)
        other["aircraft"].update(inside_convection_mode="velocity", inside_air_speed_m_s=1.2,
                                 frame_half_perimeter_ids=[6, 8])
        for export, read in ((export_parameters_json, import_parameters_json),
                             (export_parameters_csv, import_parameters_csv)):
            full = export(other, other["workflow"])
            target, graph = read(self.project, self.graph, full)
            self.assertEqual(resolve_effective_parameters(target, graph),
                             resolve_effective_parameters(other, other["workflow"]))
            self.assertIsInstance(target["aircraft"]["frame_half_perimeter_ids"], list)
            self.assertNotIn("inside_convection_w_m2_k", target["aircraft"])
        with self.assertRaisesRegex(InputError, "inside_convection_w_m2_k"):
            import_parameters_csv(self.project, self.graph, "id,value,unit\ninside_convection_mode,velocity,-\n"
                                  "inside_convection_w_m2_k,45,W/(m²·K)\n")

    def test_cache_ownership_and_effective_trace(self) -> None:
        """Non-optical changes must never invalidate a direction scan."""
        base = self.case()
        misses = solar_strategy_areas.cache_info().misses
        self.aircraft["inside_convection_w_m2_k"] = 16.5
        changed = self.case()
        self.assertNotEqual(changed["structural_w"], base["structural_w"])
        self.assertIn(16.5, [x["value"] for x in changed["node_traces"]["n07"]["substitutions"]])
        self.aircraft["insulation"]["nominal_thickness_m"] = 0.035
        self.aircraft["personnel"] = {"pilot_count": 1}
        self.aircraft["equipment_w"] = 500
        device = next(n for n in self.graph["nodes"] if n["id"] == "n22")
        device["enabled"] = True
        self.assertEqual(self.case()["equipment_applied_w"], 500)
        device["config"] = {"cockpit_w": 30, "cabin_w": 50}
        self.assertEqual(self.case()["equipment_applied_w"], 80)
        self.assertEqual(solar_strategy_areas.cache_info().misses, misses)
        self.aircraft["glazing_optical"] = [{"id": "cabin", "count": 4}]
        self.assertNotEqual(self.case()["solar_w"], base["solar_w"])
        self.assertGreater(solar_strategy_areas.cache_info().misses, misses)

    def test_snapshot_and_compact_envelope(self) -> None:
        """Only the retained snapshot owns the full representative calculation."""
        start = perf_counter()
        result = calculate_workflow(self.project)
        compact = compact_workflow_result(result, "unit")
        size = len(json.dumps(compact, ensure_ascii=False).encode())
        print(f"Compact envelope {size} bytes in {perf_counter() - start:.3f} seconds")
        self.assertLess(size, 6 * 1024**2)
        self.assertNotIn("report_snapshot", compact)
        snapshot = result["report_snapshot"]
        self.assertEqual(snapshot["representative_scenario_id"], "air-ISA-6000")
        self.assertEqual(len(snapshot["representative_details"]["skin_bands"]), 23)
        other = result["cases"][0]["scenario_id"]
        export = select_export_scope(result, "envelope", representative_scenario_id=other)
        self.assertEqual(export["report_snapshot"]["representative_details"], result["cases"][0]["detail_breakdown"])
        self.assertEqual(len(export["cases"]), 82)
        self.assertEqual(snapshot["representative_scenario_id"], "air-ISA-6000")
        single = select_export_scope(result, scenario_id=other)
        self.assertEqual(list(single["report_snapshot"]["physical_outputs"]), [other])
        with self.assertRaises(InputError):
            select_export_scope(result, "envelope", representative_scenario_id="unknown")
        for case in compact["cases"]:
            self.assertNotIn("detail_breakdown", case)
            self.assertAlmostEqual(sum(case["ua_numerator_breakdown"].values()), case["structural_w"])
            self.assertAlmostEqual(sum(case[k + "_applied_w"] for k in
                                       ("structural", "solar", "personnel", "equipment", "custom")), case["total_w"])
            self.assertTrue(all("port" in s and "source_type" in s for s in case["sankey"]["sources"]))

    def test_parameter_sensitivity(self) -> None:
        """Perturb one field at a time against a hot nonzero temperature difference."""
        hot = "air-ISAplus35-0"
        base = calculate_workflow(self.project, scenario_id=hot)["cases"][0]
        table = {r["id"]: r for r in json.loads(export_parameters_json(self.project, self.graph))["items"]}
        for key, row in table.items():
            if key.startswith(("solver.", "equipment.")) or key in (
                    "ground_pressure_mode", "inside_convection_mode", "inside_air_speed_m_s",
                    "floor.beam_spacing_m", "personnel.cold_factor"):
                continue
            value = row["value"]
            if key.endswith("has_airtight_floor") and not value:
                continue
            if key == "net_area_mode":
                new = "exact"
            elif key == "frame_half_perimeter_ids":
                new = [5, 6, 7]
            elif key.endswith("has_airtight_floor"):
                new = False
            elif key.endswith(("count", "crossings")):
                new = value + 1
            elif key.endswith((".nx", ".ny", ".nz")):
                prefix, axis = key.rsplit(".", 1)
                vec = {a: float(table[f"{prefix}.{a}"]["value"]) for a in ("nx", "ny", "nz")}
                if vec[axis] == 1.0 and sum(abs(v) for a, v in vec.items() if a != axis) == 0.0:
                    other = "nz" if axis != "nz" else "nx"
                    vec[axis], vec[other] = 0.96, 0.28
                else:
                    vec[axis] = vec[axis] - 0.1 if vec[axis] else 0.1
                norm = (vec["nx"] ** 2 + vec["ny"] ** 2 + vec["nz"] ** 2) ** 0.5
                patch_items = [{**table[f"{prefix}.{a}"], "value": round(vec[a] / norm, 6)} for a in ("nx", "ny", "nz")]
            else:
                new = value * 1.03 if value else 20
                patch_items = [{**row, "value": new}]
            if not key.endswith((".nx", ".ny", ".nz")):
                patch_items = [{**row, "value": new}]
            with self.subTest(parameter=key):
                patch = json.dumps({"version": 1, "items": patch_items})
                updated, graph = import_parameters_json(self.project, self.graph, patch)
                original = base
                if key == "glazing_optical.windshield.ny":
                    # At the maximum both front panes are lit and their opposed y components cancel.
                    reference = deepcopy(self.graph)
                    for g in (graph, reference):
                        g["strategies"]["solar.effective_area"] = "direct_projection"
                        next(n for n in g["nodes"] if n["id"] == "n15")["config"] = {"azimuth_deg": 90}
                    original = calculate_workflow(self.project, reference, scenario_id=hot)["cases"][0]
                changed = calculate_workflow(updated, graph, scenario_id=hot)["cases"][0]
                self.assertNotEqual(original["total_w"], changed["total_w"])
                self.assertTrue(any(t["substitutions"] != original["node_traces"][k]["substitutions"]
                                    for k, t in changed["node_traces"].items()))

    def test_modes_and_subkeys(self) -> None:
        """A velocity override, cold factor, spacing and disabled node have distinct effects."""
        self.aircraft.update(inside_convection_mode="velocity", inside_air_speed_m_s=0.5)
        self.assertAlmostEqual(resolve_effective_parameters(self.project, self.graph).convection.inside_convection_w_m2_k,
                               10.86 + 4.98 * 0.5)
        self.aircraft.update(ground_pressure_mode="ambient_altitude", personnel={"cold_factor": 0.4})
        cold_id = self.project["scenario_sets"][0]["scenarios"][0]["id"]
        case = calculate_workflow(self.project, scenario_id=cold_id)["cases"][0]
        self.assertEqual(case["pressure_pa"], 102710)
        self.assertAlmostEqual(case["personnel_applied_w"], 1729.6 * 0.4)
        caches = (frame_data, prepared_geometry, solar_strategy_areas, _cached_path)
        for cache in caches:
            cache.cache_clear()
        base = self.case()
        misses = [c.cache_info().misses for c in caches]
        self.aircraft["floor"] = {"beam_spacing_m": 0.140}
        changed = self.case()
        self.assertNotEqual(base["detail_breakdown"]["floor"]["beam_centers_m"],
                            changed["detail_breakdown"]["floor"]["beam_centers_m"])
        self.assertEqual([c.cache_info().misses for c in caches], misses)
        self.aircraft["frames"] = [{"number": 7, "perimeter_m": 3.8}]
        self.case()
        self.assertGreater(prepared_geometry.cache_info().misses, misses[1])
        self.assertEqual(_cached_path.cache_info().misses, misses[3])
        self.aircraft["floor"]["beam_spacing_m"] = 2
        with self.assertRaisesRegex(InputError, "floor"):
            self.case()

    def test_dual_ledger_and_hidden_device(self) -> None:
        """Disconnected structure remains available for UA, with only collected power in the balance."""
        self.graph["edges"] = [e for e in self.graph["edges"] if e["id"] != "e13_20"]
        self.graph["nodes"].append({"id": "extra", "type": "custom.heat_source",
                                    "config": {"cockpit_w": 25, "cabin_w": -10, "apply_to_total": True}})
        device = next(node for node in self.graph["nodes"] if node["id"] == "n22")
        device.update(visibility="local", config={"cockpit_w": 318.23456, "cabin_w": 55})
        result = calculate_workflow(self.project, scenario_id="air-ISA-6000")
        self.assertNotIn("318.23456", json.dumps(result))
        self.assertNotIn("318.23456", export_parameters_csv(self.project, self.graph))
        case = result["cases"][0]
        self.assertEqual(case["structural_applied_w"], 0)
        self.assertAlmostEqual(case["ua_total_w_k"] * case["delta_t_k"], case["physical_outputs"]["structural"])
        self.assertEqual(case["custom_applied_w"], 15)
        for name in ("cockpit_w", "cabin_w", "total_w"):
            self.assertAlmostEqual(case[name], sum(c[name] for c in case["applied_contributions"].values()))
        self.assertTrue(any(row.get("port") == "band_heat" for row in case["excluded"]))

    def test_zero_small_delta_and_exact_geometry(self) -> None:
        """The UA denominator flags and net area follow the chosen boundary and precision mode."""
        self.graph["strategies"]["skin.boundary"] = "prescribed"
        node = next(n for n in self.graph["nodes"] if n["id"] == "n17")
        self.aircraft["net_area_mode"] = "exact"
        for gap in (0, 1e-13, -0.2, 4.99, 5):
            node["config"] = {"skin_c": 24 + gap}
            case = self.case()
            self.assertEqual(case["zero_delta_t"], abs(gap) <= 1e-12)
            self.assertEqual(case["small_delta_t"], 1e-12 < abs(gap) < 5)
            self.assertEqual(case["ua_total_w_k"] is None, abs(gap) <= 1e-12)
            self.assertEqual(case["opposite_sign_zones"], case["cockpit_w"] * case["cabin_w"] < 0)
            a_net = sum(b["area_m2"] for b in case["segments"][0]["traces"])
            self.assertAlmostEqual(a_net, 18.272 * 0.888288734238179, places=13)

    def test_private_physical_detail_is_not_republished(self) -> None:
        """Suppress the worked-example values from private producers and reject inactive input edits."""
        for node in self.graph["nodes"]:
            if node["id"] in ("n07", "n12", "n15"):
                node["visibility"] = "local"
        details = self.case()["detail_breakdown"]
        for name in ("skin_bands", "floor", "glazing_optical", "glazing_conduction"):
            self.assertFalse(details.get(name))
        with self.assertRaisesRegex(InputError, "inside_air_speed_m_s"):
            import_parameters_csv(self.project, self.graph, "id,value,unit\ninside_air_speed_m_s,1.2,m/s\n")

    def test_http_parameter_and_export_contract(self) -> None:
        """Exercise the catalog, both file formats, and representative selection over loopback."""
        with ThreadingHTTPServer(("127.0.0.1", 0), WorkbenchHandler) as server:
            worker = Thread(target=server.serve_forever, daemon=True)
            worker.start()

            def request(route: str, body: dict | None = None, expected: int = 200) -> bytes:
                """Make one request and retain HTTP error details on failure."""
                client = HTTPConnection("127.0.0.1", server.server_port, timeout=15)
                try:
                    client.request("POST" if body else "GET", "/api/workflow" + route,
                                   json.dumps(body).encode() if body else None, {"Content-Type": "application/json"})
                    response = client.getresponse()
                    data = response.read()
                    self.assertEqual(response.status, expected, data[:300])
                    return data
                finally:
                    client.close()

            try:
                catalog = json.loads(request("s"))["parameter_catalog"]
                self.assertIn("aircraft.insulation.nominal_thickness_m", [r["path"] for r in catalog["scalar_items"]])
                for kind in ("csv", "json"):
                    body = {"project": self.project, "format": kind}
                    raw = request("/parameters/export", body)
                    imported = json.loads(request("/parameters/import", {**body, "text": raw.decode()}))
                    self.assertEqual(self.project, imported["project"])
                    request("/parameters/import", {**body, "text": "bad"}, 422)
                scenarios = self.project["scenario_sets"][0]["scenarios"]
                scenarios[:] = scenarios[:2]
                result = json.loads(request("/calculate", {"project": self.project}))
                body = {"run_id": result["run_id"], "format": "json", "scope": "envelope",
                        "representative_scenario_id": scenarios[1]["id"]}
                exported = json.loads(request("/export", body))
                self.assertEqual(len(exported["cases"]), 2)
                self.assertEqual(exported["report_snapshot"]["representative_scenario_id"], scenarios[1]["id"])
                self.assertEqual(len(json.loads(request("/export", {**body, "scope": "case"}))["cases"]), 1)
            finally:
                server.shutdown()
                worker.join()
