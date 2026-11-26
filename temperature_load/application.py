"""Share the calculation, batch import and export workflows across interfaces."""

import json
import tempfile
from copy import deepcopy
from pathlib import Path
from typing import Any

from .project_io import (
    InputError, import_scenarios, import_solar_points, prepare_cases, select_version, validate_project,
)


def json_text(value: Any) -> str:
    """Serialize versioned output as readable UTF-8 JSON with finite values."""
    return json.dumps(value, ensure_ascii=False, allow_nan=False, indent=2) + "\n"


def calculate_batch(project: Any, set_id: str | None = None) -> dict[str, Any]:
    """Validate the project and calculate one complete named scenario set."""
    from .loads import calculate_case

    validate_project(project)
    version = select_version(project, set_id)
    scenarios = prepare_cases(project, set_id)
    aircraft = version.get("aircraft", project["aircraft"])
    return {
        "schema_version": 1,
        "aircraft_name": aircraft["name"],
        "scenario_set_id": version["id"],
        "scenario_set_name": version["name"],
        "cases": [calculate_case(aircraft, scenario) for scenario in scenarios],
    }


def selected_project(project: dict[str, Any], result: dict[str, Any]) -> dict[str, Any]:
    """Return the input snapshot for the version used to calculate the result."""
    selected = deepcopy(project)
    version = select_version(selected, result["scenario_set_id"])
    selected["aircraft"] = version.pop("aircraft", selected["aircraft"])
    selected["solar_profiles"] = version.pop("solar_profiles", selected.get("solar_profiles", []))
    selected["scenario_sets"] = [version]
    return selected


def attach_scenarios(
    project: dict[str, Any], csv_text: str, set_id: str, name: str, source: str,
    base_set: str | None = None,
) -> dict[str, Any]:
    """Add a CSV batch as a new version and leave the provided project intact."""
    validate_project(project)
    updated = deepcopy(project)
    base = select_version(updated, base_set) if base_set is not None else {}
    entry = {"id": set_id, "name": name, "scenarios": import_scenarios(csv_text)}
    entry["aircraft"] = deepcopy(base.get("aircraft", updated["aircraft"]))
    entry["solar_profiles"] = deepcopy(base.get("solar_profiles", updated.get("solar_profiles", [])))
    if source.strip():
        entry["source"] = source
    updated["scenario_sets"].append(entry)
    return validate_project(updated)


def attach_solar_profile(
    project: dict[str, Any], csv_text: str, profile_id: str, source: str, basis: str,
    set_id: str | None,
) -> dict[str, Any]:
    """Attach a documented CSV irradiance curve to one scenario version."""
    validate_project(project)
    updated = deepcopy(project)
    selected = select_version(updated, set_id)
    profiles = deepcopy(selected.get("solar_profiles", updated.get("solar_profiles", [])))
    profiles.append({
        "id": profile_id, "source": source, "altitude_basis": basis,
        "points": import_solar_points(csv_text),
    })
    selected["solar_profiles"] = profiles
    return validate_project(updated)


def export_file(
    project: dict[str, Any], result: dict[str, Any], kind: str
) -> tuple[str, str, bytes]:
    """Produce the requested export name, media type and content."""
    from .report import generate_csv, generate_report

    if kind == "docx":
        return (
            "thermal-load-report.docx",
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            generate_report(selected_project(project, result), result["cases"]),
        )
    if kind == "csv":
        return "thermal-load-results.csv", "text/csv; charset=utf-8", generate_csv(result["cases"]).encode("utf-8-sig")
    if kind == "json":
        return "thermal-load-results.json", "application/json; charset=utf-8", json_text(result).encode("utf-8")
    if kind == "html":
        from .calculation_book import generate_calculation_book

        return (
            "thermal-load-calculation.html",
            "text/html; charset=utf-8",
            generate_calculation_book(selected_project(project, result), result["cases"]),
        )
    raise InputError(f"Unknown export format: {kind!r}")


def write_export(project: dict[str, Any], result: dict[str, Any], target: Path) -> None:
    """Stage an export and publish the complete new directory in one rename."""
    if target.exists():
        raise InputError(f"Export directory already exists: {target}")
    target.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=target.parent, prefix=".thermal-load-") as staging:
        batch = Path(staging) / "batch"
        batch.mkdir()
        for kind in ("json", "csv", "docx", "html"):
            name, _, content = export_file(project, result, kind)
            (batch / name).write_bytes(content)
        (batch / "project-input.json").write_text(
            json_text(selected_project(project, result)), encoding="utf-8"
        )
        batch.rename(target)
