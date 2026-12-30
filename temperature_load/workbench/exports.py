"""Portable table exchange and output rendering shared by domain packs."""

from __future__ import annotations

import csv
import io
import json
from pathlib import Path
from tempfile import TemporaryDirectory

from ..project_io import InputError, parse_json
from ..workflow_privacy import is_private, redact
from .contracts import DomainPack, Download, Row

MEDIA = {"json": "application/json; charset=utf-8", "csv": "text/csv; charset=utf-8"}


def json_bytes(data: Row) -> bytes:
    """Serialize a public result without local provenance or nonfinite numbers."""
    return (json.dumps(redact(data), ensure_ascii=False, allow_nan=False, indent=2) + "\n").encode()


def tabular_export(result: Row, kind: str, columns: list[Row]) -> Download:
    """Render exact result values in manifest order or the complete JSON ledger."""
    if kind == "json":
        return "workflow-result.json", MEDIA[kind], json_bytes(result)
    if kind != "csv":
        raise InputError(f"Unsupported export format {kind!r}")
    stream = io.StringIO(newline="")
    fields = [column["key"] for column in columns]
    writer = csv.DictWriter(stream, fields, extrasaction="ignore")
    writer.writeheader()
    writer.writerows(redact(result["cases"]))
    return "workflow-results.csv", MEDIA[kind], stream.getvalue().encode("utf-8-sig")


def exchange_parameters(project: Row, workflow: Row, kind: str, text: str | None) -> Row | Download:
    """Round-trip named model sections, scenarios and strategy settings as typed JSON cells."""
    if kind not in MEDIA:
        raise InputError("Parameter format must be csv or json")
    public_nodes = {node["id"]: node for node in workflow["nodes"] if not is_private(node)}
    sections = {"model": project["model"], "scenario_sets": project["scenario_sets"],
                "node_configs": {key: node["config"] for key, node in public_nodes.items() if "config" in node},
                "workflow": {key: workflow[key] for key in ("strategies", "solver", "strategy_parameters")
                             if key in workflow}}
    if text is None:
        if kind == "json":
            content = json_bytes(sections)
        else:
            stream = io.StringIO(newline="")
            writer = csv.writer(stream)
            writer.writerow(["section", "field", "value"])
            for section, obj in redact(sections).items():
                entries = obj.items() if isinstance(obj, dict) else ((row["id"], row) for row in obj)
                for key, value in entries:
                    writer.writerow([section, key, json.dumps(value, ensure_ascii=False, allow_nan=False)])
            content = stream.getvalue().encode("utf-8-sig")
        return "workflow-parameters." + kind, MEDIA[kind], content
    if kind == "json":
        updated = parse_json(text)
    else:
        reader = csv.reader(io.StringIO(text.lstrip("\ufeff")))
        if next(reader, None) != ["section", "field", "value"]:
            raise InputError("Expected section,field,value")
        updated = {key: {} for key in sections}
        for section, key, raw in reader:
            if section not in updated or key in updated[section]:
                raise InputError(f"Duplicate or unknown parameter {section}.{key}")
            updated[section][key] = parse_json(raw)
        updated["scenario_sets"] = list(updated["scenario_sets"].values())
    if not isinstance(updated, dict) or updated.keys() != sections.keys() or not isinstance(updated["workflow"], dict):
        raise InputError("Expected model, scenario_sets, node_configs and workflow parameter sections")
    if updated["workflow"].keys() - {"strategies", "solver", "strategy_parameters"}:
        raise InputError("Parameter import cannot replace the workflow graph")
    configs = updated.pop("node_configs")
    if not isinstance(configs, dict) or configs.keys() - public_nodes.keys():
        raise InputError("Unknown or inaccessible node configuration")
    nodes = [{**node, "config": configs[node["id"]]} if node["id"] in configs else node for node in workflow["nodes"]]
    graph = {**workflow, **updated["workflow"], "nodes": nodes}
    return {"project": {**project, **updated, "workflow": graph}, "workflow": graph}


def write_exports(pack: DomainPack, project: Row, result: Row, target: Path) -> None:
    """Publish a complete set of domain formats and an input snapshot atomically."""
    if target.exists():
        raise InputError(f"Export directory already exists: {target}")
    target.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=target.parent, prefix=".workflow-") as staging:
        batch = Path(staging) / "batch"
        batch.mkdir()
        for kind in pack.describe()["view_projection"]["export_formats"]:
            try:
                name, _, content = pack.export(result, kind, project=project)
            except TypeError:
                name, _, content = pack.export(result, kind)
            if Path(name).name != name:
                raise InputError(f"Expected a filename, received {name!r}")
            (batch / name).write_bytes(content)
        source = {**project, "workflow": result["workflow"]} if "workflow" in project else project
        (batch / "project-input.json").write_bytes(json_bytes(source))
        batch.rename(target)
