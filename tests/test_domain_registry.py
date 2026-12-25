"""Verify revision-aware registration, plugin discovery and validation modes."""

import json
import unittest
from pathlib import Path
from unittest.mock import patch
from xml.etree import ElementTree

from temperature_load.domains.equipment_bay.model import EquipmentBayRun
from temperature_load.domains.equipment_bay.pack import EquipmentBayPack
from temperature_load.domains.thermal_cabin.parametric_run import ParametricCabinRun
from temperature_load.domains.thermal_cabin.entities import ParametricCabinModel
from temperature_load.domains.thermal_cabin.presets import airliner_78_preset
from temperature_load.domains.thermal_cabin.projection import view_projection
from temperature_load.project_io import InputError
from temperature_load.workbench import CompiledRun, DomainIdentity, DomainPack, WorkflowRegistry, builtin_workflow_registry
from temperature_load.workbench.application import WorkflowApplication
from temperature_load.workbench.contracts import Row
from temperature_load.workflow import builtin_node_registry, builtin_strategy_registry, load_plugin_module
from temperature_load.workflow_application import handoff_workflow


class RegistryTests(unittest.TestCase):
    """Exercise registration independently of server globals."""

    def test_aircraft_baselines_and_registered_fixtures(self) -> None:
        """Expose five aircraft while keeping all ten built-in projects resolvable."""
        registry = builtin_workflow_registry()
        catalog = registry.catalog()
        self.assertEqual(catalog["api_version"], 5)
        presets = catalog["presets"]
        self.assertCountEqual([p["id"] for p in presets], [
            "handoff-cabin-20261220", "preset:airliner-78", "legacy-v1-compat",
            "handoff.cabin_structure_20261220", "preset:example-3-1", "preset:regional-4zone",
            "equipment-bay-steady", "preset:bizjet-4zone", "preset:supersonic-demo",
            "preset:widebody-280",
        ])
        self.assertEqual(
            [(p["id"], p["title"]) for p in presets if p["catalog_role"] == "aircraft_baseline"],
            [("handoff-cabin-20261220", "座舱结构基准机"), ("preset:airliner-78", "78 座客机"),
             ("preset:bizjet-4zone", "四温区远程公务机"), ("preset:supersonic-demo", "超声速单座验证机"),
             ("preset:widebody-280", "280 座远程宽体客机")],
        )
        for preset in presets:
            self.assertIn(preset["catalog_role"], {"aircraft_baseline", "internal_fixture", "legacy", "other_domain"})
            pack = registry.resolve_project(preset["default_project"])
            self.assertEqual(pack.identity.workflow_id, preset["workflow_id"])

    def test_cabin_catalog_and_strategy_titles(self) -> None:
        """Check delivered labels, including combined strategies in a real handoff trace."""
        app = WorkflowApplication(builtin_workflow_registry())
        presets = app.catalog({"domain_id": "thermal_cabin"})["presets"]
        for preset in presets:
            project = preset["default_project"]
            if preset["schema_version"] != 1:
                self.assertEqual(preset["subtitle"], "")
            self.assertNotRegex(preset["title"], r"[/|·_]")
            for collection in ("zones", "segments", "bulkheads", "windows", "floors"):
                for row in project.get("model", {}).get(collection, []):
                    self.assertNotRegex(row["name"], r"[/|·_]")
            for group in project["scenario_sets"]:
                self.assertNotRegex(group["name"], r"[/|·_]")
                for scenario in group["scenarios"]:
                    self.assertNotRegex(scenario["label"], r"[/|·_]")
            for node in preset["node_catalog"]:
                for slot in node.get("strategy_slots", []):
                    for strategy in slot["strategies"]:
                        self.assertNotRegex(strategy["title"], r"[/|·]")
                        self.assertNotRegex(strategy["source"], r" [|/] |·")
        handoff = next(p["default_project"] for p in presets if p["id"] == "handoff-cabin-20261220")
        scenario = handoff["scenario_sets"][0]["scenarios"][0]
        case, = app.calculate({"project": handoff, "scenario_id": scenario["id"], "single_case_only": True})["cases"]
        traces = case["node_traces"]
        self.assertGreater(len(traces["n07"]["active_subnodes"]), 1)
        for trace in traces.values():
            self.assertNotRegex(trace["strategy_title"], r"[/|·]")
            self.assertEqual(trace["hover_summary"]["strategy_label"], trace["strategy_title"])
            if trace["active_subnodes"]:
                self.assertEqual(trace["strategy_title"], "、".join(s["label"] for s in trace["active_subnodes"]))

    def test_handoff_model_dependencies(self) -> None:
        """Ensure the read-only inputs connect all 22 nodes without changing executable ports."""
        preset = next(p for p in builtin_workflow_registry().list_presets() if p["id"] == "handoff-cabin-20261220")
        graph = preset["workflow"]
        self.assertEqual(graph["edges"], handoff_workflow()["edges"])
        self.assertEqual(graph["edges"], preset["default_project"]["workflow"]["edges"])
        dependencies = view_projection()["model_dependencies"]
        self.assertEqual(preset["view_projection"]["model_dependencies"], dependencies)
        targets = {
            "n01": ("n02", "n03", "n09", "n14"), "n02": ("n14",), "n03": ("n04", "n06"),
            "n04": ("n05",), "n05": ("n06", "n07"), "n08": ("n06", "n07", "n12", "n18"),
            "n09": ("n10", "n12"), "n10": ("n11", "n12"), "n11": ("n12",), "n14": ("n15",),
            "n16": ("n10", "n12", "n19", "n22"),
        }
        self.assertCountEqual([(d["from"], d["to"]) for d in dependencies],
                              [(src, dst) for src, ends in targets.items() for dst in ends])
        for dep in dependencies:
            self.assertEqual(dep["id"], f"dep:{dep['from']}->{dep['to']}")
            self.assertEqual(dep["kind"], "model_input")
            self.assertTrue(dep["label"].strip())
        neighbors: dict[str, set[str]] = {node["id"]: set() for node in graph["nodes"]}
        self.assertEqual(len(neighbors), 22)
        for edge in [*graph["edges"], *dependencies]:
            src, dst = (edge[end].partition(".")[0] for end in ("from", "to"))
            neighbors[src].add(dst)
            neighbors[dst].add(src)
        self.assertEqual([key for key, adjacent in neighbors.items() if not adjacent], [])
        visited: set[str] = set()
        pending = {"n01"}
        while pending:
            key = pending.pop()
            visited.add(key)
            pending.update(neighbors[key] - visited)
        self.assertEqual(visited, set(neighbors))

    def assert_heat_flow(self, case: Row, count: int) -> None:
        """Reconstruct each signed target independently from sources and directed transfers."""
        flow = case["sankey"]
        self.assertEqual(flow["schema_version"], 1)
        zones = flow["zones"]
        self.assertEqual([row["order"] for row in zones], list(range(count)))
        self.assertEqual([row["id"] for row in zones], [row["key"] for row in flow["targets"]])
        credits = {zone["id"]: 0.0 for zone in zones}
        self.assertEqual(len(credits), count)
        for source in flow["sources"]:
            self.assertEqual(set(source["by_zone"]), set(credits))
            self.assertAlmostEqual(sum(source["by_zone"].values()), source["total_w"])
            self.assertEqual(source["status"], "passed")
            self.assertNotIn("_", source["label"])
            trace = case["node_traces"][source["node_id"]]
            self.assertIn(source["port"], {output["name"] for output in trace["outputs"]})
            for zone, heat in source["by_zone"].items():
                credits[zone] += heat
        for transfer in flow["transfers"]:
            self.assertEqual(transfer["kind"], "interzone")
            self.assertEqual(transfer["id"], transfer["conservation_group"])
            self.assertGreaterEqual(transfer["heat_w"], 0)
            credits[transfer["from_zone"]] -= transfer["heat_w"]
            credits[transfer["to_zone"]] += transfer["heat_w"]
        for zone in [*zones, *flow["targets"]]:
            self.assertAlmostEqual(zone["total_w"], credits[zone["id"]])
            self.assertRegex(zone["label"], "[一-龥]")
        balance = flow["balance"]
        self.assertIs(balance["passed"], True)
        self.assertEqual(balance["tolerance_w"], 1e-4)
        self.assertAlmostEqual(balance["input_w"], sum(row["total_w"] for row in flow["sources"]))
        self.assertAlmostEqual(balance["output_w"], sum(row["total_w"] for row in zones))
        self.assertAlmostEqual(balance["output_w"], case["total_w"])
        self.assertAlmostEqual(balance["residual_w"], balance["input_w"] - balance["output_w"])
        self.assertLessEqual(abs(balance["residual_w"]), balance["tolerance_w"])

    def assert_stage_trace(self, trace: Row) -> None:
        """Verify public trace fields, renderable MathML and localized engineering labels."""
        self.assertEqual(trace["status"], "passed")
        self.assertTrue(trace["formula_text"])
        self.assertTrue(ElementTree.fromstring(trace["formula_mathml"]).tag.endswith("math"))
        self.assertEqual(trace["iterations"], [])
        for key in ("inputs_grouped", "symbols", "substitutions", "outputs"):
            self.assertTrue(trace[key], (trace["node_id"], key))
        for term in trace["substitutions"]:
            self.assertEqual(set(term), {"symbol", "label", "value", "unit"})
        for symbol in trace["symbols"]:
            self.assertTrue(symbol["symbol"])
            self.assertNotIn("_", symbol["description"])
            self.assertIn("unit", symbol)
        for group in trace["inputs_grouped"]:
            self.assertNotIn("_", group["group"])
            self.assertTrue(group["items"])
            for term in [*group["items"], *trace["substitutions"], *trace["outputs"]]:
                self.assertNotIn("_", term["label"])
                self.assertRegex(term["label"], "[一-龥]")
                self.assertTrue(term["symbol"])
                self.assertIsInstance(term["value"], (float, int))
                self.assertIn("unit", term)

    def test_dynamic_catalog_flows_and_traces(self) -> None:
        """Check every public v3 preset, including no-window, cold and disabled-floor cases."""
        app = WorkflowApplication(builtin_workflow_registry())
        expected = {"preset:example-3-1": 1, "handoff.cabin_structure_20261220": 2,
                    "preset:regional-4zone": 4, "preset:airliner-78": 5, "equipment-bay-steady": 1,
                    "preset:bizjet-4zone": 4, "preset:supersonic-demo": 1, "preset:widebody-280": 6}
        presets = {p["id"]: p for p in app.catalog({})["presets"] if p["schema_version"] == 3}
        self.assertEqual(set(presets), set(expected))
        for key, count in expected.items():
            with self.subTest(preset=key):
                preset = presets[key]
                project = preset["default_project"]
                self.assertNotIn("·", preset["subtitle"])
                cabin = project["domain_id"] == "thermal_cabin"
                self.assertEqual(len(preset["entity_schemas"]), 10 if cabin else 3)
                for schema in preset["entity_schemas"]:
                    for field in schema["fields"]:
                        self.assertNotIn("_", field["label"])
                        self.assertRegex(field["label"], "[一-龥]")
                        if cabin:
                            self.assertIn("symbol", field)
                cases = []
                for group in project["scenario_sets"]:
                    result = app.calculate({"project": project, "scenario_set_id": group["id"]})
                    self.assertEqual(len(result["cases"]), len(group["scenarios"]))
                    cases.extend(result["cases"])
                for case in cases:
                    self.assert_heat_flow(case, count)
                for node in project["workflow"]["nodes"]:
                    self.assert_stage_trace(cases[0]["node_traces"][node["id"]])
                flow = cases[0]["sankey"]
                if cabin:
                    expected_transfers = {bh["id"] for bh in project["model"]["bulkheads"] if bh["kind"] == "interzone"}
                    self.assertEqual({row["id"] for row in flow["transfers"]}, expected_transfers)
                    channels = {"net_skin", "rib", "floor", "bulkhead_ext", "glazing", "solar"}
                    if key in {"preset:example-3-1", "preset:bizjet-4zone", "preset:supersonic-demo", "preset:widebody-280"}:
                        channels.add("internal")
                    if key == "preset:example-3-1":
                        self.assertAlmostEqual(cases[0]["internal_w"], 4772.95)
                    self.assertEqual({row["id"] for row in flow["sources"]}, channels)
                else:
                    self.assertEqual([row["label"] for row in flow["sources"]], ["壁面换热", "控制器", "电源模块"])
                    self.assertEqual(flow["transfers"], [])
                    self.assertEqual(flow["excluded"], [])
                if key == "preset:regional-4zone":
                    skipped, = flow["excluded"]
                    self.assertEqual((skipped["label"], skipped["reason_code"], skipped["reason"], skipped["total_w"]),
                                     ("前货舱地板", "floor_gate_closed", "地板开关关闭", 0.0))
                if key == "preset:airliner-78":
                    self.assertEqual(len(cases), 13)
                    original = ParametricCabinRun(airliner_78_preset())
                    for scenario, result in zip(project["scenario_sets"][0]["scenarios"], cases, strict=True):
                        baseline = original.execute_case(scenario)
                        self.assertAlmostEqual(result["total_w"], baseline["final_totals"]["total_w"])
                        self.assertIsInstance(baseline["sankey"], dict)

    def test_bizjet_default_and_selected_mission(self) -> None:
        """A standalone project opens its envelope and permits explicit selection of the mission set."""
        app = WorkflowApplication(builtin_workflow_registry())
        preset = next(p for p in app.catalog({})["presets"] if p["id"] == "preset:bizjet-4zone")
        project = preset["default_project"]
        self.assertEqual(app.calculate({"project": project})["scenario_set_id"], "bizjet-envelope")
        request = dict(project=project, scenario_set_id="bizjet-mission-profile",
                       workflow={**project["workflow"], "options": {"profile": "ch3_transient"}})
        self.assertTrue(app.plan(request)["valid"])
        result = app.calculate(request, retain=True)
        self.assertEqual(result["scenario_set_id"], "bizjet-mission-profile")
        self.assertEqual(len(result["active_case_detail"]["transient_series"]["points"]), 61)
        with self.assertRaises(InputError):
            app.calculate({**request, "scenario_set_id": "unknown"})

    def test_new_aircraft_geometry_and_chapter_three_inputs(self) -> None:
        """Pin the three new display models to their requested geometry and hardware inputs."""
        projects = {p["id"]: p["default_project"] for p in builtin_workflow_registry().list_presets()}
        models = []
        for key, prefix, count, step, perimeter, groups in (
            ("preset:bizjet-4zone", "B", 22, .56, 7.4, [("bizjet-envelope", 8), ("bizjet-mission-profile", 3)]),
            ("preset:supersonic-demo", "S", 10, .58, 4.9, [("supersonic-envelope", 6)]),
            ("preset:widebody-280", "W", 78, .58, 18.4, [("widebody-envelope", 8)]),
        ):
            self.assertIn(key, set(projects))
            project = projects[key]
            model = ParametricCabinModel.from_dict(project["model"])
            models.append(model)
            self.assertEqual([(g["id"], len(g["scenarios"])) for g in project["scenario_sets"]], groups)
            self.assertEqual([f.label for f in model.frames], [f"{prefix}{n+1}" for n in range(count)])
            self.assertEqual([f.spacing_to_next_m for f in model.frames], [step] * (count - 1) + [0.])
            self.assertTrue(all(f.perimeter_m == perimeter for f in model.frames))
            self.assertTrue(all(s.outer_surface and s.ventilation for s in model.segments))
            self.assertTrue(model.internal_radiations and model.deicing_systems and model.leakage_paths)
            self.assertTrue(all(len(w.layers) >= 2 for w in model.windows))
            self.assertEqual(sum(bool(s.get("profile")) for g in project["scenario_sets"] for s in g["scenarios"]), 1)
        bizjet, supersonic, widebody = models
        self.assertEqual(len(bizjet.zones), 4)
        self.assertEqual(len(bizjet.segments), 4)
        self.assertEqual(sum(window.count for window in bizjet.windows), 18)
        self.assertEqual(len(bizjet.stringer_runs), 1)
        self.assertEqual(bizjet.stringer_runs[0].count, 28)

        self.assertEqual(len(supersonic.zones), 1)
        self.assertTrue(any(window.metadata.get("kind") == "canopy" for window in supersonic.windows))
        self.assertEqual(supersonic.windows[0].area_m2, 2.6)
        self.assertEqual(supersonic.windows[0].optical_area_m2, 1.85)

        self.assertEqual(len(widebody.zones), 6)
        self.assertEqual(len(widebody.segments), 6)
        self.assertEqual(sum(window.count for window in widebody.windows), 122)
        self.assertEqual(widebody.stringer_runs[0].count, 84)
        self.assertEqual(sum(row["people_count"] for row in widebody.metadata["internal_loads_w"].values()
                             if row["kind"] == "people" and row["role"] == "passenger"), 280)

    def test_reverse_transfer_and_internal_source(self) -> None:
        """Count a reversed partition only once, with internal loads applied to the requested zone."""
        registry = builtin_workflow_registry()
        project = next(p["default_project"] for p in registry.list_presets() if p["id"] == "preset:regional-4zone")
        graph = project["workflow"]
        for node in graph["nodes"]:
            node["id"] = "custom-" + node["id"]
        for edge in graph["edges"]:
            for end in ("from", "to"):
                edge[end] = "custom-" + edge[end]
        run = registry.resolve_project(project).compile(project, graph)
        case = run.execute_case({"id": "reverse", "skin_c": 0, "zone_temperatures": {"zone:cockpit": 0},
                                 "internal_loads_w": {"fan": {"zone_id": "zone:cabin", "heat_w": 35}}})
        self.assert_heat_flow(case, 4)
        flow = case["sankey"]
        transfer = next(row for row in flow["transfers"] if row["id"] == "bulkhead:cockpit-cabin")
        self.assertEqual((transfer["from_zone"], transfer["to_zone"]), ("zone:cabin", "zone:cockpit"))
        self.assertGreater(transfer["heat_w"], 0)
        internal = next(row for row in flow["sources"] if row["id"] == "internal")
        self.assertEqual(internal["by_zone"]["zone:cabin"], 35)
        self.assertEqual(internal["node_id"], "custom-internal")

    def test_scenario_domain_contract(self) -> None:
        """Reject foreign domains and missing temperatures even for ad hoc executions."""
        registry = builtin_workflow_registry()
        for preset in registry.list_presets():
            domain = preset["domain_id"]
            bay = domain == "equipment_bay"
            contract = preset["scenario_compatibility"]
            self.assertEqual(contract["domain_id"], domain)
            self.assertEqual(contract["accepts_domains"], [domain])
            self.assertEqual(contract["required_fields"], ["ambient_c", "target_c"] if bay else ["ambient_c"])
            if preset["schema_version"] != 3:
                continue
            project = preset["default_project"]
            run = registry.resolve_project(project).compile(project, project["workflow"])
            scenario = project["scenario_sets"][0]["scenarios"][0]
            with self.assertRaisesRegex(InputError, "不兼容"):
                run.execute_case({**scenario, "domain_id": "thermal_cabin" if bay else "equipment_bay"})
            with self.assertRaisesRegex(InputError, "target_c" if bay else "ambient_c"):
                run.execute_case({"id": "bad", "cabin_c": 22, **({"ambient_c": 0} if bay else {})})

    def test_historical_module_edges(self) -> None:
        """Keep the dual-root 3-stage 7-module physical DAG separate from the editable workflow topology."""
        view = view_projection()
        pairs = {(edge["source"], edge["target"]) for edge in view["module_edges"]}
        branches = {"mod_wall", "mod_floor_endwall", "mod_glazing_solar"}
        self.assertEqual(len(view["module_edges"]), 11)
        self.assertEqual(
            pairs,
            {("mod_geometry", branch) for branch in branches}
            | {("mod_boundary", branch) for branch in branches | {"mod_internal"}}
            | {(branch, "mod_balance") for branch in branches | {"mod_internal"}},
        )
        self.assertNotIn(("mod_boundary", "mod_geometry"), pairs)
        self.assertNotIn(("mod_geometry", "mod_internal"), pairs)
        equipment = EquipmentBayPack().describe()
        self.assertNotIn("module_edges", equipment["view_projection"])
        self.assertEqual(len(equipment["presets"][0]["workflow"]["edges"]), 3)

    def test_plugin_and_revisions(self) -> None:
        """A single-argument plugin can coexist with another revision but never overwrite it."""
        registry = WorkflowRegistry()
        load_plugin_module("temperature_load.domains.equipment_bay.pack", builtin_node_registry(),
                           builtin_strategy_registry(), registry)
        preset = registry.list_presets()[0]
        pack = registry.resolve_project(preset["default_project"])
        self.assertIsInstance(pack, DomainPack)
        self.assertIsInstance(pack.compile(preset["default_project"], preset["workflow"]), CompiledRun)
        with self.assertRaisesRegex(InputError, "Duplicate"):
            registry.register_domain(EquipmentBayPack())
        next_pack = EquipmentBayPack()
        next_pack.identity = DomainIdentity(pack.identity.domain_id, pack.identity.workflow_id, 2)
        registry.register_domain(next_pack)
        self.assertIs(registry.get(pack.identity.domain_id, pack.identity.workflow_id), next_pack)
        self.assertIs(registry.resolve_project(preset["default_project"]), pack)
        self.assertEqual(len(registry.list_domains()), 1)

    def test_no_implicit_domain_fallback(self) -> None:
        """Reject unknown revisions and swapped client graphs."""
        registry = builtin_workflow_registry()
        app = WorkflowApplication(registry)
        project = registry.list_presets("equipment_bay")[0]["default_project"]
        for changed in ({"domain_id": "missing"}, {"workflow": {**project["workflow"], "version": 99}}):
            with self.assertRaises(InputError):
                registry.resolve_project({**project, **changed})
        with self.assertRaises(InputError):
            app.calculate({"project": project, "workflow": {"id": "other", "version": 1}})

    def test_static_and_observed(self) -> None:
        """Static validation must never evaluate a case, observed validation respects focus."""
        registry = builtin_workflow_registry()
        app = WorkflowApplication(registry)
        project = registry.list_presets("equipment_bay")[0]["default_project"]
        request = {"project": project, "single_case_only": True,
                   "scenario_id": project["scenario_sets"][0]["scenarios"][0]["id"]}
        with patch.object(EquipmentBayRun, "execute_case", autospec=True) as execute:
            self.assertTrue(app.plan({**request, "validation_mode": "static"})["valid"])
            execute.assert_not_called()
            app.plan({**request, "validation_mode": "observed"})
            execute.assert_called_once()
        with self.assertRaisesRegex(InputError, "validation_mode"):
            app.plan({**request, "validation_mode": "unsupported"})

    def test_domain_isolation(self) -> None:
        """The second domain can be listed without any vocabulary from the first."""
        source = Path("temperature_load/workbench")
        public = json.dumps(builtin_workflow_registry().catalog("equipment_bay"), ensure_ascii=False)
        for value in [public, *(file.read_text(encoding="utf-8") for file in source.glob("*.py"))]:
            self.assertNotRegex(value, r"aircraft|cockpit|cabin|座舱|驾驶舱|客舱")

    def test_unavailable_optional_profile(self) -> None:
        """Keep fixed workflows discoverable and report the missing optional module explicitly."""
        registry = builtin_workflow_registry()
        identity = {"domain_id": "thermal_cabin", "workflow_id": "parametric-cabin"}
        with patch("temperature_load.domains.thermal_cabin.pack.parametric_available", return_value=False):
            manifest = registry.describe(**identity)
            self.assertTrue(manifest["diagnostics"])
            self.assertFalse(manifest["presets"])
            with self.assertRaisesRegex(InputError, "parametric_cabin_v1"):
                registry.get(**identity).compile({"physics_profile": "parametric_cabin_v1"}, {})
            self.assertTrue(registry.list_presets("equipment_bay"))

    def test_parametric_4stage_workflow_and_legacy_single_node_compat(self) -> None:
        """v3 parametric presets project a 3-stage 7-module dual-root DAG while preserving legacy 1-node JSON compatibility."""
        app = WorkflowApplication(builtin_workflow_registry())
        catalog = app.catalog({})
        airliner = next(p for p in catalog["presets"] if p["id"] == "preset:airliner-78")
        self.assertEqual(airliner["domain_title"], "座舱热载荷")
        self.assertEqual(len(airliner["workflow"]["nodes"]), 7)
        self.assertEqual(len(airliner["view_projection"]["stages"]), 3)
        self.assertEqual(len(airliner["view_projection"]["modules"]), 7)

        first_case_id = airliner["default_project"]["scenario_sets"][0]["scenarios"][0]["id"]
        result = app.calculate({"project": airliner["default_project"], "scenario_id": first_case_id, "single_case_only": True})
        case = result["cases"][0]
        for key in ("outer_temp_c", "net_area_m2", "wall_w", "floor_bulkhead_w", "glazing_solar_w", "internal_w", "total_w"):
            self.assertIn(key, case)
        self.assertAlmostEqual(
            case["wall_w"] + case["floor_bulkhead_w"] + case["glazing_solar_w"] + case["internal_w"],
            case["total_w"],
            places=6,
        )
        for node_id in ("geometry", "boundary", "wall", "floor_bulkhead", "glazing_solar", "internal", "balance"):
            self.assertIn(node_id, case["node_traces"])

        # Legacy 1-node thermal.parametric project continues calculating identically.
        legacy_project = {
            **airliner["default_project"],
            "workflow": {"id": "parametric-cabin", "version": 1, "nodes": [{"id": "balance", "type": "thermal.parametric"}], "edges": [], "strategies": {}},
        }
        legacy_result = app.calculate({"project": legacy_project, "scenario_id": first_case_id, "single_case_only": True})
        self.assertAlmostEqual(legacy_result["cases"][0]["total_w"], case["total_w"], places=6)

        # P1-1: Reject disconnected or cyclic 6-node graphs; normalize shuffled node order into canonical stage order.
        bad_disconnected = {**airliner["default_project"], "workflow": {**airliner["default_project"]["workflow"], "edges": []}}
        with self.assertRaisesRegex(InputError, "DAG"):
            app.plan({"project": bad_disconnected})
        bad_cyclic = {
            **airliner["default_project"],
            "workflow": {
                **airliner["default_project"]["workflow"],
                "edges": [*airliner["default_project"]["workflow"]["edges"], {"from": "balance", "to": "boundary"}],
            },
        }
        with self.assertRaisesRegex(InputError, "DAG"):
            app.plan({"project": bad_cyclic})
        shuffled = {
            **airliner["default_project"],
            "workflow": {
                **airliner["default_project"]["workflow"],
                "nodes": list(reversed(airliner["default_project"]["workflow"]["nodes"])),
            },
        }
        plan_out = app.plan({"project": shuffled})
        self.assertEqual(plan_out["execution_order"], ["geometry", "boundary", "wall", "floor_bulkhead", "glazing_solar", "internal", "balance"])

        # P1-2 & P1-3: Reject dangling floor segment_id and verify net_area_m2 reports exact net skin area (< opaque area with ribs).
        self.assertLess(case["net_area_m2"], sum(r["area_m2"] for r in case["physical_outputs"]["segments"].values()))
        bad_floor_model = {
            **airliner["default_project"]["model"],
            "floors": [{**airliner["default_project"]["model"]["floors"][0], "segment_id": "missing_segment"}],
        }
        with self.assertRaisesRegex(InputError, "unknown segment"):
            app.calculate({"project": {**airliner["default_project"], "model": bad_floor_model}, "scenario_id": first_case_id, "single_case_only": True})
