"""Verify v1 compatibility and conservative v2 project migration."""

import unittest
from copy import deepcopy

from temperature_load.compat import legacy_workflow, migrate_project
from temperature_load.project_io import DEMO_PATH, InputError, load_project
from temperature_load.workflow_io import validate_v2_project


class WorkflowIOTests(unittest.TestCase):
    """Pin the explicit migration and read-only compatibility boundaries."""

    def setUp(self) -> None:
        """Load the public v1 project fixture."""
        self.project = load_project(DEMO_PATH)

    def test_v1_defaults_to_read_only_legacy_workflow(self) -> None:
        """A v1 project is wrapped without inferring geometry or area semantics."""
        workflow = legacy_workflow(self.project)
        self.assertEqual("legacy-v1-compat", workflow["id"])
        self.assertEqual("compat.legacy_v1", workflow["nodes"][0]["type"])
        self.assertEqual("read_only", workflow["nodes"][0]["mode"])

    def test_migration_requires_area_basis_and_profile(self) -> None:
        """Migration rejects ambiguous wall area and generic fin conversion."""
        with self.assertRaisesRegex(InputError, "area_basis"):
            migrate_project(self.project)
        with self.assertRaisesRegex(InputError, "migration_profile"):
            migrate_project(self.project, area_basis="gross_wall_v1")

    def test_migration_records_explicit_audit_and_validates_v2(self) -> None:
        """An explicit migration produces a v2 project with an auditable adapter."""
        migrated = migrate_project(
            self.project, area_basis="gross_wall_v1", migration_profile="legacy-v1-read-only"
        )
        self.assertEqual(2, migrated["schema_version"])
        self.assertEqual("gross_wall_v1", migrated["migration"]["area_basis"])
        self.assertEqual("legacy-v1-read-only", migrated["migration"]["profile"])
        self.assertEqual("legacy-v1-compat", migrated["workflow"]["id"])
        self.assertEqual(migrated, validate_v2_project(migrated))

    def test_v2_validation_rejects_temperature_contract_errors(self) -> None:
        """The project validator delegates workflow port checking to the registry."""
        migrated = migrate_project(
            self.project, area_basis="gross_wall_v1", migration_profile="legacy-v1-read-only"
        )
        broken = deepcopy(migrated)
        broken["workflow"]["nodes"].append({"id": "bad", "type": "unknown.node"})
        with self.assertRaisesRegex(InputError, "unknown.node"):
            validate_v2_project(broken)


if __name__ == "__main__":
    unittest.main()
