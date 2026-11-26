"""Serve the offline browser workspace and its same-origin calculation API."""

import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Timer
from typing import Any
from urllib.parse import urlsplit
from webbrowser import open_new_tab

from .application import attach_scenarios, attach_solar_profile, calculate_batch, export_file, json_text
from .formula import mathml, split_equation_lines
from .project_io import DEMO_PATH, PROJECT_SCHEMA, InputError, load_project, parse_json, validate_project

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
        self.respond(status, "application/json; charset=utf-8", json_text(value).encode("utf-8"))

    def is_local(self) -> bool:
        """Limit the web workbench to its loopback host and same-origin requests."""
        valid_hosts = {f"127.0.0.1:{self.server.server_port}", f"localhost:{self.server.server_port}"}
        host = self.headers.get("Host")
        origin = self.headers.get("Origin")
        return host in valid_hosts and (origin is None or origin == f"http://{host}")

    def do_GET(self) -> None:
        """Serve the workbench, schema and example."""
        if not self.is_local():
            self.respond_json(403, {"error": "Use the local workbench address."})
            return
        path = urlsplit(self.path).path
        if path == "/api/schema":
            self.respond_json(200, PROJECT_SCHEMA)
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
        from .thermal import ThermalError

        if not self.is_local():
            self.respond_json(403, {"error": "Use the local workbench address."})
            return
        path = urlsplit(self.path).path
        if path not in {"/api/open", "/api/validate", "/api/calculate", "/api/import", "/api/import-solar", "/api/export"}:
            self.respond_json(404, {"error": "Unknown route."})
            return
        try:
            data = self.request_json()
            if path == "/api/open":
                if not isinstance(data.get("text"), str):
                    raise InputError("Project import expects a JSON text field named text")
                self.respond_json(200, {"project": load_project(data["text"])})
                return
            project = data.get("project")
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
        except (InputError, ThermalError, UnicodeDecodeError) as error:
            traceback.print_exception(error)
            self.respond_json(422, {"error": str(error)})


def serve(port: int, browser: bool = True) -> None:
    """Start the loopback workbench and optionally open it in the default browser."""
    if not all((WEB_ROOT / asset).is_file() for asset, _ in STATIC_FILES.values()):
        raise InputError("Frontend build is missing. In frontend/, run pnpm install, then pnpm run build.")
    with ThreadingHTTPServer(("127.0.0.1", port), WorkbenchHandler) as server:
        url = f"http://127.0.0.1:{server.server_port}/"
        print(url, flush=True)
        if browser:
            Timer(0.25, open_new_tab, args=(url,)).start()
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            return
