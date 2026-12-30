"""Serve the offline browser workspace and its same-origin calculation API."""

import errno
import json
import socket
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Timer
from typing import Any
from urllib.parse import parse_qs, urlsplit
from webbrowser import open_new_tab

from .application import attach_scenarios, attach_solar_profile, calculate_batch, export_file
from .formula import mathml, split_equation_lines
from .custom_nodes import NodeInputError
from .library_store import LibraryStore
from .project_io import DEMO_PATH, PROJECT_SCHEMA, InputError, load_project, parse_json, validate_project
from .workflow import builtin_node_registry, builtin_strategy_registry, load_plugin_module
from .workflow_io import PROJECT_V2_SCHEMA, PROJECT_V3_SCHEMA, workflow_catalog
from .workflow_privacy import mask_error_payload, redact
from .workbench.application import WorkflowApplication
from .workbench.registry import builtin_workflow_registry
from .workbench.runtime import RunCache

WEB_ROOT = Path(__file__).with_name("web") / "dist"
STATIC_FILES = {
    "/": ("index.html", "text/html; charset=utf-8"),
    "/assets/workbench.css": ("assets/workbench.css", "text/css; charset=utf-8"),
    "/assets/workbench.js": ("assets/workbench.js", "text/javascript; charset=utf-8"),
}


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
            registry = builtin_workflow_registry(nodes, strategies)
            for record in plugins:
                target = record.get("module") or record.get("path")
                if target:
                    load_plugin_module(str(target), nodes, strategies, registry)
            self.server._plugin_workflow_registry = registry
            self.server._plugin_registry_key = cache_key
            self.server._plugin_node_registry = nodes
            self.server._plugin_strategy_registry = strategies
        return self.server._plugin_node_registry, self.server._plugin_strategy_registry

    def application(self) -> WorkflowApplication:
        """Use a listener-local cache and the registries supplied by the current plugin set."""
        nodes, strategies = self.registries()
        registry = getattr(self.server, "workflow_registry", None)
        if registry is None and nodes is not None and nodes is getattr(self.server, "_plugin_node_registry", None):
            registry = self.server._plugin_workflow_registry
        if registry is None:
            registry = builtin_workflow_registry(nodes, strategies)
        cache = vars(self.server).setdefault("_workflow_cache", RunCache())
        return WorkflowApplication(registry, cache)

    def library(self) -> LibraryStore:
        """Return the project-local disk library store bound to this server."""
        store = getattr(self.server, "_library_store", None)
        if store is None:
            root = getattr(self.server, "library_root", None)
            store = LibraryStore(root)
            self.server._library_store = store
        return store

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
        elif path == "/api/schema/v3":
            self.respond_json(200, PROJECT_V3_SCHEMA)
        elif path == "/api/workflows":
            if parse_qs(urlsplit(self.path).query).get("api_version") == ["5"]:
                catalog = self.application().registry.catalog()
                catalog["plugins"] = redact(getattr(self.server, "workflow_plugins", []))
                self.respond_json(200, catalog)
                return
            nodes, strategies = self.registries()
            catalog = workflow_catalog(nodes, strategies)
            catalog["plugins"] = getattr(self.server, "workflow_plugins", [])
            # Catalog paths are schema addresses generated from the public preset.
            parameters = catalog.pop("parameter_catalog")
            self.respond_json(200, {**redact(catalog), "api_version": 4, "parameter_catalog": parameters})
        elif path == "/api/example":
            self.respond(200, "application/json; charset=utf-8", DEMO_PATH.read_bytes())
        elif path == "/api/system/capabilities":
            from .blueprint import detect_blender

            self.respond_json(200, {"blender": detect_blender()})
        elif path == "/api/aircraft/baselines-vnext":
            from .domains.thermal_cabin.vnext import derive_from_baseline, standard_materials
            from .domains.thermal_cabin.vnext.adapter import HANDOFF, PARAMETRIC_BASELINES

            entries: list[dict[str, Any]] = []
            baseline_specs = [
                (HANDOFF, "座舱结构基准机"),
                *((bid, title) for bid, (_, _, title) in PARAMETRIC_BASELINES.items()),
            ]
            for baseline_id, title in baseline_specs:
                proj = derive_from_baseline(baseline_id, name=title)
                proj["model"]["id"] = baseline_id
                proj["model"]["name"] = title
                entries.append({
                    "id": baseline_id,
                    "title": title,
                    "domain_id": "thermal_cabin",
                    "is_builtin": True,
                    "project": proj,
                })
            self.respond_json(200, {"baselines": entries, "materials": standard_materials()})
        elif path == "/api/library/aircraft":
            items = self.library().list_aircraft()
            self.respond_json(200, {"items": items, "count": len(items)})
        elif path.startswith("/api/library/aircraft/"):
            record_id = path.removeprefix("/api/library/aircraft/")
            try:
                record = self.library().get_aircraft(record_id)
            except InputError as error:
                self.respond_json(422, {"error": str(error)})
                return
            if record is None:
                self.respond_json(404, {"error": "Aircraft record not found."})
                return
            self.respond_json(200, record)
        elif path == "/api/library/scenarios":
            items = self.library().list_scenarios()
            self.respond_json(200, {"items": items, "count": len(items)})
        elif path.startswith("/api/library/scenarios/"):
            record_id = path.removeprefix("/api/library/scenarios/")
            try:
                record = self.library().get_scenario_pack(record_id)
            except InputError as error:
                self.respond_json(422, {"error": str(error)})
                return
            if record is None:
                self.respond_json(404, {"error": "Scenario pack not found."})
                return
            self.respond_json(200, record)
        elif path.startswith("/api/aircraft/blueprint-asset/"):
            from .blueprint.blender_generator import read_cached_asset

            rel = path.removeprefix("/api/aircraft/blueprint-asset/")
            parts = rel.split("/")
            if len(parts) != 2:
                self.respond_json(400, {"error": "Invalid blueprint asset path."})
                return
            resolved_asset = read_cached_asset(parts[0], parts[1])
            if resolved_asset is None:
                self.respond_json(404, {"error": "Blueprint asset not found."})
                return
            asset_bytes, mime = resolved_asset
            self.respond(200, mime, asset_bytes)
        elif path in STATIC_FILES:
            file, kind = STATIC_FILES[path]
            self.respond(200, kind, (WEB_ROOT / file).read_bytes())
        elif path.startswith("/assets/"):
            name = path.removeprefix("/assets/")
            assets_root = (WEB_ROOT / "assets").resolve()
            candidate = (assets_root / name).resolve()
            if (
                "/" not in name
                and "\\" not in name
                and ".." not in name
                and candidate.parent == assets_root
                and candidate.suffix in {".js", ".css"}
                and candidate.is_file()
            ):
                mime = "text/javascript; charset=utf-8" if candidate.suffix == ".js" else "text/css; charset=utf-8"
                self.respond(200, mime, candidate.read_bytes())
            else:
                self.respond_json(404, {"error": "Static asset not found."})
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
                        "/api/aircraft/blank", "/api/aircraft/derive", "/api/aircraft/resolve",
                        "/api/aircraft/frames/insert", "/api/aircraft/frames/delete",
                        "/api/aircraft/geometry-ir", "/api/aircraft/blueprint-render",
                        "/api/aircraft/scenarios/preview-skin", "/api/aircraft/scenarios/generate-handoff",
                        "/api/library/aircraft", "/api/library/scenarios",
                        "/api/workflow/catalog", "/api/workflow/resolve",
                        "/api/workflow/parameters/export", "/api/workflow/parameters/import",
                        "/api/workflow/validate", "/api/workflow/plan", "/api/workflow/calculate", "/api/workflow/trace", "/api/workflow/export"}:
            self.respond_json(404, {"error": "Unknown route."})
            return
        data: dict[str, Any] = {}
        try:
            data = self.request_json()
            if path == "/api/library/aircraft":
                record = self.library().save_aircraft(data)
                self.respond_json(201, record)
                return
            if path == "/api/library/scenarios":
                record = self.library().save_scenario_pack(data)
                self.respond_json(201, record)
                return
            if path.startswith("/api/aircraft/"):
                from .domains.thermal_cabin.atmosphere import (
                    generate_handoff_envelope_scenarios, resolve_operating_point,
                )
                from .domains.thermal_cabin.vnext import (
                    blank_aircraft_project, delete_frames_and_renumber, derive_from_baseline,
                    insert_frames_and_renumber, resolve_aircraft_project, resolve_vnext_model, standard_materials,
                )

                if path == "/api/aircraft/geometry-ir":
                    from .blueprint import build_airframe_geometry_ir

                    target = data.get("project") if isinstance(data.get("project"), dict) else (
                        data.get("model") if isinstance(data.get("model"), dict) else data
                    )
                    self.respond_json(200, build_airframe_geometry_ir(target, resolved=data.get("resolved")))
                    return
                if path == "/api/aircraft/blueprint-render":
                    from .blueprint import render_airframe_blueprint

                    target = data.get("project") if isinstance(data.get("project"), dict) else (
                        data.get("model") if isinstance(data.get("model"), dict) else data
                    )
                    formats = data.get("formats", ("png", "svg"))
                    if not isinstance(formats, (list, tuple)):
                        formats = ("png", "svg")
                    result_bp = render_airframe_blueprint(
                        target,
                        style=str(data.get("style", "blueprint")),
                        view=str(data.get("view", "side")),
                        frame_id=data.get("frame_id"),
                        formats=[str(f) for f in formats],
                        width=int(data.get("width", 1280)),
                        height=int(data.get("height", 480)),
                        force=bool(data.get("force", False)),
                    )
                    self.respond_json(200, result_bp)
                    return
                if path == "/api/aircraft/resolve":
                    project = data.get("project")
                    if not isinstance(project, dict):
                        raise InputError("请提供飞机工程")
                    self.respond_json(200, resolve_aircraft_project(project))
                    return
                if path == "/api/aircraft/frames/insert":
                    project = data.get("project")
                    model = project.get("model") if isinstance(project, dict) else data.get("model")
                    if not isinstance(model, dict):
                        raise InputError("请提供飞机工程或机型模型")
                    updated_model, summary = insert_frames_and_renumber(
                        model,
                        data.get("after_frame_id", ""),
                        data.get("count", 1),
                        spacing_m=data.get("spacing_m"),
                        mode=data.get("mode", "shift_renumber"),
                        section_mode=data.get("section_mode", "interpolate"),
                        renumber_policy=data.get("renumber_policy", "shift_following_numeric"),
                        scale_area=data.get("scale_area", "geometry_only"),
                    )
                    opts = project.get("workflow", {}).get("options") if isinstance(project, dict) and isinstance(project.get("workflow"), dict) else None
                    report = resolve_vnext_model(updated_model, options=opts)
                    response: dict[str, Any] = {"model": updated_model, "summary": summary, "resolution": report}
                    if isinstance(project, dict):
                        response["project"] = {**project, "model": updated_model}
                    self.respond_json(200, response)
                    return
                if path == "/api/aircraft/frames/delete":
                    project = data.get("project")
                    model = project.get("model") if isinstance(project, dict) else data.get("model")
                    if not isinstance(model, dict):
                        raise InputError("请提供飞机工程或机型模型")
                    updated_model, summary = delete_frames_and_renumber(
                        model,
                        data.get("frame_ids", []),
                        merge_spacing=data.get("merge_spacing", True),
                        renumber_policy=data.get("renumber_policy", "shift_following_numeric"),
                    )
                    opts = project.get("workflow", {}).get("options") if isinstance(project, dict) and isinstance(project.get("workflow"), dict) else None
                    report = resolve_vnext_model(updated_model, options=opts)
                    response = {"model": updated_model, "summary": summary, "resolution": report}
                    if isinstance(project, dict):
                        response["project"] = {**project, "model": updated_model}
                    self.respond_json(200, response)
                    return
                if path == "/api/aircraft/scenarios/preview-skin":
                    scenario = data.get("scenario") if isinstance(data.get("scenario"), dict) else data
                    self.respond_json(200, resolve_operating_point(scenario))
                    return
                if path == "/api/aircraft/scenarios/generate-handoff":
                    opts = dict(data.get("options")) if isinstance(data.get("options"), dict) else {}
                    for key in ("mach_profile", "cabin_preset", "include_air_minus_115",
                                "merge_mode", "existing_scenarios", "recovery_factor_mode", "recovery_factor"):
                        if key in data and key not in opts:
                            opts[key] = data[key]
                    scenarios = generate_handoff_envelope_scenarios(opts, recovery_factor=opts.get("recovery_factor"))
                    ground_count = sum(1 for row in scenarios if row.get("mode") == "ground")
                    air_count = sum(1 for row in scenarios if row.get("mode") == "flight")
                    self.respond_json(200, {
                        "scenarios": scenarios,
                        "count": len(scenarios),
                        "ground_count": ground_count,
                        "air_count": air_count,
                    })
                    return
                project = (blank_aircraft_project(data.get("name")) if path == "/api/aircraft/blank"
                           else derive_from_baseline(data.get("baseline_id"), data.get("name"), data.get("source_project")))
                self.respond_json(200, {"project": project, "materials": standard_materials()})
                return
            if path == "/api/open":
                if not isinstance(data.get("text"), str):
                    raise InputError("Project import expects a JSON text field named text")
                nodes, _ = self.registries()
                self.respond_json(200, {"project": load_project(data["text"], node_registry=nodes,
                                                             workflow_registry=self.application().registry)})
                return
            project = data.get("project")
            if path.startswith("/api/workflow/"):
                app = self.application()
                action = path.removeprefix("/api/workflow/")
                if action.startswith("parameters/"):
                    response = app.parameters(data, importing=action == "parameters/import")
                elif action in ("validate", "plan"):
                    response = app.plan(data, validate_only=action == "validate")
                elif action == "calculate":
                    response = app.calculate(data, retain=True)
                else:
                    response = {"trace": app.trace, "export": app.export, "catalog": app.catalog,
                                "resolve": app.resolve}[action](data)
                if isinstance(response, tuple):
                    name, media, content = response
                    self.respond(200, media, content, download=name)
                else:
                    if action in ("validate", "plan", "resolve") and isinstance(project, dict) and (
                            project.get("domain_id") == "thermal_cabin" and project.get("model", {}).get("model_version") == "vnext-1"):
                        for section in (response, response.get("plan", {})):
                            for diagnostic in section.get("diagnostics", []):
                                if "field_path" in diagnostic:
                                    diagnostic["path"] = diagnostic.pop("field_path")
                    self.respond_json(200, response)
                return
            if path == "/api/validate":
                validate_project(project, node_registry=self.registries()[0], workflow_registry=self.application().registry)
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

    def do_PUT(self) -> None:
        """Update an existing persisted user aircraft or scenario pack on disk."""
        if not self.is_local():
            self.respond_json(403, {"error": "Use the local workbench address."})
            return
        path = urlsplit(self.path).path
        try:
            data = self.request_json()
            if path.startswith("/api/library/aircraft/"):
                record_id = path.removeprefix("/api/library/aircraft/")
                record = self.library().save_aircraft(data, record_id=record_id, require_existing=False)
                self.respond_json(200, record)
                return
            if path.startswith("/api/library/scenarios/"):
                record_id = path.removeprefix("/api/library/scenarios/")
                record = self.library().save_scenario_pack(data, record_id=record_id, require_existing=False)
                self.respond_json(200, record)
                return
            self.respond_json(404, {"error": "Unknown route."})
        except KeyError:
            self.respond_json(404, {"error": "Library record not found."})
        except (TypeError, ValueError, InputError) as error:
            self.respond_json(422, {"error": str(error), "detail": type(error).__name__})

    def do_DELETE(self) -> None:
        """Remove a persisted user aircraft or scenario pack from project-local disk."""
        if not self.is_local():
            self.respond_json(403, {"error": "Use the local workbench address."})
            return
        path = urlsplit(self.path).path
        try:
            if path.startswith("/api/library/aircraft/"):
                record_id = path.removeprefix("/api/library/aircraft/")
                if not self.library().delete_aircraft(record_id):
                    self.respond_json(404, {"error": "Aircraft record not found."})
                    return
                self.respond_json(200, {"deleted": record_id})
                return
            if path.startswith("/api/library/scenarios/"):
                record_id = path.removeprefix("/api/library/scenarios/")
                if not self.library().delete_scenario_pack(record_id):
                    self.respond_json(404, {"error": "Scenario pack not found."})
                    return
                self.respond_json(200, {"deleted": record_id})
                return
            self.respond_json(404, {"error": "Unknown route."})
        except InputError as error:
            self.respond_json(422, {"error": str(error), "detail": type(error).__name__})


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
        server.workflow_registry = builtin_workflow_registry(nodes, strategies)
        server.workflow_plugins = [load_plugin_module(module, nodes, strategies, server.workflow_registry) for module in (plugin_modules or [])]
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
