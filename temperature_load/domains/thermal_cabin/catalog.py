"""Domain-owned compatibility catalog and editable table exchange."""

from ...project_io import InputError
from ...workbench.contracts import Download, FieldBinding, Row
from ...workbench.exports import MEDIA
from ...workflow import NodeRegistry, StrategyRegistry
from ...workflow_application import HANDOFF_WORKFLOW_ID
from ...workflow_io import catalog_text, workflow_catalog
from ...workflow_parameters import (
    export_parameters_csv, export_parameters_json, import_parameters_csv, import_parameters_json,
)
from .compatibility import HANDOFF, legacy_project
from .projection import view_projection


def structured_parameters(catalog: Row) -> Row:
    """Convert trusted v4 logical addresses to safe owner and field metadata for v5."""
    for item in catalog["scalar_items"]:
        root, *owners, name = item.pop("path").split(".")
        if root == "workflow":
            if owners[0] == "solver":
                binding = FieldBinding("workflow_solver", name)
            else:
                binding = FieldBinding("node_config", name, item["owner_node_type"])
        else:
            binding = FieldBinding("model", name, ".".join(owners) or None)
        item["binding"] = binding.to_dict()
    for table in catalog["table_schemas"].values():
        for row in table["rows"]:
            for item in row["items"]:
                item.pop("path")
                item["binding"] = FieldBinding("entity", item["column"], table["id"]).to_dict()
    return catalog


def historical_catalog(workflow_id: str, nodes: NodeRegistry | None, strategies: StrategyRegistry | None) -> Row:
    """Retain the existing editor preset while publishing structured v5 metadata."""
    catalog = workflow_catalog(nodes, strategies)
    preset = next(item for item in catalog["presets"] if item["id"] == workflow_id)
    preset["catalog_role"] = "aircraft_baseline" if workflow_id == HANDOFF_WORKFLOW_ID else "legacy"
    # Enriched nodes share the catalog slots. Keep the v4 registry's original reference strings intact.
    for node in catalog["node_catalog"]:
        for slot in node["strategy_slots"]:
            for strategy in slot["strategies"]:
                strategy["source"] = catalog_text(strategy["source"])
    metadata = {"presets": [preset], "node_catalog": catalog["node_catalog"], "entity_schemas": [],
                "view_projection": view_projection(include_dependencies=preset["schema_version"] == 2)}
    if preset["schema_version"] == 2:
        metadata["physics_profile"] = HANDOFF
        metadata["parameter_catalog"] = structured_parameters(catalog["parameter_catalog"])
    return metadata


def historical_parameters(project: Row, workflow: Row, kind: str, text: str | None) -> Row | Download:
    """Preserve field IDs, SI scaling and the validated v2 parameter import."""
    if kind not in MEDIA or project["schema_version"] not in (2, 3):
        raise InputError("参数表需要兼容工程及 csv 或 json 格式")
    source = legacy_project(project, workflow)
    if text is None:
        export = export_parameters_csv if kind == "csv" else export_parameters_json
        return "thermal-parameters." + kind, MEDIA[kind], export(source, workflow).encode()
    read = import_parameters_csv if kind == "csv" else import_parameters_json
    updated, graph = read(source, workflow, text)
    if project["schema_version"] == 3:
        updated = {**project, "model": updated["aircraft"], "workflow": graph}
    return {"project": updated, "workflow": graph}
