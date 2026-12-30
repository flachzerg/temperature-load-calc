"""Single workflow dispatch surface shared by the CLI and HTTP transports."""

from __future__ import annotations

from ..project_io import InputError
from ..workflow_io import effective_workflow, validate_v3_envelope
from ..workflow_privacy import redact
from .contracts import DomainPack, Download, Row
from .registry import WorkflowRegistry
from .runtime import RunCache, compact_result, run_cases, trace_result


class WorkflowApplication:
    """Resolve a project or saved run once and delegate domain-specific operations."""

    def __init__(self, registry: WorkflowRegistry, cache: RunCache | None = None) -> None:
        """Bind the application to one set of explicitly loaded plugins."""
        self.registry = registry
        self.cache = cache or RunCache()

    def inputs(self, data: Row) -> tuple[DomainPack, Row, Row]:
        """Validate the project envelope and guard against graph identity substitution."""
        project = data.get("project")
        pack = self.registry.resolve_project(project)
        graph = data.get("workflow")
        if graph is None:
            graph = project.get("workflow") or effective_workflow(project, workflow_registry=self.registry)
        if not isinstance(graph, dict):
            raise InputError("workflow must be an object")
        if (graph.get("id"), graph.get("version")) != (pack.identity.workflow_id, pack.identity.version):
            raise InputError("Workflow identity does not match the selected project")
        if data.get("domain_id", pack.identity.domain_id) != pack.identity.domain_id:
            raise InputError("Requested domain does not match project")
        if project["schema_version"] == 3:
            validate_v3_envelope({**project, "workflow": graph})
        return pack, project, graph

    def catalog(self, data: Row) -> Row:
        """Describe a specific project, a workflow revision or an entire domain."""
        if "project" in data:
            pack, project, graph = self.inputs(data)
            describe = getattr(pack, "project_catalog", None)
            return redact(describe(project, graph) if describe else self.registry.describe(
                pack.identity.domain_id, pack.identity.workflow_id, pack.identity.version))
        if "workflow_id" in data:
            return self.registry.describe(data["domain_id"], data["workflow_id"], data.get("version"))
        return self.registry.catalog(data.get("domain_id"))

    def resolve(self, data: Row) -> Row:
        """Return derived editor data without allocating a calculation run."""
        pack, project, graph = self.inputs(data)
        return redact(pack.resolve(project, graph))

    @staticmethod
    def options(data: Row) -> Row:
        """Validate common selection and comparison arguments consistently."""
        for name in ("single_case_only", "comparison_enabled"):
            if name in data and type(data[name]) is not bool and not (name == "comparison_enabled" and data[name] is None):
                raise InputError(f"{name} 必须为布尔值")
        if data.get("comparison_enabled") is True and not isinstance(data.get("compare_strategies"), dict):
            raise InputError("启用策略对比时必须提供 compare_strategies")
        return {key: data[key] for key in ("scenario_set_id", "scenario_id", "single_case_only",
                                          "comparison_enabled", "compare_strategies") if key in data}

    def plan(self, data: Row, *, validate_only: bool = False) -> Row:
        """Validate without solving in static mode, or observe the requested operating points."""
        pack, project, graph = self.inputs(data)
        run = pack.compile(project, graph)
        mode = data.get("validation_mode", getattr(run, "default_validation_mode", "static"))
        if mode not in ("static", "observed"):
            raise InputError("validation_mode must be static or observed")
        report = run.plan(validation_mode=mode, **self.options(data))
        if validate_only:
            report = {key: value for key, value in report.items() if key != "plan"}
        return redact({**report, "validation_mode": mode})

    def calculate(self, data: Row, *, retain: bool = False) -> Row:
        """Return full CLI results or a compact view referencing a retained HTTP run."""
        pack, project, graph = self.inputs(data)
        options = {"single_case_only": False, **self.options(data)}
        run = pack.compile(project, graph)
        calculate = getattr(run, "calculate", None)
        result = calculate(**options) if calculate else run_cases(run, project, graph, **options)
        if not retain:
            return result
        run_id = self.cache.put(project, graph, result, options["single_case_only"])
        return getattr(pack, "compact", compact_result)(result, run_id)

    def result_with_project(self, data: Row) -> tuple[DomainPack, Row, Row | None]:
        """Resolve pack, result, and originating project snapshot when available."""
        if data.get("run_id") is not None:
            run = self.cache.get(str(data["run_id"]))
            return self.registry.resolve_project(run.project), run.result, run.project
        if isinstance(data.get("result"), dict):
            result = redact(data["result"])
            project = data.get("project") if isinstance(data.get("project"), dict) else None
            return self.registry.resolve_result(result), result, project
        if isinstance(data.get("project"), dict):
            request = dict(data)
            if data.get("scope") == "envelope":
                request.pop("scenario_id", None)
            request["single_case_only"] = request.get("scenario_id") is not None
            return self.registry.resolve_project(data["project"]), self.calculate(request), data["project"]
        raise InputError("Expected run_id, result or project")

    def result(self, data: Row) -> tuple[DomainPack, Row]:
        """Use the retained run's identity even when clients have changed projects."""
        pack, result, _ = self.result_with_project(data)
        return pack, result

    def trace(self, data: Row) -> Row:
        """Read one instance or an unambiguous type from the original result."""
        if not isinstance(data.get("node_id"), str):
            raise InputError("workflow trace expects node_id")
        pack, result = self.result(data)
        return getattr(pack, "trace", trace_result)(result, data["node_id"], data.get("scenario_id"))

    def export(self, data: Row) -> Download:
        """Select the requested scope on a copy and render it with its originating pack."""
        pack, result, project = self.result_with_project(data)
        selected = pack.select(result, data.get("scope"), data.get("scenario_id"), data.get("representative_scenario_id"))
        fmt = data.get("format", data.get("kind", ""))
        try:
            return pack.export(selected, fmt, project=project)
        except TypeError:
            return pack.export(selected, fmt)

    def parameters(self, data: Row, *, importing: bool) -> Row | Download:
        """Validate a complete edited table before returning any modified project."""
        pack, project, graph = self.inputs(data)
        text = data.get("text") if importing else None
        if importing and not isinstance(text, str):
            raise InputError("Parameter import requires text")
        result = pack.parameters(project, graph, data.get("format"), text)
        if isinstance(result, dict):
            updated_pack, updated, workflow = self.inputs(result)
            if updated_pack is not pack:
                raise InputError("Parameter import cannot change domains")
            pack.compile(updated, workflow)
        return result
