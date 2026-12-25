"""Check structured editor addressing and privacy-safe strategy serialization."""

import unittest

from temperature_load.project_io import InputError
from temperature_load.workbench.bindings import read_binding, validate_binding, write_binding
from temperature_load.workbench import builtin_workflow_registry
from temperature_load.workflow import StrategyRegistry, builtin_strategy_registry
from temperature_load.workflow_application import handoff_workflow
from temperature_load.workflow_privacy import redact


class SchemaPrivacyTests(unittest.TestCase):
    """Verify metadata survives the actual recursive redactor."""

    def test_companion_fields(self) -> None:
        """Every built-in companion writes to the storage used by the engine."""
        expected = {"direct_projection": {"azimuth_deg", "elevation_deg"},
                    "prescribed": {"skin_c"}, "fixed_h": {"fixed_gap_h_w_m2_k"}}
        graph = handoff_workflow()
        for spec in builtin_strategy_registry().catalog():
            if spec.strategy_id not in expected:
                continue
            schema = spec.params_schema
            self.assertEqual(redact(schema), schema)
            fields = schema["fields"]
            self.assertEqual(expected.pop(spec.strategy_id), {f["name"] for f in fields})
            for field in fields:
                binding = field["binding"]
                self.assertNotIn("path", binding)
                self.assertIsNone(read_binding(binding, {}, graph))
                write_binding(binding, {}, graph, 23.5)
                self.assertEqual(read_binding(binding, {}, graph), 23.5)
                self.assertLess(field["min"], field["max"])
        self.assertFalse(expected)

    def test_refuse_traversal_and_reserved_identifiers(self) -> None:
        """Treat fields as keys and reject prototype pollution including nested owners."""
        base = {"field": "value", "scope": "model"}
        for change in ({"scope": "project"}, {"path": "object"}, {"field": "a.b"}, {"field": "a[1]"},
                       {"field": "__proto__"}, {"owner_type": "a.constructor"}, {"owner_type": "prototype"}):
            with self.subTest(change=change), self.assertRaises(InputError):
                validate_binding({**base, **change})

    def test_collection_and_strategy_ownership(self) -> None:
        """Write only the chosen row or strategy owner and keep siblings independent."""
        graph, row = {}, {"id": "station-17"}
        for scope in ("entity", "scenario"):
            write_binding({"scope": scope, "field": "value"}, {}, graph, scope, row)
            self.assertEqual(row["value"], scope)
        binding = {"scope": "strategy_parameters", "owner_type": "test.method", "field": "value"}
        write_binding(binding, {}, graph, 17)
        self.assertEqual(graph, {"strategy_parameters": {"test.method": {"value": 17}}})

    def test_all_public_bindings_survive_redaction(self) -> None:
        """Cover both strategy slots and converted scalar and table metadata in API v5."""
        for preset in builtin_workflow_registry().list_presets():
            fields = list(preset.get("model_fields", []))
            for table in preset["entity_schemas"]:
                fields.extend(table["fields"])
            for node in preset["node_catalog"]:
                for slot in node["strategy_slots"]:
                    for strategy in slot["strategies"]:
                        fields.extend(strategy["params_schema"].get("fields", []))
            parameters = preset.get("parameter_catalog", {})
            fields.extend(parameters.get("scalar_items", []))
            for table in parameters.get("table_schemas", {}).values():
                for row in table["rows"]:
                    fields.extend(row["items"])
            for entry in fields:
                self.assertNotIn("path", entry)
                binding = entry["binding"]
                self.assertEqual(validate_binding(binding).to_dict(), binding)
                self.assertEqual(redact(binding), binding)

    def test_plugin_cannot_register_unsafe_binding(self) -> None:
        """Reject unsafe declarations before they can reach a browser."""
        unsafe = {"scope": "model", "field": "prototype"}
        with self.assertRaises(InputError):
            StrategyRegistry().register("extension", "unsafe", "Unsafe", abs,
                                        params_schema={"fields": [{"binding": unsafe}]})

    def test_equipment_bay_private_config_and_device_redacted_end_to_end(self) -> None:
        """Private wall config values and private device IDs must not leak into traces or snapshots."""
        import json
        from copy import deepcopy

        registry = builtin_workflow_registry()
        preset = next(item for item in registry.list_presets() if item["domain_id"] == "equipment_bay")
        project = deepcopy(preset["default_project"])
        workflow = deepcopy(project["workflow"])
        workflow["strategies"]["wall.transfer"] = "specified_u"
        wall = next(node for node in workflow["nodes"] if node["type"] == "bay.wall")
        wall["config"] = {"visibility": "internal", "u_w_m2_k": 7.654321}
        project["model"]["devices"][0]["id"] = "secret_lidar_unit"
        project["model"]["devices"][0]["visibility"] = "local"
        project["workflow"] = workflow

        pack = registry.resolve_project(project)
        result = pack.compile(project, workflow).calculate(scenario_id="hot", single_case_only=True)
        serialized = json.dumps(result, ensure_ascii=False)
        self.assertNotIn("7.654321", serialized)
        self.assertNotIn("secret_lidar_unit", serialized)
        self.assertNotIn("u_w_m2_k", result["cases"][0])
        self.assertEqual(result["report_snapshot"].get("redacted_device_count"), 1)
