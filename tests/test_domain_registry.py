"""Verify revision-aware registration, plugin discovery and validation modes."""

import json
import unittest
from pathlib import Path
from unittest.mock import patch

from temperature_load.domains.equipment_bay.model import EquipmentBayRun
from temperature_load.domains.equipment_bay.pack import EquipmentBayPack
from temperature_load.project_io import InputError
from temperature_load.workbench import CompiledRun, DomainIdentity, DomainPack, WorkflowRegistry, builtin_workflow_registry
from temperature_load.workbench.application import WorkflowApplication
from temperature_load.workflow import builtin_node_registry, builtin_strategy_registry, load_plugin_module


class RegistryTests(unittest.TestCase):
    """Exercise registration independently of server globals."""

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
