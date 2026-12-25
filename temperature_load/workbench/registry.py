"""Index isolated domain packs by their complete, versioned identities."""

from __future__ import annotations

from dataclasses import asdict
from typing import TYPE_CHECKING

from ..project_io import InputError
from ..workflow_privacy import redact
from .contracts import DomainIdentity, DomainPack, Row

if TYPE_CHECKING:
    from ..workflow import NodeRegistry, StrategyRegistry


class WorkflowRegistry:
    """Keep registrations local to one server or CLI invocation."""

    def __init__(self) -> None:
        """Initialize an empty catalog with explicit legacy format mappings."""
        self._packs: dict[DomainIdentity, DomainPack] = {}
        self._legacy: dict[tuple[int, str | None], DomainIdentity] = {}

    def register_domain(self, pack: DomainPack) -> None:
        """Reject duplicate workflow revisions and ambiguous legacy aliases."""
        key = pack.identity
        if key in self._packs:
            raise InputError(f"Duplicate workflow {key!r}")
        aliases = getattr(pack, "legacy_aliases", ())
        if any(alias in self._legacy for alias in aliases):
            raise InputError(f"Duplicate legacy mapping for {key!r}")
        self._packs[key] = pack
        self._legacy.update(dict.fromkeys(aliases, key))

    def get(self, domain_id: str, workflow_id: str, version: int | None = None) -> DomainPack:
        """Select the exact revision, or the latest for catalog browsing."""
        if version is None:
            versions = [key.version for key in self._packs
                        if (key.domain_id, key.workflow_id) == (domain_id, workflow_id)]
            if not versions:
                raise InputError(f"Unknown workflow {domain_id!r}/{workflow_id!r}")
            version = max(versions)
        key = DomainIdentity(domain_id, workflow_id, version)
        if key not in self._packs:
            raise InputError(f"Unknown workflow {key!r}")
        return self._packs[key]

    def resolve_project(self, project: Row) -> DomainPack:
        """Resolve persisted identities without falling back from an unknown v3 domain."""
        if not isinstance(project, dict):
            raise InputError("project must be an object")
        schema = project.get("schema_version")
        graph = project.get("workflow", {})
        if not isinstance(graph, dict) or type(schema) is not int:
            raise InputError("Expected workflow object and integer schema_version")
        if schema == 3:
            if "version" not in graph or graph["version"] is None:
                raise InputError("workflow.version is required")
            return self.get(project.get("domain_id"), graph.get("id"), graph["version"])
        alias = (schema, graph.get("id") if schema != 1 else None)
        if schema != 1 and not isinstance(graph.get("id"), str):
            raise InputError("workflow.id must be a string")
        if alias not in self._legacy:
            raise InputError(f"Unknown legacy project {alias!r}")
        key = self._legacy[alias]
        if schema != 1 and (type(graph.get("version")) is not int or graph.get("version") != key.version):
            raise InputError(f"Unsupported workflow.version {graph.get('version')!r}")
        return self._packs[key]

    def resolve_result(self, result: Row) -> DomainPack:
        """Route saved results by their own identity, including pre-domain exports."""
        if "domain_id" in result:
            return self.get(result["domain_id"], result["workflow_id"], result["workflow_version"])
        return self.resolve_project({"schema_version": 2, "workflow": {
            "id": result["workflow_id"], "version": result["workflow_version"]}})

    def describe(self, domain_id: str, workflow_id: str, version: int | None = None) -> Row:
        """Publish only redacted metadata from the requested domain."""
        pack = self.get(domain_id, workflow_id, version)
        manifest = redact({**pack.describe(), **asdict(pack.identity), "title": pack.title})
        for preset in manifest.get("presets", []):
            # Aircraft visibility is opt-in, including for older plugins.
            preset.setdefault("catalog_role", "internal_fixture")
        return manifest

    def list_domains(self) -> list[Row]:
        """Group revision manifests by domain in registration order."""
        domains: dict[str, Row] = {}
        for key, pack in self._packs.items():
            domain = domains.setdefault(key.domain_id, {"id": key.domain_id, "domain_id": key.domain_id,
                                                         "title": pack.title, "workflows": []})
            domain["workflows"].append(asdict(key))
        return list(domains.values())

    def catalog(self, domain_id: str | None = None) -> Row:
        """Expose self-contained presets and a per-workflow manifest without identifier collisions."""
        domains = [d for d in self.list_domains() if domain_id is None or d["id"] == domain_id]
        if not domains:
            raise InputError(f"Unknown domain {domain_id!r}")
        presets: list[Row] = []
        views: dict[str, Row] = {}
        entities: dict[str, list[Row]] = {}
        nodes: list[Row] = []
        for domain in domains:
            manifests = []
            for key in domain["workflows"]:
                desc = self.describe(**key)
                for preset in desc.pop("presets", []):
                    presets.append({**desc, **key, "domain_title": domain["title"], **preset})
                manifests.append(desc)
            # Individual revision manifests remain authoritative for conflicting schemas.
            domain.update(manifests[0], workflows=manifests)
            domain["node_catalog"] = list({node["type"]: node for manifest in manifests
                                            for node in manifest["node_catalog"]}.values())
            domain["entity_schemas"] = list({table["id"]: table for manifest in manifests
                                              for table in manifest["entity_schemas"]}.values())
            domain["preset_ids"] = [p["id"] for p in presets if p["domain_id"] == domain["id"]]
            views[domain["id"]] = domain["view_projection"]
            entities[domain["id"]] = domain["entity_schemas"]
            nodes.extend({**node, "domain_id": domain["id"]} for node in domain["node_catalog"])
        return {"api_version": 5, "domains": domains, "presets": presets, "node_catalog": nodes,
                "view_projection": views, "entity_schemas": entities}

    def list_presets(self, domain_id: str | None = None) -> list[Row]:
        """List fresh, independently editable preset projects."""
        return self.catalog(domain_id)["presets"]


def builtin_workflow_registry(node_registry: NodeRegistry | None = None,
                              strategy_registry: StrategyRegistry | None = None) -> WorkflowRegistry:
    """Compose a fresh registry, optionally sharing legacy plugin instances."""
    from ..domains import register_builtins

    registry = WorkflowRegistry()
    register_builtins(registry, node_registry, strategy_registry)
    return registry
