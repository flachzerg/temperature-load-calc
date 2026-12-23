"""Serve the offline browser workspace and its same-origin calculation API."""

import errno
import json
import socket
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Timer
from typing import Any
from urllib.parse import urlsplit
from webbrowser import open_new_tab

from .application import attach_scenarios, attach_solar_profile, calculate_batch, export_file
from .formula import mathml, split_equation_lines
from .custom_nodes import NodeInputError
from .project_io import DEMO_PATH, PROJECT_SCHEMA, InputError, load_project, parse_json, validate_project
from .workflow import builtin_node_registry, builtin_strategy_registry, load_plugin_module
from .workflow_application import calculate_workflow, select_export_scope, workflow_plan, workflow_trace
from .workflow_io import PROJECT_V2_SCHEMA, effective_workflow, workflow_catalog
from .workflow_report import generate_workflow_csv, generate_workflow_docx, generate_workflow_html, generate_workflow_json
from .workflow_runtime import WorkflowRunStore, compact_workflow_result
from .workflow_privacy import mask_error_payload, redact
from .workflow_parameters import (
    export_parameters_csv, export_parameters_json, import_parameters_csv, import_parameters_json,
)

WEB_ROOT = Path(__file__).with_name("web") / "dist"
STATIC_FILES = {
    "/": ("index.html", "text/html; charset=utf-8"),
    "/assets/workbench.css": ("assets/workbench.css", "text/css; charset=utf-8"),
    "/assets/workbench.js": ("assets/workbench.js", "text/javascript; charset=utf-8"),
}
RUN_CACHE = WorkflowRunStore(max_runs=16)
RUN_STORE = RUN_CACHE
PREVIEW_CACHE = WorkflowRunStore(max_runs=16, prefix="preview-")


def cached_result(run_id: str) -> dict:
    """Read a preview or a retained batch without changing the other cache's recency."""
    store = PREVIEW_CACHE if run_id.startswith("preview-") else RUN_STORE
    return store.get(run_id).result


def browser_formulas(result: dict[str, Any]) -> dict[str, list[dict[str, str]]]:
    """Return separate MathML relationships and readable substitution notes."""
    steps = [
        step
        for case in result["cases"]
        for zone in case["zones"]
        for step in zone["steps"]
    ]
    symbolic = {step["formula"] for step in steps}
    expressions = {
        expression
        for step in steps
        for expression in (step["formula"], step["substitution"])
        if expression
    }
    return {
        expression: [
            {"mathml": mathml(line)} if expression in symbolic or not "\u3400" <= line[0] <= "\u9fff"
            else {"text": line}
            for line in split_equation_lines(expression)
        ]
        for expression in sorted(expressions)
    }


class WorkbenchHandler(BaseHTTPRequestHandler):
    """Handle loopback requests using the same operations as the CLI."""

    def respond(
        self, status: int, kind: str, data: bytes, download: str | None = None
    ) -> None:
        """Write an explicit media type, content length and optional attachment."""
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        if download:
            self.send_header("Content-Disposition", f'attachment; filename="{download}"')
        self.end_headers()
        self.wfile.write(data)

    def respond_json(self, status: int, value: Any) -> None:
        """Respond with the versioned JSON encoding used by the command line."""
        content = json.dumps(value, allow_nan=False, ensure_ascii=False, separators=(",", ":"))
        self.respond(status, "application/json; charset=utf-8", content.encode("utf-8"))

    def is_local(self) -> bool:
        """Limit the web workbench to its loopback host and same-origin requests."""
        valid_hosts = {f"127.0.0.1:{self.server.server_port}", f"localhost:{self.server.server_port}"}
        host = self.headers.get("Host")
        origin = self.headers.get("Origin")
        return host in valid_hosts and (origin is None or origin == f"http://{host}")

    def registries(self) -> tuple[Any | None, Any | None]:
        """Return server-attached registries, rebuilding them if tests assign workflow_plugins directly."""
        nodes = getattr(self.server, "node_registry", None)
        strategies = getattr(self.server, "strategy_registry", None)
        plugins = getattr(self.server, "workflow_plugins", None) or []
        if nodes is not None and strategies is not None:
            return nodes, strategies
        if not plugins:
            return None, None
        cache_key = tuple((p.get("module"), p.get("path"), p.get("sha256")) for p in plugins if isinstance(p, dict))
        if getattr(self.server, "_plugin_registry_key", None) != cache_key:
            nodes = builtin_node_registry()
            strategies = builtin_strategy_registry()
            for record in plugins:
                target = record.get("module") or record.get("path")
                if target:
                    load_plugin_module(str(target), nodes, strategies)
            self.server._plugin_registry_key = cache_key
            self.server._plugin_node_registry = nodes
            self.server._plugin_strategy_registry = strategies
        return self.server._plugin_node_registry, self.server._plugin_strategy_registry

    def do_GET(self) -> None:
        """Serve the workbench, schema and example."""
        if not self.is_local():
            self.respond_json(403, {"error": "Use the local workbench address."})
            return
        path = urlsplit(self.path).path
        if path == "/api/schema":
            self.respond_json(200, PROJECT_SCHEMA)
        elif path == "/api/schema/v2":
            self.respond_json(200, PROJECT_V2_SCHEMA)
        elif path == "/api/workflows":
            nodes, strategies = self.registries()
            catalog = workflow_catalog(nodes, strategies)
            catalog["plugins"] = getattr(self.server, "workflow_plugins", [])
            # Catalog paths are schema addresses generated from the public preset.
            parameters = catalog.pop("parameter_catalog")
            self.respond_json(200, {**redact(catalog), "api_version": 4, "parameter_catalog": parameters})
        elif path == "/api/example":
            self.respond(200, "application/json; charset=utf-8", DEMO_PATH.read_bytes())
        elif path in STATIC_FILES:
            file, kind = STATIC_FILES[path]
            self.respond(200, kind, (WEB_ROOT / file).read_bytes())
        else:
            self.respond_json(404, {"error": "Unknown route."})

    def request_json(self) -> dict[str, Any]:
        """Read an application/json body with a bounded byte size."""
        if self.headers.get_content_type() != "application/json":
            raise InputError("Expected Content-Type application/json")
        length = self.headers.get("Content-Length", "")
        if not length.isascii() or not length.isdigit() or not 0 < int(length) <= 12 * 1024 * 1024:
            raise InputError(f"Invalid Content-Length: {length!r}")
        payload = parse_json(self.rfile.read(int(length)).decode("utf-8"))
        if not isinstance(payload, dict):
            raise InputError("Expected a JSON object")
        return payload

    def do_POST(self) -> None:
        """Validate, import or run a selected version, with optional download."""

        if not self.is_local():
            self.respond_json(403, {"error": "Use the local workbench address."})
            return
        path = urlsplit(self.path).path
        if path not in {"/api/open", "/api/validate", "/api/calculate", "/api/import", "/api/import-solar", "/api/export",
                        "/api/workflow/parameters/export", "/api/workflow/parameters/import",
                        "/api/workflow/validate", "/api/workflow/plan", "/api/workflow/calculate", "/api/workflow/trace", "/api/workflow/export"}:
            self.respond_json(404, {"error": "Unknown route."})
            return
        data: dict[str, Any] = {}
        try:
            data = self.request_json()
            if path == "/api/open":
                if not isinstance(data.get("text"), str):
                    raise InputError("Project import expects a JSON text field named text")
                nodes, _ = self.registries()
                self.respond_json(200, {"project": load_project(data["text"], node_registry=nodes)})
                return
            project = data.get("project")
            if path.startswith("/api/workflow/parameters/"):
                if not isinstance(project, dict) or project.get("schema_version") != 2:
                    raise InputError("参数表需要 v2 工程")
                workflow = data.get("workflow", project.get("workflow"))
                if not isinstance(workflow, dict) or workflow.get("id") != "handoff-cabin-20261220":
                    raise InputError("参数表仅支持座舱结构工作流")
                kind = data.get("format")
                if kind not in ("csv", "json"):
                    raise InputError("参数表 format 必须为 csv 或 json")
                if path.endswith("/export"):
                    export = export_parameters_csv if kind == "csv" else export_parameters_json
                    media = "text/csv" if kind == "csv" else "application/json"
                    self.respond(200, media + "; charset=utf-8", export(project, workflow).encode("utf-8"),
                                 download="thermal-parameters." + kind)
                else:
                    read = import_parameters_csv if kind == "csv" else import_parameters_json
                    updated, graph = read(project, workflow, data.get("text"))
                    self.respond_json(200, {"project": updated, "workflow": graph})
                return
            if path in {"/api/workflow/validate", "/api/workflow/plan", "/api/workflow/calculate"}:
                if not isinstance(project, dict):
                    raise InputError("工作流请求需要 project 工程对象")
                nodes, strategies = self.registries()
                workflow = data.get("workflow")
                if workflow is None:
                    workflow = effective_workflow(project, node_registry=nodes)
                if not isinstance(workflow, dict):
                    raise InputError("workflow 必须为对象")
                single = data.get("single_case_only", False)
                if type(single) is not bool:
                    raise InputError("single_case_only 必须为布尔值")
                scope = data.get("scenario_set_id"), data.get("scenario_id")
                comparison_enabled = data.get("comparison_enabled")
                if comparison_enabled is not None and type(comparison_enabled) is not bool:
                    raise InputError("comparison_enabled 必须为布尔值")
                if path == "/api/workflow/calculate":
                    result = calculate_workflow(
                        project, workflow, *scope, data.get("compare_strategies"),
                        single_case_only=single, comparison_enabled=comparison_enabled,
                        node_registry=nodes, strategy_registry=strategies,
                    )
                    store = PREVIEW_CACHE if single else RUN_STORE
                    run_id = store.put(project, workflow, result, transfer=True)
                    self.respond_json(200, compact_workflow_result(result, run_id))
                else:
                    report = workflow_plan(
                        project, workflow, *scope, single_case_only=single,
                        compare_strategies=data.get("compare_strategies"),
                        comparison_enabled=comparison_enabled,
                        node_registry=nodes, strategy_registry=strategies,
                    )
                    if path == "/api/workflow/validate":
                        report.pop("plan")
                    self.respond_json(200, redact(report))
                return
            if path == "/api/workflow/trace":
                if data.get("run_id") is not None:
                    result = cached_result(str(data["run_id"]))
                elif isinstance(data.get("result"), dict):
                    result = redact(data["result"])
                elif isinstance(data.get("project"), dict):
                    project_for_trace = data["project"]
                    nodes, strategies = self.registries()
                    workflow_for_trace = data.get("workflow") or effective_workflow(project_for_trace, node_registry=nodes)
                    result = calculate_workflow(
                        project_for_trace, workflow_for_trace, data.get("scenario_set_id"), data.get("scenario_id"),
                        node_registry=nodes, strategy_registry=strategies,
                    )
                else:
                    raise InputError("workflow trace expects run_id or project")
                node_id = data.get("node_id")
                if not isinstance(node_id, str):
                    raise InputError("workflow trace expects node_id")
                self.respond_json(200, workflow_trace(result, node_id, data.get("scenario_id")))
                return
            if path == "/api/workflow/export":
                if data.get("run_id") is not None:
                    result = cached_result(str(data["run_id"]))
                elif isinstance(data.get("result"), dict):
                    result = redact(data["result"])
                elif isinstance(data.get("project"), dict):
                    project_for_export = data["project"]
                    nodes, strategies = self.registries()
                    workflow_for_export = data.get("workflow") or effective_workflow(project_for_export, node_registry=nodes)
                    result = calculate_workflow(
                        project_for_export, workflow_for_export, data.get("scenario_set_id"),
                        data.get("scenario_id") if data.get("scope") != "envelope" else None,
                        node_registry=nodes, strategy_registry=strategies,
                    )
                else:
                    raise InputError("workflow export expects run_id or project")
                kind = data.get("format", data.get("kind", ""))
                result = select_export_scope(result, data.get("scope"), data.get("scenario_id"),
                                             data.get("representative_scenario_id"))
                names = {
                    "docx": ("thermal-load-report.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", generate_workflow_docx),
                    "html": ("thermal-load-calculation.html", "text/html; charset=utf-8", generate_workflow_html),
                    "csv": ("thermal-load-results.csv", "text/csv; charset=utf-8", generate_workflow_csv),
                    "json": ("workflow-result.json", "application/json; charset=utf-8", generate_workflow_json),
                }
                if kind not in names:
                    raise InputError(f"Unknown workflow export format {kind!r}")
                name, media, renderer = names[kind]
                content = renderer(result)
                self.respond(200, media, content, download=name)
                return
            if path == "/api/validate":
                validate_project(project)
                self.respond_json(200, {"valid": True})
                return
            if path == "/api/import":
                fields = ("csv", "scenario_set_id", "name", "source")
                if any(not isinstance(data.get(field), str) for field in fields):
                    raise InputError("CSV import expects text fields csv, scenario_set_id, name and source")
                base = data.get("base_scenario_set_id")
                if base is not None and not isinstance(base, str):
                    raise InputError(f"Invalid base_scenario_set_id: {base!r}")
                imported = attach_scenarios(
                    project, data["csv"], data["scenario_set_id"], data["name"], data["source"], base,
                )
                self.respond_json(200, {"project": imported})
                return
            set_id = data.get("scenario_set_id")
            if set_id is not None and not isinstance(set_id, str):
                raise InputError(f"Invalid scenario_set_id: {set_id!r}")
            if path == "/api/import-solar":
                fields = ("csv", "profile_id", "source", "altitude_basis")
                if any(not isinstance(data.get(field), str) for field in fields):
                    raise InputError("Solar CSV import expects csv, profile_id, source and altitude_basis")
                imported = attach_solar_profile(
                    project, data["csv"], data["profile_id"], data["source"], data["altitude_basis"], set_id,
                )
                self.respond_json(200, {"project": imported})
                return
            result = calculate_batch(project, set_id)
            if path == "/api/calculate":
                self.respond_json(200, {**result, "formulas": browser_formulas(result)})
                return
            name, kind, content = export_file(project, result, data.get("kind", ""))
            self.respond(200, kind, content, download=name)
        except (KeyError, TypeError, ValueError, ArithmeticError, RecursionError) as error:
            response = {"error": str(error), "detail": type(error).__name__, "errors": [str(error)]}
            if isinstance(error, NodeInputError):
                response.update(node_id=error.node_id, scenario_id=error.scenario_id, port=error.port)
            wf_ctx = data.get("workflow") if isinstance(data.get("workflow"), dict) else (
                data["project"].get("workflow") if isinstance(data.get("project"), dict) else None
            )
            self.respond_json(422, mask_error_payload(response, wf_ctx))


class ExclusiveThreadingHTTPServer(ThreadingHTTPServer):
    """Reserve one loopback address exclusively, including on Windows."""

    allow_reuse_address = False

    def server_bind(self) -> None:
        """Set Windows exclusivity before binding and explain explicit port conflicts."""
        if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        port = self.server_address[1]
        try:
            super().server_bind()
        except OSError as error:
            code = getattr(error, "winerror", None) or error.errno
            if not port or code not in (errno.EADDRINUSE, 10048, 10013):
                raise
            raise OSError(error.errno, f"端口 {port} 已被占用或保留，无法启动工作台。{error}") from error


def _bind_server(port: int) -> ExclusiveThreadingHTTPServer:
    """Bind exactly the requested port, leaving allocation to the OS only for zero."""
    return ExclusiveThreadingHTTPServer(("127.0.0.1", port), WorkbenchHandler)


def serve(port: int, browser: bool = True, plugin_modules: list[str] | None = None) -> None:
    """Start the loopback workbench and optionally open it in the default browser."""
    if not all((WEB_ROOT / asset).is_file() for asset, _ in STATIC_FILES.values()):
        raise InputError("Frontend build is missing. In frontend/, run pnpm install, then pnpm run build.")
    with _bind_server(port) as server:
        nodes = builtin_node_registry()
        strategies = builtin_strategy_registry()
        server.workflow_plugins = [load_plugin_module(module, nodes, strategies) for module in (plugin_modules or [])]
        server.node_registry = nodes
        server.strategy_registry = strategies
        url = f"http://127.0.0.1:{server.server_port}/"
        print(url, flush=True)
        if browser:
            Timer(0.25, open_new_tab, args=(url,)).start()
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            return
